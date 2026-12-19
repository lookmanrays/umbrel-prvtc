# Incremental delivery · A6

**Start with I1.** Implement the independent address policy and effective private entry rule together. Each can begin immediately after implementation authorization. Converge public routes, bind both callbacks and connect launch. Keep I2 household work and I3 protection moving as soon as their own inputs are defined. No release label or calendar follows from the increment number.

Rows below are in dependency order within each increment. Hard inputs are direct Work IDs, including cross-increment edges. An empty list means no other atom is required. Existing components, authorization, hardware and applicable runtime evidence still matter. Reuse an applicable existing result instead of repeating it. A condition applies only to its row and its actual consumers. The boundary paragraph states what may be claimed together after integrated evidence. All evidence described here is for future implementation.

<a id="i1"></a>

## I1 · App addresses and entry modes

**First release boundary.** Start `LA01-W1` and `LA02-W1` side by side. Combine address, protected route and correct launch with the private/public session and callback pair. Carry forward only confirmed legacy choices. Qualify a native service mode in its supported service context. A protected-web release can ship before an optional service profile without claiming that client.

**Reuse and demonstrate.** PR #1 and R2-39 supply routing and existing account evidence. From one authorized browser install an eligible app. Observe an assigned but unpublished address. Enable, open with no port, rename, withdraw, check local access, then confirm restart and matching reinstall. Use the same Owner on both HTTPS entries, verify the same Home and deny public administration over the applicable API and socket. Confirm the existing private recovery path remains usable. For a native endpoint check its own client challenge.

**Independent starts** · `LA01-W1`, `LA02-W1`.

| Work | Result and binding specification | Hard inputs | Disposition | Readiness and local condition |
| --- | --- | --- | --- | --- |
| LA01-W1 | [Persist one base and assign stable addresses](P01.md#la01-m1) | — | DELTA | READY |
| LA02-W1 | [Constrain account sessions by verified entry](P02.md#la02-m1) | — | DELTA | READY |
| LA01-W2 | [Converge protected public routes on actual policy](P01.md#la01-m2) | `LA01-W1` | DELTA | READY |
| LA02-W2 | [Support the two exact dashboard OIDC entries](P02.md#la02-m1) | `LA02-W1` | DELTA | READY |
| LA01-W3 | [Open only the authorized destination for this dashboard](P01.md#la01-m3) | `LA01-W2`, `LA02-W1` | DELTA | READY |
| LA01-W4 | [Support explicit native service authentication on qualified endpoints](P01.md#la01-m2) | `LA01-W2` | DELTA | READY |

<a id="i2"></a>

## I2 · Household access and app SSO

**Release boundary.** Deliver an invite, membership, visible resource grants and functioning supported application login. Provisioning, grant enforcement and client configuration may progress separately. Client registration may consume a stable private HTTPS origin. It does not need every public route. Release the SMB projection separately if needed and label any remaining unsupported protocol precisely.

**Reuse and demonstrate.** Build on linked accounts and Home evidence from R2-12/15, the R2-18 socket case and the R2-20/25 components. Have one invited member enroll, use a selected compatible app through its native SSO, read a read-only folder, write an allowed folder and lose the withdrawn access. Include actual Samba behavior for its claim. Record application-native session limits. An arbitrary new pilot or login screen alone adds no evidence.

Use the dependencies below.

| Work | Result and binding specification | Hard inputs | Disposition | Readiness and local condition |
| --- | --- | --- | --- | --- |
| LA02-W3 | [Provision linked members and enforce account lifecycle](P02.md#la02-m2) | `LA02-W1` | DELTA | READY |
| LA02-W8 | [Manage scoped OIDC clients for installed applications](P02.md#la02-m4) | `LA02-W1` | DELTA | READY |
| LA02-W4 | [Connect household group actions to Rauthy](P02.md#la02-m2) | `LA02-W3` | DELTA | READY |
| LA02-W5 | [Resolve application grants at list and gateway boundaries](P02.md#la02-m3) | `LA02-W4` | DELTA | READY |
| LA02-W6 | [Apply read-only and writable folder grants throughout Files](P02.md#la02-m3) | `LA02-W4` | DELTA | READY |
| LA02-W9 | [Deliver working native OIDC sign-in and lifecycle](P02.md#la02-m4) | `LA02-W8`, `LA02-W5` | DELTA | READY |
| LA02-W7 | [Constrain managed Samba exports to actual folder rights](P02.md#la02-m3) | `LA02-W6` | DELTA | READY |

<a id="i3"></a>

## I3 · Native recovery

**Release boundary.** Deliver routine encrypted capture to an independent local target and recovery of a selected file. Claim whole-install recovery only after the common promotion path and selected restore are integrated. The independent boot/OTA fallback can be prepared separately. Agree the saved identity, grants and callback shape with I1/I2 up front. Do not wait for their entire UI.

**Reuse and demonstrate.** Retain scoped R1-06 file evidence, R2-27 helper checks and R2-35 disposable boot evidence. Create a fresh matched point, reconnect without the original host and recover a file separately. Restore the chosen instance to a compatible disposable destination, verify the selected rights, previous Home and app access, then ordinary restart. Distinguish this from boot repair preserving newer data. An untested physical fallback remains explicitly unverified.

**Independent starts** · `LA04-W1`, `LA04-W2`, `LA04-W5`.

| Work | Result and binding specification | Hard inputs | Disposition | Readiness and local condition |
| --- | --- | --- | --- | --- |
| LA04-W1 | [Retain or configure an independent local Kopia destination](P04.md#la04-m1) | — | CONFIGURE | READY |
| LA04-W2 | [Prepare a matched native and managed identity payload](P04.md#la04-m2) | — | DELTA | READY |
| LA04-W5 | [Establish independent local boot and OTA repair access](P04.md#la04-m7) | — | CONFIGURE | READY |
| LA04-W3 | [Activate only matching installation and issuer state](P04.md#la04-m3) | `LA04-W2` | DELTA | READY |
| LA04-W12 | [Integrate managed recovery material in ordinary primary backups](P04.md#la04-m2) | `LA04-W2` | DELTA | READY |
| LA04-W4 | [Recover one selected primary through onboarding or Settings](P04.md#la04-m3) | `LA04-W3`, `LA04-W12` | DELTA | READY |

<a id="i4"></a>

## I4 · Storage and Files

**Release boundary.** Deliver safe independent attachment and valid consumer placement, or separately ship remote Files browse/import. Owner-only paths need no household rollout. Nested group shares consume the P02 decision. A real Google Drive connection needs authorized registration and an eligible account.

**Reuse and demonstrate.** Retain R2-24 account isolation and native USB, SMB, app move and custom disk evidence. With non-production data reattach a selected disk, choose an eligible folder and VM disk and refuse a substitute device. Exercise a selected network share. Import from a remote listing without deleting unrelated content, then qualify Drive read-only access when available. Preserve existing mirrors.

**Independent starts** · `LA03-W1`, `LA03-W7`, `LA03-W8`.

| Work | Result and binding specification | Hard inputs | Disposition | Readiness and local condition |
| --- | --- | --- | --- | --- |
| LA03-W1 | [Resolve managed roots by verified backing](P03.md#la03-m1) | — | DELTA | READY |
| LA03-W7 | [Read and import remote content without mirroring](P03.md#la03-m5) | — | DELTA | READY |
| LA03-W8 | [Enable the ordinary Google Drive connection flow](P03.md#la03-m5) | — | DELTA | READY |
| LA03-W2 | [Attach and safely detach selected internal storage](P03.md#la03-m1) | `LA03-W1` | DELTA | READY |
| LA03-W3 | [Connect a private NFS export through Files](P03.md#la03-m1) | `LA03-W1` | DELTA | READY |
| LA03-W5 | [Bind app settings and data moves to selected storage](P03.md#la03-m3) | `LA03-W1` | DELTA | READY |
| LA03-W6 | [Extend native VM disk selection to catalog guests](P03.md#la03-m4) | `LA03-W1` | DELTA | READY |
| LA03-W9 | [Activate an authorized read-only Google Drive client](P03.md#la03-m5) | `LA03-W7`, `LA03-W8` | CONDITIONAL | CONDITIONAL · Confirm a permitted client for this fork with Drive API, exact supported redirect, eligible account and read-only consent. Keep this provider unavailable if no such configuration exists. |
| LA03-W4 | [Bind nested share grants to mounted folders](P03.md#la03-m2) | `LA03-W1`, `LA02-W6` | DELTA | READY |

<a id="i5"></a>

## I5 · Extended protection and offline migration

**Release boundary.** S3 and SFTP are separable extensions. A dedicated Time Machine share, recovery of opted-in roots, and current-fork offline disk migration are distinct deliveries. Only supplemental backup composition needs the primary capture format and selected extra sources. Migration consumes common activation, not an available cloud repository.

**Reuse and demonstrate.** Keep #34/#35 selection and capacity behavior. For each delivered backend write and reconnect with independently supplied credentials. For one retained primary include one additional root and omit another. Recover to an eligible mapped destination and show that a missing required piece prevents a complete claim. Move a clean stopped supported x86/ZFS source into a fresh compatible installation with existing accounts and data intact, leaving the source unchanged. Confirm the selected Time Machine destination from a Mac.

**Independent starts** · `LA04-W6`, `LA04-W13`.

| Work | Result and binding specification | Hard inputs | Disposition | Readiness and local condition |
| --- | --- | --- | --- | --- |
| LA04-W6 | [Add native S3 create and reconnect](P04.md#la04-m1) | — | DELTA | READY |
| LA04-W13 | [Add native SFTP create and reconnect](P04.md#la04-m1) | — | DELTA | READY |
| LA04-W10 | [Expose a dedicated private Time Machine share](P04.md#la04-m6) | `LA03-W1` | DELTA | READY |
| LA04-W11 | [Bind repository paths to real mounted storage](P04.md#la04-m1) | `LA03-W1` | DELTA | READY |
| LA04-W9 | [Migrate the supported stopped x86/ZFS installation directly](P04.md#la04-m5) | `LA04-W3` | DELTA | READY |
| LA04-W7 | [Retain selected additional sources with the primary](P04.md#la04-m4) | `LA04-W12`, `LA03-W1` | DELTA | READY |
| LA04-W8 | [Recover the exact recorded extra roots](P04.md#la04-m4) | `LA04-W4`, `LA04-W7` | DELTA | READY |

<a id="i6"></a>

## I6 · Workload network selection

**Release boundary.** Ship direct networking for each supported app or VM adapter independently after the physical profile contract. An independent guest client can use the existing direct path. A selective exit stays separate. It needs one real attached consumer for the first observation, then evidence for any additional advertised adapter.

**Reuse and demonstrate.** Build on physical interface enumeration, the native confirm/revert path, current NAT and bridge behavior. Compare two real selected workloads, actual egress, DNS and supported families. Retain management and gateway access during loss and reconnection. For an exit claim also observe the physical transport, direct peer and guest underlay staying direct. A host-wide exit change cannot qualify.

**Independent starts** · `LA05-W1`, `LA05-W4`.

| Work | Result and binding specification | Hard inputs | Disposition | Readiness and local condition |
| --- | --- | --- | --- | --- |
| LA05-W1 | [Extend Advanced Network with durable profiles and scoped direct routing](P05.md#la05-m1) | — | DELTA | READY |
| LA05-W4 | [Connect a VM to its own Tailnet over a direct connection](P05.md#la05-m3) | — | CONFIGURE | READY |
| LA05-W2 | [Route supported app projects on their selected connection](P05.md#la05-m2) | `LA05-W1` | DELTA | READY |
| LA05-W3 | [Bind NAT machines to physical profiles](P05.md#la05-m2) | `LA05-W1` | DELTA | READY |
| LA05-W5 | [Scope the existing active exit to a single physical profile](P05.md#la05-m3) | `LA05-W1` | CONDITIONAL | CONDITIONAL · Confirm one installed client can preserve host/private routes, constrain the tunnel transport, DNS and families, and prevent fallback through loss or refresh. Otherwise keep unavailable pending a topology decision. |

<a id="i7"></a>

## I7 · Private workspaces and console windows

**Release boundary.** Full guests, independent headless services and owner console frames can start separately. Assigned-member access consumes the effective entry contract and its own server enforcement. A catalog guest needs I4 only for non-default placement and I6 only for named egress. Do not require the application-session transport for full VMs or the window feature.

**Reuse and demonstrate.** Use current KVM/libvirt, Machines and native viewer checks. Open a normal guest and a VM beside Files. Check closing, focus and intentional separate-view takeover. For assignment, deny a different user's console and audio. For the application VM require one real desired app and resume the same running work over approved browser and native access. Guest reboot is a different promise. Keep unsupported app, graphics and peripheral claims local.

**Independent starts** · `LA06-W1`, `LA06-W3`, `LA06-W4`, `LA06-W6`, `LA06-W7`, `LA08-W1`.

| Work | Result and binding specification | Hard inputs | Disposition | Readiness and local condition |
| --- | --- | --- | --- | --- |
| LA06-W1 | [Configure full desktop guests in Machines](P06.md#la06-m1) | — | CONFIGURE | READY |
| LA06-W3 | [Configure a private native desktop client path](P06.md#la06-m3) | — | CONFIGURE | READY |
| LA06-W4 | [Prepare a personal Linux Application VM](P06.md#la06-m3) | — | CONFIGURE | READY |
| LA06-W6 | [Set up desired compatible guest applications](P06.md#la06-m3) | — | CONFIGURE | READY |
| LA06-W7 | [Configure a standalone headless service](P06.md#la06-m4) | — | CONFIGURE | READY |
| LA06-W8 | [Support a required portless native service package](P06.md#la06-m4) | — | CONDITIONAL | CONDITIONAL · An identified service must need native App Store lifecycle without a browser port, and an independent Compose project must be insufficient. Otherwise omit this change. |
| LA06-W9 | [Enable Zed where the guest can render it](P06.md#la06-m3) | — | CONDITIONAL | CONDITIONAL · Confirm usable guest Vulkan 1.3 and file chooser, URI and secret portals or supported equivalent in the selected session. |
| LA08-W1 | [Detach, operate and return authorized VM displays beside Files](P08.md#la08-m1) | — | DELTA | READY |
| LA06-W2 | [Enforce private account-scoped machine display access](P06.md#la06-m2) | `LA02-W1` | DELTA | READY |
| LA06-W5 | [Enable private browser and native thin-client continuity](P06.md#la06-m3) | `LA06-W4` | CONDITIONAL | CONDITIONAL · Select a maintained client and display combination only when it can resume the same desired app session with usable touch, keyboard and clipboard and native options on all target platforms. |

<a id="i8"></a>

## I8 · Daily services and independent packages

**Release boundary.** Package individual ready services now using private access, existing storage and supported native authentication. Combine only the office editor and its Seafile save path for the co-edit claim. For a published endpoint, use I1. For centralized app login, use I2. For additional media roots or guaranteed restore coverage, integrate only the relevant I4/I5 and I3 contracts. A missing provider or external product does not hold the others.

**Reuse and demonstrate.** Retain native store and Compose lifecycle. Use one normal journey per delivered product, including mail plus PIM from a native client, library save and desktop co-edit, actual video/music and opening an indexed book. Show ordinary restart and the intended data location. For each external package confirm its own icon, authenticated launch, persistent data and supported update. External mail cutover requires separate authority.

**Independent starts** · `LA07-W1`, `LA07-W5`, `LA07-W7`, `LA07-W8`.

| Work | Result and binding specification | Hard inputs | Disposition | Readiness and local condition |
| --- | --- | --- | --- | --- |
| LA07-W1 | [Configure local Stalwart for mail, calendars and contacts](P07.md#la07-m1) | — | CONFIGURE | READY |
| LA07-W3 | [Configure supported server-side account aggregation only when qualified](P07.md#la07-m1) | — | CONDITIONAL | CONDITIONAL · Actual provider list and a maintained ready server-side backend support the required bidirectional native-client behavior with approved account access. |
| LA07-W5 | [Configure Seafile CE libraries and native clients](P07.md#la07-m2) | — | CONFIGURE | READY |
| LA07-W7 | [Configure Jellyfin video and music access](P07.md#la07-m3) | — | CONFIGURE | READY |
| LA07-W8 | [Package Kavita for folder-based reading](P07.md#la07-m3) | — | CONFIGURE | READY |
| LA07-W9 | [Enable specialist music playback if requested](P07.md#la07-m3) | — | CONDITIONAL | CONDITIONAL · Owner selects a specialist music client experience beyond the required Jellyfin use. |
| LA07-W10 | [Enable optional audiobook playback](P07.md#la07-m3) | — | CONDITIONAL | CONDITIONAL · Owner selects audiobook support for an actual collection. |
| LA09-W1 | [Package Privatica AC for the existing community store](P09.md#la09-m4) | — | CONDITIONAL | CONDITIONAL · Obtain a compatible released Privatica AC image, its configuration, icon, data and upgrade contract, and an approved Git and image source reachable by the device. |
| LA09-W2 | [Package lightweight TAM for the existing community store](P09.md#la09-m4) | — | CONDITIONAL | CONDITIONAL · Obtain a compatible released lightweight TAM image, its configuration, icon, data and upgrade contract, and an approved Git and image source reachable by the device. |
| LA07-W4 | [Connect separately approved Internet mail routing](P07.md#la07-m1) | `LA07-W1` | CONDITIONAL | CONDITIONAL · Separate owner cutover authorization, approved domain, suitable TCP edge, private path, DNS control and viable outbound IP/PTR or authorized relay. |
| LA07-W6 | [Attach ONLYOFFICE Docs CE to Seafile](P07.md#la07-m2) | `LA07-W5` | CONFIGURE | READY |
| LA07-W2 | [Connect optional Bulwark webmail](P07.md#la07-m1) | `LA07-W1`, `LA02-W9` | CONDITIONAL | CONDITIONAL · Owner selects webmail and the exact installed Stalwart and Bulwark versions support the intended Rauthy sign-in. |

## Conditions for combined outcomes

These checks apply only to the stated combination. Include each provider and its prerequisite closure or equivalent accepted evidence before enabling or claiming that result. They impose no blanket coding sequence.

| Selected outcome | Required providers | Evidence or limit |
| --- | --- | --- |
| Enabling new management, publication or VM viewer controls on a public-capable installation | `LA02-W1` | Require effective private Owner rights for management. Deny public VM access, administrative HTTP/API and WS actions, and MCP. Development may proceed independently on an isolated private target. |
| Claiming correct protected public dashboard and app launch on both entry paths | `LA01-W3`, `LA02-W2` | Use the same linked Owner and one permitted app. Check a public admin denial as well as native private recovery. |
| Publishing a native HTTP client endpoint without an interactive dashboard login | `LA01-W4`, `LA02-W1` | Require a reviewed service-specific authenticated listener. Unverified services remain private or browser-protected. |
| Binding an app client to a P01-derived address · `LA01-R3`, `LA02-R13` | `LA01-W1`, `LA02-W8` | Resolve the currently approved endpoint before registration. A separately verified private HTTPS endpoint needs no P01 setting. |
| Claiming managed app SSO for a selected service | `LA02-W9` | Use a real compatible installed app, an explicitly linked user and denial after withdrawal. Never require an arbitrary named pilot. |
| Exposing an additional mounted subfolder to a managed SMB member · `LA03-R8`, `LA02-R12` | `LA03-W4`, `LA02-W7` | Use only the resolved root and the effective mode at the protocol boundary. Withhold it on loss or downgrade. |
| Offering a selected Time Machine destination to a managed member | `LA04-W10`, `LA02-W7` | Enforce effective write rights. An owner-only destination can use existing SMB rights independently. |
| Claiming full recovery for a point containing required supplemental sources | `LA04-W8` | Verify each exact pinned child and mapped target before activation. A primary-only reader must refuse that activation. |
| Using an opted-in additional internal disk as a repository | `LA03-W2`, `LA04-W11` | Require a genuinely independent backing and a positive identity match at reopen. |
| Offering a catalog VM on a selected extra root | `LA03-W6` | Resolve the actual backing and refuse an absent or unsuitable disk. Default local guests remain available. |
| Offering a named direct profile to a NAT guest | `LA05-W3` | Bind the selected source to the requested egress, including its DNS. A default guest underlay requires no selector. |
| Offering a console frame to an assigned member | `LA08-W1`, `LA06-W2` | Apply scoped authorization, closure of active console and audio on revoke, and filtering of events and controls. |
| Claiming a desired guest application survives thin-client reconnection | `LA06-W5`, `LA06-W6` | Observe the same running app session in the private browser and native client. Check Zed separately only if selected. |
| Claiming native protection for a selected service database | `LA04-W12` | Prove a matched restore of the requested data using that service's supported consistency boundary. Add the supplemental rule for external data. |

## Release and recovery policy

Combine compatible, completed changes when useful. Treat identity and exposure, stored data, boot/update trust, credentials and other sensitive changes under the repository's independent review and designated approval rules. Preserve existing public-safe review practice. Verify the affected candidate after changes. Keep operational evidence restricted.

Use the current signed OTA, release manifest, keys, channels and ordinary rollback. No custom updater, capacity purchase, workflow changes or mandatory release per atom. Before any separately authorized live upgrade confirm independent recovery appropriate to the exact candidate, including matching identity state, existing data and a compatible fallback. A missing prerequisite holds that operation. Do not simulate failure on the owner's working system. Physical transfer time is not a reason to require a prolonged test campaign. Record code complete, verified on a named class of target, accepted and actually deployed as separate facts.
