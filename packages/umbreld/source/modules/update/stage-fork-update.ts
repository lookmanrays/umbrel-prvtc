import path from 'node:path'

import {execa} from 'execa'
import semver from 'semver'

import {syncDirectory} from '../utilities/durable-filesystem.ts'
import type {EnrolledForkProfile} from './fork-trust-profile.ts'
import {
	candidateSchema,
	confirmationSchema,
	readForkUpdateJournal,
	saveForkUpdateJournal,
	type Confirmation,
} from './fork-update-journal.ts'
import {installOpenedLocalBundle} from './install-release.ts'
import {openPrivateUpdateFile} from './private-update-files.ts'
import {readRugixBoot} from './rugix.ts'
import {assertVerifiedLocalBundleIdentity} from './verified-local-bundle.ts'
import {openVerifiedForkUpdate, type ForkCandidateInput} from './verify-fork-update.ts'

// Supplied by the installed authority after establishing current facts under
// the operation lock. Rugix's active/default groups are only one observation.
export type StagePreflight = {
	source: {kind: 'stock' | 'fork'; version: string; build: string; slot: 'a' | 'b'}
	targetSlot: 'a' | 'b'
	layout: string
	contextSha256: string
	freshPolicySha256: string
	persistenceVerified: boolean
	// Covers inactive destinations, capacity and pending boot state.
	targetVerified: boolean
	competingOperationsExcluded: boolean
}

// Only an authenticated caller may confirm or replay a request. Fresh requests
// also need an observational read of the currently authorized exact candidate.
// The persistent directory, journal and stable lock inode must be provisioned
// separately. This path cannot establish persistence, enroll or reconcile slots.
export async function stageForkUpdate({
	directory,
	confirmation,
	candidate,
	installed,
}: {
	directory: string
	confirmation: Confirmation
	candidate?: ForkCandidateInput
	installed?: {
		enrolledProfile: EnrolledForkProfile
		readPreflight: () => Promise<StagePreflight | undefined>
	}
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

		if (!candidate || !installed) throw new Error('The candidate or installed fork update authority is unavailable')

		const {opened, snapshot, policySha256, layout, sources} = await openVerifiedForkUpdate(installed.enrolledProfile, {
			...candidate,
			spoolDirectory: path.join(directory, 'spool'),
		})
		try {
			const preflight = await installed.readPreflight()
			if (
				preflight?.persistenceVerified !== true ||
				preflight.targetVerified !== true ||
				preflight.competingOperationsExcluded !== true
			) {
				throw new Error('Fork update preflight is unavailable for this target')
			}
			if (preflight.freshPolicySha256 !== policySha256) {
				throw new Error('The verified fork policy snapshot was not qualified as current')
			}

			const {source, targetSlot, contextSha256} = preflight
			const sourceSlot = source.slot
			if (
				preflight.layout !== layout ||
				!sources.some(
					({kind, version, build}) => kind === source.kind && version === source.version && build === source.build,
				) ||
				!semver.gt(snapshot.release, source.version)
			) {
				throw new Error('The installed source build or layout is incompatible with the fork release')
			}
			const {bootFlow, activeGroup, defaultGroup} = (await readRugixBoot()) ?? {}
			if (
				bootFlow !== 'grub' ||
				activeGroup !== sourceSlot ||
				defaultGroup !== activeGroup ||
				!((activeGroup === 'a' && targetSlot === 'b') || (activeGroup === 'b' && targetSlot === 'a'))
			) {
				throw new Error('The boot groups do not match the preflight source and target')
			}

			const {name, sha256, bundleHash} = snapshot.artifact
			const authorized = candidateSchema.parse({
				release: snapshot.release,
				manifestSha256: snapshot.manifestSha256,
				bundle: {name, sha256, bundleHash},
				sourceSlot,
				targetSlot,
				contextSha256,
				policySha256,
			})
			if (JSON.stringify(authorized) !== JSON.stringify(request.candidate)) {
				throw new Error('The fork update confirmation no longer matches the authorized candidate')
			}

			await assertVerifiedLocalBundleIdentity(opened)
			const reservation = {version: 1, generation: receipt.generation, confirmation: request} as const
			await saveForkUpdateJournal(directory, {...reservation, phase: 'reserved'})
			await installOpenedLocalBundle(opened, undefined, lock)
			// This records adapter exit. The trial stays fenced pending boot and slot readback.
			await saveForkUpdateJournal(directory, {...reservation, phase: 'adapter-returned'})
			return receipt
		} finally {
			await opened.file.close()
		}
	} finally {
		await lock.close()
	}
}
