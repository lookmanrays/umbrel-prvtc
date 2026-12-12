import {createHash} from 'node:crypto'
import {mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {execa} from 'execa'
import pWaitFor from 'p-wait-for'
import {afterEach, beforeAll, beforeEach, describe, expect, test, vi} from 'vitest'

import {
	createManifest,
	createRootKey,
	createSigningKey,
	createSigningKeysList,
	signRelease,
	signingKey,
} from '../test-utilities/release-signing.ts'
import {stageForkUpdate, type StagePreflight} from './stage-fork-update.ts'

const contents = 'synthetic update'
const release = '2.1.1+example'
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const root = createRootKey()
const signer = createSigningKey('fixture-release-signer')
const profile = JSON.stringify({version: 1, rootPublicKey: root.publicKey})
const profileSha256 = hash(profile)
const signingKeysList = createSigningKeysList({
	rootKey: root,
	date: '2026-10-22T00:00:00Z',
	keys: [signingKey(signer)],
})
const policySha256 = hash(JSON.stringify([profileSha256, signingKeysList, []]))
const source = {kind: 'stock', version: '2.1.0-beta.4', build: 'fixture-source', slot: 'a'} as const
const bundle = {name: 'synthetic.update', sha256: hash(contents), bundleHash: `sha512-256:${'22'.repeat(32)}`}
const manifest =
	createManifest(release, {
		files: {[bundle.name]: {sha256: bundle.sha256, bundle: bundle.bundleHash, bootFlow: 'grub', arch: 'amd64'}},
	}) +
	[
		'Fork-Update: 1 stable amd64-uefi-grub-ab full-boot-system',
		`Fork-Build: ${'a'.repeat(40)} fixture-target`,
		`Fork-Artifact: ${bundle.name} ${Buffer.byteLength(contents)}`,
		`Fork-Source: ${source.kind} ${source.version} ${source.build}`,
		'',
	].join('\n')
type Confirmation = Parameters<typeof stageForkUpdate>[0]['confirmation']
const request: Confirmation = {
	version: 1,
	action: 'stage',
	generation: 7,
	requestId: '4a719891-a808-4977-b7ea-6aedded824b2',
	candidate: {
		release,
		manifestSha256: hash(manifest),
		bundle,
		sourceSlot: 'a',
		targetSlot: 'b',
		contextSha256: '33'.repeat(32),
		policySha256,
	},
}
const qualified: StagePreflight = {
	source,
	targetSlot: 'b',
	layout: 'amd64-uefi-grub-ab',
	contextSha256: request.candidate.contextSha256,
	freshPolicySha256: policySha256,
	persistenceVerified: true,
	targetVerified: true,
	competingOperationsExcluded: true,
}

test.skipIf(process.platform === 'linux')('holds before reading authorization on an unsupported platform', async () => {
	const readPreflight = vi.fn()
	await expect(
		stageForkUpdate({
			directory: '/unused-update-path',
			confirmation: request,
			installed: {enrolledProfile: {directory: '/unused-profile', profileSha256}, readPreflight},
		}),
	).rejects.toThrow('require Linux')
	expect(readPreflight).not.toHaveBeenCalled()
})

describe.skipIf(process.platform !== 'linux')('fork update stage across processes', () => {
	let directory: string
	let bundlePath: string
	let manifestSignature: string
	const initialJournal = JSON.stringify({version: 1, generation: 7, phase: 'ready'})
	const moduleUrl = new URL('./stage-fork-update.ts', import.meta.url).href
	const writePolicy = (overrides = {}) =>
		writeFile(
			path.join(directory, 'trust', 'fork-signing-policy.json'),
			JSON.stringify({version: 1, signingKeysList, revokedDigests: [], refreshPending: false, ...overrides}),
			{mode: 0o600},
		)

	beforeAll(async () => {
		const signed = await signRelease(manifest, {signingKeysList, signers: [signer], allowBuildMetadata: true})
		manifestSignature = signed.manifestSignature
	})

	beforeEach(async () => {
		directory = await mkdtemp(path.join(await realpath(os.tmpdir()), 'fork-update-stage-'))
		const spool = path.join(directory, 'spool')
		await mkdir(spool, {mode: 0o700})
		await mkdir(path.join(directory, 'trust'), {mode: 0o700})
		bundlePath = path.join(spool, request.candidate.bundle.name)
		await Promise.all([
			writeFile(path.join(directory, 'operation.lock'), '', {mode: 0o600}),
			writeFile(path.join(directory, 'stage.json'), initialJournal, {mode: 0o600}),
			writeFile(path.join(directory, 'profile.json'), profile, {mode: 0o600}),
			writePolicy(),
			writeFile(bundlePath, contents, {mode: 0o600}),
			writeFile(
				path.join(directory, 'rugix-ctrl'),
				[
					'#!/bin/sh',
					'set -eu',
					'if [ "$*" = "system info --json" ]; then printf "%s\\n" "$FIXTURE_BOOT"; exit 0; fi',
					'/usr/bin/grep -q \'"phase":"reserved"\' "$FIXTURE_DIR/stage.json"',
					'printf "%s\\n" "$@" >> "$FIXTURE_DIR/adapter-calls"',
					'if [ "${FIXTURE_WAIT:-}" ]; then',
					'  : > "$FIXTURE_DIR/adapter-entered"',
					'  waits=0',
					'  while [ ! -e "$FIXTURE_DIR/adapter-release" ]; do',
					'    [ "$waits" -lt 400 ] || exit 1',
					'    /bin/sleep 0.02',
					'    waits=$((waits + 1))',
					'  done',
					'fi',
				].join('\n'),
				{mode: 0o700},
			),
		])
	})

	afterEach(async () => {
		await rm(directory, {force: true, recursive: true})
	})

	function stage({
		confirmation = request,
		preflight = qualified,
		enrolled = true,
		boot = {bootFlow: 'grub', activeGroup: 'a', defaultGroup: 'a'},
		wait = false,
		failWrite = false,
	}: {
		confirmation?: Confirmation
		preflight?: StagePreflight | null
		enrolled?: boolean
		boot?: {bootFlow?: string; activeGroup?: string; defaultGroup?: string}
		wait?: boolean
		failWrite?: boolean
	} = {}) {
		const args = [
			process.execPath,
			'--input-type=module',
			'--eval',
			`
				import {spawnSync} from 'node:child_process'
				import path from 'node:path'
				import {stageForkUpdate} from ${JSON.stringify(moduleUrl)}
				try {
					const receipt = await stageForkUpdate({
						directory: process.env.FIXTURE_DIR,
						confirmation: ${JSON.stringify(confirmation)},
						candidate: {
							manifest: Buffer.from(${JSON.stringify(manifest)}),
							manifestSignature: ${JSON.stringify(manifestSignature)},
						},
						installed: ${enrolled} ? {
							enrolledProfile: {directory: process.env.FIXTURE_DIR, profileSha256: ${JSON.stringify(profileSha256)}},
							readPreflight: async () => {
								const lock = path.join(process.env.FIXTURE_DIR, 'operation.lock')
								const {status} = spawnSync('/usr/bin/flock', ['-n', '-E', '75', lock, '/bin/true'])
								if (status !== 75) throw new Error('Preflight ran outside the operation lock')
								return ${JSON.stringify(preflight)} ?? undefined
							},
						} : undefined,
					})
					console.log(JSON.stringify(receipt))
				} catch (error) {
					console.error(error.message)
					process.exitCode = 1
				}
			`,
		]
		// In the write-failure case the kernel refuses bytes to a regular file.
		// stdout and stderr stay on pipes. No changes to host permissions.
		const [command, ...argv] = failWrite ? ['/bin/sh', '-c', 'ulimit -f 0; exec "$@"', 'sh', ...args] : args
		return execa(command, argv, {
			env: {
				PATH: directory,
				FIXTURE_DIR: directory,
				FIXTURE_WAIT: wait ? '1' : '',
				FIXTURE_BOOT: JSON.stringify({boot}),
			},
			reject: false,
			timeout: 5000,
		})
	}

	async function calls() {
		return readFile(path.join(directory, 'adapter-calls'), 'utf8')
			.then((text) => text.trim().split('\n'))
			.catch((error) => {
				if (error.code !== 'ENOENT') throw error
				return []
			})
	}

	const runArguments = () => [
		'update',
		'install',
		'--reboot',
		'set',
		'--bundle-hash',
		request.candidate.bundle.bundleHash,
		bundlePath,
	]

	async function expectNoReservation() {
		expect(await calls()).toEqual([])
		expect(await readFile(path.join(directory, 'stage.json'), 'utf8')).toBe(initialJournal)
	}

	test('stale or changed confirmation yields zero effects, and exact replay returns one durable receipt', async () => {
		expect((await stage({confirmation: {...request, generation: 6}})).stderr).toContain('request is stale')
		const changedPolicy = {...request, candidate: {...request.candidate, policySha256: '55'.repeat(32)}}
		expect((await stage({confirmation: changedPolicy})).stderr).toContain('no longer matches the authorized candidate')
		const changedBundle = {
			...request,
			candidate: {...request.candidate, bundle: {...bundle, bundleHash: `sha512-256:${'55'.repeat(32)}`}},
		}
		expect((await stage({confirmation: changedBundle})).stderr).toContain('no longer matches the authorized candidate')
		await expectNoReservation()

		const first = await stage()
		expect(first.exitCode, first.stderr).toBe(0)
		const replay = await stage({enrolled: false})
		expect(replay.exitCode, replay.stderr).toBe(0)
		expect(JSON.parse(replay.stdout)).toEqual({requestId: request.requestId, generation: 8, phase: 'adapter-returned'})
		expect(replay.stdout).toBe(first.stdout)
		const changed = {...request, candidate: {...request.candidate, manifestSha256: '55'.repeat(32)}}
		expect((await stage({confirmation: changed})).stderr).toContain('request identity changed')
		const next = {...request, generation: 8, requestId: 'da087f3d-af30-4690-8891-48b4308d4a90'}
		expect((await stage({confirmation: next})).stderr).toContain('requires reconciliation')
		expect(await calls()).toEqual(runArguments())
	})

	test('requires enrolled authority, qualified persistence, conflict exclusion and freshness for the exact policy', async () => {
		expect((await stage({enrolled: false})).stderr).toContain('installed fork update authority is unavailable')
		expect((await stage({preflight: null})).stderr).toContain('preflight is unavailable')
		expect((await stage({preflight: {...qualified, persistenceVerified: false}})).stderr).toContain(
			'preflight is unavailable',
		)
		expect((await stage({preflight: {...qualified, targetVerified: false}})).stderr).toContain(
			'preflight is unavailable',
		)
		expect((await stage({preflight: {...qualified, competingOperationsExcluded: false}})).stderr).toContain(
			'preflight is unavailable',
		)
		await writePolicy({revokedDigests: ['66'.repeat(32)]})
		expect((await stage()).stderr).toContain('verified fork policy snapshot was not qualified as current')
		await expectNoReservation()
	})

	test('requires the exact signed source build, qualified layout, and matching context and boot groups', async () => {
		expect((await stage({preflight: {...qualified, source: {...source, build: 'different-build'}}})).stderr).toContain(
			'installed source build or layout is incompatible',
		)
		expect((await stage({preflight: {...qualified, layout: 'unknown'}})).stderr).toContain(
			'installed source build or layout is incompatible',
		)
		expect((await stage({preflight: {...qualified, contextSha256: '66'.repeat(32)}})).stderr).toContain(
			'no longer matches the authorized candidate',
		)
		expect((await stage({preflight: {...qualified, targetSlot: 'a'}})).stderr).toContain('boot groups do not match')
		expect((await stage({boot: {}})).stderr).toContain('boot groups do not match')
		expect((await stage({boot: {bootFlow: 'grub', activeGroup: 'a', defaultGroup: 'b'}})).stderr).toContain(
			'boot groups do not match',
		)
		await expectNoReservation()
	})

	test('holds before reservation on known revocation or unresolved trust', async () => {
		await writePolicy({revokedDigests: [request.candidate.manifestSha256]})
		expect((await stage()).stderr).toContain('has been revoked')
		await writePolicy({refreshPending: true})
		expect((await stage()).stderr).toContain('refresh is unresolved')
		await expectNoReservation()
	})

	test('a failed durable reservation makes zero installer calls', async () => {
		expect((await stage({failWrite: true})).failed).toBe(true)
		expect(await calls()).toEqual([])
		expect(await readFile(path.join(directory, 'stage.json'), 'utf8')).toBe(initialJournal)
		const retry = await stage()
		expect(retry.exitCode, retry.stderr).toBe(0)
		expect(await calls()).toEqual(runArguments())
	})

	test('missing or invalid journal never self-initializes', async () => {
		const journalPath = path.join(directory, 'stage.json')
		await rm(journalPath)
		expect((await stage()).stderr).toContain('journal requires reconciliation')
		await expect(stat(journalPath)).rejects.toMatchObject({code: 'ENOENT'})
		await writeFile(journalPath, '{"version":2}', {mode: 0o600})
		expect((await stage()).stderr).toContain('journal requires reconciliation')
		expect(await readFile(journalPath, 'utf8')).toBe('{"version":2}')
		expect(await calls()).toEqual([])
	})

	test('wrong local bytes or size leave the journal ready for a verified attempt', async () => {
		await writeFile(bundlePath, contents.slice(1))
		expect((await stage()).stderr).toContain("size doesn't match the signed release")
		await writeFile(bundlePath, 'x' + contents.slice(1))
		expect((await stage()).stderr).toContain("doesn't match the signed release")
		await expectNoReservation()
		await writeFile(bundlePath, contents)
		const verified = await stage()
		expect(verified.exitCode, verified.stderr).toBe(0)
		expect(await calls()).toEqual(runArguments())
	})

	test('holds a new request and exact replay after the caller is interrupted during Rugix', async () => {
		const running = stage({wait: true})
		try {
			await pWaitFor(
				() =>
					stat(path.join(directory, 'adapter-entered')).then(
						() => true,
						() => false,
					),
				{
					timeout: 4000,
				},
			)
			expect((await stage()).stderr).toContain('operation is running')
			running.kill('SIGKILL')
			expect((await running).signal).toBe('SIGKILL')
			expect((await stage()).stderr).toContain('operation is running')
		} finally {
			await writeFile(path.join(directory, 'adapter-release'), '')
			await running
		}
		await pWaitFor(async () => (await stage()).stderr.includes('operation requires reconciliation'), {timeout: 4000})
		const next = {...request, generation: 8, requestId: 'da087f3d-af30-4690-8891-48b4308d4a90'}
		expect((await stage({confirmation: next})).stderr).toContain('requires reconciliation')
		expect(await calls()).toEqual(runArguments())
	})
})
