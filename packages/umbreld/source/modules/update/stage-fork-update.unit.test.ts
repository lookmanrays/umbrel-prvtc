import {createHash} from 'node:crypto'
import {mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {execa} from 'execa'
import pWaitFor from 'p-wait-for'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'

import {stageForkUpdate} from './stage-fork-update.ts'

const contents = 'synthetic update'
type Confirmation = Parameters<typeof stageForkUpdate>[0]['confirmation']
const request: Confirmation = {
	version: 1,
	action: 'stage',
	generation: 7,
	requestId: '4a719891-a808-4977-b7ea-6aedded824b2',
	candidate: {
		release: '2.1.1+example',
		manifestSha256: '11'.repeat(32),
		bundle: {
			name: 'synthetic.update',
			sha256: createHash('sha256').update(contents).digest('hex'),
			bundleHash: `sha512-256:${'22'.repeat(32)}`,
		},
		sourceSlot: 'a',
		targetSlot: 'b',
		contextSha256: '33'.repeat(32),
		policySha256: '44'.repeat(32),
	},
}

test.skipIf(process.platform === 'linux')('holds before reading authorization on an unsupported platform', async () => {
	const readAuthorizedCandidate = vi.fn()
	await expect(
		stageForkUpdate({directory: '/unused-update-path', confirmation: request, readAuthorizedCandidate}),
	).rejects.toThrow('require Linux')
	expect(readAuthorizedCandidate).not.toHaveBeenCalled()
})

describe.skipIf(process.platform !== 'linux')('fork update stage across processes', () => {
	let directory: string
	let bundlePath: string
	const initialJournal = JSON.stringify({version: 1, generation: 7, phase: 'ready'})
	const moduleUrl = new URL('./stage-fork-update.ts', import.meta.url).href

	beforeEach(async () => {
		directory = await mkdtemp(path.join(await realpath(os.tmpdir()), 'fork-update-stage-'))
		const spool = path.join(directory, 'spool')
		await mkdir(spool, {mode: 0o700})
		bundlePath = path.join(spool, request.candidate.bundle.name)
		await Promise.all([
			writeFile(path.join(directory, 'operation.lock'), '', {mode: 0o600}),
			writeFile(path.join(directory, 'stage.json'), initialJournal, {mode: 0o600}),
			writeFile(bundlePath, contents, {mode: 0o600}),
			writeFile(
				path.join(directory, 'rugix-ctrl'),
				[
					'#!/bin/sh',
					'set -eu',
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
		authorized = confirmation.candidate,
		wait = false,
		failWrite = false,
	}: {
		confirmation?: Confirmation
		authorized?: Confirmation['candidate']
		wait?: boolean
		failWrite?: boolean
	} = {}) {
		const args = [
			process.execPath,
			'--input-type=module',
			'--eval',
			`
				import {stageForkUpdate} from ${JSON.stringify(moduleUrl)}
				try {
					const receipt = await stageForkUpdate({
						directory: process.env.FIXTURE_DIR,
						confirmation: ${JSON.stringify(confirmation)},
						readAuthorizedCandidate: async () => (${JSON.stringify(authorized)}),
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
			env: {PATH: directory, FIXTURE_DIR: directory, FIXTURE_WAIT: wait ? '1' : ''},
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

	test('stale or changed authorization yields zero effects, and exact replay returns one durable receipt', async () => {
		expect((await stage({confirmation: {...request, generation: 6}})).stderr).toContain('request is stale')
		expect((await stage({authorized: {...request.candidate, policySha256: '55'.repeat(32)}})).stderr).toContain(
			'no longer matches the authorized candidate',
		)
		expect(await calls()).toEqual([])

		const first = await stage()
		expect(first.exitCode, first.stderr).toBe(0)
		const replay = await stage()
		expect(replay.exitCode, replay.stderr).toBe(0)
		expect(JSON.parse(replay.stdout)).toEqual({requestId: request.requestId, generation: 8, phase: 'adapter-returned'})
		expect(replay.stdout).toBe(first.stdout)
		const changed = {...request, candidate: {...request.candidate, manifestSha256: '55'.repeat(32)}}
		expect((await stage({confirmation: changed})).stderr).toContain('request identity changed')
		const next = {...request, generation: 8, requestId: 'da087f3d-af30-4690-8891-48b4308d4a90'}
		expect((await stage({confirmation: next})).stderr).toContain('requires reconciliation')
		expect(await calls()).toEqual(runArguments())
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

	test('a reserved operation still requires the exact verified bundle before Rugix', async () => {
		await writeFile(bundlePath, 'different synthetic update')
		expect((await stage()).stderr).toContain("doesn't match the signed release")
		expect(await calls()).toEqual([])
		await writeFile(bundlePath, contents)
		expect((await stage()).stderr).toContain('requires reconciliation')
		expect(await calls()).toEqual([])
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
