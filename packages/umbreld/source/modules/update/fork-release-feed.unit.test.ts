import {createHash} from 'node:crypto'

import {afterEach, beforeEach, expect, test, vi} from 'vitest'

import type Umbreld from '../../index.ts'
import {
	createManifest,
	createRootKey,
	createSigningKey,
	createSigningKeysList,
	signRelease,
	signingKey,
} from '../test-utilities/release-signing.ts'
import type {ForkFeedProfile} from './fork-release-feed.ts'
import {readForkTrustSnapshot} from './fork-trust-profile.ts'
import {getDevice, installRelease} from './install-release.ts'
import {verifySigningKeysList} from './release-signing.ts'
import Update from './update.ts'

vi.mock('./install-release.ts', () => ({getDevice: vi.fn(), installRelease: vi.fn()}))
vi.mock('./fork-trust-profile.ts', () => ({readForkTrustSnapshot: vi.fn()}))
vi.mock('../system/system.ts', () => ({
	detectDevice: async () => ({deviceId: 'umbrel-home'}),
	isUmbrelOS: async () => true,
}))

const root = createRootKey()
const signer = createSigningKey('fixture-release-signer')
const signingKeysList = createSigningKeysList({
	rootKey: root,
	date: '2026-10-22T00:00:00Z',
	keys: [signingKey(signer)],
})
const snapshot = {
	forkSigningPolicy: {rootPublicKey: root.publicKey},
	signingKeys: verifySigningKeysList(signingKeysList, root.publicKey),
}
const repository = 'fixture-owner/fixture-os'
const pointers = {
	stable: `https://raw.githubusercontent.com/${repository}/master/feed/stable.json`,
	testing: `https://raw.githubusercontent.com/${repository}/master/feed/testing.json`,
}
const installed = '2.1.0-beta.4'
const stableVersion = '2.1.1'
const testVersion = '2.1.1-rc.1'
const artifact = 'umbrelos-amd64.update'
const digest = 'ef'.repeat(32)
const assetDirectory = (version: string) =>
	`https://github.com/${repository}/releases/download/${encodeURIComponent(version)}/`
const tagMetadata = (version: string) =>
	`https://api.github.com/repos/${repository}/releases/tags/${encodeURIComponent(version)}`

const files = new Map<string, () => Response>()
const serve = (url: string, text: string) => files.set(url, () => new Response(text))
const fetchFixture = vi.fn(async (url: string, options: RequestInit) => {
	expect(options.redirect).toBe('error')
	const key = new URL(url)
	if (key.origin === 'https://raw.githubusercontent.com') key.search = ''
	const response = files.get(key.href)
	if (!response) throw new Error('Unexpected fixture request')
	return response()
})
const requested = () => fetchFixture.mock.calls.map(([url]) => url)

function updater(overrides: Partial<ForkFeedProfile> = {}, version = installed) {
	const logger = {log: vi.fn(), error: vi.fn(), createChildLogger: () => logger}
	const umbreld = {
		version,
		logger,
		store: {get: async () => 'beta'},
		eventBus: {emit: vi.fn()},
	} as unknown as Umbreld
	const update = new Update(umbreld, {
		forkFeed: {profileDirectory: '/fixture-profile', repository, pointers, ...overrides},
	})
	return update
}

function metadata(version: string) {
	return {
		tag_name: version,
		draft: false,
		immutable: true,
		assets: [
			{name: artifact, size: 12, digest: `sha256:${digest}`, browser_download_url: assetDirectory(version) + artifact},
		],
	}
}

async function offer(
	version: string,
	channel: 'stable' | 'testing',
	{
		signedChannel = channel,
		signedVersion = version,
		extraLine = '',
		source = installed,
		signers = [signer],
		name,
	}: {
		signedChannel?: 'stable' | 'testing'
		signedVersion?: string
		extraLine?: string
		source?: string
		signers?: (typeof signer)[]
		name?: string
	} = {},
) {
	const manifest =
		createManifest(signedVersion, {name}) +
		[
			`Fork-Update: 1 ${signedChannel} amd64-uefi-grub-ab full-boot-system`,
			`Fork-Build: ${'a'.repeat(40)} fixture-target`,
			`Fork-Artifact: ${artifact} 12`,
			`Fork-Source: stock ${source} fixture-source`,
			extraLine,
		]
			.filter(Boolean)
			.join('\n') +
		'\n'
	const notes = 'Signed release notes'
	const {manifestSignature, releaseNotesSignature} = await signRelease(manifest, {
		allowBuildMetadata: true,
		signingKeysList,
		signers,
		releaseNotes: notes,
	})
	const directory = assetDirectory(version)
	serve(pointers[channel], JSON.stringify({releaseUrl: directory, name: 'Unsigned pointer name'}))
	serve(tagMetadata(version), JSON.stringify(metadata(version)))
	serve(directory + 'manifest.txt', manifest)
	serve(directory + 'manifest.txt.sig', manifestSignature)
	serve(directory + 'release-notes.md', notes)
	serve(directory + 'release-notes.md.sig', releaseNotesSignature)
	return createHash('sha256').update(Buffer.from(manifest, 'utf8')).digest('hex')
}

beforeEach(() => {
	files.clear()
	fetchFixture.mockClear()
	vi.stubGlobal('fetch', fetchFixture)
	vi.mocked(getDevice).mockResolvedValue({bootFlow: 'grub', arch: 'amd64'})
	vi.mocked(readForkTrustSnapshot).mockResolvedValue(snapshot)
	vi.mocked(installRelease).mockClear()
})
afterEach(() => vi.unstubAllGlobals())

test('defaults to stable without consulting stock trust or its automatic beta preference', async () => {
	const hash = await offer(stableVersion, 'stable')
	const update = updater()
	const startStock = vi.spyOn(update.signingKeys, 'start')
	const refreshStock = vi.spyOn(update.signingKeys, 'refresh')
	await update.start()
	await expect(update.checkUpdate()).resolves.toEqual({
		available: true,
		version: stableVersion,
		name: `umbrelOS ${stableVersion}`,
		releaseNotes: 'Signed release notes',
		manifestHash: hash,
	})
	expect(startStock).not.toHaveBeenCalled()
	expect(refreshStock).not.toHaveBeenCalled()
	const urls = requested()
	expect(urls).toHaveLength(6)
	expect(urls[0]).toBe(
		`${pointers.stable}?version=2.1.0-beta.4&device=umbrel-home&platform=umbrelOS&channel=stable&bootFlow=grub&arch=amd64`,
	)
	expect(urls.slice(1)).toEqual([
		tagMetadata(stableVersion),
		...['manifest.txt', 'manifest.txt.sig', 'release-notes.md', 'release-notes.md.sig'].map(
			(name) => assetDirectory(stableVersion) + name,
		),
	])
})

test('opts into testing explicitly and never falls back to stable', async () => {
	await offer(testVersion, 'testing')
	const update = updater({channel: 'testing'})
	await expect(update.checkUpdate()).resolves.toMatchObject({available: true, version: testVersion})
	expect(requested()[0]).toContain(`${pointers.testing}?`)
	expect(requested()[0]).toContain('channel=testing')
	files.delete(pointers.testing)
	fetchFixture.mockClear()
	await expect(update.checkUpdate()).rejects.toThrow('Failed to check for updates')
	expect(requested()).toHaveLength(1)
	expect(requested()[0]).toContain(pointers.testing)
})

test.each([
	['stable', testVersion, 'stable'],
	['testing', stableVersion, 'testing'],
	['stable', stableVersion, 'testing'],
] as const)(
	'rejects a %s pointer when the signed version %s and channel %s disagree',
	async (channel, version, signedChannel) => {
		await offer(version, channel, {signedChannel})
		await expect(updater({channel}).checkUpdate()).rejects.toThrow('selected channel and layout')
	},
)

test('checks an explicit canonical reference under the selected channel and holds installation', async () => {
	await offer(stableVersion, 'stable')
	const update = updater()
	const releaseUrl = assetDirectory(stableVersion)
	await expect(update.checkUpdate({releaseUrl})).resolves.toMatchObject({available: true})
	expect(requested()[0]).toBe(tagMetadata(stableVersion))
	expect(requested().some((url) => url.startsWith('https://raw.githubusercontent.com/'))).toBe(false)
	fetchFixture.mockClear()
	await expect(update.install({releaseUrl})).resolves.toBe(false)
	expect(update.getStatus().error).toBe('Fork update installation is unavailable')
	expect(fetchFixture).not.toHaveBeenCalled()
	expect(installRelease).not.toHaveBeenCalled()
})

test.each([
	'https://github.com/getumbrel/umbrel/releases/download/2.1.1/',
	'https://github.com/alternate-owner/fixture-os/releases/download/2.1.1/',
	`https://github.com/${repository}/releases/latest/download/`,
	assetDirectory(stableVersion) + '?query=value',
])('does not request metadata outside the exact fork release location', async (releaseUrl) => {
	serve(pointers.stable, JSON.stringify({releaseUrl}))
	await expect(updater().checkUpdate()).rejects.toThrow(/configured (repository|delivery location)/)
	expect(requested()).toHaveLength(1)
})

test('rejects unavailable fork trust, an unqualified pointer, and unsupported platforms before fetch', async () => {
	vi.mocked(readForkTrustSnapshot).mockRejectedValueOnce(new Error('Unavailable policy'))
	await expect(updater().checkUpdate()).rejects.toThrow('Failed to check for updates')
	await expect(updater({pointers: {stable: 'https://example.invalid/stable.json'}}).checkUpdate()).rejects.toThrow(
		'outside the configured delivery location',
	)
	await expect(updater({pointers: {...pointers, testing: pointers.stable}}).checkUpdate()).rejects.toThrow(
		'require separate pointers',
	)
	vi.mocked(getDevice).mockResolvedValueOnce({bootFlow: 'grub', arch: 'arm64'})
	await expect(updater().checkUpdate()).rejects.toThrow('does not support this platform')
	expect(fetchFixture).not.toHaveBeenCalled()
})

test('requires immutable tag metadata before fetching signed assets and refuses unqualified redirects', async () => {
	await offer(stableVersion, 'stable')
	serve(tagMetadata(stableVersion), JSON.stringify({...metadata(stableVersion), immutable: false}))
	await expect(updater().checkUpdate()).rejects.toThrow('immutability could not be established')
	expect(requested()).toHaveLength(2)
	serve(tagMetadata(stableVersion), JSON.stringify(metadata(stableVersion)))
	files.set(
		assetDirectory(stableVersion) + 'manifest.txt',
		() => new Response(null, {status: 302, headers: {Location: 'https://example.invalid/asset'}}),
	)
	await expect(updater().checkUpdate()).rejects.toThrow('delivery location could not be established')
	expect(requested().some((url) => url.startsWith('https://example.invalid/'))).toBe(false)
})

test('requires matching signed name, size and digest for the selected immutable asset', async () => {
	await offer(stableVersion, 'stable')
	const base = metadata(stableVersion)
	for (const change of [
		{size: 13},
		{digest: 'sha256:' + '12'.repeat(32)},
		{browser_download_url: 'https://example.invalid/asset'},
	]) {
		serve(tagMetadata(stableVersion), JSON.stringify({...base, assets: [{...base.assets[0], ...change}]}))
		await expect(updater().checkUpdate()).rejects.toThrow('immutable fork asset does not match')
	}
})

test('requires fork release signatures, exact tag identity and unambiguous signed fields', async () => {
	await offer(stableVersion, 'stable', {signers: []})
	await expect(updater().checkUpdate()).rejects.toThrow("isn't signed")
	await offer(stableVersion, 'stable', {signedVersion: '2.1.2'})
	await expect(updater().checkUpdate()).rejects.toThrow('does not match its tag')
	await offer(stableVersion, 'stable', {extraLine: `Fork-Artifact: ${artifact} 13`})
	await expect(updater().checkUpdate()).rejects.toThrow('invalid update metadata')
	await offer(stableVersion, 'stable', {
		extraLine: `File: alternate.update sha256:${digest} bundle:sha512-256:${digest} boot-flow:grub arch:amd64`,
	})
	await expect(updater().checkUpdate()).rejects.toThrow('invalid update metadata')
})

test('does not offer an equal version or a candidate without the running source version', async () => {
	await offer(stableVersion, 'stable', {source: stableVersion})
	await expect(updater({}, stableVersion).checkUpdate()).resolves.toMatchObject({available: false})
	await expect(updater().checkUpdate()).resolves.toMatchObject({available: false})
})

test.each(['encoded', 'literal'])('preserves signed build identity with the %s tag URL', async (separator) => {
	const version = '2.1.1+Build.007'
	const running = '2.1.0-beta.4+Board.A'
	const name = 'Fixture édition'
	const digest = await offer(version, 'stable', {source: running, name})
	if (separator === 'literal') {
		const releaseUrl = assetDirectory(version).replace('%2B', '+')
		serve(pointers.stable, JSON.stringify({releaseUrl}))
		const original = metadata(version)
		serve(
			tagMetadata(version),
			JSON.stringify({...original, assets: [{...original.assets[0], browser_download_url: releaseUrl + artifact}]}),
		)
	}
	await expect(updater({}, running).checkUpdate()).resolves.toMatchObject({
		available: true,
		version,
		name,
		releaseNotes: 'Signed release notes',
		manifestHash: digest,
	})
	expect(requested()[0]).toContain('version=2.1.0-beta.4%2BBoard.A')
	expect(requested()[1]).toBe(tagMetadata(version))
	expect(requested()).toContain(assetDirectory(version) + 'manifest.txt')
})

test('requires exact source and tag identity even when the builds have equal precedence', async () => {
	const version = '2.1.1+candidate.002'
	await offer(version, 'stable', {source: '2.1.0+source.001'})
	await expect(updater({}, '2.1.0+source.002').checkUpdate()).resolves.toMatchObject({available: false})
	await offer(version, 'stable', {signedVersion: '2.1.1+different.003'})
	await expect(updater().checkUpdate()).rejects.toThrow('does not match its tag')
})

test('does not offer a differently identified build at equal precedence', async () => {
	const running = '2.1.1+installed.001'
	await offer('2.1.1+candidate.002', 'stable', {source: running})
	await expect(updater({}, running).checkUpdate()).resolves.toEqual({
		available: false,
		version: running,
		name: '',
		releaseNotes: '',
	})
})

test('rejects inert malformed UTF-8 before interpreting the manifest', async () => {
	await offer(stableVersion, 'stable')
	files.set(assetDirectory(stableVersion) + 'manifest.txt', () => new Response(Uint8Array.of(0xc3)))
	await expect(updater().checkUpdate()).rejects.toThrow('manifest is not valid UTF-8')
})
