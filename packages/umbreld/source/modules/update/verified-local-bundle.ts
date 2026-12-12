import {createHash} from 'node:crypto'
import {lstat} from 'node:fs/promises'
import path from 'node:path'

import {openPrivateUpdateFile} from './private-update-files.ts'
import {ReleaseVerificationError} from './release-signing.ts'

type OpenBundle = Awaited<ReturnType<typeof openPrivateUpdateFile>>
const verified = Symbol('verified local update bundle')
export type VerifiedLocalBundle = OpenBundle & {readonly bundleHash: string; readonly [verified]: true}
type BundleIdentity = {name: string; sha256: string; bytes?: number; bundleHash: string}

export async function assertVerifiedLocalBundleIdentity({stat: original, pathname}: OpenBundle) {
	const current = await lstat(pathname, {bigint: true})
	if (
		current.dev !== original.dev ||
		current.ino !== original.ino ||
		current.size !== original.size ||
		current.mtimeNs !== original.mtimeNs ||
		current.ctimeNs !== original.ctimeNs
	) {
		throw new ReleaseVerificationError('The update bundle changed during verification')
	}
}

// On success the caller owns the verified descriptor and must close it.
export async function openVerifiedLocalBundle(
	spoolDirectory: string,
	{name, sha256, bytes, bundleHash}: BundleIdentity,
): Promise<VerifiedLocalBundle> {
	if (!/^[A-Za-z0-9._+-]+$/.test(name) || name === '.' || name === '..') {
		throw new ReleaseVerificationError('The signed update bundle filename is invalid')
	}
	const opened = await openPrivateUpdateFile(path.join(spoolDirectory, name))
	try {
		const wrongSize = () => new ReleaseVerificationError("The update bundle size doesn't match the signed release")
		if (bytes !== undefined && opened.stat.size !== BigInt(bytes)) throw wrongSize()
		const hash = createHash('sha256')
		let length = 0
		for await (const chunk of opened.file.createReadStream({autoClose: false})) {
			length += chunk.length
			if (bytes !== undefined && length > bytes) throw wrongSize()
			hash.update(chunk)
		}
		if (bytes !== undefined && length !== bytes) throw wrongSize()
		if (hash.digest('hex') !== sha256) {
			throw new ReleaseVerificationError("The update bundle doesn't match the signed release")
		}
		await assertVerifiedLocalBundleIdentity(opened)
		return {...opened, bundleHash, [verified]: true}
	} catch (error) {
		await opened.file.close()
		throw error
	}
}
