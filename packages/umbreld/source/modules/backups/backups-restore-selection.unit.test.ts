import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'

import fse from 'fs-extra'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'

import {BACKUP_RESTORE_FIRST_START_FLAG} from '../../constants.ts'
import type Umbreld from '../../index.ts'
import {OWNER_ACCOUNT_ID} from '../auth/auth.ts'
import type {Context} from '../server/trpc/context.ts'
import {requireWholeInstallActivation} from '../startup-migrations/whole-install.ts'
import Backups from './backups.ts'
import routes from './routes.ts'

const {getSystemDiskUsage, reboot, setSystemStatus, copyWithProgress, runCommand} = vi.hoisted(() => ({
	getSystemDiskUsage: vi.fn(),
	reboot: vi.fn(),
	setSystemStatus: vi.fn(),
	copyWithProgress: vi.fn(),
	runCommand: vi.fn(),
}))
vi.mock('../system/system.ts', () => ({getSystemDiskUsage, reboot}))
vi.mock('../system/routes.ts', () => ({setSystemStatus}))
vi.mock('../utilities/copy-with-progress.ts', () => ({copyWithProgress}))
vi.mock('execa', async (importOriginal) => ({...(await importOriginal<typeof import('execa')>()), execa: runCommand}))
vi.mock('../startup-migrations/whole-install.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../startup-migrations/whole-install.ts')>()),
	requireWholeInstallActivation: vi.fn(),
}))

const repositoryId = 'repository'
const startTime = '2026-01-02T03:04:05Z'
const mountName = new Date(startTime).toISOString()
const first = {
	id: 'e98051cf11a18534195b44e169f715f3',
	startTime,
	stats: {totalSize: 64},
	source: {host: 'fixture-host', userName: 'fixture-user', path: '/work/source'},
	rootEntry: {type: 'd', obj: 'ka4a0a136f4df3bef76263a572f3d570b'},
}
const second = {
	...first,
	id: 'dd6cf42e6444578ae6ee888d9bfe00fd',
	rootEntry: {type: 'd', obj: 'k755668a2feb5899caa53c0cd158345a3'},
}
const older = {...first, id: 'existing-browse', startTime: '2026-01-01T03:04:05Z'}
const listCommand = ['snapshot', 'list', '--json']
const backupId = (snapshot: {id: string}) => `${repositoryId}:${snapshot.id}`
const snapshotsJson = (snapshots: unknown[]) => ({stdout: JSON.stringify(snapshots), stderr: '', exitCode: 0})

function deferred<T = void>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((done) => (resolve = done))
	return {promise, resolve}
}

let fixture: string

beforeEach(async () => {
	// Keep exercising the deferred restore implementation for its future release.
	vi.mocked(requireWholeInstallActivation).mockReset()
	fixture = await mkdtemp(path.join(tmpdir(), 'umbrel-restore-selection-'))
	vi.stubEnv('UMBRELD_RESTORE_SKIP_REBOOT', 'true')
	getSystemDiskUsage.mockReset().mockResolvedValue({available: 10 * 1024 ** 3})
	reboot.mockReset()
	setSystemStatus.mockReset()
	copyWithProgress
		.mockReset()
		.mockImplementation((source: string, destination: string) => fse.copy(source, destination))
	runCommand.mockReset().mockImplementation(async (command: string, args: string[]) => {
		if (command !== 'mount' || args[0] !== '--bind') throw new Error(`Unexpected fixture command: ${command}`)
		await fse.copy(args[1], args[2])
	})
})

afterEach(async () => {
	vi.unstubAllEnvs()
	await rm(fixture, {recursive: true, force: true})
})

function createRestoreFixture() {
	const emit = vi.fn()
	const stop = vi.fn(async () => {})
	const validatePrincipal = vi.fn(async () => {})
	const umbreld = {
		dataDirectory: fixture,
		logger: {createChildLogger: () => ({log: vi.fn(), verbose: vi.fn(), error: vi.fn()})},
		files: {getBaseDirectory: () => path.join(fixture, 'Backups')},
		store: {get: async () => [{id: repositoryId, path: '/fixture-repository'}]},
		eventBus: {emit},
		auth: {validatePrincipal},
		stop,
	}
	const backups = new Backups(umbreld as unknown as Umbreld)
	const list = vi.fn(async () => snapshotsJson([first, second, older]))
	const unmountAll = vi.spyOn(backups, 'unmountAll').mockResolvedValue()
	const repository = vi.spyOn(backups, 'repository').mockImplementation(async (_repositoryId, flags = []) => {
		if (flags[0] === 'snapshot') return (await list()) as Awaited<ReturnType<Backups['repository']>>
		if (flags[0] !== 'mount') throw new Error(`Unexpected fixture command: ${flags[0]}`)

		await fse.outputFile(path.join(flags[2], 'home', 'fixture.txt'), flags[1])
		await fse.ensureDir(path.join(flags[2], 'app-data'))
		// The native mount command stays open while serving the mount.
		return new Promise<never>(() => {})
	})

	const caller = (onboarding = false) =>
		routes.createCaller({
			umbreld: {...umbreld, backups},
			transport: 'ws',
			principal: onboarding ? undefined : {sessionId: 'owner-session', accountId: OWNER_ACCOUNT_ID, actor: 'account'},
			user: {exists: async () => !onboarding},
			logger: {verbose: vi.fn()},
			dangerouslyBypassAuthentication: false,
		} as unknown as Context)

	return {caller, list, repository, unmountAll, emit, stop, validatePrincipal}
}

test.each([false, true])(
	'R2 refuses whole restore and preserves mounted backup browsing (onboarding: %s)',
	async (onboarding) => {
		const policy = await vi.importActual<typeof import('../startup-migrations/whole-install.ts')>(
			'../startup-migrations/whole-install.ts',
		)
		vi.mocked(requireWholeInstallActivation).mockImplementation(policy.requireWholeInstallActivation)
		const {caller, repository, unmountAll, emit, stop} = createRestoreFixture()
		const browse = await caller().mountBackup({backupId: backupId(older)})
		const browseFile = path.join(fixture, 'Backups', browse, 'Home', 'fixture.txt')
		const scratch = path.join(fixture, '.temporary-migration', 'sentinel')
		await fse.outputFile(scratch, 'existing staging')
		const client = caller(onboarding)
		const before = await client.restoreStatus()
		repository.mockClear()
		runCommand.mockClear()

		await expect(client.restoreBackup({backupId: backupId(first)})).rejects.toThrow('[whole-install-deferred]')

		await expect(client.restoreStatus()).resolves.toEqual(before)
		await expect(fse.readFile(scratch, 'utf8')).resolves.toBe('existing staging')
		await expect(fse.readFile(browseFile, 'utf8')).resolves.toBe(older.id)
		await expect(fse.pathExists(path.join(fixture, 'import'))).resolves.toBe(false)
		expect(repository).not.toHaveBeenCalled()
		expect(getSystemDiskUsage).not.toHaveBeenCalled()
		expect(setSystemStatus).not.toHaveBeenCalled()
		expect(emit).not.toHaveBeenCalled()
		expect(unmountAll).not.toHaveBeenCalled()
		expect(runCommand).not.toHaveBeenCalled()
		expect(copyWithProgress).not.toHaveBeenCalled()
		expect(stop).not.toHaveBeenCalled()
		expect(reboot).not.toHaveBeenCalled()
	},
)

test.each([
	{label: 'owner', onboarding: false, snapshot: first},
	{label: 'onboarding', onboarding: true, snapshot: second},
])('restores the exact equal-time manifest through the $label route', async ({onboarding, snapshot}) => {
	const {caller, repository, validatePrincipal} = createRestoreFixture()
	const client = caller(onboarding)

	await expect(client.listBackups({repositoryId})).resolves.toEqual(
		[older, first, second].map((item) => ({
			id: backupId(item),
			time: Date.parse(item.startTime),
			size: item.stats.totalSize,
		})),
	)
	expect(repository).toHaveBeenCalledTimes(1)
	expect(repository).toHaveBeenCalledWith(repositoryId, listCommand)
	repository.mockClear()
	validatePrincipal.mockClear()

	await expect(client.restoreBackup({backupId: backupId(snapshot)})).resolves.toBeUndefined()
	expect(validatePrincipal).toHaveBeenCalledTimes(onboarding ? 0 : 1)
	expect(repository.mock.calls).toEqual([
		[repositoryId, listCommand],
		[repositoryId, listCommand],
		[
			repositoryId,
			['mount', snapshot.id, path.join(fixture, 'backup-mounts', mountName)],
			{bypassQueue: true, sandbox: false},
		],
	])
	await expect(fse.readFile(path.join(fixture, 'import', 'home', 'fixture.txt'), 'utf8')).resolves.toBe(snapshot.id)
	await expect(fse.pathExists(path.join(fixture, 'import', BACKUP_RESTORE_FIRST_START_FLAG))).resolves.toBe(true)
	await expect(client.restoreStatus()).resolves.toMatchObject({running: false, progress: 100, error: false})
	expect(reboot).not.toHaveBeenCalled()
})

test.each([
	{label: 'root changed', selection: [{...first, rootEntry: second.rootEntry}], error: 'backup-selection-changed'},
	{
		label: 'source changed',
		selection: [{...first, source: {...first.source, host: 'other-fixture'}}],
		error: 'backup-selection-changed',
	},
	{label: 'root missing', selection: [{...first, rootEntry: undefined}], error: 'backup-selection-invalid'},
	{label: 'duplicate manifest', selection: [first, first], error: 'backup-selection-ambiguous'},
	{label: 'manifest disappeared', selection: [], error: 'not-found'},
])('refuses restore before any effects when the $label', async ({selection, error}) => {
	const {caller, list, repository, unmountAll, emit, stop} = createRestoreFixture()
	const owner = caller()
	const browse = await owner.mountBackup({backupId: backupId(older)})
	expect(browse).toBe(new Date(older.startTime).toISOString())
	const browseFile = path.join(fixture, 'Backups', browse, 'Home', 'fixture.txt')
	const scratch = path.join(fixture, '.temporary-migration', 'sentinel')
	await fse.outputFile(scratch, 'existing staging')
	const before = await owner.restoreStatus()
	repository.mockClear()
	runCommand.mockClear()
	list
		.mockResolvedValueOnce(snapshotsJson([first, second, older]))
		.mockResolvedValueOnce(snapshotsJson([...selection, second, older]))

	await expect(owner.restoreBackup({backupId: backupId(first)})).rejects.toThrow(`[${error}]`)

	expect(repository.mock.calls).toEqual([
		[repositoryId, listCommand],
		[repositoryId, listCommand],
	])
	await expect(owner.restoreStatus()).resolves.toEqual(before)
	await expect(fse.readFile(scratch, 'utf8')).resolves.toBe('existing staging')
	await expect(fse.readFile(browseFile, 'utf8')).resolves.toBe(older.id)
	expect(setSystemStatus).not.toHaveBeenCalled()
	expect(emit).not.toHaveBeenCalled()
	expect(unmountAll).not.toHaveBeenCalled()
	expect(runCommand).not.toHaveBeenCalled()
	expect(copyWithProgress).not.toHaveBeenCalled()
	expect(stop).not.toHaveBeenCalled()
	expect(reboot).not.toHaveBeenCalled()
})

test('rechecks busy after the second listing while another restore owns staging', async () => {
	const {caller, list, repository, unmountAll} = createRestoreFixture()
	const owner = caller()
	const delayedListing = deferred<ReturnType<typeof snapshotsJson>>()
	const listingStarted = deferred()
	const copyStarted = deferred()
	const finishCopy = deferred()
	list
		.mockImplementationOnce(async () => snapshotsJson([first, second]))
		.mockImplementationOnce(() => {
			listingStarted.resolve()
			return delayedListing.promise
		})
	copyWithProgress.mockImplementationOnce(async () => {
		copyStarted.resolve()
		await finishCopy.promise
	})
	const waiting = owner.restoreBackup({backupId: backupId(first)})
	const refusal = expect(waiting).rejects.toThrow('[in-progress]')
	await listingStarted.promise
	const admitted = owner.restoreBackup({backupId: backupId(second)})
	await copyStarted.promise
	try {
		delayedListing.resolve(snapshotsJson([first, second]))
		await refusal
		await expect(owner.restoreStatus()).resolves.toMatchObject({running: true, backupId: backupId(second)})
		expect(repository.mock.calls.filter(([, flags]) => flags?.[0] === 'mount')).toHaveLength(1)
		expect(unmountAll).not.toHaveBeenCalled()
	} finally {
		finishCopy.resolve()
		await admitted
	}
})
