import {mkdtemp, readdir, rm} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {AbortError} from 'p-retry'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'

import Umbreld from '../../index.ts'
import appEnvironment from '../apps/legacy-compat/app-environment.ts'
import {readRugixBoot} from '../update/rugix.ts'
import {commitOsPartition, reboot} from './system.ts'

const {findMount, overlayMarker, statPath, stateDirectory, realStat} = vi.hoisted(() => ({
	findMount: vi.fn(),
	overlayMarker: vi.fn(),
	statPath: vi.fn(),
	stateDirectory: vi.fn(),
	realStat: {fn: undefined as typeof import('node:fs/promises').stat | undefined},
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
		access: (name: string) =>
			name === '/run/rugix/state/.rugix/overlay-fallback-error.log' ? overlayMarker() : fs.access(name),
		stat: (...args: Parameters<typeof fs.stat>) => statPath(...args),
		lstat: (name: string) => (name === '/data/umbrel-os' ? stateDirectory() : fs.lstat(name)),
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
	findMount.mockReset().mockImplementation(async (command: TemplateStringsArray, target?: string) => ({
		stdout: target === rugixData ? options : command.join('').includes('/var/lib/docker') ? 'rw' : rootOverlay.stdout,
	}))
}
let mountedDirectory: Awaited<ReturnType<NonNullable<typeof realStat.fn>>>
let dataDirectory: string
let umbreld: Umbreld

beforeEach(async () => {
	vi.clearAllMocks()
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

test('leaves marked RAM recovery provisional while the dashboard starts', async () => {
	vi.mocked(umbreld.hardware.raid.checkRaidMountFailure).mockResolvedValue(true)
	await umbreld.start()
	expect(umbreld.server.start).toHaveBeenCalledOnce()
	expect(commitOsPartition).not.toHaveBeenCalled()
})

test('leaves an in-memory root overlay provisional on a real data mount', async () => {
	overlayMarker.mockResolvedValue(undefined)
	await umbreld.start()
	expect(umbreld.server.start).toHaveBeenCalledOnce()
	expect(commitOsPartition).not.toHaveBeenCalled()
})

test.each(['tmpfs rw', 'ext4 ro'])('blocks native migrations when the mount is %s', async (mount) => {
	mountOptions(mount)
	await expect(umbreld.start()).rejects.toThrow('not writable persistent storage')
	expect(umbreld.migration.start).not.toHaveBeenCalled()
	expect(commitOsPartition).not.toHaveBeenCalled()
})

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

test('legacy Mender startup keeps its separate commit and reboot path', async () => {
	vi.mocked(readRugixBoot).mockResolvedValue({...trial, bootFlow: 'mender-grub'})
	vi.mocked(umbreld.migration.start).mockResolvedValueOnce({reboot: true, failed: false})
	await umbreld.start()
	expect(vi.mocked(umbreld.migration.start).mock.calls).toEqual([['mender-grub']])
	expect(vi.mocked(commitOsPartition).mock.calls).toEqual([[umbreld]])
	expect(reboot).toHaveBeenCalledOnce()
	expect(umbreld.apps.start).not.toHaveBeenCalled()
})
