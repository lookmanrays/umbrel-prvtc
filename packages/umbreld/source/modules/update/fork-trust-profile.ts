import path from 'node:path'

import {z} from 'zod'

import {readPrivateUpdateFile} from './private-update-files.ts'
import {verifySigningKeysList, type SigningKeysList} from './release-signing.ts'

const profileSchema = z
	.object({
		version: z.literal(1),
		rootPublicKey: z.string().regex(/^0[23][0-9a-f]{64}$/i),
	})
	.strict()

const recordSchema = z
	.object({
		version: z.literal(1),
		signingKeysList: z.string().min(1),
		revokedDigests: z.array(z.string().regex(/^[0-9a-f]{64}$/)),
		refreshPending: z.boolean(),
	})
	.strict()

// Compatibility for release-signing's offline --fork-profile diagnostic.
export async function readForkTrustSnapshot(profileDirectory: string) {
	const profile = await readPrivateUpdateFile(path.join(profileDirectory, 'profile.json'))
	const forkSigningPolicy = profileSchema.parse(JSON.parse(profile))
	let record: z.infer<typeof recordSchema>
	let signingKeys: SigningKeysList
	try {
		const text = await readPrivateUpdateFile(path.join(profileDirectory, 'trust', 'fork-signing-policy.json'))
		record = recordSchema.parse(JSON.parse(text))
		signingKeys = verifySigningKeysList(record.signingKeysList, forkSigningPolicy.rootPublicKey)
		const known = new Set(record.revokedDigests)
		if (signingKeys.revokedReleases.some(({manifest}) => !known.has(manifest))) {
			throw new Error('The fork policy record omits a signed revocation')
		}
	} catch (cause) {
		throw new Error('The fork signing policy is unavailable or invalid', {cause})
	}
	if (record.refreshPending) throw new Error('The fork signing policy refresh is unresolved')
	return {
		forkSigningPolicy: {rootPublicKey: forkSigningPolicy.rootPublicKey},
		signingKeys: {...signingKeys, revokedReleases: record.revokedDigests.map((manifest) => ({manifest}))},
	}
}
