import {createHash} from 'node:crypto'
import {mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'

import {
	createManifest,
	createRootKey,
	createSigningKey,
	createSigningKeysList,
	signRelease,
	signingKey,
} from '../test-utilities/release-signing.ts'
import {verifyForkUpdateAgainstSnapshot} from './verify-fork-update.ts'

vi.mock('./install-release.ts', () => {
	throw new Error('Verification imported the installer')
})
vi.mock('./rugix.ts', () => {
	throw new Error('Verification imported Rugix')
})
vi.mock('../utilities/durable-filesystem.ts', () => ({
	writeFileDurably: () => {
		throw new Error('Verification tried to write durable state')
	},
}))

const changedIdentity = vi.hoisted(() => ({path: undefined as string | undefined}))
vi.mock('node:fs/promises', async (importOriginal) => {
	const fs = await importOriginal<typeof import('node:fs/promises')>()
	return {
		...fs,
		lstat: async (...args: Parameters<typeof fs.lstat>) => {
			const identity = await fs.lstat(...args)
			if (args[0] === changedIdentity.path && identity && 'mtimeNs' in identity) identity.mtimeNs += 1n
			return identity
		},
	}
})

test('requires a separate enrolled binding before opening candidate inputs', async () => {
	await expect(
		verifyForkUpdateAgainstSnapshot(undefined, {
			manifest: Buffer.alloc(0),
			manifestSignature: '',
			spoolDirectory: '/unused-update-spool',
		}),
	).rejects.toThrow('enrolled fork trust profile is unavailable')
})

describe.skipIf(process.platform !== 'linux')('read-only fork update verification', () => {
	const root = createRootKey()
	const foreign = createRootKey()
	const signer = createSigningKey('fixture-release-signer')
	const policyDate = '2026-10-22T00:00:00Z'
	const list = (rootKey = root) => createSigningKeysList({rootKey, date: policyDate, keys: [signingKey(signer)]})
	const signingKeysList = list()
	const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
	const profile = (rootKey = root) => JSON.stringify({version: 1, rootPublicKey: rootKey.publicKey})
	const payload = Buffer.alloc(192 * 1024, 17)
	const artifact = {
		name: 'synthetic.update',
		sha256: sha256(payload),
		bundleHash: `sha512-256:${'22'.repeat(32)}`,
		bytes: payload.length,
	}
	const release = '2.1.1+fixture'
	const manifestText = (artifactName = artifact.name) =>
		createManifest(release, {
			files: {
				[artifact.name]: {sha256: artifact.sha256, bundle: artifact.bundleHash, bootFlow: 'grub', arch: 'amd64'},
			},
		}) +
		[
			'Fork-Update: 1 stable amd64-uefi-grub-ab full-boot-system',
			`Fork-Build: ${'a'.repeat(40)} fixture-target`,
			`Fork-Artifact: ${artifactName} ${artifact.bytes}`,
			'Fork-Source: stock 2.1.0-beta.4 fixture-source',
			'',
		].join('\n')
	const manifestHash = sha256(manifestText())
	let directory: string
	let profilePath: string
	let policyPath: string
	let spoolDirectory: string
	let bundlePath: string

	const put = (filename: string, data: Uint8Array | string) => writeFile(filename, data, {mode: 0o600})
	const writePolicy = (overrides = {}) =>
		put(
			policyPath,
			JSON.stringify({version: 1, signingKeysList, revokedDigests: [], refreshPending: false, ...overrides}),
		)

	beforeEach(async () => {
		directory = await mkdtemp(path.join(await realpath(os.tmpdir()), 'fork-update-verify-'))
		spoolDirectory = path.join(directory, 'spool')
		const trustDirectory = path.join(directory, 'trust')
		profilePath = path.join(directory, 'profile.json')
		policyPath = path.join(trustDirectory, 'fork-signing-policy.json')
		bundlePath = path.join(spoolDirectory, artifact.name)
		await Promise.all([mkdir(spoolDirectory, {mode: 0o700}), mkdir(trustDirectory, {mode: 0o700})])
		await Promise.all([put(profilePath, profile()), writePolicy(), put(bundlePath, payload)])
	})
	afterEach(async () => {
		changedIdentity.path = undefined
		await rm(directory, {force: true, recursive: true})
	})

	async function verify(text = manifestText()) {
		const {manifestSignature} = await signRelease(text, {signingKeysList, signers: [signer], allowBuildMetadata: true})
		return verifyForkUpdateAgainstSnapshot(
			{directory, profileSha256: sha256(profile())},
			{manifest: Buffer.from(text), manifestSignature, spoolDirectory},
		)
	}

	test('verifies exact bytes and returns a snapshot result without changing any input', async () => {
		const paths = [profilePath, policyPath, bundlePath]
		const original = await Promise.all(paths.map((file) => stat(file)))
		await expect(verify()).resolves.toEqual({
			verification: 'enrolled-snapshot',
			signerListDate: '2026-10-22T00:00:00.000Z',
			release,
			manifestSha256: manifestHash,
			artifact,
			freshness: 'unverified',
			preflight: 'not-run',
			stageAuthorized: false,
		})
		for (const [index, file] of paths.entries()) {
			const {ino, size, mtimeMs, ctimeMs} = original[index]
			expect(await stat(file)).toMatchObject({ino, size, mtimeMs, ctimeMs})
		}
		expect((await readdir(directory)).sort()).toEqual(['profile.json', 'spool', 'trust'])
		expect(await readdir(spoolDirectory)).toEqual([artifact.name])
		expect(await readdir(path.dirname(policyPath))).toEqual(['fork-signing-policy.json'])
	})

	test('holds when the enrolled profile or its policy is missing', async () => {
		await rm(profilePath)
		await expect(verify()).rejects.toMatchObject({code: 'ENOENT'})
		await put(profilePath, profile())
		await rm(policyPath)
		await expect(verify()).rejects.toThrow('policy is unavailable or invalid')
	})

	test('requires the enrolled profile bytes and the policy issued for its root', async () => {
		await put(profilePath, profile(foreign))
		await writePolicy({signingKeysList: list(foreign)})
		await expect(verify()).rejects.toThrow('does not match enrollment')
		await put(profilePath, profile())
		await expect(verify()).rejects.toThrow('policy is unavailable or invalid')
	})

	test('preserves known revocations and an unresolved policy hold', async () => {
		await writePolicy({revokedDigests: [manifestHash]})
		await expect(verify()).rejects.toThrow('has been revoked')
		await writePolicy({refreshPending: true})
		await expect(verify()).rejects.toThrow('refresh is unresolved')
	})

	test('requires the signed fork artifact selection', async () => {
		await expect(verify(manifestText('unlisted.update'))).rejects.toThrow('invalid update metadata')
	})

	test('requires both the exact signed size and digest through the end of the stream', async () => {
		const sameLength = Buffer.from(payload)
		sameLength[sameLength.length - 1] = 18
		await put(bundlePath, sameLength)
		await expect(verify()).rejects.toThrow("bundle doesn't match the signed release")
		await put(bundlePath, payload.subarray(0, -1))
		await expect(verify()).rejects.toThrow("bundle size doesn't match the signed release")
	})

	test('holds if the verified file identity changed', async () => {
		changedIdentity.path = bundlePath
		await expect(verify()).rejects.toThrow('bundle changed during verification')
	})
})
