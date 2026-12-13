import {createHash} from 'node:crypto'
import {constants} from 'node:fs'
import {lstat, open, stat, statfs} from 'node:fs/promises'
import path from 'node:path'

import yaml from 'js-yaml'
import semver from 'semver'
import {z} from 'zod'

import {BACKUP_RESTORE_FIRST_START_FLAG} from '../../constants.ts'
import type Umbreld from '../../index.ts'
import {CLOUD_PROVIDER_IDS, CLOUD_SYNC_MODE_IDS, CLOUD_WEBDAV_FLAVOR_IDS, UUID_PATTERN} from '../files/cloud-types.ts'
import {cloudDestinationDetails} from '../files/cloud.ts'
import type Samba from '../files/samba.ts'
import {readAccounts} from '../user/account-identity.ts'
import {OWNER_USER_ID} from '../user/constants.ts'
import {holdDirectory} from '../utilities/held-directory.ts'

const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const commit = z.string().regex(/^[a-f0-9]{40}$/)
const version = z.string().refine((value) => semver.valid(value) === value)
const uuid = z.string().uuid()
const decimal = z.string().regex(/^(0|[1-9][0-9]*)$/)
const label = z
	.string()
	.min(1)
	.max(128)
	.regex(/^[A-Za-z0-9._-]+$/)
const filesystemTypes = {ext4: 0xef53n, zfs: 0x2fc12fc1n} as const

const build = z.object({commit, version, manifestSha256: digest}).strict()
const group = z.enum(['a', 'b'])
const slot = z.object({boot: uuid, system: uuid}).strict()
const mount = z
	.object({
		role: label,
		identitySha256: digest,
		filesystem: z.enum(['ext4', 'zfs']),
		dev: decimal,
		ino: decimal,
		writable: z.literal(true),
	})
	.strict()

const evidence = z
	.object({
		source: build,
		target: build,
		checkpoint: z.object({manifestSha256: digest, storeSha256: digest, inventorySha256: digest}).strict(),
		boot: z
			.object({
				id: uuid,
				flow: z.literal('grub'),
				active: group,
				default: group,
				inactive: group,
				armed: z.literal(false),
				groups: z.object({a: slot, b: slot}).strict(),
			})
			.strict(),
		mounts: z.array(mount).min(3),
		storage: z.literal('persistent'),
		writersHeld: z.literal(true),
		nativeOperationsIdle: z.literal(true),
	})
	.strict()

export type IamPreflightEvidence = z.infer<typeof evidence>

const virtualPath = z
	.string()
	.refine(
		(value) => value.startsWith('/') && !/[\x00-\x1f\x7f]/.test(value) && path.posix.resolve('/', value) === value,
	)
const recipients = z.union([z.literal('all'), z.array(label).nonempty()])
const uid = z.string().regex(UUID_PATTERN)
const text = z.string().min(1)
const accountFields = z.object({oidcLink: z.unknown(), sambaPassword: text.optional()})
const memberMetadata = accountFields.extend({
	id: label,
	deleted: z.literal(true).optional(),
	cleanupComplete: z.literal(true).optional(),
})
const resourceState = z.object({
	version,
	user: accountFields,
	members: z.array(memberMetadata).default([]),
	apps: z.array(label),
	appMemberShares: z
		.array(z.object({appId: z.union([label, z.literal('*')]), sharedWith: recipients}).strict())
		.default([]),
	files: z
		.object({
			memberShares: z.array(z.object({path: virtualPath, sharedWith: recipients}).strict()).default([]),
			shares: z.array(z.object({name: text, path: virtualPath, userId: label.optional()}).strict()).default([]),
			cloud: z
				.object({
					accounts: z.array(
						z.object({
							id: uid,
							userId: label,
							provider: z.enum(CLOUD_PROVIDER_IDS),
							identity: text,
							connection: z.discriminatedUnion('kind', [
								z.object({
									kind: z.literal('webdav'),
									flavor: z.enum(CLOUD_WEBDAV_FLAVOR_IDS),
									url: z.string().url(),
									username: z.string(),
									tlsMode: z.enum(['default', 'insecure']),
								}),
								z.object({kind: z.literal('oauth')}),
								z.object({kind: z.literal('icloud'), appleId: text}),
							]),
						}),
					),
					syncs: z.array(
						z.object({
							id: uid,
							accountId: uid,
							mode: z.enum(CLOUD_SYNC_MODE_IDS),
							remote: z.object({path: z.string()}),
							destination: z
								.object({
									path: virtualPath,
									filesystemUuid: text.optional(),
									host: text.optional(),
									share: text.optional(),
								})
								.strict(),
							pauseReasons: z
								.object({user: z.literal(true).optional(), restore: z.literal(true).optional()})
								.optional(),
						}),
					),
				})
				.optional(),
		})
		.default({}),
})

type Conflict = {
	code:
		| 'invalid-evidence'
		| 'incompatible-boot'
		| 'incompatible-build'
		| 'unexpected-evidence'
		| 'store-unavailable'
		| 'restore-pending'
		| 'store-changed'
		| 'invalid-store'
		| 'stale-store'
		| 'invalid-account-state'
		| 'existing-oidc-link'
		| 'existing-account-grants'
		| 'duplicate-resource'
		| 'unknown-account'
		| 'invalid-file-grant'
		| 'invalid-app-grant'
		| 'unknown-app'
		| 'invalid-smb-export'
		| 'unknown-cloud-account'
		| 'invalid-cloud-destination'
	resource?: string
}

const hold = (...conflicts: Conflict[]) => ({
	status: 'hold' as const,
	conflicts: conflicts.sort((a, b) => compare(a.code, b.code) || compare(a.resource ?? '', b.resource ?? '')),
})
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const unique = (values: string[]) => new Set(values).size === values.length
const under = (value: string, root: string) => value === root || value.startsWith(root + '/')

function parseEvidence(input: unknown) {
	const facts = evidence.safeParse(input)
	if (!facts.success) return undefined
	return {...facts.data, mounts: facts.data.mounts.sort((a, b) => compare(a.role, b.role))}
}

function checkEvidence(facts: IamPreflightEvidence): Conflict[] {
	const {boot, mounts, source, target} = facts
	const partitions = Object.values(boot.groups).flatMap(({boot, system}) => [boot.toLowerCase(), system.toLowerCase()])
	const conflicts: Conflict[] = []
	if (!unique(partitions) || boot.active !== boot.default || boot.active === boot.inactive) {
		conflicts.push({code: 'incompatible-boot'})
	}
	if (source.commit === target.commit || !semver.gt(target.version, source.version)) {
		conflicts.push({code: 'incompatible-build'})
	}
	const roles = mounts.map(({role}) => role)
	if (!unique(roles) || !['data', 'daemon', 'docker'].every((role) => roles.includes(role))) {
		conflicts.push({code: 'invalid-evidence'})
	}
	return conflicts
}

// The maintenance caller supplies authenticated observations under an effective
// writer hold, including the native Files policy for the held checkpoint.
export async function planIamMigration({
	umbreld,
	expected,
	observe,
}: {
	umbreld: Pick<Umbreld, 'dataDirectory' | 'files'>
	expected: IamPreflightEvidence
	observe: () => Promise<unknown>
}) {
	const plannedEvidence = parseEvidence(expected)
	const before = parseEvidence(
		await Promise.resolve()
			.then(observe)
			.catch(() => undefined),
	)
	if (!plannedEvidence || !before) return hold({code: 'invalid-evidence'})
	const prerequisiteConflicts = checkEvidence(before)
	if (prerequisiteConflicts.length > 0) return hold(...prerequisiteConflicts)
	const evidenceText = JSON.stringify(before)
	if (JSON.stringify(plannedEvidence) !== evidenceText) return hold({code: 'unexpected-evidence'})

	const daemonMount = before.mounts.find(({role}) => role === 'daemon')!
	const first = await readStore(umbreld.dataDirectory, daemonMount)
	if ('code' in first) return hold(first)
	if (first.sha256 !== before.checkpoint.storeSha256) return hold({code: 'stale-store'})

	let raw: unknown
	try {
		raw = yaml.load(new TextDecoder('utf-8', {fatal: true}).decode(first.bytes))
	} catch {
		return hold({code: 'invalid-store'})
	}
	// This key is owned by the R2 native grant writer, independently of OIDC links.
	if (raw !== null && typeof raw === 'object' && Object.hasOwn(raw, 'accountGrants')) {
		return hold({code: 'existing-account-grants'})
	}
	const state = resourceState.safeParse(raw)
	if (!state.success) return hold({code: 'invalid-store'})
	if (state.data.version !== before.source.version) return hold({code: 'stale-store'})
	const accounts = readAccounts(raw)
	if (!accounts || state.data.members.some(({deleted, cleanupComplete}) => !deleted && cleanupComplete)) {
		return hold({code: 'invalid-account-state'})
	}
	if (state.data.user.oidcLink !== undefined || state.data.members.some(({oidcLink}) => oidcLink !== undefined)) {
		return hold({code: 'existing-oidc-link'})
	}

	const {conflicts, inventory, diff} = await inventoryAndDiff(state.data, accounts.byId, umbreld.files.samba)
	if (conflicts.length > 0) return hold(...conflicts)

	const after = parseEvidence(
		await Promise.resolve()
			.then(observe)
			.catch(() => undefined),
	)
	if (!after || evidenceText !== JSON.stringify(after)) return hold({code: 'unexpected-evidence'})
	const last = await readStore(umbreld.dataDirectory, daemonMount)
	if ('code' in last) return hold(last)
	if (first.identity !== last.identity || first.sha256 !== last.sha256) return hold({code: 'store-changed'})

	const binding = sha256(JSON.stringify({version: 1, evidence: before, storeIdentity: last.identity}))
	return {
		status: 'planned' as const,
		binding,
		source: before.source,
		target: before.target,
		checkpoint: before.checkpoint,
		inventory,
		diff,
	}
}

const MAX_STORE_BYTES = 8 * 1024 * 1024
async function readStore(
	dataDirectory: string,
	expected: z.infer<typeof mount>,
): Promise<{identity: string; sha256: string; bytes: Buffer} | Conflict> {
	try {
		if (
			process.platform !== 'linux' ||
			!path.isAbsolute(dataDirectory) ||
			path.resolve(dataDirectory) !== dataDirectory
		) {
			return {code: 'store-unavailable'}
		}
		const root = await lstat(dataDirectory, {bigint: true})
		await using directory = await holdDirectory(dataDirectory)
		const onDisk = await stat(directory.path, {bigint: true})
		const fs = await statfs(directory.path, {bigint: true})
		if (
			!root.isDirectory() ||
			root.uid !== 0n ||
			(root.mode & 0o022n) !== 0n ||
			root.dev !== onDisk.dev ||
			root.ino !== onDisk.ino ||
			root.dev.toString() !== expected.dev ||
			root.ino.toString() !== expected.ino ||
			fs.type !== filesystemTypes[expected.filesystem]
		) {
			return {code: 'store-unavailable'}
		}
		const restoreMarkers = [
			directory.entry('import'),
			directory.entry(BACKUP_RESTORE_FIRST_START_FLAG),
			// Native import exchanges the daemon directory with this sibling.
			`${dataDirectory}-import-temp`,
		]
		for (const marker of restoreMarkers) {
			try {
				await lstat(marker)
				return {code: 'restore-pending'}
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
			}
		}
		const filename = directory.entry('umbrel.yaml')
		await using file = await open(
			filename,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOATIME,
		)
		const fileInfo = await file.stat({bigint: true})
		if (
			!fileInfo.isFile() ||
			fileInfo.dev !== root.dev ||
			fileInfo.uid !== 0n ||
			fileInfo.nlink !== 1n ||
			(fileInfo.mode & 0o022n) !== 0n ||
			fileInfo.size > BigInt(MAX_STORE_BYTES)
		) {
			return {code: 'store-unavailable'}
		}
		const chunks: Buffer[] = []
		for await (const chunk of file.createReadStream({start: 0, end: MAX_STORE_BYTES, autoClose: false})) {
			chunks.push(chunk)
		}
		const bytes = Buffer.concat(chunks)
		const identity = (info: typeof fileInfo) => [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
		if (
			bytes.length > MAX_STORE_BYTES ||
			BigInt(bytes.length) !== fileInfo.size ||
			identity(fileInfo) !== identity(await lstat(filename, {bigint: true}))
		) {
			return {code: 'store-changed'}
		}
		return {identity: identity(fileInfo), sha256: sha256(bytes), bytes}
	} catch {
		return {code: 'store-unavailable'}
	}
}

async function inventoryAndDiff(
	state: z.infer<typeof resourceState>,
	accounts: NonNullable<ReturnType<typeof readAccounts>>['byId'],
	samba: Samba,
) {
	const conflicts: Conflict[] = []
	const blocked = new Set(state.members.filter(({deleted}) => deleted).map(({id}) => id))
	const isActive = (id: string) => accounts.has(id) && !blocked.has(id)
	const tombstones = state.members
		.filter(({deleted}) => deleted)
		.map(({id, cleanupComplete}) => ({id, cleanupComplete: cleanupComplete === true}))
		.sort((a, b) => compare(a.id, b.id))
	const memberIds = [...accounts.keys()].filter((id) => id !== OWNER_USER_ID && isActive(id)).sort()
	const appIds = [...state.apps].sort()
	const staleReferences: {kind: 'file' | 'app' | 'smb' | 'cloud'; resource: string; accountId: string}[] = []
	function keepReference(kind: (typeof staleReferences)[number]['kind'], resource: string, id: string) {
		if (blocked.has(id)) staleReferences.push({kind, resource, accountId: id})
		else if (!accounts.has(id)) conflicts.push({code: 'unknown-account', resource})
		return isActive(id)
	}
	function targets(kind: 'file' | 'app', resource: string, sharedWith: z.infer<typeof recipients>) {
		if (sharedWith === 'all') return sharedWith
		return [...new Set(sharedWith)]
			.filter((id) => {
				if (id === OWNER_USER_ID) {
					conflicts.push({code: kind === 'file' ? 'invalid-file-grant' : 'invalid-app-grant', resource})
					return false
				}
				return keepReference(kind, resource, id)
			})
			.sort()
	}
	const fileGrants = [...state.files.memberShares]
		.sort((a, b) => compare(a.path, b.path))
		.flatMap((record) => {
			const {path: resource, sharedWith} = record
			if (!under(resource, '/Home') && !(['/External', '/Network'].includes(resource) && sharedWith !== 'all')) {
				conflicts.push({code: 'invalid-file-grant', resource})
			}
			const preserved = targets('file', resource, sharedWith)
			return preserved.length ? [{path: resource, sharedWith: preserved, access: 'write' as const}] : []
		})
	const appGrants = [...state.appMemberShares]
		.sort((a, b) => compare(a.appId, b.appId))
		.flatMap(({appId, sharedWith}) => {
			if (appId !== '*' && !appIds.includes(appId)) conflicts.push({code: 'unknown-app', resource: appId})
			const preserved = targets('app', appId, sharedWith)
			return preserved.length ? [{appId, sharedWith: preserved, access: 'launch' as const}] : []
		})
	const smbEnabledMemberIds = state.members
		.filter(({id, sambaPassword}) => isActive(id) && sambaPassword)
		.map(({id}) => id)
		.sort()
	const smbEnabled = new Set(smbEnabledMemberIds)
	const smbExports = []
	for (const {name, path: resource, userId} of state.files.shares) {
		const id = userId ?? OWNER_USER_ID
		const active = keepReference('smb', resource, id)
		if (active) {
			const credentialsEnabled = id === OWNER_USER_ID || smbEnabled.has(id)
			const valid =
				credentialsEnabled &&
				!/[\r\n\0]/.test(name) &&
				(await samba.validateExportPath(resource, id).then(
					() => true,
					() => false,
				))
			if (!valid) conflicts.push({code: 'invalid-smb-export', resource})
		}
		smbExports.push({path: resource, userId: id, legacyOwner: userId === undefined, denied: !active})
	}
	smbExports.sort((a, b) => compare(a.userId, b.userId) || compare(a.path, b.path))

	const cloud = state.files.cloud
	const cloudAccounts = [...(cloud?.accounts ?? [])]
		.sort((a, b) => compare(a.id, b.id))
		.map(({id, userId, provider, connection}) => {
			const kind = provider === 'webdav' || provider === 'icloud' ? provider : 'oauth'
			if (kind !== connection.kind) conflicts.push({code: 'invalid-store', resource: id})
			return {id, userId, provider, denied: !keepReference('cloud', id, userId)}
		})
	const cloudOwners = new Map(cloudAccounts.map((account) => [account.id, account]))
	const cloudSyncs = [...(cloud?.syncs ?? [])]
		.sort((a, b) => compare(a.id, b.id))
		.map(({id, accountId, destination, pauseReasons}) => {
			const owner = cloudOwners.get(accountId)
			if (!owner) conflicts.push({code: 'unknown-cloud-account', resource: id})
			if (owner) {
				try {
					cloudDestinationDetails(destination, owner.userId)
				} catch {
					conflicts.push({code: 'invalid-cloud-destination', resource: id})
				}
			}
			return {
				id,
				accountId,
				destination: destination.path,
				pauseReasons: pauseReasons ?? {},
				denied: !owner || owner.denied,
			}
		})

	if (
		!unique(appIds) ||
		!unique(state.files.memberShares.map(({path}) => path)) ||
		!unique(state.appMemberShares.map(({appId}) => appId)) ||
		!unique(smbExports.map(({userId, path}) => JSON.stringify([userId, path]))) ||
		!unique(cloudAccounts.map(({id}) => id)) ||
		!unique(cloudSyncs.map(({id}) => id))
	)
		conflicts.push({code: 'duplicate-resource'})
	return {
		conflicts,
		inventory: {
			ownerId: OWNER_USER_ID,
			memberIds,
			tombstones,
			appIds,
			smbEnabledMemberIds,
			smbExports,
			cloudAccounts,
			cloudSyncs,
		},
		diff: {
			enroll: [OWNER_USER_ID, ...memberIds],
			fileGrants,
			appGrants,
			staleReferences: staleReferences.sort(
				(a, b) => compare(a.kind, b.kind) || compare(a.resource, b.resource) || compare(a.accountId, b.accountId),
			),
		},
	}
}
