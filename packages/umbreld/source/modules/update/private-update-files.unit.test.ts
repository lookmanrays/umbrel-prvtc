import {beforeEach, expect, test, vi} from 'vitest'

import {readPrivateUpdateFile} from './private-update-files.ts'

const fs = vi.hoisted(() => ({lstat: vi.fn(), open: vi.fn(), readFile: vi.fn(), statfs: vi.fn()}))
vi.mock('node:fs/promises', () => fs)
vi.mock('node:process', () => ({default: {platform: 'linux', geteuid: () => 1000}}))

const home = '/home'
const namespace = '/home/candidate state'
const file = namespace + '/policy.json'
const zfs = 0x2fc12fc1
const ext = 0xef53
const tmpfs = 0x01021994
const proc = 0x9fa0
const mountinfo = '/proc/self/mountinfo'
const options = 'rw,xattr,posixacl,casesensitive'
const homeMount = '27 10 0:27 /home /home rw,noatime shared:2 - zfs fixture/data ' + options
const namespaceMount =
	String.raw`41 27 0:27 /candidate\040state /home/candidate\040state rw,noatime - zfs fixture/data ` + options
const separateFileMount =
	String.raw`57 41 0:27 /policies/policy.json /home/candidate\040state/policy.json rw - zfs fixture/data ` + options

function directory(ino: bigint, uid: bigint, mode: bigint) {
	return {dev: 27n, ino, uid, mode, ctimeNs: 123n, isDirectory: () => true}
}

function handle(fd: number, entry: object) {
	return {
		fd,
		stat: vi.fn(async () => entry),
		close: vi.fn(async () => {}),
		readFile: vi.fn(async () => 'saved policy'),
	}
}

const root = directory(1n, 0n, 0o755n)
const homeEntry = directory(2n, 0n, 0o755n)
const namespaceEntry = directory(3n, 1000n, 0o700n)
const homeHandle = handle(10, homeEntry)
const namespaceHandle = handle(11, namespaceEntry)
const fileEntry = {uid: 1000n, mode: 0o600n, nlink: 1n, isFile: () => true}
const fileHandle = handle(12, fileEntry)
const entries = new Map([
	['/', root],
	[home, homeEntry],
	[namespace, namespaceEntry],
])
const handles = new Map([
	[home, homeHandle],
	[namespace, namespaceHandle],
	[file, fileHandle],
])

let mountRows: string
let finalFdInfo: string
const filesystemType = (name: string) => {
	if (name.startsWith('/proc/self/fdinfo/') || name === mountinfo) return proc
	return name === '/' ? ext : zfs
}

beforeEach(() => {
	vi.clearAllMocks()
	mountRows = [homeMount, namespaceMount].join('\n') + '\n'
	finalFdInfo = 'pos:\t0\nmnt_id:\t41\n'
	fs.lstat.mockImplementation(async (name: string) => entries.get(name))
	fs.open.mockImplementation(async (name: string) => handles.get(name))
	fs.statfs.mockImplementation(async (name: string) => ({type: filesystemType(name)}))
	fs.readFile.mockImplementation(async (name: string) => {
		if (name === mountinfo) return mountRows
		if (name === '/proc/self/fdinfo/10') return 'mnt_id:\t27\n'
		if (name === '/proc/self/fdinfo/11') return 'mnt_id:\t41\n'
		if (name === '/proc/self/fdinfo/12') return finalFdInfo
		throw new Error('Unexpected metadata path')
	})
})

test('qualifies the held ancestors and the file by their own mount IDs', async () => {
	finalFdInfo = 'mnt_id:\t57\n'
	mountRows += separateFileMount + '\n'
	await expect(readPrivateUpdateFile(file)).resolves.toBe('saved policy')
	for (const opened of [homeHandle, namespaceHandle, fileHandle]) {
		expect(fs.readFile).toHaveBeenCalledWith(`/proc/self/fdinfo/${opened.fd}`, 'utf8')
		expect(opened.close).toHaveBeenCalledTimes(1)
	}
})

test('stops at an unqualified ZFS ancestor even when a sibling bind on the same dataset qualifies', async () => {
	mountRows = mountRows.replace(homeMount, homeMount.replace('posixacl', 'noacl'))
	await expect(readPrivateUpdateFile(file)).rejects.toThrow('require a matching mount')
	expect(homeHandle.close).toHaveBeenCalledTimes(1)
	expect(fs.open).not.toHaveBeenCalledWith(namespace, expect.any(Number))
	expect(fileHandle.readFile).not.toHaveBeenCalled()
})

test('rejects a changed directory between the path check and the open descriptor', async () => {
	homeHandle.stat.mockResolvedValueOnce({...homeEntry, ino: 99n})
	await expect(readPrivateUpdateFile(file)).rejects.toThrow('directory changed')
	expect(homeHandle.close).toHaveBeenCalledTimes(1)
	expect(fs.readFile).not.toHaveBeenCalled()
})

test.each([
	['missing ID', 'pos:\t0\n', ''],
	['ambiguous ID', 'mnt_id:\t41\nmnt_id:\t27\n', ''],
	['missing mount', 'mnt_id:\t57\n', ''],
	['duplicate mount', 'mnt_id:\t57\n', [separateFileMount, separateFileMount].join('\n')],
	['malformed row', 'mnt_id:\t57\n', '57 41 0:27 / /mounted-file rw zfs fixture/data ' + options],
	['wrong filesystem', 'mnt_id:\t57\n', separateFileMount.replace(' - zfs ', ' - ext4 ')],
	['missing xattrs', 'mnt_id:\t57\n', separateFileMount.replace(',xattr', '')],
	['conflicting options', 'mnt_id:\t57\n', separateFileMount + ',noacl'],
	[
		'ACL option in the wrong field',
		'mnt_id:\t57\n',
		separateFileMount.replace(',posixacl', '').replace(' rw - ', ' rw,posixacl - '),
	],
])('does not read the file with %s', async (_label, fdinfo, row) => {
	finalFdInfo = fdinfo
	mountRows += row + '\n'
	await expect(readPrivateUpdateFile(file)).rejects.toThrow('require a matching mount')
	expect(fileHandle.readFile).not.toHaveBeenCalled()
	expect(fileHandle.close).toHaveBeenCalledTimes(1)
})

test('does not trust mount metadata from another filesystem', async () => {
	fs.statfs.mockImplementation(async (name: string) => ({type: name === mountinfo ? ext : filesystemType(name)}))
	await expect(readPrivateUpdateFile(file)).rejects.toThrow('require a matching mount')
	expect(fs.readFile).not.toHaveBeenCalled()
})

test('rejects group-writable ZFS ancestry even with valid mount evidence', async () => {
	const entry = {...homeEntry, mode: 0o775n}
	fs.lstat.mockResolvedValueOnce(root).mockResolvedValueOnce(entry)
	homeHandle.stat.mockResolvedValueOnce(entry)
	await expect(readPrivateUpdateFile(file)).rejects.toThrow('directory is not protected')
	expect(fileHandle.readFile).not.toHaveBeenCalled()
})

test.each([
	['group access', {mode: 0o660n}],
	['another hard link', {nlink: 2n}],
])('rejects a ZFS file with %s', async (_label, metadata) => {
	fileHandle.stat.mockResolvedValueOnce({...fileEntry, ...metadata})
	await expect(readPrivateUpdateFile(file)).rejects.toThrow('not a private regular file')
	expect(fileHandle.readFile).not.toHaveBeenCalled()
	expect(fileHandle.close).toHaveBeenCalledTimes(1)
})

test.each([ext, tmpfs])('retains mode checks on filesystem type %d without reading mount metadata', async (type) => {
	fs.statfs.mockResolvedValue({type})
	await expect(readPrivateUpdateFile(file)).resolves.toBe('saved policy')
	expect(fs.readFile).not.toHaveBeenCalled()
	expect(fs.open).toHaveBeenCalledTimes(1)
})
