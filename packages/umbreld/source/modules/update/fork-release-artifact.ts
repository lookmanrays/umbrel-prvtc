import semver from 'semver'

import {ReleaseVerificationError, isCanonicalForkReleaseVersion, type ReleaseManifest} from './release-signing.ts'

const safeAssetName = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/
const buildId = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/
const supportedLayout = 'amd64-uefi-grub-ab'

// Verify the fields the stock manifest parser deliberately leaves uninterpreted.
// The installed source build, layout and bundle contents still need stage admission.
export function readForkReleaseArtifact(
	manifest: string,
	release: ReleaseManifest,
	channel: 'stable' | 'testing' = semver.prerelease(release.version) ? 'testing' : 'stable',
) {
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

	const sourceLines = fields.get('Fork-Source') ?? []
	if (!sourceLines.length || new Set(sourceLines).size !== sourceLines.length) throw invalid()
	const sources = sourceLines.map((source) => {
		const [kind, version, build, ...extraSource] = source.split(' ')
		if (
			(kind !== 'stock' && kind !== 'fork') ||
			extraSource.length ||
			!version ||
			!isCanonicalForkReleaseVersion(version) ||
			!build ||
			!buildId.test(build)
		)
			throw invalid()
		return {kind, version, build}
	})

	const [name, length, ...extraArtifact] = one('Fork-Artifact').split(' ')
	const bytes = Number(length)
	const file = release.files[name]
	const bundleHash = file?.bundle
	if (
		extraArtifact.length ||
		!safeAssetName.test(name) ||
		!/^[1-9]\d*$/.test(length ?? '') ||
		!Number.isSafeInteger(bytes) ||
		bytes >= 2 ** 31 ||
		file?.arch !== 'amd64' ||
		file.bootFlow !== 'grub' ||
		!bundleHash ||
		!/^sha512-256:[0-9a-f]{64}$/.test(bundleHash) ||
		fileLines.length !== Object.keys(release.files).length
	)
		throw invalid()

	for (const [filename, ...details] of fileLines) {
		const listed = release.files[filename]
		if (!safeAssetName.test(filename) || !listed || listed.type) throw invalid()
		const expected = [`sha256:${listed.sha256}`]
		if (filename === name) expected.push(`bundle:${bundleHash}`, 'boot-flow:grub', 'arch:amd64')
		if (details.length !== expected.length || !expected.every((detail) => details.includes(detail))) throw invalid()
	}
	return {name, bytes, sha256: file.sha256, bundleHash, layout: supportedLayout, sources}
}
