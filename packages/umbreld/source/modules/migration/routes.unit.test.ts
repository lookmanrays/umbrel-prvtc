import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'

import {afterEach, beforeEach, expect, test, vi} from 'vitest'

import {OWNER_ACCOUNT_ID} from '../auth/auth.ts'
import type {Context} from '../server/trpc/context.ts'
import routes from './routes.ts'

const {checkDiskSpace, listDrives} = vi.hoisted(() => ({
	checkDiskSpace: vi.fn(),
	listDrives: vi.fn(),
}))
vi.mock('check-disk-space', () => ({default: checkDiskSpace}))
vi.mock('drivelist', () => ({default: {list: listDrives}}))
vi.mock('execa', async (importOriginal) => ({
	...(await importOriginal<typeof import('execa')>()),
	execa: vi.fn(),
}))
vi.mock('../is-umbrel-home.ts', () => ({default: async () => true}))

let fixture: string
let currentInstall: string
let stagedFile: string
const externalVersionFile = 'version: 2.0.0\n'

beforeEach(async () => {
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
			hardware: {umbrelPro: {isUmbrelPro: async () => false}},
		},
		transport: 'ws',
		principal: {sessionId: 'owner-session', accountId: OWNER_ACCOUNT_ID, actor: 'account'},
		logger: {verbose: vi.fn()},
		dangerouslyBypassAuthentication: false,
	} as unknown as Context)
}

test('preserves the staging file when the owner checks migration eligibility', async () => {
	checkDiskSpace.mockResolvedValue({free: 2 * 1024 ** 3})

	await expect(ownerCaller().canMigrate()).resolves.toBe(true)
	expect(checkDiskSpace).toHaveBeenCalledWith(currentInstall)
	await expect(readFile(stagedFile, 'utf8')).resolves.toBe('restore data')
})

test('rejects insufficient space without reclaiming the staging directory', async () => {
	checkDiskSpace.mockResolvedValue({free: 1024 ** 3 + Buffer.byteLength(externalVersionFile) - 1})

	await expect(ownerCaller().canMigrate()).rejects.toThrow('Not enough storage available')
	await expect(readFile(stagedFile, 'utf8')).resolves.toBe('restore data')
})
