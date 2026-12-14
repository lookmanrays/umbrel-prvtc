import {readFile, readlink} from 'node:fs/promises'

import {execa} from 'execa'

// Linux gives the initial PID namespace a fixed inode (PROC_PID_INIT_INO).
const initialPidNamespace = `pid:[${0xeffffffc}]`

async function readDmi(field: 'product_name' | 'sys_vendor', keyword: 'system-product-name' | 'system-manufacturer') {
	const value = await readFile(`/sys/devices/virtual/dmi/id/${field}`, 'utf8').catch(() => '')
	if (value.trim()) return value.trim()
	return (await execa('dmidecode', ['-s', keyword], {timeout: 2000})).stdout.trim()
}

export async function getMigrationHardware() {
	try {
		// Containers can see host SMBIOS data. The old native image can also carry
		// a Docker marker, so use the host PID and mount namespaces instead.
		const [pid, mount, initMount] = await Promise.all([
			readlink('/proc/self/ns/pid'),
			readlink('/proc/self/ns/mnt'),
			readlink('/proc/1/ns/mnt'),
		])
		if (pid !== initialPidNamespace || mount !== initMount) return

		const product = await readDmi('product_name', 'system-product-name')
		if (product === 'Umbrel Pro') return 'pro'
		if (product === 'Umbrel Home' && (await readDmi('sys_vendor', 'system-manufacturer')) === 'Umbrel, Inc.') {
			return 'home'
		}
	} catch {
		// An unavailable namespace or DMI observation cannot qualify the device.
	}
}

export default async function isUmbrelHome() {
	return (await getMigrationHardware()) === 'home'
}
