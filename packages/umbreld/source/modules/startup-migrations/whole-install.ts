import {lstat} from 'node:fs/promises'
import path from 'node:path'

import {BACKUP_RESTORE_FIRST_START_FLAG} from '../../constants.ts'
import {inspectNativeInstallationBacking, NATIVE_DATA_DIRECTORY} from '../system/native-trial-storage.ts'

// R2 defers whole-install activation until the current-state and recovery checks are available.
export const wholeInstallActivationDeferred = true
export const PREPARED_INSTALL_DIRECTORY = 'import'
export const WHOLE_INSTALL_STAGING_DIRECTORY = '.temporary-migration'

export function displacedInstallPath(dataDirectory: string) {
	return `${dataDirectory}-import-temp`
}

export function requireWholeInstallActivation() {
	if (wholeInstallActivationDeferred) {
		throw new Error(
			'[whole-install-deferred] Whole-install restore and Migration Assistant are unavailable in R2. You can still recover individual files into a separate location.',
		)
	}
}

async function optionalEntry(filename: string) {
	try {
		return await lstat(filename)
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
	}
}

type StartupConsumer = 'service' | 'diagnostics' | 'credentials' | 'docker'

export async function assertCleanWholeInstallState(dataDirectory: string, consumer: StartupConsumer = 'service') {
	if (!wholeInstallActivationDeferred) return

	const markers = [
		displacedInstallPath(dataDirectory),
		path.join(dataDirectory, PREPARED_INSTALL_DIRECTORY),
		path.join(dataDirectory, WHOLE_INSTALL_STAGING_DIRECTORY),
		path.join(dataDirectory, BACKUP_RESTORE_FIRST_START_FLAG),
	]
	let pending: string | undefined
	let backing: Awaited<ReturnType<typeof inspectNativeInstallationBacking>> | undefined
	try {
		if (dataDirectory === NATIVE_DATA_DIRECTORY) backing = await inspectNativeInstallationBacking(consumer === 'docker')
		// A fresh install can lack the data directory. Its parent must be observable,
		// and a symlink or another unexpected entry cannot stand in for the live tree.
		const parent = await lstat(path.dirname(dataDirectory))
		const live = await optionalEntry(dataDirectory)
		if (!parent.isDirectory() || (live && !live.isDirectory())) throw new Error('Unexpected installation directory')
		for (const marker of markers) {
			// lstat treats dangling links as present and rejects inspection failures.
			if (await optionalEntry(marker)) {
				pending = path.basename(marker)
				break
			}
		}
	} catch (cause) {
		throw new Error('[whole-install-state-unverified] Cannot verify the installation state. Startup is held.', {cause})
	}
	if (pending) {
		throw new Error(
			`[whole-install-pending] Found ${pending}. R2 holds startup and preserves existing installation data.`,
		)
	}
	if (backing === 'data-recovery' && consumer === 'service') {
		throw new Error('[whole-install-state-unverified] Ordinary startup is held while native storage is in recovery.')
	}
	return backing
}

if (import.meta.main) {
	const consumer = process.argv[2]
	try {
		if (consumer !== 'service' && consumer !== 'diagnostics' && consumer !== 'credentials' && consumer !== 'docker') {
			throw new Error('Unknown startup consumer')
		}
		const backing = await assertCleanWholeInstallState(NATIVE_DATA_DIRECTORY, consumer)
		// Credential callers distinguish verified RAM from the ordinary persistent settings path.
		if (consumer === 'credentials' && backing === 'data-recovery') process.exitCode = 3
	} catch (error) {
		console.error((error as Error).message)
		// An expected systemd ExecCondition refusal skips the start without restart.
		// Credential callers distinguish a deliberate refusal from a Node startup fault.
		process.exitCode = 2
	}
}
