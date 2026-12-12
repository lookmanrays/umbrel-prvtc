import {createHash} from 'node:crypto'

import semver from 'semver'
import {z} from 'zod'

import {readForkReleaseArtifact} from './fork-release-artifact.ts'
import {readForkTrustSnapshot} from './fork-trust-profile.ts'
import {
	DOWNLOAD_SIZE_LIMIT,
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

// Only exact GitHub release assets use this one-hop delivery route.
async function downloadReleaseAsset(url: string, size: number, digest: string) {
	let bytes: Buffer
	try {
		const signal = AbortSignal.timeout(30_000)
		let response = await fetch(url, {signal, credentials: 'omit', redirect: 'manual'})
		if (response.redirected || (response.url && response.url !== url)) throw new Error('Unexpected asset response URL')
		if (response.status === 302) {
			const location = response.headers.get('location')
			await response.body?.cancel()
			const target = location && URL.parse(location)
			if (
				!target ||
				target.href !== location ||
				target.protocol !== 'https:' ||
				target.hostname !== 'release-assets.githubusercontent.com' ||
				target.port ||
				target.username ||
				target.password ||
				location.includes('#') ||
				!target.search ||
				!/^\/github-production-release-asset\/[1-9]\d*\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(
					target.pathname,
				)
			)
				throw new Error('Unqualified release asset redirect')
			url = target.href
			response = await fetch(url, {signal, credentials: 'omit', redirect: 'error'})
		}
		if (response.status !== 200 || response.redirected || (response.url && response.url !== url)) {
			throw new Error('Unexpected release asset response')
		}
		bytes = await readBody(response, size)
	} catch {
		// Fetch or stream errors can contain the provider's signed delivery URL.
		throw new UpdateError('The fork release asset could not be downloaded from its established location')
	}
	if (bytes.length !== size || `sha256:${createHash('sha256').update(bytes).digest('hex')}` !== digest) {
		throw new ReleaseVerificationError('The downloaded fork asset does not match its immutable metadata')
	}
	return bytes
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

	async function getText(url: string) {
		const response = await fetch(url, {
			headers: {'User-Agent': `umbrelOS ${version}`},
			signal: AbortSignal.timeout(30_000),
			credentials: 'omit',
			redirect: 'error',
		})
		if (response.redirected || (response.url && response.url !== url)) {
			throw new UpdateError('The fork delivery location could not be established')
		}
		if (!response.ok) throw new UpdateError('The fork delivery location could not be established')
		return readText(response)
	}

	let releaseUrl = explicitUrl
	if (releaseUrl === undefined) {
		pointer.search = new URLSearchParams({version, device, platform, channel, bootFlow, arch}).toString()
		const result = z.object({releaseUrl: z.string()}).safeParse(JSON.parse(await getText(pointer.href)))
		if (!result.success) throw new UpdateError('The fork feed has no valid release reference')
		releaseUrl = result.data.releaseUrl
	}
	const {tag, encodedTag, directory} = releaseReference(releaseUrl, repository)
	const metadataUrl = `https://api.github.com/repos/${repository}/releases/tags/${encodedTag}`
	const metadata = releaseMetadata.safeParse(JSON.parse(await getText(metadataUrl)))
	if (!metadata.success || metadata.data.tag_name !== tag) {
		throw new UpdateError('The fork release immutability could not be established')
	}
	const {assets} = metadata.data

	function findAsset(name: string) {
		const [asset, ...duplicates] = assets.filter((candidate) => candidate.name === name)
		if (duplicates.length || (asset && !matchesReleaseAsset(asset.browser_download_url, repository, directory, name))) {
			throw new ReleaseVerificationError('The immutable fork asset does not match the signed release location')
		}
		return asset
	}

	async function readAsset(name: string, optional = false) {
		const asset = findAsset(name)
		if (!asset && optional) return undefined
		if (
			!asset ||
			!Number.isSafeInteger(asset.size) ||
			asset.size < 0 ||
			asset.size > DOWNLOAD_SIZE_LIMIT ||
			!asset.digest ||
			!/^sha256:[a-f0-9]{64}$/.test(asset.digest)
		)
			throw new ReleaseVerificationError('The fork release is missing immutable metadata for a release file')
		return downloadReleaseAsset(releaseFileUrl(directory, name), asset.size, asset.digest)
	}

	const [manifest, signature, releaseNotes, notesSignature] = await Promise.all([
		readAsset(MANIFEST_FILE),
		readAsset(MANIFEST_SIGNATURE_FILE),
		readAsset(RELEASE_NOTES_FILE, true),
		readAsset(RELEASE_NOTES_SIGNATURE_FILE, true),
	])
	if (!manifest?.length || !signature?.length)
		throw new ReleaseVerificationError('The fork release is missing signed metadata')
	const {
		release,
		manifest: manifestText,
		manifestHash,
	} = await verifyForkRelease({
		...trust,
		manifest,
		manifestSignatures: readReleaseSignatures(signature.toString('utf8')),
		releaseNotes: releaseNotes?.toString('utf8'),
		releaseNotesSignatures: notesSignature ? readReleaseSignatures(notesSignature.toString('utf8')) : undefined,
	})
	if (release.version !== tag) throw new ReleaseVerificationError('The signed fork version does not match its tag')
	const artifact = readForkReleaseArtifact(manifestText, release, channel)
	if (!artifact.sources.some((source) => source.version === version) || !semver.gt(release.version, version))
		return undefined

	const asset = findAsset(artifact.name)
	if (!asset || asset.size !== artifact.bytes || asset.digest !== `sha256:${artifact.sha256}`)
		throw new ReleaseVerificationError('The immutable fork asset does not match the signed release')
	return {release, manifestHash}
}
