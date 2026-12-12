import {createHash} from 'node:crypto'
import path from 'node:path'

import {z} from 'zod'

import {ForkSigningPolicyStore} from './fork-signing-policy-store.ts'
import {openPrivateUpdateFile} from './private-update-files.ts'
import {UpdateError} from './release-signing.ts'

const profileSchema = z
	.object({
		version: z.literal(1),
		rootPublicKey: z.string().regex(/^0[23][0-9a-f]{64}$/i),
	})
	.strict()

// Read the last resolved fork snapshot for diagnostics. Freshness, verified
// persistence and the operation lock belong to the updater's mutation boundary.
export function readForkTrustSnapshot(profileDirectory: string) {
	return readSnapshot(profileDirectory)
}

// Supplied by the installed enrollment authority, independently of release
// inputs and the contents of the protected profile directory.
export type EnrolledForkProfile = Readonly<{directory: string; profileSha256: string}>

export async function readEnrolledForkTrustSnapshot(profile: EnrolledForkProfile | undefined) {
	if (!profile || !path.isAbsolute(profile.directory) || !/^[0-9a-f]{64}$/.test(profile.profileSha256)) {
		throw new UpdateError('The enrolled fork trust profile is unavailable')
	}
	const {directory, profileSha256} = profile
	return {...(await readSnapshot(directory, profileSha256)), profileSha256}
}

async function readSnapshot(profileDirectory: string, enrolledDigest?: string) {
	const {file} = await openPrivateUpdateFile(path.join(profileDirectory, 'profile.json'))
	let bytes: Buffer
	try {
		bytes = await file.readFile()
	} finally {
		await file.close()
	}
	if (enrolledDigest !== undefined && createHash('sha256').update(bytes).digest('hex') !== enrolledDigest) {
		throw new UpdateError('The fork trust profile does not match enrollment')
	}
	const {rootPublicKey} = profileSchema.parse(JSON.parse(bytes.toString('utf8')))
	const forkSigningPolicy = {rootPublicKey}
	const signingKeys = await new ForkSigningPolicyStore(path.join(profileDirectory, 'trust'), forkSigningPolicy).get()
	return {forkSigningPolicy, signingKeys}
}
