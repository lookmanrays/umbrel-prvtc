// @vm-requires-update-bundle
import {afterAll, expect, test} from 'vitest'

import {createTestVm} from '../test-utilities/create-test-umbreld.ts'
import {
	downloadReleaseImage,
	getRugixState,
	reboot,
	rebootAndWaitForUmbreld,
	runUpdateScript,
	serveUpdateBundle,
	waitForCommittedBoot,
} from '../test-utilities/os-update.ts'

const baseline = '2.1.0-beta.4'
let umbreld: Awaited<ReturnType<typeof createTestVm>> | undefined
let bundleServer: Awaited<ReturnType<typeof serveUpdateBundle>> | undefined

afterAll(async () => {
	await umbreld?.cleanup()
	await bundleServer?.close()
})

test('keeps a recovery boot provisional and then upgrades Beta 4 in place', async () => {
	bundleServer = await serveUpdateBundle()
	const vm = await createTestVm({device: 'umbrel-home', image: await downloadReleaseImage(baseline)})
	umbreld = vm
	await vm.vm.powerOn()
	await vm.registerAndLogin()

	const markerPath = '/Home/native-trial.txt'
	const content = 'Synthetic file from Beta 4'
	await vm.api.post(`files/upload?path=${markerPath}`, {body: content})
	// Named volumes use Docker's separate persistent bind.
	await vm.vm.sshAsRoot(`
		docker volume create native-trial-volume >/dev/null
		volume=$(docker volume inspect --format '{{.Mountpoint}}' native-trial-volume)
		printf '%s' 'Synthetic Docker state' > "$volume/marker"
	`)
	const readDockerMarker = () =>
		vm.vm.sshAsRoot(`
			volume=$(docker volume inspect --format '{{.Mountpoint}}' native-trial-volume)
			cat "$volume/marker"
		`)
	expect((await vm.client.system.version.query()).version).toBe(baseline)
	expect(await getRugixState(vm)).toMatchObject({bootFlow: 'grub', activeGroup: 'a', defaultGroup: 'a'})

	// Fault only the staged system in this disposable VM. Its own Rugix mount
	// script will fail at init, so it must serve the recovery dashboard from RAM.
	await runUpdateScript(vm, bundleServer.port)
	await vm.vm.sshAsRoot(`
		set -eu
		test "$(rugix-ctrl system info --json | jq -r .boot.activeGroup)" = a
		mountpoint=$(mktemp -d)
		trap 'umount "$mountpoint" && rmdir "$mountpoint"' EXIT
		mount "$(rugix-ctrl utils resolve-partition 5 | jq -r .device)" "$mountpoint"
		printf '#!/bin/sh\\nexit 1\\n' > "$mountpoint/opt/umbrel-data/umbrel-data-mount"
		sync
	`)
	const originalBoot = await vm.vm.sshAsRoot('cat /proc/sys/kernel/random/boot_id')
	await reboot(vm)
	await expect
		.poll(async () => vm.vm.sshAsRoot('cat /proc/sys/kernel/random/boot_id'), {timeout: 300_000, interval: 2_000})
		.not.toBe(originalBoot)
	await vm.waitForStartup()
	expect(await vm.unauthenticatedClient.hardware.raid.checkRaidMountFailure.query()).toBe(true)
	expect(await vm.unauthenticatedClient.user.exists.query()).toBe(false)
	expect(Array.isArray(await vm.unauthenticatedClient.hardware.internalStorage.getDevices.query())).toBe(true)
	expect(await vm.unauthenticatedClient.systemNg.device.getIdentity.query()).toBeDefined()
	expect(await getRugixState(vm)).toMatchObject({activeGroup: 'b', defaultGroup: 'a'})

	// Next reboot returns to the original slot, owner and file. Restage a clean
	// candidate and verify the same owner and file after commit and another boot.
	await rebootAndWaitForUmbreld(vm, () => vm.unauthenticatedClient.system.restart.mutate())
	expect(await getRugixState(vm)).toMatchObject({activeGroup: 'a', defaultGroup: 'a'})
	expect((await vm.api.get(`files/download?path=${markerPath}`, {responseType: 'text'})).body).toBe(content)
	expect(await readDockerMarker()).toBe('Synthetic Docker state')

	await runUpdateScript(vm, bundleServer.port)
	await rebootAndWaitForUmbreld(vm, () => reboot(vm))
	expect(await waitForCommittedBoot(vm)).toMatchObject({activeGroup: 'b', defaultGroup: 'b'})
	await rebootAndWaitForUmbreld(vm, () => reboot(vm))
	expect(await getRugixState(vm)).toMatchObject({activeGroup: 'b', defaultGroup: 'b'})
	expect((await vm.api.get(`files/download?path=${markerPath}`, {responseType: 'text'})).body).toBe(content)
	expect(await readDockerMarker()).toBe('Synthetic Docker state')
}, 1_800_000)
