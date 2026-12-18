import type {BigIntStats} from 'node:fs'
import {mkdtemp, readlink, readdir, rm, symlink, writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import fse from 'fs-extra'
import {AbortError} from 'p-retry'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'

import Umbreld from '../../index.ts'
import {BACKUP_RESTORE_FIRST_START_FLAG} from '../../constants.ts'
import appEnvironment from '../apps/legacy-compat/app-environment.ts'
import {readRugixBoot} from '../update/rugix.ts'
import {assertCleanWholeInstallState, displacedInstallPath} from '../startup-migrations/whole-install.ts'
import {NATIVE_DATA_DIRECTORY} from './native-trial-storage.ts'
import {commitOsPartition, reboot} from './system.ts'

const {findMount, overlayMarker, statPath, stateDirectory, realStat, rugixMarker, nativeEntries} = vi.hoisted(() => ({
	findMount: vi.fn(),
	rugixMarker: vi.fn(),
	overlayMarker: vi.fn(),
	statPath: vi.fn(),
	stateDirectory: vi.fn(),
	realStat: {fn: undefined as typeof import('node:fs/promises').stat | undefined},
	nativeEntries: new Map<string, BigIntStats | undefined>(),
}))
vi.mock('drivelist', () => ({list: vi.fn(async () => [])}))
vi.mock('node-pty', () => ({spawn: vi.fn()}))
vi.mock('execa', async (importOriginal) => ({
	...(await importOriginal<typeof import('execa')>()),
	$: findMount,
}))
vi.mock('node:fs/promises', async (importOriginal) => {
	const fs = await importOriginal<typeof import('node:fs/promises')>()
	realStat.fn = fs.stat
	return {
		...fs,
		access: (name: string) => {
			if (name === '/run/rugix/state/.rugix/overlay-fallback-error.log') return overlayMarker()
			if (name === '/etc/rugix/system.toml' || name === '/run/rugix') return rugixMarker(name)
			return fs.access(name)
		},
		stat: (...args: Parameters<typeof fs.stat>) => statPath(...args),
		lstat: (name: string, options?: Parameters<typeof fs.lstat>[1]) => {
			if (name === '/data/umbrel-os') return stateDirectory()
			if (nativeEntries.has(name)) {
				const entry = nativeEntries.get(name)
				if (entry) return Promise.resolve(entry)
				return Promise.reject(Object.assign(new Error('Missing fixture entry'), {code: 'ENOENT'}))
			}
			return fs.lstat(name, options)
		},
	}
})
vi.mock('../apps/legacy-compat/app-environment.ts', () => ({default: vi.fn()}))
vi.mock('../update/rugix.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../update/rugix.ts')>()),
	readRugixBoot: vi.fn(),
}))
vi.mock('./system.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('./system.ts')>()),
	commitOsPartition: vi.fn(async () => true),
	reboot: vi.fn(async () => true),
	setupPiCpuGovernor: vi.fn(),
	enlargeRunInRecoveryMode: vi.fn(),
	restoreHostname: vi.fn(),
	restoreWiFi: vi.fn(),
	restoreStaticIp: vi.fn(),
	waitForSystemTime: vi.fn(),
}))
vi.mock('./factory-reset.ts', () => ({cleanupFactoryResetBackups: vi.fn()}))
vi.mock('./ssh.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('./ssh.ts')>()),
	readWhatSshGoesBy: vi.fn(async () => undefined),
}))

const trial = {bootFlow: 'grub', activeGroup: 'b', defaultGroup: 'a'}
const rugixData = '/run/rugix/mounts/data'
const stateProfile = rugixData + '/state/default'
const persistedOsState = stateProfile + '/persist/data/umbrel-os'
const rootOverlay = {stdout: `overlay rw,upperdir=${stateProfile}/overlay/b,lowerdir=/run/rugix/mounts/system`}
function mountOptions(options: string) {
	findMount.mockReset().mockImplementation(async (_command: TemplateStringsArray, target?: string) => ({
		stdout: target === rugixData ? options : target === '/var/lib/docker' ? 'rw' : rootOverlay.stdout,
	}))
}
let mountedDirectory: Awaited<ReturnType<NonNullable<typeof realStat.fn>>>
let dataDirectory: string
let umbreld: Umbreld

beforeEach(async () => {
	vi.clearAllMocks()
	nativeEntries.clear()
	dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'umbrel-native-trial-'))
	mountedDirectory = await realStat.fn!(dataDirectory, {bigint: true})
	umbreld = new Umbreld({dataDirectory, logLevel: 'silent'})
	mountOptions('ext4 rw,relatime')
	statPath.mockReset().mockImplementation(async (name: string) => {
		if (
			[
				dataDirectory,
				rugixData,
				persistedOsState + '/home/umbrel/umbrel',
				'/var/lib/docker',
				persistedOsState + '/var/lib/docker',
			].includes(name)
		)
			return mountedDirectory
		throw new Error(`Unexpected stat: ${name}`)
	})
	rugixMarker.mockReset().mockRejectedValue(Object.assign(new Error('No Rugix marker'), {code: 'ENOENT'}))
	stateDirectory.mockReset().mockResolvedValue({isDirectory: () => true})
	overlayMarker.mockReset().mockRejectedValue(Object.assign(new Error('No fallback'), {code: 'ENOENT'}))
	vi.mocked(readRugixBoot).mockReset().mockResolvedValue(trial)

	// Use the daemon's startup entry point. Stub services that would touch the
	// host, while keeping the storage gate and its disposable write probe real.
	const noop = async () => {}
	vi.spyOn(umbreld.migration, 'start').mockResolvedValue({reboot: false, failed: false})
	vi.spyOn(umbreld.store, 'get').mockResolvedValue(true as never)
	vi.spyOn(umbreld.auth, 'start').mockImplementation(noop)
	vi.spyOn(umbreld.hardware.thunderbolt, 'reconcile').mockImplementation(noop)
	vi.spyOn(umbreld.lanIngress, 'start').mockImplementation(noop)
	vi.spyOn(umbreld.files.cloud, 'restoreProtectionState').mockResolvedValue({} as never)
	vi.spyOn(umbreld.user, 'start').mockImplementation(noop)
	vi.spyOn(umbreld.user, 'finishPendingDeletions').mockImplementation(noop)
	vi.spyOn(umbreld.files, 'start').mockImplementation(noop)
	vi.spyOn(umbreld.hardware, 'start').mockImplementation(noop)
	vi.spyOn(umbreld.hardware.raid, 'checkRaidMountFailure').mockResolvedValue(false)
	vi.spyOn(umbreld.apps, 'start').mockResolvedValue(true)
	vi.spyOn(umbreld.appStore, 'start').mockImplementation(noop)
	vi.spyOn(umbreld.dbus, 'start').mockImplementation(noop)
	vi.spyOn(umbreld.server, 'start').mockResolvedValue(umbreld.server)
	vi.spyOn(umbreld.systemNg, 'start').mockImplementation(noop)
	vi.spyOn(umbreld.update, 'start').mockImplementation(noop)
	vi.spyOn(umbreld.photos, 'start').mockImplementation(noop)
	vi.spyOn(umbreld.search, 'start').mockImplementation(noop)
	vi.spyOn(umbreld.machines, 'start').mockImplementation(noop)
	vi.spyOn(umbreld.backups, 'start').mockImplementation(noop)
	vi.spyOn(umbreld.mcp, 'start').mockImplementation(noop)
})

afterEach(async () => {
	vi.restoreAllMocks()
	await rm(dataDirectory, {recursive: true, force: true})
})

test.each(['ext4', 'zfs'])('commits after required %s startup and removes the probe', async (filesystem) => {
	mountOptions(`${filesystem} rw,relatime`)
	vi.mocked(umbreld.apps.start).mockImplementationOnce(async () => {
		expect(commitOsPartition).not.toHaveBeenCalled()
		return true
	})
	await umbreld.start()

	expect(vi.mocked(commitOsPartition).mock.calls).toEqual([[umbreld]])
	expect(findMount).toHaveBeenCalledTimes(6)
	expect(await readdir(dataDirectory)).toEqual([])
})

test.each(['import', '.temporary-migration', BACKUP_RESTORE_FIRST_START_FLAG, 'displaced'])(
	'holds startup and preserves a dangling %s entry before any writer runs',
	async (name) => {
		const marker = name === 'displaced' ? displacedInstallPath(dataDirectory) : path.join(dataDirectory, name)
		try {
			await symlink('unavailable-target', marker)
			await expect(umbreld.start()).rejects.toThrow('[whole-install-pending]')
			expect(readRugixBoot).not.toHaveBeenCalled()
			expect(umbreld.migration.start).not.toHaveBeenCalled()
			expect(umbreld.auth.start).not.toHaveBeenCalled()
			expect(umbreld.lanIngress.start).not.toHaveBeenCalled()
			await expect(readlink(marker)).resolves.toBe('unavailable-target')
		} finally {
			await rm(marker, {force: true})
		}
	},
)

test('holds startup if the live installation directory has an unexpected shape', async () => {
	await rm(dataDirectory, {recursive: true})
	await writeFile(dataDirectory, 'unexpected')

	await expect(umbreld.start()).rejects.toThrow('[whole-install-state-unverified]')
	expect(umbreld.auth.start).not.toHaveBeenCalled()
})

test('allows an absent data directory under an observable parent for clean installation', async () => {
	await expect(assertCleanWholeInstallState(path.join(dataDirectory, 'new-installation'))).resolves.toBeUndefined()
})

const nativeParent = path.dirname(NATIVE_DATA_DIRECTORY)
const retainedParent = `${persistedOsState}/home/umbrel`
const retainedInstallation = `${retainedParent}/umbrel`
const mountFailure = `${rugixData}/.rugix/data-mount-error.log`

function nativeInstallation(group: string) {
	const directory = mountedDirectory as BigIntStats
	const installation = Object.assign(Object.create(directory), {ino: directory.ino + 1n}) as BigIntStats
	umbreld.dataDirectory = NATIVE_DATA_DIRECTORY
	vi.mocked(readRugixBoot).mockResolvedValue({bootFlow: 'grub', activeGroup: group, defaultGroup: group})
	nativeEntries.set(nativeParent, directory)
	nativeEntries.set(retainedParent, directory)
	nativeEntries.set(NATIVE_DATA_DIRECTORY, installation)
	nativeEntries.set(retainedInstallation, installation)
	nativeEntries.set('/var/lib/docker', directory)
	nativeEntries.set(`${persistedOsState}/var/lib/docker`, directory)
	for (const marker of [
		mountFailure,
		displacedInstallPath(NATIVE_DATA_DIRECTORY),
		`${NATIVE_DATA_DIRECTORY}/import`,
		`${NATIVE_DATA_DIRECTORY}/.temporary-migration`,
		`${NATIVE_DATA_DIRECTORY}/${BACKUP_RESTORE_FIRST_START_FLAG}`,
	]) {
		nativeEntries.set(marker, undefined)
	}
	return directory
}

test.each(['a', 'b'])(
	'holds committed native group %s when a different parent hides retained pending state',
	async (group) => {
		const directory = nativeInstallation(group)
		nativeEntries.set(nativeParent, Object.assign(Object.create(directory), {ino: directory.ino + 2n}))
		nativeEntries.set(`${retainedInstallation}/import`, directory)

		await expect(umbreld.start()).rejects.toThrow('[whole-install-state-unverified]')
		await expect(assertCleanWholeInstallState(NATIVE_DATA_DIRECTORY)).rejects.toThrow(
			'[whole-install-state-unverified]',
		)
		expect(umbreld.auth.start).not.toHaveBeenCalled()
		expect(umbreld.migration.start).not.toHaveBeenCalled()
	},
)

test('holds committed native startup when the data mount is absent', async () => {
	nativeInstallation('b')
	findMount.mockRejectedValue(new Error('No matching mount'))

	await expect(umbreld.start()).rejects.toThrow('[whole-install-state-unverified]')
	expect(umbreld.auth.start).not.toHaveBeenCalled()
})

test('holds when only one native installation entry is absent under matching parents', async () => {
	nativeInstallation('a')
	nativeEntries.set(NATIVE_DATA_DIRECTORY, undefined)

	await expect(assertCleanWholeInstallState(NATIVE_DATA_DIRECTORY)).rejects.toThrow('[whole-install-state-unverified]')
})

test('admits a committed native start without a trial write probe when both live entries are absent', async () => {
	nativeInstallation('b')
	nativeEntries.set(NATIVE_DATA_DIRECTORY, undefined)
	nativeEntries.set(retainedInstallation, undefined)

	await expect(umbreld.start()).resolves.toBeUndefined()
	expect(findMount).toHaveBeenCalledOnce()
	expect(umbreld.auth.start).toHaveBeenCalledOnce()
	expect(commitOsPartition).not.toHaveBeenCalled()
})

test('limits verified RAM startup to diagnostics and independent credentials', async () => {
	const directory = nativeInstallation('b')
	nativeEntries.set(mountFailure, Object.assign(Object.create(directory), {isFile: () => true}))
	mountOptions('tmpfs rw,relatime')

	await expect(assertCleanWholeInstallState(NATIVE_DATA_DIRECTORY)).rejects.toThrow('Ordinary startup is held')
	await expect(assertCleanWholeInstallState(NATIVE_DATA_DIRECTORY, 'credentials')).resolves.toBe('data-recovery')
	await expect(assertCleanWholeInstallState(NATIVE_DATA_DIRECTORY, 'docker')).resolves.toBe('data-recovery')
	await expect(umbreld.start()).resolves.toBeUndefined()
	expect(umbreld.server.start).toHaveBeenCalledOnce()
	expect(umbreld.migration.start).not.toHaveBeenCalled()
	expect(umbreld.apps.start).not.toHaveBeenCalled()
})

test.each(['service', 'diagnostics', 'credentials', 'docker'] as const)(
	'holds the %s consumer when the live install has pending state',
	async (consumer) => {
		const directory = nativeInstallation('b')
		await expect(assertCleanWholeInstallState(NATIVE_DATA_DIRECTORY, consumer)).resolves.toBe('persistent')
		nativeEntries.set(`${NATIVE_DATA_DIRECTORY}/import`, directory)
		await expect(assertCleanWholeInstallState(NATIVE_DATA_DIRECTORY, consumer)).rejects.toThrow(
			'[whole-install-pending]',
		)
	},
)

test('rejects Docker startup on a mismatched effective Docker directory during RAM recovery', async () => {
	const directory = nativeInstallation('b')
	nativeEntries.set(mountFailure, Object.assign(Object.create(directory), {isFile: () => true}))
	nativeEntries.set('/var/lib/docker', Object.assign(Object.create(directory), {ino: directory.ino + 2n}))
	mountOptions('tmpfs rw,relatime')

	await expect(assertCleanWholeInstallState(NATIVE_DATA_DIRECTORY, 'docker')).rejects.toMatchObject({
		cause: {message: 'The data directory at /var/lib/docker is not bound to the expected persistent state'},
	})
	await expect(assertCleanWholeInstallState(NATIVE_DATA_DIRECTORY, 'diagnostics')).resolves.toBe('data-recovery')
})

test('starts the recovery dashboard supervisor without ordinary data writers', async () => {
	vi.mocked(umbreld.hardware.raid.checkRaidMountFailure).mockResolvedValue(true)
	findMount.mockResolvedValue({stdout: 'tmpfs'})

	await umbreld.start()

	expect(umbreld.auth.start).toHaveBeenCalledOnce()
	expect(umbreld.lanIngress.start).toHaveBeenCalledOnce()
	expect(umbreld.server.start).toHaveBeenCalledOnce()
	expect(umbreld.migration.start).not.toHaveBeenCalled()
	expect(umbreld.files.start).not.toHaveBeenCalled()
	expect(umbreld.hardware.start).not.toHaveBeenCalled()
	expect(umbreld.appStore.start).not.toHaveBeenCalled()
	expect(umbreld.apps.start).not.toHaveBeenCalled()
	expect(umbreld.update.start).not.toHaveBeenCalled()
	expect(commitOsPartition).not.toHaveBeenCalled()
})

test('rejects marked recovery when the effective daemon directory is not backed by RAM', async () => {
	vi.mocked(umbreld.hardware.raid.checkRaidMountFailure).mockResolvedValue(true)
	findMount.mockResolvedValue({stdout: 'ext4'})

	await expect(umbreld.start()).rejects.toThrow('RAM-backed recovery data directory')
	expect(umbreld.auth.start).not.toHaveBeenCalled()
	expect(umbreld.server.start).not.toHaveBeenCalled()
})

test('leaves an in-memory root overlay provisional on a real data mount', async () => {
	overlayMarker.mockResolvedValue(undefined)
	await umbreld.start()
	expect(umbreld.server.start).toHaveBeenCalledOnce()
	expect(commitOsPartition).not.toHaveBeenCalled()
})

test.each(['tmpfs rw', 'ext4 ro', 'ext4 rw\ntmpfs rw'])(
	'blocks native migrations when the mount is %s',
	async (mount) => {
		mountOptions(mount)
		await expect(umbreld.start()).rejects.toThrow('not writable persistent storage')
		expect(umbreld.migration.start).not.toHaveBeenCalled()
		expect(commitOsPartition).not.toHaveBeenCalled()
	},
)

test('blocks native migrations when the data bind points to a different directory on the same filesystem', async () => {
	statPath.mockImplementation(async (name: string) =>
		name === dataDirectory ? {...mountedDirectory, ino: 43n, isDirectory: () => true} : mountedDirectory,
	)
	await expect(umbreld.start()).rejects.toThrow('not bound to the expected persistent state')
	expect(umbreld.migration.start).not.toHaveBeenCalled()
	expect(commitOsPartition).not.toHaveBeenCalled()
})

test('blocks native migrations when Docker is redirected independently', async () => {
	statPath.mockImplementation(async (name: string) =>
		name === '/var/lib/docker' ? {...mountedDirectory, ino: 43n, isDirectory: () => true} : mountedDirectory,
	)
	await expect(umbreld.start()).rejects.toThrow('data directory at /var/lib/docker')
	expect(umbreld.migration.start).not.toHaveBeenCalled()
	expect(commitOsPartition).not.toHaveBeenCalled()
})

test('holds commit when persistence is lost during startup', async () => {
	findMount
		.mockReset()
		.mockResolvedValueOnce({stdout: 'ext4 rw'})
		.mockResolvedValueOnce({stdout: 'rw'})
		.mockResolvedValueOnce(rootOverlay)
		.mockRejectedValue(new Error('mount disappeared'))
	await umbreld.start()
	expect(commitOsPartition).not.toHaveBeenCalled()
	expect(reboot).not.toHaveBeenCalled()
})

test('holds commit when required startup rejects', async () => {
	vi.mocked(umbreld.apps.start).mockRejectedValueOnce(new Error('apps failed'))
	await expect(umbreld.start()).rejects.toThrow('apps failed')
	expect(commitOsPartition).not.toHaveBeenCalled()
})

test('holds commit when a migration reports failure', async () => {
	vi.mocked(umbreld.migration.start).mockResolvedValueOnce({reboot: false, failed: true})
	await umbreld.start()
	expect(commitOsPartition).not.toHaveBeenCalled()
})

test('holds commit when the real app environment cannot start after retry', async () => {
	vi.mocked(umbreld.apps.start).mockRestore()
	vi.mocked(umbreld.store.get).mockImplementation(async (key) => (String(key) === 'apps' ? [] : true) as never)
	vi.spyOn(umbreld.apps, 'cleanDockerState').mockResolvedValue(undefined)
	vi.mocked(appEnvironment).mockRejectedValue(new AbortError('Container environment failed'))

	await umbreld.start()

	expect(appEnvironment).toHaveBeenCalledTimes(2)
	expect(umbreld.server.start).toHaveBeenCalledOnce()
	expect(commitOsPartition).not.toHaveBeenCalled()
})

test('does not commit regular boots or malformed trial state', async () => {
	vi.mocked(readRugixBoot).mockResolvedValueOnce({...trial, activeGroup: 'a'})
	await umbreld.start()
	vi.mocked(readRugixBoot).mockResolvedValue({...trial, activeGroup: 'unexpected'})
	await umbreld.start()
	expect(commitOsPartition).not.toHaveBeenCalled()
	expect(findMount).toHaveBeenCalledTimes(3)
})

test.each(['command failed', 'missing boot field'])(
	'installed Rugix qualifies storage when status is indeterminate (%s)',
	async (mode) => {
		rugixMarker.mockResolvedValue(undefined)
		if (mode === 'command failed') vi.mocked(readRugixBoot).mockRejectedValue(new Error('Rugix status failed'))
		else vi.mocked(readRugixBoot).mockResolvedValue(undefined)
		mountOptions('tmpfs rw')

		await expect(umbreld.start()).rejects.toThrow('not writable persistent storage')
		expect(umbreld.migration.start).not.toHaveBeenCalled()
		expect(commitOsPartition).not.toHaveBeenCalled()
	},
)

test('runtime Rugix evidence requires storage admission even without the installed configuration', async () => {
	rugixMarker
		.mockRejectedValueOnce(Object.assign(new Error('Missing config'), {code: 'ENOENT'}))
		.mockResolvedValueOnce(undefined)
	vi.mocked(readRugixBoot).mockResolvedValue(undefined)

	await umbreld.start()

	expect(rugixMarker.mock.calls).toEqual([['/etc/rugix/system.toml'], ['/run/rugix']])
	expect(umbreld.migration.start).toHaveBeenCalledOnce()
	expect(findMount).toHaveBeenCalledTimes(3)
	expect(commitOsPartition).not.toHaveBeenCalled()
})

test('standalone startup works without Rugix markers or status', async () => {
	vi.mocked(readRugixBoot).mockRejectedValue(new Error('No Rugix binary'))
	await umbreld.start()

	expect(umbreld.server.start).toHaveBeenCalledOnce()
	expect(findMount).not.toHaveBeenCalled()
	expect(commitOsPartition).not.toHaveBeenCalled()
})

test('an overlay fallback cannot admit ordinary writers with an unusable data directory', async () => {
	overlayMarker.mockResolvedValue(undefined)
	// Keep the mount identity injected as valid but remove the disposable
	// effective directory so the real write probe fails.
	await rm(dataDirectory, {recursive: true})
	await expect(umbreld.start()).rejects.toMatchObject({code: 'ENOENT'})
	expect(umbreld.migration.start).not.toHaveBeenCalled()
	expect(commitOsPartition).not.toHaveBeenCalled()
})

test('legacy Mender keeps its actual migration commit and reboot path', async () => {
	vi.mocked(readRugixBoot).mockResolvedValue({...trial, bootFlow: 'mender-grub'})
	vi.mocked(umbreld.migration.start).mockRestore()
	vi.spyOn(fse, 'lstat').mockResolvedValueOnce({isSymbolicLink: () => true} as never)
	vi.mocked(umbreld.store.get).mockResolvedValue(0 as never)
	vi.spyOn(umbreld.store, 'set').mockResolvedValue(true)

	await umbreld.start()

	expect(vi.mocked(commitOsPartition).mock.calls).toEqual([[umbreld], [umbreld]])
	expect(reboot).toHaveBeenCalledOnce()
	expect(umbreld.apps.start).not.toHaveBeenCalled()
})

test('an unreadable Rugix status cannot clear a Mender transition through native commit', async () => {
	rugixMarker.mockResolvedValue(undefined)
	vi.mocked(readRugixBoot).mockRejectedValue(new Error('Rugix info unavailable'))
	stateDirectory.mockResolvedValue({isDirectory: () => false})
	await expect(umbreld.start()).rejects.toThrow('native persistent state layout')
	expect(umbreld.migration.start).not.toHaveBeenCalled()
	expect(commitOsPartition).not.toHaveBeenCalled()
	expect(reboot).not.toHaveBeenCalled()
})
