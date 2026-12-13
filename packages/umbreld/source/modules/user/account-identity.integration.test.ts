import {readFile, writeFile} from 'node:fs/promises'
import path from 'node:path'

import {afterEach, beforeEach, expect, test, vi} from 'vitest'

import type Umbreld from '../../index.ts'
import FileStore from '../utilities/file-store.ts'
import temporaryDirectory from '../utilities/temporary-directory.ts'
import AccountIdentity, {type AccountLink, type OidcSubject} from './account-identity.ts'
import User, {type MemberRecord} from './user.ts'

const directory = temporaryDirectory()
const credentialMarker = 'synthetic-password-marker'
const subject: OidcSubject = {issuer: 'https://identity.example.test/auth/v1/', subject: 'Cedar-Subject'}
const otherSubject = {...subject, subject: 'Maple-Subject'}
const activeLink: AccountLink = {...subject, version: 1, status: 'active'}
const members: MemberRecord[] = [
	{id: 'Cedar', name: 'Cedar Renamed', hashedPassword: credentialMarker, language: 'en'},
	{id: 'Maple', name: 'Maple', hashedPassword: credentialMarker, language: 'en'},
	{id: 'Birch', deleted: true},
]

let store: Umbreld['store']
let identity: AccountIdentity
let failBeforeWrite: boolean

beforeEach(async () => {
	await directory.createRoot()
	failBeforeWrite = false
	store = new FileStore({
		filePath: path.join(await directory.create(), 'umbrel.yaml'),
		onBeforeWrite: async () => {
			if (failBeforeWrite) throw new Error('Synthetic interrupted write')
		},
	})
	await store.set('user', {name: 'Owner', hashedPassword: credentialMarker})
	await store.set('members', members)
	identity = new AccountIdentity(store)
})

afterEach(directory.destroyRoot)

test('reads legacy accounts without creating a link or changing their state', async () => {
	expect(await identity.getAccountAccess('0')).toEqual({accountId: '0', role: 'owner', status: 'active'})
	expect(await identity.getAccountAccess('Cedar')).toEqual({accountId: 'Cedar', role: 'member', status: 'active'})
	expect(await identity.getAccountAccess('Birch')).toEqual({accountId: 'Birch', role: 'member', status: 'deleted'})
	expect(await identity.getAccountAccess('cedar')).toBeUndefined()
	expect(await identity.resolveOidcSubject(subject)).toBeUndefined()
	expect(await store.get('members')).toEqual(members)
	await expect(identity.bindVerifiedSubject('Birch', subject)).rejects.toThrow('Account is unavailable')
	await expect(identity.bindVerifiedSubject('Unknown', subject)).rejects.toThrow('Account is unavailable')
})

test('preserves the case, digits and suffix of a valid legacy member ID', async () => {
	const id = 'cEDar2-07'
	await store.set('members', [{...members[0]!, id}, ...members.slice(1)])
	await identity.bindVerifiedSubject(id, subject)
	expect(await identity.resolveOidcSubject(subject)).toMatchObject({accountId: id, role: 'member'})
	expect(await identity.getAccountAccess(id.toLowerCase())).toBeUndefined()
})

test('persists exact issuer and subject, with owner capability derived only from the native owner ID', async () => {
	await identity.bindVerifiedSubject('Cedar', subject)
	await identity.bindVerifiedSubject('0', otherSubject)
	const reloaded = new AccountIdentity(new FileStore({filePath: store.filePath}))
	expect(await reloaded.resolveOidcSubject(subject)).toEqual({
		accountId: 'Cedar',
		role: 'member',
		status: 'active',
		oidcSubject: subject,
	})
	expect(await reloaded.resolveOidcSubject(otherSubject)).toEqual({
		accountId: '0',
		role: 'owner',
		status: 'active',
		oidcSubject: otherSubject,
	})
	expect(await reloaded.resolveOidcSubject({...subject, issuer: subject.issuer.slice(0, -1)})).toBeUndefined()
	expect(await reloaded.resolveOidcSubject({...subject, subject: subject.subject.toLowerCase()})).toBeUndefined()
	expect(await reloaded.resolveOidcSubject({...subject, issuer: 'invalid'})).toBeUndefined()
	await expect(reloaded.bindVerifiedSubject('Maple', {...subject, issuer: 'invalid'})).rejects.toThrow(
		'Invalid OIDC identity',
	)
	expect(await store.get('members')).toEqual([{...members[0], oidcLink: activeLink}, ...members.slice(1)])
	const differentIssuer = {...subject, issuer: 'https://other.example.test/auth/v1/'}
	await reloaded.bindVerifiedSubject('Maple', differentIssuer)
	expect(await reloaded.resolveOidcSubject(differentIssuer)).toMatchObject({accountId: 'Maple'})
})

test.each([
	{account: 'Maple', competing: subject},
	{account: 'Cedar', competing: otherSubject},
])('serializes competing writes for $account and makes an exact retry a no-op', async ({account, competing}) => {
	const [first, second, duplicate] = await Promise.allSettled([
		identity.bindVerifiedSubject('Cedar', subject),
		identity.bindVerifiedSubject(account, competing),
		identity.bindVerifiedSubject('Cedar', subject),
	])
	expect(first.status).toBe('fulfilled')
	expect(second).toMatchObject({
		status: 'rejected',
		reason: new Error('Account identity link conflicts with an existing link'),
	})
	expect(duplicate.status).toBe('fulfilled')
	failBeforeWrite = true
	await identity.bindVerifiedSubject('Cedar', subject)
	expect(await identity.resolveOidcSubject(subject)).toMatchObject({accountId: 'Cedar'})
})

test('can retry after a write is interrupted before durable storage', async () => {
	failBeforeWrite = true
	await expect(identity.bindVerifiedSubject('Cedar', subject)).rejects.toThrow('Synthetic interrupted write')
	expect(await identity.resolveOidcSubject(subject)).toBeUndefined()
	failBeforeWrite = false
	await identity.bindVerifiedSubject('Cedar', subject)
	expect(await identity.resolveOidcSubject(subject)).toMatchObject({accountId: 'Cedar'})
})

test.each(['pending', 'disabled'] as const)('does not resolve or activate a %s link on replay', async (status) => {
	await store.set('members', [{...members[0]!, oidcLink: {...activeLink, status}}, ...members.slice(1)])
	expect(await identity.getAccountAccess('Cedar')).toMatchObject({status})
	expect(await identity.resolveOidcSubject(subject)).toBeUndefined()
	await expect(identity.bindVerifiedSubject('Cedar', subject)).rejects.toThrow('Account is unavailable')
	await expect(identity.bindVerifiedSubject('Maple', subject)).rejects.toThrow('conflicts')
})

test('rejects duplicate identities and unsupported versions without overwriting stored state', async () => {
	const duplicateSubjects = members.map((member) => ({...member, oidcLink: activeLink}))
	await store.set('members', duplicateSubjects)
	expect(await identity.resolveOidcSubject(subject)).toBeUndefined()
	await expect(identity.bindVerifiedSubject('0', otherSubject)).rejects.toThrow('Invalid account identity state')
	expect(await store.get('members')).toEqual(duplicateSubjects)

	await store.set('members', [members[0]!, members[0]!])
	expect(await identity.getAccountAccess('Cedar')).toBeUndefined()
	await expect(identity.bindVerifiedSubject('Cedar', subject)).rejects.toThrow('Invalid account identity state')

	await store.set('members', [{...members[0]!, oidcLink: {...activeLink, version: 2} as unknown as AccountLink}])
	expect(await identity.getAccountAccess('Cedar')).toBeUndefined()
	await expect(identity.bindVerifiedSubject('Cedar', subject)).rejects.toThrow('Invalid account identity state')
})

const malformedId = 'Cedar_2'
test.each([
	{kind: 'active member', record: {...members[0]!, id: malformedId}},
	{kind: 'tombstone', record: {id: malformedId, deleted: true as const, cleanupComplete: true as const}},
])('fails closed without changing YAML for a malformed $kind ID', async ({record}) => {
	await store.set('members', [record, ...members.slice(1)])
	const unlinkedYaml = await readFile(store.filePath, 'utf8')
	expect(await identity.getAccountAccess(malformedId)).toBeUndefined()
	await expect(identity.bindVerifiedSubject(malformedId, subject)).rejects.toThrow('Invalid account identity state')
	expect(await readFile(store.filePath, 'utf8')).toBe(unlinkedYaml)

	await store.set('members', [{...record, oidcLink: activeLink}, ...members.slice(1)])
	const linkedYaml = await readFile(store.filePath, 'utf8')
	expect(await identity.resolveOidcSubject(subject)).toBeUndefined()
	expect(await identity.getAccountAccess('Maple')).toBeUndefined()
	await expect(identity.bindVerifiedSubject('Maple', otherSubject)).rejects.toThrow('Invalid account identity state')
	expect(await readFile(store.filePath, 'utf8')).toBe(linkedYaml)
})

test('does not resolve a link when the owner record is missing or the store cannot be parsed', async () => {
	await identity.bindVerifiedSubject('Cedar', subject)
	await store.delete('user')
	expect(await identity.resolveOidcSubject(subject)).toBeUndefined()
	await expect(identity.bindVerifiedSubject('Maple', otherSubject)).rejects.toThrow('Invalid account identity state')

	await writeFile(store.filePath, 'user: [', 'utf8')
	await expect(identity.resolveOidcSubject(subject)).rejects.toThrow()
})

test('native deletion keeps a subject reserved even after cleanup and reload', async () => {
	const user = new User({
		store,
		dataDirectory: path.dirname(store.filePath),
		logger: {createChildLogger: () => ({log: vi.fn()})},
		auth: {revokeAllForAccount: vi.fn()},
		files: {
			cloud: {removeUser: vi.fn()},
			samba: {removeUser: vi.fn()},
			deleteMemberDirectories: vi.fn(),
			memberShares: {removeUserFromShares: vi.fn()},
		},
		photos: {deleteAccount: vi.fn()},
		apps: {removeUserFromMemberShares: vi.fn()},
	} as unknown as Umbreld)
	await user.identity.bindVerifiedSubject('Cedar', subject)
	await user.deleteUser('Cedar')
	const reloaded = new AccountIdentity(new FileStore({filePath: store.filePath}))
	expect(await reloaded.getAccountAccess('Cedar')).toEqual({accountId: 'Cedar', role: 'member', status: 'deleted'})
	expect(await reloaded.resolveOidcSubject(subject)).toBeUndefined()
	expect((await store.get('members'))?.[0]).toEqual({
		id: 'Cedar',
		deleted: true,
		cleanupComplete: true,
		oidcLink: activeLink,
	})
	await expect(reloaded.bindVerifiedSubject('Maple', subject)).rejects.toThrow('conflicts')
})
