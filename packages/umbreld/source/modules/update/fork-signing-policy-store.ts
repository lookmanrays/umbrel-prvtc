import {randomUUID} from 'node:crypto'
import path from 'node:path'

import {z} from 'zod'

import {writeFileDurably} from '../utilities/durable-filesystem.ts'
import {openPrivateUpdateFile, readPrivateUpdateFile} from './private-update-files.ts'
import {
	newestSigningKeysList,
	parseSigningKeysList,
	verifySigningKeysList,
	type ForkReleaseSigningPolicy,
	type SigningKeysList,
} from './release-signing.ts'

const recordSchema = z
	.object({
		version: z.literal(1),
		signingKeysList: z.string().min(1),
		revokedDigests: z.array(z.string().regex(/^[0-9a-f]{64}$/)),
		refreshPending: z.boolean(),
	})
	.strict()

type PolicyRecord = z.infer<typeof recordSchema>

// The updater supplies a private, already provisioned persistent namespace and
// holds its operation lock across these calls and any resulting authorization.
export class ForkSigningPolicyStore {
	#filePath: string
	#rootPublicKey: string

	constructor(directory: string, {rootPublicKey}: ForkReleaseSigningPolicy) {
		if (!path.isAbsolute(directory)) throw new Error('The fork policy namespace must be an absolute path')
		if (!rootPublicKey || !/^0[23][0-9a-f]{64}$/i.test(rootPublicKey)) {
			throw new Error('The configured fork root public key is invalid')
		}
		this.#filePath = path.join(directory, 'fork-signing-policy.json')
		this.#rootPublicKey = rootPublicKey
	}

	async get(): Promise<SigningKeysList> {
		const {record, accepted} = await this.#readResolved()
		return {...accepted, revokedReleases: record.revokedDigests.map((manifest) => ({manifest}))}
	}

	// Resolve returns all observed list texts from a complete refresh. A prior
	// interruption requires recovery outside this store, even with a newer list.
	async refresh(resolve: () => Promise<readonly string[]>): Promise<SigningKeysList> {
		const {record, accepted} = await this.#readResolved()
		const pending = await this.#write({...record, refreshPending: true})
		const observed = (await resolve()).map((text) => verifySigningKeysList(text, this.#rootPublicKey))
		const newest = newestSigningKeysList(observed)
		if (!newest || newest.date < accepted.date)
			throw new Error('The fork policy refresh did not resolve the accepted floor')

		const messages = new Map<number, string>()
		const revokedDigests = new Set(record.revokedDigests)
		for (const list of [accepted, ...observed]) {
			const date = list.date.getTime()
			const {message} = parseSigningKeysList(list.text)
			const existing = messages.get(date)
			if (existing !== undefined && existing !== message) {
				throw new Error('The fork policy refresh found conflicting lists at the same date')
			}
			messages.set(date, message)
			for (const {manifest} of list.revokedReleases) revokedDigests.add(manifest)
		}

		await this.#checkReadback(pending)
		const resolved = {
			...record,
			signingKeysList: newest.text,
			revokedDigests: [...revokedDigests],
			refreshPending: true,
		}
		// Make the new list and every revocation durable before clearing the hold.
		await this.#write(resolved)
		await this.#write({...resolved, refreshPending: false})
		return this.get()
	}

	async #readResolved() {
		let record: PolicyRecord
		let accepted: SigningKeysList
		try {
			record = recordSchema.parse(JSON.parse(await readPrivateUpdateFile(this.#filePath)))
			accepted = verifySigningKeysList(record.signingKeysList, this.#rootPublicKey)
			const known = new Set(record.revokedDigests)
			if (accepted.revokedReleases.some(({manifest}) => !known.has(manifest))) {
				throw new Error('The fork policy record omits a signed revocation')
			}
		} catch (cause) {
			throw new Error('The fork signing policy is unavailable or invalid', {cause})
		}
		if (record.refreshPending) throw new Error('The fork signing policy refresh is unresolved')
		return {record, accepted}
	}

	async #write(record: PolicyRecord) {
		const {file, pathname} = await openPrivateUpdateFile(this.#filePath)
		await file.close()
		const serialized = JSON.stringify(record)
		await writeFileDurably(pathname, `${pathname}.${randomUUID()}.tmp`, serialized, 0o600)
		await this.#checkReadback(serialized)
		return serialized
	}

	async #checkReadback(expected: string) {
		if ((await readPrivateUpdateFile(this.#filePath)) !== expected) {
			throw new Error('The fork signing policy changed during refresh')
		}
	}
}
