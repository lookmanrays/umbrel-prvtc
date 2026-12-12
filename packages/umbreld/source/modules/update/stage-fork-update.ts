import path from 'node:path'

import {execa} from 'execa'

import {syncDirectory} from '../utilities/durable-filesystem.ts'
import {
	candidateSchema,
	confirmationSchema,
	readForkUpdateJournal,
	saveForkUpdateJournal,
	type Confirmation,
	type StageCandidate,
} from './fork-update-journal.ts'
import {installVerifiedLocalBundle} from './install-release.ts'
import {openPrivateUpdateFile} from './private-update-files.ts'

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

		const journal = await readForkUpdateJournal(directory)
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
		await saveForkUpdateJournal(directory, {...reservation, phase: 'reserved'})
		await installVerifiedLocalBundle(path.join(directory, 'spool'), authorized.bundle, undefined, lock)
		// This records the adapter exit only. The trial stays fenced pending
		// independent boot and slot readback.
		await saveForkUpdateJournal(directory, {...reservation, phase: 'adapter-returned'})
		return receipt
	} finally {
		await lock.close()
	}
}
