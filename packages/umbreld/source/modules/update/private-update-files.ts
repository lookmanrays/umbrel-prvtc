import {constants} from 'node:fs'
import {lstat, open} from 'node:fs/promises'
import path from 'node:path'

import {UpdateError} from './release-signing.ts'

// Check each ancestor before following the next name. A sticky directory such as
// /tmp is safe here only because each entry down to the private directory has a trusted owner.
export async function checkPrivateUpdateDirectory(directory: string) {
	const owner = process.geteuid?.()
	if (owner === undefined || !path.isAbsolute(directory)) {
		throw new UpdateError('A private absolute update directory is required')
	}
	directory = path.resolve(directory)
	const root = path.parse(directory).root
	if (directory === root) throw new UpdateError('The update directory is not private')
	let parent = root
	for (const segment of directory.slice(root.length).split(path.sep).filter(Boolean)) {
		parent = path.join(parent, segment)
		const entry = await lstat(parent)
		if (!entry.isDirectory() || (entry.uid !== owner && entry.uid !== 0)) {
			throw new UpdateError('The update directory is not protected')
		}
		if ((entry.mode & 0o022) !== 0 && (entry.mode & 0o1000) === 0) {
			throw new UpdateError('The update directory is not protected')
		}
		if (parent === directory && (entry.uid !== owner || (entry.mode & 0o077) !== 0)) {
			throw new UpdateError('The update directory is not private')
		}
	}
	return directory
}

// Callers supply a path inside an already protected directory.
export async function openPrivateUpdateFile(pathname: string) {
	const owner = process.geteuid?.()
	if (owner === undefined) throw new UpdateError('The update file owner cannot be established')
	const file = await open(pathname, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
	try {
		const stat = await file.stat({bigint: true})
		if (!stat.isFile() || stat.uid !== BigInt(owner) || stat.nlink !== 1n || (stat.mode & 0o077n) !== 0n) {
			throw new UpdateError('The update file is not a private regular file')
		}
		return {file, stat}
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
