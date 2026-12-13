import {createHash} from 'node:crypto'
import {mkdir, mkdtemp, readFile, rename, rm, stat, statfs, symlink, utimes, writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import yaml from 'js-yaml'
import {afterEach, beforeEach, describe, expect, test} from 'vitest'

import {BACKUP_RESTORE_FIRST_START_FLAG} from '../../constants.ts'
import Umbreld from '../../index.ts'
import {planIamMigration, type IamPreflightEvidence} from './iam-preflight.ts'

const rawFixture = {
	version: '2.1.0-privatica.2',
	user: {name: 'Fixture Owner', hashedPassword: 'fake-hash-only'},
	members: [
		{id: 'Cedar', name: 'Cedar Renamed', hashedPassword: 'fake-hash-only', sambaPassword: 'private-test-secret'},
		{id: 'Maple', name: 'Maple', hashedPassword: 'fake-hash-only'},
		{id: 'Rowan', deleted: true},
		{id: 'Birch', deleted: true, cleanupComplete: true},
	],
	apps: ['fixture-app'],
	appMemberShares: [{appId: 'fixture-app', sharedWith: ['Cedar', 'Rowan']}],
	files: {
		memberShares: [
			{path: '/Home/Shared', sharedWith: 'all'},
			{path: '/External', sharedWith: ['Cedar']},
		],
		shares: [{path: '/Home/Shared', name: 'Legacy owner'}],
	},
}

const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
const r1 = {commit: '1'.repeat(40), version: '2.1.0-privatica.2', manifestSha256: '1'.repeat(64)}
const r2 = {commit: '2'.repeat(40), version: '2.2.0-privatica.1', manifestSha256: '2'.repeat(64)}
const seal = 'a'.repeat(64)

async function fixtureEvidence(directory: string, checkpoint = seal): Promise<IamPreflightEvidence> {
	const store = await readFile(path.join(directory, 'umbrel.yaml'))
	const {dev, ino} = await stat(directory, {bigint: true})
	const {type} = await statfs(directory, {bigint: true})
	const mounted = {
		identitySha256: '5'.repeat(64),
		filesystem: type === 0xef53n ? ('ext4' as const) : ('zfs' as const),
		dev: dev.toString(),
		ino: ino.toString(),
		writable: true as const,
	}
	return {
		source: r1,
		target: r2,
		checkpoint: {manifestSha256: checkpoint, storeSha256: sha256(store), inventorySha256: '6'.repeat(64)},
		boot: {
			id: '4f65f197-444a-4a60-9543-ba6ae2089770',
			flow: 'grub',
			active: 'a',
			default: 'a',
			inactive: 'b',
			armed: false,
			groups: {
				a: {boot: '4f65f197-444a-4a60-9543-ba6ae2089771', system: '4f65f197-444a-4a60-9543-ba6ae2089772'},
				b: {boot: '4f65f197-444a-4a60-9543-ba6ae2089773', system: '4f65f197-444a-4a60-9543-ba6ae2089774'},
			},
		},
		mounts: [
			{...mounted, role: 'docker'},
			{...mounted, role: 'daemon'},
			{...mounted, role: 'data'},
		],
		storage: 'persistent',
		writersHeld: true,
		nativeOperationsIdle: true,
	}
}

const linuxRoot = process.platform === 'linux' && process.getuid?.() === 0
const scratchType = linuxRoot ? (await statfs(os.tmpdir(), {bigint: true})).type : 0n
const supportedScratch = linuxRoot && (scratchType === 0xef53n || scratchType === 0x2fc12fc1n)
describe.runIf(supportedScratch)('native IAM migration preflight', () => {
	let directory: string
	let store: string
	let umbreld: Umbreld

	beforeEach(async () => {
		directory = await mkdtemp(path.join(os.tmpdir(), 'iam-preflight-'))
		umbreld = new Umbreld({dataDirectory: directory, logLevel: 'silent'})
		await mkdir(umbreld.files.virtualToSystemPathUnsafe('/Home/Shared'), {recursive: true})
		store = path.join(directory, 'umbrel.yaml')
		await writeFile(store, yaml.dump(rawFixture), {mode: 0o600})
	})
	afterEach(async () => {
		await rm(directory, {recursive: true, force: true})
	})

	async function plan() {
		const expected = await fixtureEvidence(directory)
		return planIamMigration({umbreld, expected, observe: async () => expected})
	}

	test('returns a deterministic dry run and keeps tombstones denied without changing the state', async () => {
		const expected = await fixtureEvidence(directory)
		await utimes(store, new Date(0), new Date(0))
		const original = await stat(store, {bigint: true})
		const first = await planIamMigration({umbreld, expected, observe: async () => expected})
		const second = await planIamMigration({
			umbreld,
			expected,
			observe: async () => ({...expected, mounts: [...expected.mounts].reverse()}),
		})
		expect(second).toEqual(first)
		expect(first).toMatchObject({
			status: 'planned',
			inventory: {
				memberIds: ['Cedar', 'Maple'],
				tombstones: [
					{id: 'Birch', cleanupComplete: true},
					{id: 'Rowan', cleanupComplete: false},
				],
				smbEnabledMemberIds: ['Cedar'],
				smbExports: [{path: '/Home/Shared', userId: '0', legacyOwner: true, denied: false}],
			},
			diff: {
				enroll: ['0', 'Cedar', 'Maple'],
				appGrants: [{appId: 'fixture-app', sharedWith: ['Cedar'], access: 'launch'}],
				staleReferences: [{kind: 'app', resource: 'fixture-app', accountId: 'Rowan'}],
			},
		})
		expect(JSON.stringify(first)).not.toMatch(/Fixture Owner|Cedar Renamed|fake-hash-only|private-test-secret/)
		expect(await stat(store, {bigint: true})).toEqual(original)
		const replacementCheckpoint = await fixtureEvidence(directory, 'b'.repeat(64))
		const rebound = await planIamMigration({
			umbreld,
			expected: replacementCheckpoint,
			observe: async () => replacementCheckpoint,
		})
		expect(rebound.status).toBe('planned')
		expect(rebound).not.toEqual(first)
		const replacement = path.join(directory, 'replacement.yaml')
		await writeFile(replacement, await readFile(store), {mode: 0o600})
		await rename(replacement, store)
		const rewritten = await planIamMigration({umbreld, expected, observe: async () => expected})
		expect(rewritten.status).toBe('planned')
		expect(rewritten).not.toEqual(first)
	})

	test('holds for missing, stale or incompatible evidence and guarded state changes', async () => {
		const expected = await fixtureEvidence(directory)
		const run = (observe: () => Promise<unknown>) => planIamMigration({umbreld, expected, observe})
		expect(await run(async () => undefined)).toMatchObject({status: 'hold', conflicts: [{code: 'invalid-evidence'}]})
		expect(await run(async () => ({...expected, writersHeld: false}))).toMatchObject({
			status: 'hold',
			conflicts: [{code: 'invalid-evidence'}],
		})
		expect(await run(async () => ({...expected, source: {...expected.source, commit: '3'.repeat(40)}}))).toMatchObject({
			status: 'hold',
			conflicts: [{code: 'unexpected-evidence'}],
		})
		expect(await run(async () => ({...expected, boot: {...expected.boot, default: 'b'}}))).toMatchObject({
			status: 'hold',
			conflicts: [{code: 'incompatible-boot'}],
		})
		let observed = false
		expect(
			await run(async () => {
				if (observed) await writeFile(store, yaml.dump({...rawFixture, apps: ['other-app']}))
				observed = true
				return expected
			}),
		).toMatchObject({status: 'hold', conflicts: [{code: 'store-changed'}]})
		expect(await run(async () => expected)).toMatchObject({status: 'hold', conflicts: [{code: 'stale-store'}]})
		await mkdir(path.join(directory, 'import'))
		expect(await run(async () => expected)).toMatchObject({status: 'hold', conflicts: [{code: 'restore-pending'}]})
	})

	test('rejects unknown principals, conflicting legacy file grants and partial identity migration', async () => {
		await writeFile(
			store,
			yaml.dump({
				...rawFixture,
				files: {...rawFixture.files, memberShares: [{path: '/Network/device', sharedWith: ['Unknown']}]},
			}),
		)
		expect(await plan()).toEqual({
			status: 'hold',
			conflicts: [
				{code: 'invalid-file-grant', resource: '/Network/device'},
				{code: 'unknown-account', resource: '/Network/device'},
			],
		})
		await writeFile(
			store,
			yaml.dump({
				...rawFixture,
				files: {...rawFixture.files, memberShares: [{path: '/Home/Shared', sharedWith: ['Cedar'], access: 'read'}]},
			}),
		)
		expect(await plan()).toEqual({status: 'hold', conflicts: [{code: 'invalid-store'}]})
		await writeFile(
			store,
			yaml.dump({
				...rawFixture,
				user: {
					...rawFixture.user,
					oidcLink: {
						version: 1,
						status: 'pending',
						issuer: 'https://issuer.fixture.invalid/',
						subject: 'synthetic-only',
					},
				},
			}),
		)
		expect(await plan()).toEqual({status: 'hold', conflicts: [{code: 'existing-oidc-link'}]})
	})

	test('applies native Samba path rules and keeps known tombstone exports denied', async () => {
		const {files, apps} = umbreld
		const memberHome = '/Users/Cedar/Documents'
		const memberTrash = '/Users/Cedar/Trash/Archive'
		const appData = '/External/Drive/AppData'
		const privateFile = '/Home/note.txt'
		for (const resource of [memberHome, memberTrash, '/Trash', '/Apps', appData, '/Users/Maple/Documents']) {
			await mkdir(files.virtualToSystemPathUnsafe(resource), {recursive: true})
		}
		await writeFile(files.virtualToSystemPathUnsafe(privateFile), 'fixture file')
		apps.setDataRootLocation('fixture-app', {path: appData, filesystemUuid: 'fixture-disk'})
		const valid = [
			...rawFixture.files.shares,
			{name: 'Cedar Documents', path: memberHome, userId: 'Cedar'},
			{name: 'Rowan Documents', path: '/Users/Rowan/Documents', userId: 'Rowan'},
		]

		await writeFile(
			store,
			yaml.dump({
				...rawFixture,
				migration: {menderToRugixAttempt: 1},
				files: {
					...rawFixture.files,
					preferences: {view: 'icons', sortBy: 'name', sortOrder: 'ascending'},
					shares: valid,
				},
			}),
		)
		expect(await plan()).toMatchObject({
			status: 'planned',
			inventory: {
				smbExports: [
					{path: '/Home/Shared', userId: '0', legacyOwner: true, denied: false},
					{path: memberHome, userId: 'Cedar', legacyOwner: false, denied: false},
					{path: '/Users/Rowan/Documents', userId: 'Rowan', legacyOwner: false, denied: true},
				],
			},
		})

		const invalid = [
			{path: memberTrash, userId: 'Cedar'},
			{path: '/Users/Maple/Documents', userId: 'Cedar'},
			{path: '/Trash'},
			{path: '/Apps'},
			{path: appData},
			{path: privateFile},
			{path: '/Home/Missing'},
		].sort((a, b) => (a.path < b.path ? -1 : 1))
		await writeFile(
			store,
			yaml.dump({
				...rawFixture,
				files: {
					...rawFixture.files,
					shares: [...valid, ...invalid.map((exported, index) => ({...exported, name: `Export ${index}`}))],
				},
			}),
		)
		expect(await plan()).toEqual({
			status: 'hold',
			conflicts: invalid.map(({path}) => ({code: 'invalid-smb-export', resource: path})),
		})
	})

	test.each([
		{
			version: 1,
			groups: [],
			grants: [
				{
					kind: 'shared-path',
					path: '/Home/Shared',
					target: {kind: 'account', accountId: 'Cedar'},
					access: 'read',
					grantedBy: '0',
				},
			],
		},
		{version: 1, groups: [], grants: []},
		null,
	])('holds for the R2 grant boundary without any linked identities (%#)', async (accountGrants) => {
		await writeFile(store, yaml.dump({...rawFixture, accountGrants}))
		expect(await plan()).toEqual({status: 'hold', conflicts: [{code: 'existing-account-grants'}]})
	})

	test('refuses symlink state and the native first-restore marker', async () => {
		const expected = await fixtureEvidence(directory)
		const run = () => planIamMigration({umbreld, expected, observe: async () => expected})
		const marker = path.join(directory, BACKUP_RESTORE_FIRST_START_FLAG)
		await writeFile(marker, '')
		expect(await run()).toEqual({status: 'hold', conflicts: [{code: 'restore-pending'}]})
		await rm(marker)
		await mkdir(`${directory}-import-temp`)
		try {
			expect(await run()).toEqual({status: 'hold', conflicts: [{code: 'restore-pending'}]})
		} finally {
			await rm(`${directory}-import-temp`, {recursive: true})
		}
		const payload = path.join(directory, 'source.yaml')
		await writeFile(payload, await readFile(store))
		await rm(store)
		await symlink(payload, store)
		expect(await run()).toEqual({status: 'hold', conflicts: [{code: 'store-unavailable'}]})
	})
})

test.runIf(supportedScratch && Boolean(process.env.R2_IAM_R1_FIXTURE))(
	'plans a writable copy of the sealed R1 fixture without changing it',
	async () => {
		const directory = process.env.R2_IAM_R1_FIXTURE!
		const umbreld = new Umbreld({dataDirectory: directory, logLevel: 'silent'})
		const expected = await fixtureEvidence(directory)
		const filename = path.join(directory, 'umbrel.yaml')
		const original = await stat(filename, {bigint: true})
		const result = await planIamMigration({umbreld, expected, observe: async () => expected})
		expect(result).toMatchObject({
			status: 'planned',
			inventory: {
				ownerId: '0',
				memberIds: ['Cedar', 'Maple'],
				tombstones: [
					{id: 'Birch', cleanupComplete: true},
					{id: 'Rowan', cleanupComplete: false},
				],
				appIds: ['sparkles-hello-world'],
				cloudAccounts: expect.arrayContaining([
					expect.objectContaining({userId: 'Cedar'}),
					expect.objectContaining({userId: 'Maple'}),
				]),
				cloudSyncs: expect.arrayContaining([
					expect.objectContaining({pauseReasons: {user: true}}),
					expect.objectContaining({pauseReasons: {restore: true}}),
				]),
			},
			diff: {enroll: ['0', 'Cedar', 'Maple']},
		})
		expect(await stat(filename, {bigint: true})).toEqual(original)
	},
)
