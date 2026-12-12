import semver from 'semver'
import {z} from 'zod'

import {readForkTrustSnapshot} from './fork-trust-profile.ts'
import {
	MANIFEST_FILE,
	MANIFEST_SIGNATURE_FILE,
	RELEASE_NOTES_FILE,
	RELEASE_NOTES_SIGNATURE_FILE,
	ReleaseVerificationError,
	UpdateError,
	isCanonicalForkReleaseVersion,
	readBody,
	readReleaseSignatures,
	readText,
	releaseFileUrl,
	verifyForkRelease,
	type ReleaseManifest,
} from './release-signing.ts'

const profileSchema = z
	.object({
		profileDirectory: z.string().min(1),
		repository: z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/),
		pointers: z.object({stable: z.string(), testing: z.string().optional()}).strict(),
		channel: z.enum(['stable', 'testing']).default('stable'),
	})
	.strict()

export type ForkFeedProfile = z.input<typeof profileSchema>
type ReleaseContext = {version: string; device: string; platform: string; bootFlow?: string; arch: string}

const releaseMetadata = z.object({
	tag_name: z.string(),
	draft: z.literal(false),
	immutable: z.literal(true),
	assets: z.array(
		z.object({name: z.string(), browser_download_url: z.string(), size: z.number(), digest: z.string().nullish()}),
	),
})

const safeAssetName = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/
const buildId = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/
const supportedLayout = 'amd64-uefi-grub-ab'

function httpsUrl(value: string, origin: string) {
	const url = URL.parse(value)
	if (
		!url ||
		url.protocol !== 'https:' ||
		url.href !== value ||
		url.origin !== origin ||
		url.username ||
		url.password ||
		/[?#]/.test(value)
	) {
		throw new UpdateError('The fork update URL is outside the configured delivery location')
	}
	return url
}

function pointerUrl(value: string, repository: string) {
	const url = httpsUrl(value, 'https://raw.githubusercontent.com')
	const prefix = `/${repository}/`
	if (!url.pathname.startsWith(prefix) || !/^[\w.-]+(?:\/[\w.-]+)+\.json$/.test(url.pathname.slice(prefix.length))) {
		throw new UpdateError('The fork feed pointer is outside the configured repository')
	}
	return url
}

function releaseReference(value: string, repository: string) {
	const url = httpsUrl(value, 'https://github.com')
	const prefix = `/${repository}/releases/download/`
	const tagSegment = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length).replace(/\/$/, '') : ''
	// Canonicalize only the SemVer build separator inside the exact tag segment.
	const tag = tagSegment.replace(/%2b/gi, '+')
	if (!isCanonicalForkReleaseVersion(tag)) {
		throw new UpdateError('The fork release URL must identify a version in the configured repository')
	}
	const encodedTag = encodeURIComponent(tag)
	return {tag, encodedTag, directory: `${url.origin}${prefix}${encodedTag}/`}
}

function matchesReleaseAsset(url: string, repository: string, directory: string, name: string) {
	if (!url.endsWith(`/${name}`)) return false
	try {
		return releaseReference(url.slice(0, -name.length), repository).directory === directory
	} catch {
		return false
	}
}

// Verify the fields the stock manifest parser deliberately leaves uninterpreted.
// The installed source build, layout and bundle contents still need stage admission.
function signedArtifact(manifest: string, release: ReleaseManifest, channel: 'stable' | 'testing', version: string) {
	const invalid = () => new ReleaseVerificationError('The fork release manifest has invalid update metadata')
	const lines = manifest.split('\n').slice(1, -1)
	const fields = new Map<string, string[]>()
	const fileLines: string[][] = []
	for (const line of lines) {
		if (/^\s*fork-/i.test(line)) {
			const match = /^(Fork-Update|Fork-Build|Fork-Artifact|Fork-Source): (\S+(?: \S+)*)$/.exec(line)
			if (!match) throw invalid()
			const [, key, value] = match
			const values = fields.get(key) ?? []
			values.push(value)
			fields.set(key, values)
		} else if (/^\s*file(?=[:\s]|$)/i.test(line)) {
			const match = /^File: (\S+(?: \S+)*)$/.exec(line)
			if (!match) throw invalid()
			fileLines.push(match[1].split(' '))
		}
	}
	const one = (key: string) => {
		const values = fields.get(key)
		if (values?.length !== 1) throw invalid()
		return values[0]
	}
	if (
		one('Fork-Update') !== `1 ${channel} ${supportedLayout} full-boot-system` ||
		Boolean(semver.prerelease(release.version)) !== (channel === 'testing')
	)
		throw new ReleaseVerificationError('The fork release does not match the selected channel and layout')

	const [commit, build, ...extraBuild] = one('Fork-Build').split(' ')
	if (extraBuild.length || !/^[a-f0-9]{40}$/.test(commit) || !build || !buildId.test(build)) throw invalid()

	const sources = fields.get('Fork-Source') ?? []
	if (!sources.length || new Set(sources).size !== sources.length) throw invalid()
	const sourceVersions = sources.map((source) => {
		const [kind, sourceVersion, sourceBuild, ...extraSource] = source.split(' ')
		if (
			(kind !== 'stock' && kind !== 'fork') ||
			extraSource.length ||
			!sourceVersion ||
			!isCanonicalForkReleaseVersion(sourceVersion) ||
			!sourceBuild ||
			!buildId.test(sourceBuild)
		)
			throw invalid()
		return sourceVersion
	})

	const [name, length, ...extraArtifact] = one('Fork-Artifact').split(' ')
	const bytes = Number(length)
	const file = release.files[name]
	if (
		extraArtifact.length ||
		!safeAssetName.test(name) ||
		!/^[1-9]\d*$/.test(length ?? '') ||
		!Number.isSafeInteger(bytes) ||
		bytes >= 2 ** 31 ||
		file?.arch !== 'amd64' ||
		file.bootFlow !== 'grub' ||
		!/^sha512-256:[0-9a-f]{64}$/.test(file.bundle ?? '') ||
		fileLines.length !== Object.keys(release.files).length
	)
		throw invalid()

	for (const [filename, ...details] of fileLines) {
		const listed = release.files[filename]
		if (!safeAssetName.test(filename) || !listed || listed.type) throw invalid()
		const expected = [`sha256:${listed.sha256}`]
		if (filename === name) expected.push(`bundle:${file.bundle}`, 'boot-flow:grub', 'arch:amd64')
		if (details.length !== expected.length || !expected.every((detail) => details.includes(detail))) throw invalid()
	}
	if (!sourceVersions.includes(version)) return undefined
	return {name, bytes, sha256: file.sha256}
}

export async function resolveForkRelease(profile: ForkFeedProfile, context: ReleaseContext, explicitUrl?: string) {
	const parsed = profileSchema.safeParse(profile)
	if (!parsed.success) throw new UpdateError('The fork feed profile is incomplete')
	const {profileDirectory, repository, pointers, channel} = parsed.data
	const {version, device, platform, bootFlow, arch} = context
	if (repository.toLowerCase() === 'getumbrel/umbrel' || /\/\.{1,2}$/.test(repository)) {
		throw new UpdateError('A fork release repository is required')
	}
	if (platform !== 'umbrelOS' || arch !== 'amd64' || bootFlow !== 'grub') {
		throw new UpdateError('Fork release discovery does not support this platform')
	}
	if (!isCanonicalForkReleaseVersion(version))
		throw new UpdateError('The running fork source version could not be established')
	const stable = pointerUrl(pointers.stable, repository)
	const testing = pointers.testing === undefined ? undefined : pointerUrl(pointers.testing, repository)
	if (stable.href === testing?.href) throw new UpdateError('Fork feed channels require separate pointers')
	const pointer = channel === 'testing' ? testing : stable
	if (!pointer) throw new UpdateError('The selected fork channel has no configured pointer')
	const trust = await readForkTrustSnapshot(profileDirectory)

	async function getResource(url: string, optional = false) {
		// A future configured delivery path must explicitly qualify any redirect target.
		const response = await fetch(url, {
			headers: {'User-Agent': `umbrelOS ${version}`},
			signal: AbortSignal.timeout(30_000),
			redirect: 'error',
		})
		if (response.redirected || (response.url && response.url !== url)) {
			throw new UpdateError('The fork delivery location could not be established')
		}
		if (!response.ok && !(optional && response.status === 404)) {
			throw new UpdateError('The fork delivery location could not be established')
		}
		return response
	}

	async function getText(url: string, optional = false) {
		const response = await getResource(url, optional)
		return response.status === 404 ? undefined : readText(response)
	}

	let releaseUrl = explicitUrl
	if (releaseUrl === undefined) {
		pointer.search = new URLSearchParams({version, device, platform, channel, bootFlow, arch}).toString()
		const result = z.object({releaseUrl: z.string()}).safeParse(JSON.parse((await getText(pointer.href)) ?? ''))
		if (!result.success) throw new UpdateError('The fork feed has no valid release reference')
		releaseUrl = result.data.releaseUrl
	}
	const {tag, encodedTag, directory} = releaseReference(releaseUrl, repository)
	const metadataUrl = `https://api.github.com/repos/${repository}/releases/tags/${encodedTag}`
	const metadata = releaseMetadata.safeParse(JSON.parse((await getText(metadataUrl)) ?? ''))
	if (!metadata.success || metadata.data.tag_name !== tag) {
		throw new UpdateError('The fork release immutability could not be established')
	}

	const [manifest, signature, releaseNotes, notesSignature] = await Promise.all([
		getResource(releaseFileUrl(directory, MANIFEST_FILE)).then((response) => readBody(response)),
		getText(releaseFileUrl(directory, MANIFEST_SIGNATURE_FILE)),
		getText(releaseFileUrl(directory, RELEASE_NOTES_FILE), true),
		getText(releaseFileUrl(directory, RELEASE_NOTES_SIGNATURE_FILE), true),
	])
	if (!manifest.length || !signature) throw new ReleaseVerificationError('The fork release is missing signed metadata')
	const {
		release,
		manifest: manifestText,
		manifestHash,
	} = await verifyForkRelease({
		...trust,
		manifest,
		manifestSignatures: readReleaseSignatures(signature),
		releaseNotes,
		releaseNotesSignatures: notesSignature ? readReleaseSignatures(notesSignature) : undefined,
	})
	if (release.version !== tag) throw new ReleaseVerificationError('The signed fork version does not match its tag')
	const artifact = signedArtifact(manifestText, release, channel, version)
	if (!artifact || !semver.gt(release.version, version)) return undefined

	const [asset, ...duplicates] = metadata.data.assets.filter(({name}) => name === artifact.name)
	if (
		!asset ||
		duplicates.length ||
		!matchesReleaseAsset(asset.browser_download_url, repository, directory, artifact.name) ||
		asset.size !== artifact.bytes ||
		asset.digest !== `sha256:${artifact.sha256}`
	)
		throw new ReleaseVerificationError('The immutable fork asset does not match the signed release')
	return {release, manifestHash}
}
