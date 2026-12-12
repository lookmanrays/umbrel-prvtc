import {createHash} from 'node:crypto'

import {readForkReleaseArtifact} from './fork-release-artifact.ts'
import {readEnrolledForkTrustSnapshot, type EnrolledForkProfile} from './fork-trust-profile.ts'
import {readReleaseSignatures, verifyForkRelease} from './release-signing.ts'
import {openVerifiedLocalBundle} from './verified-local-bundle.ts'

// The installed enrollment authority supplies the profile binding. The updater
// must revalidate current policy, the target and the exact bytes at admission.
export type ForkCandidateInput = {manifest: Uint8Array; manifestSignature: string}

export async function verifyForkUpdateAgainstSnapshot(
	enrolledProfile: EnrolledForkProfile | undefined,
	input: ForkCandidateInput & {spoolDirectory: string},
) {
	const {opened, snapshot} = await openVerifiedForkUpdate(enrolledProfile, input)
	await opened.file.close()
	return snapshot
}

// Keep the verified descriptor open for the operation authority's final checks.
export async function openVerifiedForkUpdate(
	enrolledProfile: EnrolledForkProfile | undefined,
	{manifest, manifestSignature, spoolDirectory}: ForkCandidateInput & {spoolDirectory: string},
) {
	const trust = await readEnrolledForkTrustSnapshot(enrolledProfile)
	const {
		release,
		manifest: manifestText,
		manifestHash,
	} = await verifyForkRelease({
		...trust,
		manifest,
		manifestSignatures: readReleaseSignatures(manifestSignature),
	})
	const {name, bytes, sha256, bundleHash, layout, sources} = readForkReleaseArtifact(manifestText, release)
	const artifact = {name, bytes, sha256, bundleHash}

	// Identify the exact policy used, including carried-forward revocations.
	const revoked = new Set(trust.signingKeys.revokedReleases.map(({manifest}) => manifest))
	const policySha256 = createHash('sha256')
		.update(JSON.stringify([trust.profileSha256, trust.signingKeys.text, [...revoked].sort()]))
		.digest('hex')
	const snapshot = {
		verification: 'enrolled-snapshot' as const,
		signerListDate: trust.signingKeys.date.toISOString(),
		release: release.version,
		manifestSha256: manifestHash,
		artifact,
		freshness: 'unverified' as const,
		preflight: 'not-run' as const,
		stageAuthorized: false as const,
	}
	const opened = await openVerifiedLocalBundle(spoolDirectory, artifact)
	return {opened, snapshot, policySha256, layout, sources}
}
