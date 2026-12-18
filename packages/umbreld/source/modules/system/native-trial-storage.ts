import {randomUUID} from 'node:crypto'
import type {BigIntStats} from 'node:fs'
import {access, lstat, open, stat, unlink} from 'node:fs/promises'
import path from 'node:path'

import {$} from 'execa'

import type Umbreld from '../../index.ts'

const rugixData = '/run/rugix/mounts/data'
const osState = '/data/umbrel-os'
const stateProfile = rugixData + '/state/default'
const persistedOsState = stateProfile + '/persist/data/umbrel-os'
const dockerData = '/var/lib/docker'
export const NATIVE_DATA_DIRECTORY = '/home/umbrel/umbrel'

async function readNativeDataMount(recovery = false) {
	const {stdout} = await $`findmnt -rn --mountpoint ${rugixData} --output FSTYPE,OPTIONS`
	const [type, options] = stdout.split(/\s+/)
	const expectedType = recovery ? type === 'tmpfs' : type === 'ext4' || type === 'zfs'
	if (stdout.includes('\n') || !expectedType || !options?.split(',').includes('rw')) {
		throw new Error(
			recovery
				? 'Unable to verify the RAM-backed recovery data mount'
				: 'The Rugix data mount is not writable persistent storage',
		)
	}
	return stat(rugixData, {bigint: true})
}

function assertNativeDirectoryBind(
	effective: string,
	actual: BigIntStats | undefined,
	expected: BigIntStats | undefined,
	device: bigint,
) {
	if (
		!actual?.isDirectory() ||
		!expected?.isDirectory() ||
		actual.dev !== device ||
		actual.dev !== expected.dev ||
		actual.ino !== expected.ino
	) {
		throw new Error(`The data directory at ${effective} is not bound to the expected persistent state`)
	}
}

async function nativeEntry(filename: string) {
	try {
		return await lstat(filename, {bigint: true})
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
	}
}

async function assertWritableDockerBind() {
	const {stdout: options} = await $`findmnt -rn --target ${dockerData} --output OPTIONS`
	if (options.includes('\n') || !options.split(',').includes('rw')) {
		throw new Error('The Docker data bind is read-only')
	}
}

// Prove the parent before treating an absent installation as clean on either view.
// This also proves the lineage of an adjacent displaced installation.
export async function inspectNativeInstallationBacking(checkDocker = false) {
	const marker = await nativeEntry(`${rugixData}/.rugix/data-mount-error.log`)
	if (marker && !marker.isFile()) throw new Error('Unexpected Rugix mount failure marker')
	const mount = await readNativeDataMount(Boolean(marker))
	const effectiveParent = path.dirname(NATIVE_DATA_DIRECTORY)
	const persistedParent = `${persistedOsState}/home/umbrel`
	assertNativeDirectoryBind(
		effectiveParent,
		await nativeEntry(effectiveParent),
		await nativeEntry(persistedParent),
		mount.dev,
	)

	const actual = await nativeEntry(NATIVE_DATA_DIRECTORY)
	const expected = await nativeEntry(`${persistedParent}/umbrel`)
	if (actual || expected) assertNativeDirectoryBind(NATIVE_DATA_DIRECTORY, actual, expected, mount.dev)
	if (checkDocker) {
		assertNativeDirectoryBind(
			dockerData,
			await nativeEntry(dockerData),
			await nativeEntry(persistedOsState + dockerData),
			mount.dev,
		)
		await assertWritableDockerBind()
	}
	return marker ? ('data-recovery' as const) : ('persistent' as const)
}

// Rugix can keep a real data bind even when it had to use an in-memory root overlay.
async function hasOverlayFallback() {
	try {
		await access('/run/rugix/state/.rugix/overlay-fallback-error.log')
		return true
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
		throw error
	}
}

// Check the effective daemon directory against the source of the OS image's /home bind.
// A successful write alone cannot distinguish the persistent data from Rugix's RAM fallback.
export async function checkNativeTrialStorage(umbreld: Umbreld) {
	if (await umbreld.hardware.raid.checkRaidMountFailure()) {
		// The daemon data directory can be absent on a freshly created RAM overlay.
		const effectiveDataPath = await lstat(umbreld.dataDirectory).then(
			() => umbreld.dataDirectory,
			(error: NodeJS.ErrnoException) => {
				if (error.code !== 'ENOENT') throw error
				return path.dirname(umbreld.dataDirectory)
			},
		)
		const {stdout: recoveryFilesystem} = await $`findmnt -rn --target ${effectiveDataPath} --output FSTYPE`
		if (recoveryFilesystem !== 'tmpfs') throw new Error('Unable to verify the RAM-backed recovery data directory')
		umbreld.logger.log('Keeping the OS trial provisional while Rugix is running in fallback mode')
		return 'data-recovery' as const
	}

	const mount = await readNativeDataMount()

	if (!(await lstat(osState)).isDirectory()) {
		throw new Error('The native OS trial requires the native persistent state layout')
	}

	for (const [effective, persisted] of [
		[umbreld.dataDirectory, persistedOsState + '/home/umbrel/umbrel'],
		[dockerData, persistedOsState + dockerData],
	]) {
		const [actual, expected] = await Promise.all([stat(effective, {bigint: true}), stat(persisted, {bigint: true})])
		assertNativeDirectoryBind(effective, actual, expected, mount.dev)
	}

	await assertWritableDockerBind()

	// Check the effective bind, including write errors that a mount listing cannot see.
	const probePath = path.join(umbreld.dataDirectory, `.umbrel-os-trial-${randomUUID()}`)
	const probe = await open(probePath, 'wx', 0o600)
	try {
		if ((await probe.stat({bigint: true})).dev !== mount.dev) {
			throw new Error('Persistent data mount changed during the OS trial write check')
		}
		await probe.writeFile('Umbrel OS trial\n')
		await probe.sync()
	} finally {
		try {
			await probe.close()
		} finally {
			await unlink(probePath)
		}
	}

	const {stdout: root} = await $`findmnt -rn --mountpoint / --output FSTYPE,FS-OPTIONS`
	const [rootType, rootOptions] = root.split(/\s+/)
	const upper = rootOptions?.split(',').find((option) => option.startsWith('upperdir='))
	if (
		(await hasOverlayFallback()) ||
		root.includes('\n') ||
		rootType !== 'overlay' ||
		!upper?.startsWith(`upperdir=${stateProfile}/overlay/`)
	) {
		umbreld.logger.log('Keeping the OS trial provisional without a persistent root overlay')
		return 'overlay-recovery' as const
	}

	return 'persistent' as const
}
