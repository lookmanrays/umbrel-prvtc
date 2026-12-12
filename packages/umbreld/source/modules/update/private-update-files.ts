import {constants, type BigIntStats} from 'node:fs'
import {lstat, open, readFile, statfs} from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import {UpdateError} from './release-signing.ts'

const EXT_SUPER_MAGIC = 0xef53
const PROC_SUPER_MAGIC = 0x9fa0
const TMPFS_MAGIC = 0x01021994
const ZFS_SUPER_MAGIC = 0x2fc12fc1

// Linux ext-family and tmpfs use the group mode bits as the mask for POSIX ACLs.
function requireModeFilesystem(type: number) {
	if (type !== EXT_SUPER_MAGIC && type !== TMPFS_MAGIC) {
		throw new UpdateError('Protected update paths require an ext-family or tmpfs filesystem, or qualified Linux ZFS')
	}
}

// OpenZFS projects its active POSIX ACL mask into the group mode bits. The
// mount ID identifies the actual bind or mount held by the descriptor.
async function checkQualifiedZfsMount(fd: number) {
	const fdinfo = `/proc/self/fdinfo/${fd}`
	const mountinfo = '/proc/self/mountinfo'
	const invalidMount = () =>
		new UpdateError('Protected ZFS update paths require a matching mount with POSIX ACLs and xattrs')
	const metadataFiles = await Promise.all([statfs(fdinfo), statfs(mountinfo)])
	if (metadataFiles.some(({type}) => type !== PROC_SUPER_MAGIC)) throw invalidMount()

	const idLines = (await readFile(fdinfo, 'utf8')).split('\n').filter((line) => line.startsWith('mnt_id:'))
	const id = idLines.length === 1 ? /^mnt_id:[ \t]+([1-9][0-9]*)$/.exec(idLines[0])?.[1] : undefined
	if (!id) throw invalidMount()

	const rows = (await readFile(mountinfo, 'utf8')).split('\n').filter((line) => line.split(/[ \t]/, 1)[0] === id)
	if (rows.length !== 1) throw invalidMount()
	const fields = rows[0].split(' ')
	const separator = fields.indexOf('-', 6)
	if (
		separator < 6 ||
		fields.length !== separator + 4 ||
		fields.some((field) => !field || /\s/.test(field)) ||
		!/^[1-9][0-9]*$/.test(fields[1]) ||
		!/^\d+:\d+$/.test(fields[2]) ||
		!fields[3].startsWith('/') ||
		!fields[4].startsWith('/') ||
		fields[separator + 1] !== 'zfs'
	)
		throw invalidMount()

	const isAclOption = (option: string) => /^(?:no)?(?:acl(?:type)?|posixacl|nfsv4(?:acl)?|xattr)(?:=|$)/.test(option)
	const mountOptions = fields[5].split(',')
	const superOptions = fields[separator + 3].split(',')
	if (
		mountOptions.includes('') ||
		superOptions.includes('') ||
		mountOptions.some(isAclOption) ||
		superOptions.filter(isAclOption).sort().join(',') !== 'posixacl,xattr'
	)
		throw invalidMount()
}

async function checkDirectoryFilesystem(pathname: string, entry: BigIntStats) {
	const {type} = await statfs(pathname)
	if (type !== ZFS_SUPER_MAGIC) return requireModeFilesystem(type)

	const directory = await open(pathname, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
	try {
		const actual = await directory.stat({bigint: true})
		if (
			actual.dev !== entry.dev ||
			actual.ino !== entry.ino ||
			actual.uid !== entry.uid ||
			actual.mode !== entry.mode ||
			actual.ctimeNs !== entry.ctimeNs ||
			(await statfs(`/proc/self/fd/${directory.fd}`)).type !== ZFS_SUPER_MAGIC
		)
			throw new UpdateError('The ZFS update directory changed during verification')
		await checkQualifiedZfsMount(directory.fd)
	} finally {
		await directory.close()
	}
}

// A sticky ancestor such as /tmp is safe here only when each child has a trusted owner.
async function checkPrivateUpdateDirectory(directory: string, owner: bigint) {
	const root = path.parse(directory).root
	if (directory === root) throw new UpdateError('The update directory is not private')
	let parent = root
	for (const segment of ['', ...directory.slice(root.length).split(path.sep)]) {
		parent = path.join(parent, segment)
		const entry = await lstat(parent, {bigint: true})
		if (!entry.isDirectory() || (entry.uid !== owner && entry.uid !== 0n)) {
			throw new UpdateError('The update directory is not protected')
		}
		await checkDirectoryFilesystem(parent, entry)
		if ((entry.mode & 0o022n) !== 0n && (entry.mode & 0o1000n) === 0n) {
			throw new UpdateError('The update directory is not protected')
		}
		if (parent === directory && (entry.uid !== owner || (entry.mode & 0o077n) !== 0n)) {
			throw new UpdateError('The update directory is not private')
		}
	}
}

export async function openPrivateUpdateFile(pathname: string) {
	const owner = process.geteuid?.()
	if (process.platform !== 'linux' || owner === undefined) {
		throw new UpdateError('Protected update paths require Linux')
	}
	if (!path.isAbsolute(pathname)) throw new UpdateError('A private absolute update path is required')
	pathname = path.resolve(pathname)
	await checkPrivateUpdateDirectory(path.dirname(pathname), BigInt(owner))
	const file = await open(pathname, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
	try {
		const stat = await file.stat({bigint: true})
		if (!stat.isFile() || stat.uid !== BigInt(owner) || stat.nlink !== 1n || (stat.mode & 0o077n) !== 0n) {
			throw new UpdateError('The update file is not a private regular file')
		}
		// A file can be a mount point even when its parent is on a qualified filesystem.
		const {type} = await statfs(`/proc/self/fd/${file.fd}`)
		if (type === ZFS_SUPER_MAGIC) await checkQualifiedZfsMount(file.fd)
		else requireModeFilesystem(type)
		return {file, stat, pathname}
	} catch (error) {
		await file.close()
		throw error
	}
}

export async function readPrivateUpdateFile(pathname: string) {
	const {file} = await openPrivateUpdateFile(pathname)
	try {
		return await file.readFile('utf8')
	} finally {
		await file.close()
	}
}
