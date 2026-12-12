import path from 'node:path'
import process from 'node:process'

import {readForkUpdateJournal} from './fork-update-journal.ts'

async function writeLine(stream: NodeJS.WriteStream, line: string) {
	await new Promise<void>((resolve, reject) => {
		stream.write(`${line}\n`, (error) => (error ? reject(error) : resolve()))
	})
}

export async function forkUpdateStatusCli(args: string[]) {
	const [command, flag, directory] = args
	if (args.length !== 3 || command !== 'status' || flag !== '--journal-directory' || !path.isAbsolute(directory)) {
		await writeLine(process.stderr, 'Usage: umbreld fork-update status --journal-directory <absolute path>')
		return 1
	}

	// Observe one snapshot from the atomic journal. The writer owns the lock.
	// Installed boot state requires independent readback.
	const journal = await readForkUpdateJournal(directory).catch(() => undefined)
	const status = {
		version: 1,
		journalPhase: journal?.phase ?? 'unavailable',
		reconciliationRequired: journal?.phase !== 'ready',
		installedState: 'unverified',
		...(journal && {generation: journal.generation}),
		...(journal && journal.phase !== 'ready' && {requestId: journal.confirmation.requestId}),
	}
	await writeLine(process.stdout, JSON.stringify(status))
	return journal ? 0 : 1
}
