import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'

import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import fse from 'fs-extra'

import {OWNER_ACCOUNT_ID} from '../auth/auth.ts'
import type {Context} from '../server/trpc/context.ts'
import {requireWholeInstallActivation} from '../startup-migrations/whole-install.ts'
import {migrateData} from './migration.ts'
import routes from './routes.ts'

const {checkDiskSpace, listDrives, readDmi, readNamespace, runCommand} = vi.hoisted(() => ({
	checkDiskSpace: vi.fn(),
	listDrives: vi.fn(),
	readDmi: vi.fn(),
	readNamespace: vi.fn(),
	runCommand: vi.fn(),
}))
vi.mock('check-disk-space', () => ({default: checkDiskSpace}))
vi.mock('drivelist', () => ({default: {list: listDrives}}))
vi.mock('execa', async (importOriginal) => ({
	...(await importOriginal<typeof import('execa')>()),
	execa: runCommand,
}))
vi.mock('node:fs/promises', async (importOriginal) => ({
	...(await importOriginal<typeof import('node:fs/promises')>()),
	readFile: readDmi,
	readlink: readNamespace,
}))
vi.mock('../startup-migrations/whole-install.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../startup-migrations/whole-install.ts')>()),
	requireWholeInstallActivation: vi.fn(),
}))

let fixture: string
let currentInstall: string
let stagedFile: string
const externalVersionFile = 'version: 2.0.0\n'

beforeEach(async () => {
	// Exercise eligibility checks for the deferred Migration Assistant implementation.
	vi.mocked(requireWholeInstallActivation).mockReset()
	listDrives.mockReset()
	checkDiskSpace.mockReset()
	readNamespace.mockReset().mockImplementation(async (name: string) => {
		return name === '/proc/self/ns/pid' ? 'pid:[4026531836]' : 'mnt:[4026531841]'
	})
	readDmi.mockReset().mockImplementation(async (name: string) => {
		return name.endsWith('/product_name') ? 'Umbrel Home\n' : 'Umbrel, Inc.\n'
	})
	runCommand.mockReset().mockImplementation(async (command: string) => {
		if (command !== 'umount') throw new Error(`Unexpected fixture command: ${command}`)
	})
	fixture = await mkdtemp(path.join(tmpdir(), 'umbrel-migration-check-'))
	currentInstall = path.join(fixture, 'current')
	const staging = path.join(currentInstall, '.temporary-migration')
	stagedFile = path.join(staging, 'staged-file')
	const externalMount = path.join(fixture, 'external')
	const externalInstall = path.join(externalMount, 'umbrel')

	await mkdir(staging, {recursive: true})
	await writeFile(stagedFile, 'restore data')
	await mkdir(externalInstall, {recursive: true})
	await writeFile(path.join(externalInstall, '.umbrel'), '')
	await writeFile(path.join(externalInstall, 'umbrel.yaml'), externalVersionFile)
	listDrives.mockResolvedValue([{isUSB: true, isSystem: false, mountpoints: [{path: externalMount}]}])
})

afterEach(async () => {
	await rm(fixture, {recursive: true, force: true})
})

function ownerCaller() {
	return routes.createCaller({
		umbreld: {
			dataDirectory: currentInstall,
			version: '2.0.0',
			auth: {validatePrincipal: async () => {}},
		},
		transport: 'ws',
		principal: {sessionId: 'owner-session', accountId: OWNER_ACCOUNT_ID, actor: 'account'},
		logger: {verbose: vi.fn()},
		dangerouslyBypassAuthentication: false,
	} as unknown as Context)
}

test('R2 refuses Migration Assistant before discovering or changing external media', async () => {
	const policy = await vi.importActual<typeof import('../startup-migrations/whole-install.ts')>(
		'../startup-migrations/whole-install.ts',
	)
	vi.mocked(requireWholeInstallActivation).mockImplementation(policy.requireWholeInstallActivation)
	const owner = ownerCaller()

	await expect(owner.canMigrate()).rejects.toThrow('[whole-install-deferred]')
	await expect(owner.migrate()).rejects.toThrow('[whole-install-deferred]')
	await expect(migrateData(currentInstall, 'unused', {} as Parameters<typeof migrateData>[2])).rejects.toThrow(
		'[whole-install-deferred]',
	)

	expect(listDrives).not.toHaveBeenCalled()
	expect(runCommand).not.toHaveBeenCalled()
	expect(checkDiskSpace).not.toHaveBeenCalled()
	await expect(fse.readFile(stagedFile, 'utf8')).resolves.toBe('restore data')
})

test('preserves the staging file when the owner checks migration eligibility', async () => {
	checkDiskSpace.mockResolvedValue({free: 2 * 1024 ** 3})

	await expect(ownerCaller().isUmbrelHome()).resolves.toBe(true)
	await expect(ownerCaller().canMigrate()).resolves.toBe(true)
	expect(checkDiskSpace).toHaveBeenCalledWith(currentInstall)
	await expect(fse.readFile(stagedFile, 'utf8')).resolves.toBe('restore data')
})

test('rejects insufficient space without reclaiming the staging directory', async () => {
	checkDiskSpace.mockResolvedValue({free: 1024 ** 3 + Buffer.byteLength(externalVersionFile) - 1})

	await expect(ownerCaller().canMigrate()).rejects.toThrow('Not enough storage available')
	await expect(fse.readFile(stagedFile, 'utf8')).resolves.toBe('restore data')
})

test('allows an Umbrel Pro to migrate regardless of the DMI vendor', async () => {
	readDmi.mockResolvedValueOnce('Umbrel Pro\n').mockResolvedValueOnce('Umbrel Pro\n')
	checkDiskSpace.mockResolvedValue({free: 2 * 1024 ** 3})

	await expect(ownerCaller().isUmbrelHome()).resolves.toBe(false)
	await expect(ownerCaller().canMigrate()).resolves.toBe(true)
	expect(readDmi).not.toHaveBeenCalledWith(expect.stringMatching(/sys_vendor$/), 'utf8')
})

test.each([
	['a Home model with a different vendor', 'Umbrel Home', 'Other Vendor'],
	['unrecognized hardware', 'Other Computer', 'Umbrel, Inc.'],
	['unavailable DMI', '', ''],
])('rejects %s at both owner routes', async (_label, product, vendor) => {
	readDmi.mockImplementation(async (name: string) => (name.endsWith('/product_name') ? product : vendor))

	await expect(ownerCaller().isUmbrelHome()).resolves.toBe(false)
	await expect(ownerCaller().canMigrate()).rejects.toThrow('only supported on Umbrel Home or Umbrel Pro')
})

test('uses the read-only SMBIOS fallback when the native sysfs fields are unavailable', async () => {
	readDmi.mockRejectedValue(new Error('DMI sysfs unavailable'))
	runCommand.mockResolvedValueOnce({stdout: 'Umbrel Home'}).mockResolvedValueOnce({stdout: 'Umbrel, Inc.'})

	await expect(ownerCaller().isUmbrelHome()).resolves.toBe(true)
	expect(runCommand).toHaveBeenNthCalledWith(1, 'dmidecode', ['-s', 'system-product-name'], expect.anything())
	expect(runCommand).toHaveBeenNthCalledWith(2, 'dmidecode', ['-s', 'system-manufacturer'], expect.anything())
})

test.each([
	['a container with matching host DMI', 'pid:[4026532912]', 'mnt:[4026531841]'],
	['a process with host PID but private mounts', 'pid:[4026531836]', 'mnt:[4026532913]'],
])('rejects %s before reading DMI', async (_label, pid, mount) => {
	readNamespace.mockImplementation(async (name: string) => {
		if (name === '/proc/self/ns/pid') return pid
		if (name === '/proc/self/ns/mnt') return mount
		return 'mnt:[4026531841]'
	})

	await expect(ownerCaller().isUmbrelHome()).resolves.toBe(false)
	await expect(ownerCaller().canMigrate()).rejects.toThrow('only supported on Umbrel Home or Umbrel Pro')
	expect(readDmi).not.toHaveBeenCalled()
})
