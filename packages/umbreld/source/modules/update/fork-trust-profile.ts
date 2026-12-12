import path from 'node:path'

import {z} from 'zod'

import {ForkSigningPolicyStore} from './fork-signing-policy-store.ts'
import {checkPrivateUpdateDirectory, readPrivateUpdateFile} from './private-update-files.ts'

const profileSchema = z
	.object({
		version: z.literal(1),
		rootPublicKey: z.string().regex(/^0[23][0-9a-f]{64}$/i),
	})
	.strict()

// Read the last resolved fork snapshot for diagnostics. Freshness, verified
// persistence and the operation lock belong to the updater's mutation boundary.
export async function readForkTrustSnapshot(profileDirectory: string) {
	const directory = await checkPrivateUpdateDirectory(profileDirectory)
	const {rootPublicKey} = profileSchema.parse(
		JSON.parse(await readPrivateUpdateFile(path.join(directory, 'profile.json'))),
	)
	const namespace = await checkPrivateUpdateDirectory(path.join(directory, 'trust'))
	const forkSigningPolicy = {rootPublicKey}
	const signingKeys = await new ForkSigningPolicyStore(namespace, forkSigningPolicy).get()
	return {forkSigningPolicy, signingKeys}
}
