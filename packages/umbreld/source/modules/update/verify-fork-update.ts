import {readForkReleaseArtifact} from './fork-release-artifact.ts'
import {readEnrolledForkTrustSnapshot, type EnrolledForkProfile} from './fork-trust-profile.ts'
import {readReleaseSignatures, verifyForkRelease} from './release-signing.ts'
import {openVerifiedLocalBundle} from './verified-local-bundle.ts'

// The installed enrollment authority supplies the profile binding. The updater
// must revalidate current policy, the target and the exact bytes at admission.
export async function verifyForkUpdateAgainstSnapshot(
	enrolledProfile: EnrolledForkProfile | undefined,
	{
		manifest,
		manifestSignature,
		spoolDirectory,
	}: {manifest: Uint8Array; manifestSignature: string; spoolDirectory: string},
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
	const {name, bytes, sha256, bundleHash} = readForkReleaseArtifact(manifestText, release)
	const artifact = {name, bytes, sha256, bundleHash}
	const {file} = await openVerifiedLocalBundle(spoolDirectory, artifact)
	await file.close()

	return {
		verification: 'enrolled-snapshot' as const,
		signerListDate: trust.signingKeys.date.toISOString(),
		release: release.version,
		manifestSha256: manifestHash,
		artifact,
		freshness: 'unverified' as const,
		preflight: 'not-run' as const,
		stageAuthorized: false as const,
	}
}
