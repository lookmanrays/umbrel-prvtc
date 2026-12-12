import {randomUUID} from 'node:crypto'
import path from 'node:path'

import {z} from 'zod'

import {writeFileDurably} from '../utilities/durable-filesystem.ts'
import {readPrivateUpdateFile} from './private-update-files.ts'
import {isCanonicalForkReleaseVersion} from './release-signing.ts'

const generation = z.number().int().safe().nonnegative()
const sha256 = z.string().regex(/^[0-9a-f]{64}$/)
export const candidateSchema = z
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

export const confirmationSchema = z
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

export type StageCandidate = z.infer<typeof candidateSchema>
export type Confirmation = z.infer<typeof confirmationSchema>
type Journal = z.infer<typeof journalSchema>

const journalPath = (directory: string) => path.join(directory, 'stage.json')

export async function readForkUpdateJournal(directory: string) {
	try {
		return journalSchema.parse(JSON.parse(await readPrivateUpdateFile(journalPath(directory))))
	} catch (cause) {
		throw new Error('The fork update journal requires reconciliation', {cause})
	}
}

export async function saveForkUpdateJournal(directory: string, journal: Journal) {
	const pathname = journalPath(directory)
	const text = JSON.stringify(journalSchema.parse(journal))
	await writeFileDurably(pathname, `${pathname}.${randomUUID()}.tmp`, text, 0o600)
	const saved = await readForkUpdateJournal(directory)
	if (JSON.stringify(saved) !== text) throw new Error('The fork update journal write could not be confirmed')
}
