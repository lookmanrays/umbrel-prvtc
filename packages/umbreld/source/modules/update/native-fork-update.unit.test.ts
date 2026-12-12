import {createHash} from 'node:crypto'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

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
import {getArch} from './install-release.ts'
import {ROOT_PUBLIC_KEY} from './release-signing.ts'
import Update from './update.ts'

const fixture = vi.hoisted(() => ({config: undefined as string | undefined}))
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
}))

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
	name,
}: {
	version?: string
	channel?: string
	signingKeysList?: string
	signers?: (typeof alice)[]
	signedByRoot?: boolean
	name?: string
} = {}) {
	const manifest = createManifest(version, {
		name,
		files: {[namedBundle]: {sha256: 'ef'.repeat(32), bundle: bundleHash, bootFlow: 'grub', arch: getArch()}},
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
	return createHash('sha256').update(manifest).digest('hex')
}

beforeEach(async () => {
	directory = await mkdtemp(path.join(os.tmpdir(), 'native-fork-update-'))
	bundleList = path.join(directory, 'bundled-keys.txt')
	await writeFile(bundleList, approved)
	await writeFile(
		path.join(directory, 'rugix-ctrl'),
		[
			'#!/bin/sh',
			'case "$1" in',
			'  system) printf \'{"boot":{"bootFlow":"grub"}}\\n\' ;;',
			'  update) printf "%s\\n" "$@" >> "$FIXTURE_INSTALL" ;;',
			'  *) exit 1 ;;',
			'esac',
		].join('\n'),
		{mode: 0o700},
	)
	configure()
	responses.clear()
	fetchFixture.mockClear()
	vi.stubEnv('FIXTURE_INSTALL', path.join(directory, 'installed'))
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
	await expect(update.checkUpdate()).resolves.toMatchObject({available: true, manifestHash: expectedHash})
	await expect(update.install({manifestHash: expectedHash})).resolves.toBe(true)
	expect(update.getStatus().progress).toBe(100)
	expect((await readFile(path.join(directory, 'installed'), 'utf8')).trim().split('\n')).toEqual([
		'update',
		'install',
		'--reboot',
		'set',
		'--bundle-hash',
		bundleHash,
		releaseUrl('2.1.0') + namedBundle,
	])
	expect(await readFile(path.join(directory, 'privatica-signing-keys.txt'), 'utf8')).toBe(approved)
	await expect(readFile(path.join(directory, 'umbrelos-signing-keys.txt'))).rejects.toMatchObject({code: 'ENOENT'})
	expect(
		fetchFixture.mock.calls.filter(([url]) => String(url) === cdn).map(([, options]) => options?.redirect),
	).toEqual(['error', 'error'])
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
	await offer({signingKeysList: list(foreignRoot), signers: [alice, outsider]})
	await expect(updater().install()).resolves.toBe(false)
	await offer({signers: [alice]})
	await expect(updater().install()).resolves.toBe(false)
	await offer({signers: [], signedByRoot: true})
	await expect(updater().install()).resolves.toBe(false)
	const hash = await offer()
	serve(keyListUrl, list(root, [hash]))
	const revoked = updater()
	await expect(revoked.install()).resolves.toBe(false)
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
