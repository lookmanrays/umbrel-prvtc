import {mkdtemp, readFile, readdir, realpath, rm, stat, writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

import {execa} from 'execa'
import {afterEach, beforeEach, describe, expect, test} from 'vitest'

const entrypoint = fileURLToPath(new URL('../../cli.ts', import.meta.url))
const runtimeModules = [
	'../../index.ts',
	'../cli-client.ts',
	'../blacklist-uas/blacklist-uas.ts',
	'./stage-fork-update.ts',
	'./install-release.ts',
	'./rugix.ts',
].map((name) => new URL(name, import.meta.url).href)
// Fail the real CLI process before evaluating any daemon or update-effect imports.
const importGuard = `data:text/javascript,${encodeURIComponent(`
	import {registerHooks} from 'node:module'
	const runtimeModules = ${JSON.stringify(runtimeModules)}
	registerHooks({
		load(url, context, nextLoad) {
			if (runtimeModules.includes(url)) throw new Error('Status loaded an update runtime module')
			return nextLoad(url, context)
		}
	})
`)}`

const runForkUpdate = (...args: string[]) =>
	execa(process.execPath, ['--import', importGuard, entrypoint, 'fork-update', ...args], {reject: false, timeout: 5000})
const runStatus = (directory: string) => runForkUpdate('status', '--journal-directory', directory)

const unavailable = {
	version: 1,
	journalPhase: 'unavailable',
	reconciliationRequired: true,
	installedState: 'unverified',
}

test('requires a namespace and a supported read-only command', async () => {
	for (const result of await Promise.all([
		runForkUpdate('status'),
		runStatus('relative-path'),
		runForkUpdate('unknown'),
	])) {
		expect(result.exitCode, result.stderr).toBe(1)
		expect(result.stderr).toContain('umbreld fork-update status --journal-directory')
		expect(result.stdout).toBe('')
	}
})

test.skipIf(process.platform === 'linux')('reports unavailable on an unsupported platform', async () => {
	const result = await runStatus(os.tmpdir())
	expect(result.exitCode, result.stderr).toBe(1)
	expect(JSON.parse(result.stdout)).toEqual(unavailable)
})

describe.skipIf(process.platform !== 'linux')('protected standalone journal status', () => {
	const ready = {version: 1, generation: 7, phase: 'ready'}
	const confirmation = {
		version: 1,
		action: 'stage',
		generation: 7,
		requestId: '4a719891-a808-4977-b7ea-6aedded824b2',
		candidate: {
			release: '2.1.1+example',
			manifestSha256: '11'.repeat(32),
			bundle: {
				name: 'synthetic.update',
				sha256: '22'.repeat(32),
				bundleHash: `sha512-256:${'33'.repeat(32)}`,
			},
			sourceSlot: 'a',
			targetSlot: 'b',
			contextSha256: '44'.repeat(32),
			policySha256: '55'.repeat(32),
		},
	}
	let directory: string
	let journalPath: string

	beforeEach(async () => {
		directory = await mkdtemp(path.join(await realpath(os.tmpdir()), 'fork-update-status-'))
		journalPath = path.join(directory, 'stage.json')
	})

	afterEach(async () => {
		await rm(directory, {force: true, recursive: true})
	})

	test.each([
		{phase: 'ready', journal: ready, status: {journalPhase: 'ready', generation: 7, reconciliationRequired: false}},
		...['reserved', 'adapter-returned'].map((phase) => ({
			phase,
			journal: {version: 1, generation: 8, phase, confirmation},
			status: {journalPhase: phase, generation: 8, reconciliationRequired: true, requestId: confirmation.requestId},
		})),
	])('reports $phase without touching the journal or lock', async ({journal, status}) => {
		const text = JSON.stringify(journal)
		await writeFile(journalPath, text, {mode: 0o600})
		const original = await stat(journalPath)
		const result = await runStatus(directory)
		expect(result.exitCode, result.stderr).toBe(0)
		expect(JSON.parse(result.stdout)).toEqual({version: 1, installedState: 'unverified', ...status})
		expect(await readdir(directory)).toEqual(['stage.json'])
		expect(await readFile(journalPath, 'utf8')).toBe(text)
		expect(await stat(journalPath)).toMatchObject({
			ino: original.ino,
			mtimeMs: original.mtimeMs,
			ctimeMs: original.ctimeMs,
		})
	})

	test('holds when the journal is missing or fails the stage generation invariant', async () => {
		const absent = await runStatus(directory)
		expect(absent.exitCode, absent.stderr).toBe(1)
		expect(JSON.parse(absent.stdout)).toEqual(unavailable)
		expect(await readdir(directory)).toEqual([])

		const invalid = JSON.stringify({version: 1, generation: 9, phase: 'reserved', confirmation})
		await writeFile(journalPath, invalid, {mode: 0o600})
		const result = await runStatus(directory)
		expect(result.exitCode, result.stderr).toBe(1)
		expect(JSON.parse(result.stdout)).toEqual(unavailable)
		expect(await readFile(journalPath, 'utf8')).toBe(invalid)
		expect(await readdir(directory)).toEqual(['stage.json'])
	})

	test('holds when the journal is readable but not private', async () => {
		await writeFile(journalPath, JSON.stringify(ready), {mode: 0o644})
		const result = await runStatus(directory)
		expect(result.exitCode, result.stderr).toBe(1)
		expect(JSON.parse(result.stdout)).toEqual(unavailable)
		expect(await readdir(directory)).toEqual(['stage.json'])
	})
})
