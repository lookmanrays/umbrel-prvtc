import {randomUUID} from 'node:crypto'
import path from 'node:path'

import {execa} from 'execa'
import {z} from 'zod'

import {syncDirectory, writeFileDurably} from '../utilities/durable-filesystem.ts'
import {installVerifiedLocalBundle} from './install-release.ts'
import {openPrivateUpdateFile, readPrivateUpdateFile} from './private-update-files.ts'
import {isCanonicalForkReleaseVersion} from './release-signing.ts'

const generation = z.number().int().safe().nonnegative()
const sha256 = z.string().regex(/^[0-9a-f]{64}$/)
const candidateSchema = z
	.object({
		release: z.string().refine(isCanonicalForkReleaseVersion),
		manifestSha256: sha256,
		bundle: z
			.object({
				name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/),
				sha256,
				bundleHash: z.string().regex(/^sha512-256:[0-9a-f]{64}$/),
			})
			.strict(),
		sourceSlot: z.string().min(1),
		targetSlot: z.string().min(1),
		contextSha256: sha256,
		policySha256: sha256,
	})
	.strict()
	.refine(({sourceSlot, targetSlot}) => sourceSlot !== targetSlot)

const confirmationSchema = z
	.object({
		version: z.literal(1),
		action: z.literal('stage'),
		generation,
		requestId: z.string().uuid(),
		candidate: candidateSchema,
	})
	.strict()

const journalBase = z.object({version: z.literal(1), generation})
const journalSchema = z
	.discriminatedUnion('phase', [
		journalBase.extend({phase: z.literal('ready')}).strict(),
		journalBase.extend({phase: z.enum(['reserved', 'adapter-returned']), confirmation: confirmationSchema}).strict(),
	])
	.refine((journal) => journal.phase === 'ready' || journal.generation === journal.confirmation.generation + 1)

type StageCandidate = z.infer<typeof candidateSchema>
type Confirmation = z.infer<typeof confirmationSchema>
type Journal = z.infer<typeof journalSchema>

async function readJournal(journalPath: string) {
	try {
		return journalSchema.parse(JSON.parse(await readPrivateUpdateFile(journalPath)))
	} catch (cause) {
		throw new Error('The fork update journal requires reconciliation', {cause})
	}
}

async function saveJournal(journalPath: string, journal: Journal) {
	const text = JSON.stringify(journalSchema.parse(journal))
	await writeFileDurably(journalPath, `${journalPath}.${randomUUID()}.tmp`, text, 0o600)
	const saved = await readJournal(journalPath)
	if (JSON.stringify(saved) !== text) throw new Error('The fork update journal write could not be confirmed')
}

// Only an authenticated caller may confirm or replay a request. Fresh requests
// also need an observational read of the currently authorized exact candidate.
// The persistent directory, journal and stable lock inode must be provisioned
// separately. This path cannot establish persistence, enroll or reconcile slots.
export async function stageForkUpdate({
	directory,
	confirmation,
	readAuthorizedCandidate,
}: {
	directory: string
	confirmation: Confirmation
	readAuthorizedCandidate: () => Promise<StageCandidate>
}) {
	const request = confirmationSchema.parse(confirmation)
	const journalPath = path.join(directory, 'stage.json')
	const {file: lock} = await openPrivateUpdateFile(path.join(directory, 'operation.lock'))
	try {
		// flock acts on the same open file description as the parent, so its
		// exit leaves the lock held. Rugix also inherits it during the handoff.
		const {exitCode} = await execa('/usr/bin/flock', ['-n', '-x', '-E', '75', '3'], {
			stdio: ['ignore', 'ignore', 'pipe', lock.fd],
			reject: false,
		})
		if (exitCode === 75) throw new Error('Another fork update operation is running')
		if (exitCode !== 0) throw new Error('The fork update lock is unavailable')

		const journal = await readJournal(journalPath)
		const receipt = {
			requestId: request.requestId,
			generation: request.generation + 1,
			phase: 'adapter-returned' as const,
		}
		if (journal.phase !== 'ready' && journal.confirmation.requestId === request.requestId) {
			if (JSON.stringify(journal.confirmation) !== JSON.stringify(request)) {
				throw new Error('The fork update request identity changed')
			}
			if (journal.phase === 'adapter-returned') {
				// A prior rename may have succeeded before its directory sync returned.
				await syncDirectory(directory)
				return receipt
			}
		}
		if (journal.phase === 'reserved') throw new Error('The fork update operation requires reconciliation')
		if (request.generation !== journal.generation) throw new Error('The fork update request is stale')
		if (journal.phase !== 'ready') throw new Error('The fork update operation requires reconciliation')
		if (!Number.isSafeInteger(receipt.generation)) throw new Error('The fork update generation is exhausted')

		const authorized = candidateSchema.parse(await readAuthorizedCandidate())
		if (JSON.stringify(authorized) !== JSON.stringify(request.candidate)) {
			throw new Error('The fork update confirmation no longer matches the authorized candidate')
		}

		const reservation = {version: 1, generation: receipt.generation, confirmation: request} as const
		await saveJournal(journalPath, {...reservation, phase: 'reserved'})
		await installVerifiedLocalBundle(path.join(directory, 'spool'), authorized.bundle, undefined, lock)
		// This records the adapter exit only. The trial stays fenced pending
		// independent boot and slot readback.
		await saveJournal(journalPath, {...reservation, phase: 'adapter-returned'})
		return receipt
	} finally {
		await lock.close()
	}
}
