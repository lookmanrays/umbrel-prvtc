import {once} from 'node:events'
import nodePath from 'node:path'

import AdmZip from 'adm-zip'
import cookieParser from 'cookie-parser'
import express from 'express'
import fse from 'fs-extra'
import {afterAll, beforeAll, expect, test, vi} from 'vitest'

import type Umbreld from '../../index.ts'
import eventRoutes from '../event-bus/routes.ts'
import type {Context} from '../server/trpc/context.ts'
import UploadDiskPreflight from '../server/upload-disk-preflight.ts'
import FileStore from '../utilities/file-store.ts'
import temporaryDirectory from '../utilities/temporary-directory.ts'
import api from './api.ts'
import Files from './files.ts'
import type {SharedPathAccess, SharedPathGrants} from './member-shares.ts'

const temporary = temporaryDirectory()
const member = 'Cedar'
const readRoot = '/Home/Media/Read'
const writeRoot = '/Home/Media/Write'
const file = `${readRoot}/sample.txt`

beforeAll(temporary.createRoot)
afterAll(temporary.destroyRoot)

async function fixture({legacy = false} = {}) {
	const dataDirectory = await temporary.create()
	const logger = {createChildLogger: () => logger, log: vi.fn(), error: vi.fn()}
	const store = new FileStore({filePath: nodePath.join(dataDirectory, 'umbrel.yaml')})
	const umbreld = {
		dataDirectory,
		logger,
		store,
		eventBus: {emit: vi.fn()},
		mcp: {removeFileGrantsWithin: vi.fn()},
		apps: {getDataRootPathRelation: () => undefined, getFolderAccessPathRelation: () => undefined},
		auth: {
			authorizeHttpApiCredentials: async () => ({accountId: member}),
			authenticateDashboardCredentials: async () => ({accountId: member}),
		},
	} as unknown as Umbreld

	// The fixture supplies the decisions normally owned by native identity and grants.
	const grants = new Map<string, SharedPathAccess>([
		[readRoot, 'read'],
		[writeRoot, 'write'],
		[`${writeRoot}/Nested`, 'read'],
		['/Home/Downloads', 'write'],
	])
	const provider: SharedPathGrants = {
		async authorize(userId, path, operation) {
			if (userId !== member) return {access: 'deny'}
			const eligible = [...grants].filter(
				([root, access]) =>
					(path === root || path.startsWith(`${root}/`)) && (operation === 'read' || access === 'write'),
			)
			eligible.sort(([left], [right]) => right.length - left.length)
			const match = eligible[0]
			return match ? {root: match[0], access: match[1]} : {access: 'deny'}
		},
		async listPaths(userId) {
			return userId === member ? [...grants.keys()] : []
		},
	}
	const files = (umbreld.files = new Files(umbreld, legacy ? undefined : provider))
	const physical = (path: string) => files.virtualToSystemPathUnsafe(path)
	await Promise.all(
		[
			[file, 'readable bytes'],
			[`${writeRoot}/Nested/existing.txt`, 'original'],
			['/Home/Media/Private/owner.txt', 'private'],
			['/Home/Downloads/keep.txt', 'protected parent'],
			['/Users/Cedar/Personal/own.txt', 'own file'],
			['/Users/Maple/Personal/peer.txt', 'other member'],
			['/Apps/app/config.txt', 'app configuration'],
		].map(([path, body]) => fse.outputFile(physical(path), body)),
	)
	await fse.ensureDir(physical('/Users/Cedar/Trash'))
	await umbreld.store.set('files.memberShares', [
		{path: readRoot, sharedWith: [member]},
		{path: writeRoot, sharedWith: 'all'},
	])
	return {umbreld, files, grants, physical}
}

test('retains filtered discovery, owner and member ownership, and index result revalidation', async () => {
	const {files, physical} = await fixture()
	expect((await files.list('/Home/Media', member)).files.map(({name}) => name).toSorted()).toEqual(['Read', 'Write'])
	expect(await files.memberShares.sharedPathsFor(member)).toContain(readRoot)
	await expect(files.statusOf(file, member)).resolves.toMatchObject({operations: ['copy']})
	await expect(files.statusOf('/Home/Media/Private/owner.txt', member)).rejects.toThrow('[forbidden]')
	await expect(files.statusOf('/Users/Maple/Personal/peer.txt', member)).rejects.toThrow('[forbidden]')
	await expect(files.statusOf('/Apps/app/config.txt', member)).rejects.toThrow('[forbidden]')
	await expect(files.statusOf('/Home/Media/Private/owner.txt', '0')).resolves.toMatchObject({name: 'owner.txt'})
	await expect(files.statusOf('/Users/Cedar/Personal/own.txt', member)).resolves.toMatchObject({name: 'own.txt'})
	await fse.symlink(physical('/Home/Media/Private'), physical(`${readRoot}/linked-folder`))
	await expect(
		files.openFileForRead(`${readRoot}/linked-folder/owner.txt`, member, {followLinks: true}),
	).rejects.toThrow()

	const candidates = vi.fn(async () => [
		{id: 1, name: 'own.txt', virtualPath: '/Users/Cedar/Personal/own.txt'},
		{id: 2, name: 'peer.txt', virtualPath: '/Users/Maple/Personal/peer.txt'},
	])
	// Supply index candidates directly so the test exercises the real result revalidation.
	Object.defineProperty(files.fileIndex, 'available', {value: true})
	vi.spyOn(files.fileIndex, 'searchCandidates').mockImplementation(candidates)
	await expect(files.search.search('own', 20, member)).resolves.toMatchObject([{name: 'own.txt'}])
	expect(candidates).toHaveBeenCalledWith('/Users/Cedar', 'own', 20)
})

test('applies write grants to both sides of edits and preserves private trash and protected paths', async () => {
	const {files, physical} = await fixture()
	await expect(files.copy(file, readRoot, {userId: member})).rejects.toThrow()
	await expect(files.move(file, writeRoot, {userId: member})).rejects.toThrow()
	await expect(files.move(`${writeRoot}/Nested/existing.txt`, readRoot, {userId: member})).rejects.toThrow()
	await expect(files.rename(file, 'changed.txt', member)).rejects.toThrow()
	await expect(files.createDirectory(`${readRoot}/folder`, member)).rejects.toThrow()
	await expect(files.deleteMany([`${writeRoot}/Nested/existing.txt`, file], member)).rejects.toThrow()
	await expect(files.trash(file, member)).rejects.toThrow()
	await expect(files.archive.archive([file], member)).rejects.toThrow()
	await expect(files.rename('/Home/Downloads', 'Moved', member)).rejects.toThrow('[operation-not-allowed]')
	await expect(fse.readFile(physical(file), 'utf8')).resolves.toBe('readable bytes')
	await expect(fse.readFile(physical(`${writeRoot}/Nested/existing.txt`), 'utf8')).resolves.toBe('original')

	const created = `${writeRoot}/Nested/new-folder`
	await expect(files.createDirectory(created, member)).resolves.toMatchObject({created: true})
	const moved = `${writeRoot}/new-folder`
	await expect(files.move(created, writeRoot, {userId: member})).resolves.toBe(moved)
	await expect(fse.pathExists(physical(created))).resolves.toBe(false)
	await expect(files.delete(moved, member)).resolves.toBe(true)
	await expect(fse.pathExists(physical(moved))).resolves.toBe(false)
	await expect(files.trash(`${writeRoot}/Nested/existing.txt`, member)).rejects.toThrow('[operation-not-allowed]')

	const own = '/Users/Cedar/Personal/own.txt'
	await files.trash(own, member)
	await expect(files.restore('/Users/Cedar/Trash/own.txt', {userId: member})).resolves.toBe(own)
	await expect(fse.readFile(physical(own), 'utf8')).resolves.toBe('own file')
})

test('refuses extraction without write access or a supported archive type', async () => {
	const {files, physical} = await fixture()
	const zip = new AdmZip()
	zip.addFile('inside.txt', Buffer.from('archive content'))
	const readOnlyArchive = `${readRoot}/sample.zip`
	const bytes = zip.toBuffer()
	await fse.writeFile(physical(readOnlyArchive), bytes)

	await expect(files.archive.unarchive(readOnlyArchive, member)).rejects.toThrow('[forbidden]')
	await expect(files.archive.unarchive(`${writeRoot}/Nested/existing.txt`, member)).rejects.toThrow(
		'[operation-not-allowed]',
	)
	await expect(fse.readFile(physical(readOnlyArchive))).resolves.toEqual(bytes)
	await expect(fse.pathExists(physical(`${readRoot}/sample`))).resolves.toBe(false)
})

test('serves read-only downloads and enforces current write access on HTTP upload', async () => {
	const {umbreld, grants, physical} = await fixture()
	const app = express()
	app.use(cookieParser())
	app.use(api(umbreld, new UploadDiskPreflight({getAvailableBytes: async () => 1_000_000, reserveBytes: 0})))
	const server = app.listen(0, '127.0.0.1')
	try {
		await once(server, 'listening')
		const address = server.address()
		if (!address || typeof address === 'string') throw new Error('Expected HTTP test address')
		const base = `http://127.0.0.1:${address.port}`
		const download = (path: string) =>
			fetch(`${base}/download?${new URLSearchParams({path, token: 'fixture-url-token'})}`, {
				headers: {Cookie: 'UMBREL_BROWSER_SESSION=fixture-cookie'},
			})
		const upload = (path: string) =>
			fetch(`${base}/upload?${new URLSearchParams({path, collision: 'replace'})}`, {
				method: 'POST',
				headers: {Authorization: 'Bearer fixture-dashboard-token'},
				body: 'uploaded bytes',
			})

		const response = await download(file)
		expect(response.status).toBe(200)
		await expect(response.text()).resolves.toBe('readable bytes')
		expect((await upload(file)).status).toBe(400)
		await expect(fse.readFile(physical(file), 'utf8')).resolves.toBe('readable bytes')
		const destination = `${writeRoot}/Nested/existing.txt`
		expect((await upload(destination)).status).toBe(200)
		await expect(fse.readFile(physical(destination), 'utf8')).resolves.toBe('uploaded bytes')
		const archive = await umbreld.files.archive.archive([destination], member)
		await expect(fse.stat(physical(archive))).resolves.toMatchObject({size: expect.any(Number)})
		grants.set(writeRoot, 'read')
		expect((await upload(destination)).status).toBe(400)
		grants.delete(readRoot)
		const denied = await download(file)
		expect(denied.status).toBe(404)
		await expect(denied.json()).resolves.toEqual({error: 'not found'})
	} finally {
		await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
	}
})

test('watcher events follow current read access on an existing subscription', async () => {
	const {umbreld, grants, physical} = await fixture()
	const ownFile = '/Users/Cedar/Personal/own.txt'
	Object.assign(umbreld.auth, {validatePrincipal: vi.fn(async () => {})})
	Object.assign(umbreld.eventBus, {
		async *stream() {
			yield {type: 'add', path: physical(file)}
			yield {type: 'modify', path: physical(file)}
			yield {type: 'add', path: physical(ownFile)}
		},
	})
	const context = {
		umbreld,
		transport: 'ws',
		principal: {sessionId: 'member-session', accountId: member, actor: 'account'},
		logger: {verbose: vi.fn(), error: vi.fn()},
		dangerouslyBypassAuthentication: false,
	} as unknown as Context
	const subscription = await eventRoutes.createCaller(context).listen({event: 'files:watcher:change'})
	const iterator = subscription[Symbol.asyncIterator]()
	try {
		await expect(iterator.next()).resolves.toMatchObject({done: false, value: {path: file}})
		grants.delete(readRoot)
		await expect(iterator.next()).resolves.toMatchObject({done: false, value: {path: ownFile}})
	} finally {
		await iterator.return?.()
	}
})

test('keeps existing named and dynamic legacy grants writable', async () => {
	const {files} = await fixture({legacy: true})
	await expect(files.createDirectory(`${readRoot}/named`, member)).resolves.toMatchObject({created: true})
	await expect(files.createDirectory(`${readRoot}/denied`, 'Maple')).rejects.toThrow('[forbidden]')
	await expect(files.createDirectory(`${writeRoot}/future-member`, 'Willow')).resolves.toMatchObject({created: true})
})
