import {constants} from 'node:fs'
import {lstat, open, statfs} from 'node:fs/promises'
import path from 'node:path'

import {UpdateError} from './release-signing.ts'

const EXT_SUPER_MAGIC = 0xef53
const TMPFS_MAGIC = 0x01021994

// These Linux filesystems enforce mode bits and use the group bits as the
// effective POSIX ACL mask when ACLs are enabled. This checks permissions, not persistence.
async function checkPrivateUpdateFilesystem(pathname: string) {
	const {type} = await statfs(pathname)
	if (type !== EXT_SUPER_MAGIC && type !== TMPFS_MAGIC) {
		throw new UpdateError('Protected update paths require an ext-family or tmpfs filesystem')
	}
}

// A sticky ancestor such as /tmp is safe here only when each child has a trusted owner.
async function checkPrivateUpdateDirectory(directory: string, owner: number) {
	const root = path.parse(directory).root
	if (directory === root) throw new UpdateError('The update directory is not private')
	let parent = root
	for (const segment of ['', ...directory.slice(root.length).split(path.sep)]) {
		parent = path.join(parent, segment)
		const entry = await lstat(parent)
		if (!entry.isDirectory() || (entry.uid !== owner && entry.uid !== 0)) {
			throw new UpdateError('The update directory is not protected')
		}
		await checkPrivateUpdateFilesystem(parent)
		if ((entry.mode & 0o022) !== 0 && (entry.mode & 0o1000) === 0) {
			throw new UpdateError('The update directory is not protected')
		}
		if (parent === directory && (entry.uid !== owner || (entry.mode & 0o077) !== 0)) {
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
	await checkPrivateUpdateDirectory(path.dirname(pathname), owner)
	const file = await open(pathname, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
	try {
		const stat = await file.stat({bigint: true})
		if (!stat.isFile() || stat.uid !== BigInt(owner) || stat.nlink !== 1n || (stat.mode & 0o077n) !== 0n) {
			throw new UpdateError('The update file is not a private regular file')
		}
		// A file can be a mount point even when its parent is on a qualified filesystem.
		await checkPrivateUpdateFilesystem(`/proc/self/fd/${file.fd}`)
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
