import {createHash} from 'node:crypto'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {afterEach, beforeEach, expect, test, vi} from 'vitest'

import type Umbreld from '../../index.ts'
import {OWNER_ACCOUNT_ID} from '../auth/auth.ts'
import type {Context} from '../server/trpc/context.ts'
import {setSystemStatus} from '../system/routes.ts'
import {reboot} from '../system/system.ts'
import {
	createManifest,
	createRootKey,
	createSigningKey,
	createSigningKeysList,
	signRelease,
	signingKey,
} from '../test-utilities/release-signing.ts'
import {getArch} from './install-release.ts'
import {ROOT_PUBLIC_KEY, type ReleaseFile} from './release-signing.ts'
import routes from './routes.ts'
import Update from './update.ts'

const fixture = vi.hoisted(() => ({config: undefined as string | undefined, marker: ''}))
vi.mock('node:fs/promises', async (importOriginal) => {
	const fs = await importOriginal<typeof import('node:fs/promises')>()
	const map = (file: unknown) => (file === '/run/umbreld-os-update-pending' ? fixture.marker : file)
	return {
		...fs,
		lstat: (...args: Parameters<typeof fs.lstat>) => fs.lstat(map(args[0]) as (typeof args)[0], args[1]),
		open: (...args: Parameters<typeof fs.open>) => fs.open(map(args[0]) as (typeof args)[0], args[1], args[2]),
	}
})
vi.mock('node:fs', async (importOriginal) => {
	const fs = await importOriginal<typeof import('node:fs')>()
	return {
		...fs,
		readFileSync(...args: Parameters<typeof fs.readFileSync>) {
			if (args[0] !== '/etc/umbrel/update.json') return fs.readFileSync(...args)
			if (fixture.config === undefined) throw new Error('No fixture configuration')
			return fixture.config
		},
	}
})
vi.mock('../system/system.ts', () => ({
	detectDevice: async () => ({deviceId: 'fixture-device'}),
	isUmbrelOS: async () => true,
	reboot: vi.fn(),
}))
vi.mock('../system/routes.ts', () => ({setSystemStatus: vi.fn()}))

const root = createRootKey()
const foreignRoot = createRootKey()
const alice = createSigningKey('fixture-alice')
const bob = createSigningKey('fixture-bob')
const list = (rootKey = root, revoked: string[] = []) =>
	createSigningKeysList({
		rootKey,
		date: revoked.length ? '2026-11-02T00:00:00Z' : '2026-11-01T00:00:00Z',
		keys: [signingKey(alice), signingKey(bob)],
		requiredSignatures: 2,
		revokedReleases: revoked.map((manifest) => ({manifest})),
	})
const approved = list()
const repository = 'fixture-owner/fixture-os'
const pointer = 'https://raw.githubusercontent.com/fixture-owner/fixture-os/master/stable.json'
const testing = 'https://raw.githubusercontent.com/fixture-owner/fixture-os/master/testing.json'
const keyListUrl = 'https://raw.githubusercontent.com/fixture-owner/fixture-os/master/keys.txt'
const cdn =
	'https://release-assets.githubusercontent.com/github-production-release-asset/10/00000000-0000-0000-0000-000000000001?fixture=1'
const namedBundle = 'fixture.update'
const bundleHash = `sha512-256:${'ab'.repeat(32)}`
const ota = 'synthetic native OTA payload'
const otaHash = createHash('sha256').update(ota).digest('hex')
const releaseUrl = (version: string) => `https://github.com/${repository}/releases/download/v${version}/`
const responses = new Map<string, () => Response>()
const serve = (url: string, text: string) => responses.set(url, () => new Response(text))
const fetchFixture = vi.fn(async (value: string | URL, options?: RequestInit) => {
	const url = new URL(value)
	if (url.href.startsWith(pointer + '?') || url.href.startsWith(testing + '?')) {
		expect(options?.redirect).toBe('error')
		url.search = ''
	}
	return responses.get(url.href)?.() ?? new Response(null, {status: 404})
})
let directory: string
let bundleList: string

function configure(rootPublicKey = root.publicKey) {
	fixture.config = JSON.stringify({
		updateServerUrl: pointer,
		testingUpdateServerUrl: testing,
		releaseRepository: repository,
		signingKeys: {rootPublicKey, signingKeysUrls: [keyListUrl], bundledSigningKeysPath: bundleList},
	})
}

function updater(channel: 'stable' | 'beta' = 'stable') {
	const logger = {log() {}, error() {}, createChildLogger: () => logger}
	const eventBus = {emit() {}}
	return new Update({
		dataDirectory: directory,
		version: '2.0.0',
		logger,
		eventBus,
		store: {get: async () => channel},
	} as unknown as Umbreld)
}

async function offer({
	version = '2.1.0',
	channel = pointer,
	signingKeysList = approved,
	signers = [alice, bob],
	signedByRoot = false,
	manifestFiles,
	name,
}: {
	version?: string
	channel?: string
	signingKeysList?: string
	signers?: (typeof alice)[]
	signedByRoot?: boolean
	manifestFiles?: Record<string, ReleaseFile>
	name?: string
} = {}) {
	const manifest = createManifest(version, {
		name,
		files: manifestFiles ?? {
			[namedBundle]: {
				sha256: otaHash,
				bundle: bundleHash,
				bootFlow: 'grub',
				arch: getArch(),
				size: Buffer.byteLength(ota),
			},
		},
	})
	const {manifestSignature} = await signRelease(manifest, {
		signingKeysList,
		signers,
		rootKey: signedByRoot ? root : undefined,
	})
	const url = releaseUrl(version)
	serve(channel, JSON.stringify({releaseUrl: url}))
	responses.set(url + 'manifest.txt', () => new Response(null, {status: 302, headers: {location: cdn}}))
	serve(cdn, manifest)
	serve(url + 'manifest.txt.sig', manifestSignature)
	serve(url + namedBundle, ota)
	return createHash('sha256').update(manifest).digest('hex')
}

beforeEach(async () => {
	directory = await mkdtemp(path.join(os.tmpdir(), 'native-fork-update-'))
	fixture.marker = path.join(directory, 'pending-trial')
	bundleList = path.join(directory, 'bundled-keys.txt')
	await writeFile(bundleList, approved)
	await writeFile(
		path.join(directory, 'rugix-ctrl'),
		[
			'#!/bin/sh',
			'case "$1" in',
			'  system) printf \'{"boot":{"bootFlow":"grub","activeGroup":"a","defaultGroup":"%s"}}\\n\' "$FIXTURE_DEFAULT_GROUP" ;;',
			'  update) printf "%s\\n" "$@" >> "$FIXTURE_INSTALL"; /bin/cat > "$FIXTURE_INSTALL.body"; exit "$FIXTURE_INSTALL_RESULT" ;;',
			'  *) exit 1 ;;',
			'esac',
		].join('\n'),
		{mode: 0o700},
	)
	configure()
	responses.clear()
	fetchFixture.mockClear()
	vi.mocked(reboot).mockReset()
	vi.mocked(setSystemStatus).mockClear()
	vi.stubEnv('FIXTURE_INSTALL', path.join(directory, 'installed'))
	vi.stubEnv('FIXTURE_DEFAULT_GROUP', 'a')
	vi.stubEnv('FIXTURE_INSTALL_RESULT', '0')
	vi.stubEnv('PATH', directory)
	vi.stubGlobal('fetch', fetchFixture)
})

afterEach(async () => {
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
	await rm(directory, {force: true, recursive: true})
})

test('native check and install use the fork pointer, signer quorum, namespace and Rugix handoff', async () => {
	const expectedHash = await offer()
	const update = updater()
	await update.start()
	const stop = vi.fn(async () => true)
	const api = routes.createCaller({
		transport: 'ws',
		principal: {actor: 'system', accountId: OWNER_ACCOUNT_ID, sessionId: 'fixture'},
		logger: {verbose() {}},
		umbreld: {update, stop, auth: {validatePrincipal: async () => {}}},
	} as unknown as Context)
	await expect(api.check()).resolves.toMatchObject({available: true, manifestHash: expectedHash})
	let rejectDispatch!: (error: Error) => void
	const dispatch = new Promise<boolean>((_, reject) => (rejectDispatch = reject))
	let signalDispatched!: (value: boolean) => void
	const dispatched = new Promise<boolean>((resolve) => (signalDispatched = resolve))
	vi.mocked(reboot).mockImplementation(() => {
		signalDispatched(true)
		return dispatch
	})
	const result = api.install({manifestHash: expectedHash})
	expect(await Promise.race([dispatched, result.then(() => false)])).toBe(true)
	expect(stop).toHaveBeenCalledOnce()
	expect(update.getStatus().progress).toBe(100)
	expect((await readFile(path.join(directory, 'installed'), 'utf8')).trim().split('\n')).toEqual([
		'update',
		'install',
		'--reboot',
		'set',
		'--bundle-hash',
		bundleHash,
		'-',
	])
	expect(await readFile(path.join(directory, 'installed.body'), 'utf8')).toBe(ota)
	expect(update.getStatus().running).toBe(true)
	await expect(api.install({manifestHash: expectedHash})).rejects.toMatchObject({code: 'CONFLICT'})
	const failure = expect(result).rejects.toThrow('Fixture reboot failure')
	rejectDispatch(new Error('Fixture reboot failure'))
	await failure
	expect(setSystemStatus).toHaveBeenLastCalledWith('running')
	expect(update.getStatus()).toMatchObject({running: false, error: expect.stringContaining('awaiting a reboot')})
	const restarted = updater()
	await expect(restarted.install({manifestHash: expectedHash})).resolves.toBe(false)
	expect(restarted.getStatus().error).toMatch(/awaiting a reboot/)
	expect(await readFile(path.join(directory, 'privatica-signing-keys.txt'), 'utf8')).toBe(approved)
	await expect(readFile(path.join(directory, 'umbrelos-signing-keys.txt'))).rejects.toMatchObject({code: 'ENOENT'})
	const redirected = fetchFixture.mock.calls.filter(([url]) => String(url) === cdn)
	expect(redirected.length).toBeGreaterThan(0)
	expect(redirected.every(([, options]) => options?.redirect === 'error' && options.credentials === 'omit')).toBe(true)
})

test('native beta selects the explicit testing pointer', async () => {
	await offer({channel: testing, version: '2.1.0-rc.1'})
	await expect(updater('beta').checkUpdate()).resolves.toMatchObject({available: true, version: '2.1.0-rc.1'})
	expect(String(fetchFixture.mock.calls[0][0])).toContain(testing + '?')
	await offer({version: '2.1.0-rc.1'})
	await expect(updater().checkUpdate()).resolves.toMatchObject({available: false})
})

test('missing config and the upstream root have no release or signer-list fallback', async () => {
	fixture.config = undefined
	await expect(updater().checkUpdate()).rejects.toThrow('configuration is unavailable')
	configure(ROOT_PUBLIC_KEY)
	await expect(updater().install()).resolves.toBe(false)
	expect(fetchFixture).not.toHaveBeenCalled()
})

test('an alternate repository or an unknown asset redirect yields no installer call', async () => {
	await expect(
		updater().checkUpdate({releaseUrl: 'https://github.com/other/other/releases/download/v2.1.0/'}),
	).rejects.toThrow('configured fork repository')
	expect(fetchFixture).not.toHaveBeenCalled()
	await offer()
	responses.set(
		releaseUrl('2.1.0') + 'manifest.txt',
		() => new Response(null, {status: 302, headers: {location: 'https://fixture.invalid/asset'}}),
	)
	await expect(updater().checkUpdate()).rejects.toThrow('asset delivery location is invalid')
	await expect(readFile(path.join(directory, 'installed'))).rejects.toMatchObject({code: 'ENOENT'})
})

test('foreign signer policy, insufficient quorum, root-only release and revocation yield no installer call', async () => {
	const outsider = createSigningKey('fixture-outsider')
	for (const candidate of [
		{signingKeysList: list(foreignRoot), signers: [alice, outsider]},
		{signers: [alice]},
		{signers: [], signedByRoot: true},
	]) {
		const manifestHash = await offer(candidate)
		await expect(updater().install({manifestHash})).resolves.toBe(false)
	}
	const hash = await offer()
	serve(keyListUrl, list(root, [hash]))
	const revoked = updater()
	await expect(revoked.install({manifestHash: hash})).resolves.toBe(false)
	expect(revoked.getStatus().error).toMatch(/has been revoked/)
	await expect(readFile(path.join(directory, 'installed'))).rejects.toMatchObject({code: 'ENOENT'})
})

test('install refuses a signed manifest that changed after native check', async () => {
	const hash = await offer()
	const update = updater()
	await expect(update.checkUpdate()).resolves.toMatchObject({manifestHash: hash})
	await offer({name: 'Another signed manifest'})
	await expect(update.install({manifestHash: hash})).resolves.toBe(false)
	expect(update.getStatus().error).toMatch(/release has changed/)
	await expect(readFile(path.join(directory, 'installed'))).rejects.toMatchObject({code: 'ENOENT'})
})

test('requires a confirmation at the fork installer before discovery', async () => {
	await offer()
	const update = updater()
	await expect(update.install()).resolves.toBe(false)
	expect(update.getStatus().error).toMatch(/confirm the exact release/)
	expect(fetchFixture).not.toHaveBeenCalled()
})

test('fork check and install require a compatible signed OTA with size and exclude scripts', async () => {
	const releases: Record<string, ReleaseFile>[] = [
		{'update.sh': {sha256: otaHash, type: 'update-script'}},
		{[namedBundle]: {sha256: otaHash, bundle: bundleHash, bootFlow: 'grub', arch: getArch()}},
		{[namedBundle]: {sha256: otaHash, bundle: bundleHash, bootFlow: 'grub', arch: 'i386', size: ota.length}},
	]
	for (const manifestFiles of releases) {
		const manifestHash = await offer({manifestFiles})
		const update = updater()
		await expect(update.checkUpdate()).resolves.toMatchObject({available: false})
		await expect(update.install({manifestHash})).resolves.toBe(false)
	}
	await expect(readFile(path.join(directory, 'installed'))).rejects.toMatchObject({code: 'ENOENT'})
})

test('bounded OTA delivery rejects wrong size, digest and redirect before a retryable handoff', async () => {
	const manifestHash = await offer()
	const asset = releaseUrl('2.1.0') + namedBundle
	const install = () => updater().install({manifestHash})
	for (const body of [ota.slice(1), ota + 'x', 'x' + ota.slice(1)]) {
		serve(asset, body)
		await expect(install()).resolves.toBe(false)
	}
	responses.set(asset, () => new Response(null, {status: 302, headers: {location: 'https://fixture.invalid/asset'}}))
	await expect(install()).resolves.toBe(false)
	await expect(readFile(fixture.marker)).rejects.toMatchObject({code: 'ENOENT'})
	await expect(readFile(path.join(directory, 'installed'))).rejects.toMatchObject({code: 'ENOENT'})
	// The production metadata and OTA paths use the same one-hop transport.
	const otaCdn = cdn.replace('000000000001', '000000000002')
	responses.set(asset, () => new Response(null, {status: 302, headers: {location: otaCdn}}))
	responses.set(
		otaCdn,
		() =>
			new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(Buffer.from(ota.slice(0, 7)))
						controller.enqueue(Buffer.from(ota.slice(7)))
						controller.close()
					},
				}),
			),
	)
	await expect(install()).resolves.toBe(true)
	expect(await readFile(path.join(directory, 'installed.body'), 'utf8')).toBe(ota)
})

test('a failed Rugix invocation keeps the trial held across updater restart', async () => {
	const manifestHash = await offer()
	vi.stubEnv('FIXTURE_INSTALL_RESULT', '1')
	await expect(updater().install({manifestHash})).resolves.toBe(false)
	const args = await readFile(path.join(directory, 'installed'), 'utf8')
	const restarted = updater()
	await expect(restarted.install({manifestHash})).resolves.toBe(false)
	expect(restarted.getStatus().error).toMatch(/awaiting a reboot/)
	expect(await readFile(path.join(directory, 'installed'), 'utf8')).toBe(args)
})

test('active uncommitted boot group blocks installs despite an absent boot-local marker', async () => {
	const manifestHash = await offer()
	vi.stubEnv('FIXTURE_DEFAULT_GROUP', 'b')
	await expect(updater().install({manifestHash})).resolves.toBe(false)
	await expect(readFile(path.join(directory, 'installed'))).rejects.toMatchObject({code: 'ENOENT'})
	expect(fetchFixture.mock.calls.some(([url]) => String(url).endsWith(namedBundle))).toBe(false)
})
