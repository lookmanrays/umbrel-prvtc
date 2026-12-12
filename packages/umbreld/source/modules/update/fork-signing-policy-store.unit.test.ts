import {createHash} from 'node:crypto'
import {chmod, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'

import {
	createManifest,
	createRootKey,
	createSigningKey,
	createSigningKeysList,
	signerSign,
} from '../test-utilities/release-signing.ts'
import {writeFileDurably} from '../utilities/durable-filesystem.ts'
import {ForkSigningPolicyStore} from './fork-signing-policy-store.ts'
import {formatManifestMessage, verifyForkRelease} from './release-signing.ts'

vi.mock('../utilities/durable-filesystem.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../utilities/durable-filesystem.ts')>()
	return {...actual, writeFileDurably: vi.fn(actual.writeFileDurably)}
})

const write = vi.mocked(writeFileDurably)
const realWrite = write.getMockImplementation()!

test('refuses policy discovery or writes in an unsupported namespace', async () => {
	write.mockClear()
	const linux = process.platform === 'linux'
	const policy = new ForkSigningPolicyStore(linux ? '/proc' : '/unused-fork-policy', {
		rootPublicKey: createRootKey().publicKey,
	})
	const resolve = vi.fn(async () => [])
	await expect(policy.refresh(resolve)).rejects.toMatchObject({
		cause: {message: expect.stringContaining(linux ? 'require an ext-family or tmpfs filesystem' : 'require Linux')},
	})
	expect(resolve).not.toHaveBeenCalled()
	expect(write).not.toHaveBeenCalled()
})

describe.skipIf(process.platform !== 'linux')('ForkSigningPolicyStore', () => {
	const rootKey = createRootKey()
	const signer = createSigningKey('fixture-release-signer')
	const forkSigningPolicy = {rootPublicKey: rootKey.publicKey}
	const manifest = createManifest('2.1.0')
	const revokedManifest = createHash('sha256').update(manifest).digest('hex')
	const additionalRevocation = 'ef'.repeat(32)
	const list = (day: number, digests: string[] = [], root = rootKey) =>
		createSigningKeysList({
			date: `2026-10-${String(day).padStart(2, '0')}T00:00:00Z`,
			rootKey: root,
			keys: [{name: signer.name, publicKey: signer.publicKey}],
			revokedReleases: digests.map((manifest) => ({manifest})),
		})
	const initialList = list(2)
	const newerList = list(3, [revokedManifest])
	let directory: string
	let file: string

	const store = () => new ForkSigningPolicyStore(directory, forkSigningPolicy)
	const seed = (signingKeysList = initialList, revokedDigests: string[] = []) =>
		realWrite(
			file,
			`${file}.fixture.tmp`,
			JSON.stringify({version: 1, signingKeysList, revokedDigests, refreshPending: false}),
			0o600,
		)

	beforeEach(async () => {
		write.mockReset().mockImplementation(realWrite)
		directory = await mkdtemp(path.join(os.tmpdir(), 'fork-signing-policy-'))
		file = path.join(directory, 'fork-signing-policy.json')
		await seed()
	})

	afterEach(async () => {
		await rm(directory, {recursive: true, force: true})
	})

	test('persists the hold before discovery and carries observed revocations through later generations', async () => {
		const latestList = list(4, [additionalRevocation])
		await store().refresh(async () => {
			await expect(store().get()).rejects.toThrow('refresh is unresolved')
			return [latestList, newerList]
		})
		const nextList = list(5)
		await store().refresh(async () => [nextList])

		const signingKeys = await store().get()
		expect(signingKeys.text).toBe(nextList)
		expect(signingKeys.revokedReleases).toEqual(
			expect.arrayContaining([{manifest: revokedManifest}, {manifest: additionalRevocation}]),
		)
		await expect(
			verifyForkRelease({
				manifest: Buffer.from(manifest),
				manifestSignatures: {
					signatures: [{name: signer.name, signature: signerSign(formatManifestMessage(manifest), signer)}],
					rootSignatures: [],
				},
				signingKeys,
				forkSigningPolicy,
			}),
		).rejects.toThrow('has been revoked')
	})

	test('can confirm the same signed policy during a complete new refresh', async () => {
		await expect(store().refresh(async () => [initialList])).resolves.toMatchObject({text: initialList})
		await expect(store().get()).resolves.toMatchObject({text: initialList})
	})

	test.each([
		['an older policy', list(1), 'did not resolve the accepted floor'],
		['a conflicting policy at the same date', list(2, [revokedManifest]), 'conflicting lists at the same date'],
	])('persists a hold when a fresh resolution returns %s', async (_label, signingKeysList, message) => {
		await expect(store().refresh(async () => [signingKeysList])).rejects.toThrow(message)
		await expect(store().get()).rejects.toThrow('refresh is unresolved')
	})

	test('does not observe any policy when saving the hold fails', async () => {
		write.mockRejectedValueOnce(new Error('could not save hold'))
		const resolve = vi.fn(async () => [newerList])
		await expect(store().refresh(resolve)).rejects.toThrow('could not save hold')
		expect(resolve).not.toHaveBeenCalled()
		await expect(store().get()).resolves.toMatchObject({text: initialList})
	})

	test('keeps the hold after a newer list is observed and its save fails', async () => {
		write.mockImplementationOnce(realWrite).mockRejectedValueOnce(new Error('could not save policy'))
		await expect(store().refresh(async () => [newerList])).rejects.toThrow('could not save policy')
		expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
			signingKeysList: initialList,
			refreshPending: true,
		})

		const restarted = store()
		await expect(restarted.get()).rejects.toThrow('refresh is unresolved')
		for (const text of [list(1), initialList, newerList]) {
			const resolve = vi.fn(async () => [text])
			await expect(restarted.refresh(resolve)).rejects.toThrow('refresh is unresolved')
			expect(resolve).not.toHaveBeenCalled()
		}
	})

	test('retains the resolved generation and revocations under the hold if clearing it fails', async () => {
		write
			.mockImplementationOnce(realWrite)
			.mockImplementationOnce(realWrite)
			.mockRejectedValueOnce(new Error('could not clear hold'))
		await expect(store().refresh(async () => [newerList])).rejects.toThrow('could not clear hold')
		expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
			signingKeysList: newerList,
			revokedDigests: [revokedManifest],
			refreshPending: true,
		})
		await expect(store().get()).rejects.toThrow('refresh is unresolved')
	})

	test('does not recreate a record that disappears during refresh', async () => {
		await expect(
			store().refresh(async () => {
				await rm(file)
				return [newerList]
			}),
		).rejects.toMatchObject({code: 'ENOENT'})
		await expect(store().get()).rejects.toThrow('unavailable or invalid')
		expect(write).toHaveBeenCalledTimes(1)
	})

	test('rejects missing state and never treats it as first use', async () => {
		await rm(file)
		const resolve = vi.fn(async () => [newerList])
		await expect(store().get()).rejects.toThrow('unavailable or invalid')
		await expect(store().refresh(resolve)).rejects.toThrow('unavailable or invalid')
		expect(resolve).not.toHaveBeenCalled()
		expect(write).not.toHaveBeenCalled()
	})

	test('requires a private namespace before a refresh can read or write policy', async () => {
		const before = await readFile(file)
		await chmod(directory, 0o770)
		const resolve = vi.fn(async () => [newerList])
		await expect(store().refresh(resolve)).rejects.toMatchObject({
			cause: {message: 'The update directory is not protected'},
		})
		expect(resolve).not.toHaveBeenCalled()
		expect(write).not.toHaveBeenCalled()
		expect(await readFile(file)).toEqual(before)
	})

	test('rejects malformed, wrong-root or incomplete persisted policy', async () => {
		await writeFile(file, '{')
		await expect(store().get()).rejects.toThrow('unavailable or invalid')
		await seed(list(2, [], createRootKey()))
		await expect(store().get()).rejects.toThrow('unavailable or invalid')
		await seed(newerList)
		await expect(store().get()).rejects.toThrow('unavailable or invalid')
	})
})
