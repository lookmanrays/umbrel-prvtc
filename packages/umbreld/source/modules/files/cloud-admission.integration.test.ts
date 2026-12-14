import fse from 'fs-extra'
import {afterEach, expect, test, vi} from 'vitest'

import Umbreld from '../../index.ts'
import temporaryDirectory from '../utilities/temporary-directory.ts'
import {CLOUD_ACCOUNT_NOT_FOUND_ERROR, type Account} from './cloud-types.ts'
import routes from './routes.ts'

const temporary = temporaryDirectory()
afterEach(temporary.destroyRoot)

test('requires a current owned account and Files write access before returning a Cloud conflict', async () => {
	const umbreld = new Umbreld({dataDirectory: await temporary.create(), logLevel: 'silent'})
	const {store, auth, files} = umbreld
	const {cloud} = files
	const ownerId = '0'
	const memberId = 'Cedar'
	const ownerAccount: Account = {
		id: '11111111-1111-4111-8111-111111111111',
		userId: ownerId,
		provider: 'webdav',
		identity: 'owner\nhttps://cloud.example/',
		displayName: 'Owner fixture',
		connection: {
			kind: 'webdav',
			flavor: 'webdav',
			url: 'https://cloud.example/',
			username: 'owner',
			tlsMode: 'default',
		},
	}
	const memberAccount: Account = {
		...ownerAccount,
		id: '22222222-2222-4222-8222-222222222222',
		userId: memberId,
	}
	const destination = {path: '/External/Fixture/Downloads', filesystemUuid: 'fixture-filesystem'}
	const request = {remote: {path: ''}, destination, mode: 'auto' as const}
	const member = {id: memberId, name: 'Cedar', hashedPassword: 'fixture', language: 'en'}
	await store.set('user', {name: 'Owner', hashedPassword: 'fixture'})
	await store.set('members', [member])
	await store.set('files.cloud', {accounts: [ownerAccount, memberAccount], syncs: []})
	await store.set('files.memberShares', [{path: '/External', sharedWith: [memberId]}])
	await fse.ensureDir(files.virtualToSystemPathUnsafe(destination.path))
	try {
		await auth.start()
		await cloud.start()
		const callerFor = async (accountId: string) => {
			const {principal} = await auth.createSession({accountId})
			return routes.createCaller({
				umbreld,
				server: umbreld.server,
				user: umbreld.user,
				appStore: umbreld.appStore,
				apps: umbreld.apps,
				logger: umbreld.logger,
				transport: 'ws',
				principal,
				dangerouslyBypassAuthentication: false,
			})
		}
		const owner = await callerFor(ownerId)
		const cedar = await callerFor(memberId)
		const resolve = vi.spyOn(cloud, 'resolveDestination')
		const browse = vi.spyOn(cloud, 'browse')
		// Warm the ordinary Files view, then commit a newer access decision.
		await expect(files.virtualToSystemPath(destination.path, memberId, 'write')).resolves.toBeTruthy()
		await store.set('files.memberShares', [])
		const ownRequest = {...request, accountId: memberAccount.id}
		const otherRequest = {...request, accountId: ownerAccount.id}
		await expect(cedar.cloud.create(ownRequest)).rejects.toThrow('[forbidden]')
		await expect(cedar.cloud.create(otherRequest)).rejects.toThrow(CLOUD_ACCOUNT_NOT_FOUND_ERROR)

		cloud.pendingDestinations.add(destination.path)
		await expect(cedar.cloud.create(ownRequest)).rejects.toThrow('[forbidden]')
		await expect(cedar.cloud.create(otherRequest)).rejects.toThrow(CLOUD_ACCOUNT_NOT_FOUND_ERROR)
		await expect(owner.cloud.create(otherRequest)).rejects.toThrow('[cloud-destination-overlap]')

		await store.set('files.memberShares', [{path: '/External', sharedWith: [memberId]}])
		await expect(cedar.cloud.create(ownRequest)).rejects.toThrow('[cloud-destination-overlap]')

		await store.set('members', [
			{...member, oidcLink: {version: 1, issuer: 'https://issuer.example', subject: 'cedar', status: 'disabled'}},
		])
		await expect(cedar.cloud.create(ownRequest)).rejects.toThrow(CLOUD_ACCOUNT_NOT_FOUND_ERROR)
		expect(resolve).not.toHaveBeenCalled()
		expect(browse).not.toHaveBeenCalled()
		expect(await store.get('files.cloud')).toEqual({accounts: [ownerAccount, memberAccount], syncs: []})
	} finally {
		await cloud.stop()
		await auth.stop()
	}
})
