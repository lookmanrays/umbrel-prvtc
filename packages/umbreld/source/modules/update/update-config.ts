import path from 'node:path'

import {z} from 'zod'

import {ROOT_PUBLIC_KEY} from './release-signing.ts'

export const UPDATE_CONFIG_PATH = '/etc/umbrel/update.json'
export const FORK_SIGNING_KEYS_FILENAME = 'privatica-signing-keys.txt'

const httpsUrl = z
	.string()
	.url()
	.refine((value) => {
		const url = URL.parse(value)
		return url?.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash
	})
export const installedUpdateConfig = z
	.object({
		updateServerUrl: httpsUrl,
		testingUpdateServerUrl: httpsUrl.optional(),
		releaseRepository: z
			.string()
			.regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/)
			.refine((value) => {
				return value.toLowerCase() !== 'getumbrel/umbrel' && !/\/\.{1,2}$/.test(value)
			}),
		signingKeys: z
			.object({
				rootPublicKey: z
					.string()
					.regex(/^0[23][a-f0-9]{64}$/)
					.refine((key) => key !== ROOT_PUBLIC_KEY),
				signingKeysUrls: z.array(httpsUrl).min(1),
				bundledSigningKeysPath: z.string().refine(path.isAbsolute),
			})
			.strict(),
	})
	.strict()
