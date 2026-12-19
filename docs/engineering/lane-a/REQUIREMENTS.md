# Requirement map · A2

Each line describes one bounded outcome, retained component or exclusion. The module link opens its specification. Its state owner and output define the provider and consumer. Follow Work IDs into [the graph](work.json) for the actual change and evidence. A blank Work column means deliberate reuse or exclusion. The increment records where the contract is consumed first. Cross-cutting controls remain applicable in later increments.

## P01 · Application subdomains and access

SD-01 v0.3 · [Specification](P01.md)

**[LA01-M1](P01.md#la01-m1) · Address and publication settings**
Umbrel FileStore settings.appSubdomains owns base, retained aliases and explicit publication intent by app ID. One effective assignment per eligible app for Settings, ingress and P02 callback planning.

**[LA01-M2](P01.md#la01-m2) · Public app routes and authentication**
LanIngress owns the effective route and live listener. AppGateway enforces the selected browser contract. The service owns native protocol authentication. Resolved HTTP and WS access for authorized browsers, eligible P07 clients and P02 handoffs.

**[LA01-M3](P01.md#la01-m3) · Dashboard launch**
apps.list and LanIngress supply scoped launch metadata. AppsProvider and useLaunchApp use that result. The right user-visible destination from icons and launch dialogs, including unavailable state.

| Requirement and source | Outcome | Disposition | Module | Increment and Work | Source evidence and boundary |
| --- | --- | --- | --- | --- | --- |
| LA01-R1 · SD-01 §2 · PH-001 | Retain one-label validation and eligible-app conventions. | REUSE | [LA01-M1](P01.md#la01-m1) | I1 | PR #1 AppSubdomains validates a DNS base and excludes reserved management IDs. |
| LA01-R2 · SD-01 §3 Global · PH-002 | Configure one durable base with explicit enablement and deliberate legacy transition. | DELTA | [LA01-M1](P01.md#la01-m1) | I1 LA01-W1 | LanIngress currently reads the environment at construction. Confirm former publication choices before activating them. |
| LA01-R3 · SD-01 §3 Per-app | Assign eligible addresses on install, default publication off, expose edit, reset, copy and conflict handling across reinstall. | DELTA | [LA01-M1](P01.md#la01-m1) | I1 LA01-W1 | App ID derivation exists. Persistent opt-in, retained label reservations and settings are missing. · Binding an app client to a P01-derived address also needs LA02-W8 |
| LA01-R4 · SD-01 §3 Lifecycle | Reuse native route candidate discovery, startup convergence, private ports and ordinary lifecycle. | REUSE | [LA01-M2](P01.md#la01-m2) | I1 | getAppIngressCandidates, refresh and the ready check already supply the routing boundary. Preserve local proxy choices. |
| LA01-R5 · SD-01 §3 Authentication | Keep default public Umbrel login, per-app permission and handoff. | REUSE | [LA01-M2](P01.md#la01-m2) | I1 | ensurePublicAppGateway forces auth, AppGateway checks access and app-auth resolves the HTTPS return origin. |
| LA01-R6 · SD-01 §3 Lifecycle | Publish only enabled eligible apps, withdraw old connections and honor update, restore and recovery holds. | DELTA | [LA01-M2](P01.md#la01-m2) | I1 LA01-W2 | Existing publicGateway early return does not track owner setting, alias, mode or login-origin changes. |
| LA01-R7 · SD-01 §3 Launch | Supply and consume fresh authorized publicLaunch for the correct destination without port fallback. | DELTA | [LA01-M3](P01.md#la01-m3) | I1 LA01-W3 | apps.list omits unconfigured projection, useLaunchApp otherwise takes the local fallback and owner-only settings invalidation misses members. |
| LA01-R8 · SD-01 §§3–4 · PH-018 | Offer explicit service-auth HTTP access for native clients and app-specific canonical endpoints. | DELTA | [LA01-M2](P01.md#la01-m2) | I1 LA01-W4 | Public path forces interactive login. Derive reviewed capabilities only, preserving local service variables. P07 owns selected integrations and version checks. |
| LA01-R9 · SD-01 §§1, 4, 7 | Arbitrary external FQDNs, independent DNS/TLS provisioning and universal redirect rewriting. | DEFERRED | [LA01-M1](P01.md#la01-m1) | — | The approved boundary is a single wildcard under the existing qualified edge. |

## P02 · Rauthy, household users and application SSO

SD-02 v0.3 · [Specification](P02.md)

**[LA02-M1](P02.md#la02-m1) · Trusted entry and effective privileges**
LanIngress verifies the entry path. Auth owns native session authority and the single dashboard client binding. AccountIdentity retains one immutable account mapping. Request-scoped effective rights for P01, P03, P06 and P09 including MCP admission, plus two exact dashboard login contexts.

**[LA02-M2](P02.md#la02-m2) · Managed household lifecycle**
Rauthy controls identity, credentials, status and groups. User and AccountIdentity own native IDs, proof of binding, local suspension and Homes. Active linked accounts, status, verified memberships and real Users actions for permission and application consumers.

**[LA02-M3](P02.md#la02-m3) · Resource permissions and managed SMB**
Native appMemberShares and files.memberShares own grants. MemberShares resolves paths. Samba derives eligible exports and controls protocol credentials. One effective grant per resource and operation for the gateway, list, Files, P03 destinations, P04 preflight and SMB clients.

**[LA02-M4](P02.md#la02-m4) · Installed application SSO**
Apps owns enabled integration intent per installed app. Rauthy owns each application client. The service owns its account mapping, roles and sessions. Owner-activated automatic or manual OIDC setup for compatible installed apps, with truthful native login and revocation status.

| Requirement and source | Outcome | Disposition | Module | Increment and Work | Source evidence and boundary |
| --- | --- | --- | --- | --- | --- |
| LA02-R1 · SD-02 §2 · PH-016 | Preserve the deployed Rauthy service, R2 passkey login and issuer/subject mapping. | REUSE | [LA02-M1](P02.md#la02-m1) | I1 | Managed Rauthy 0.38.3, readDashboardOidc and AccountIdentity preserve existing sign-in, MFA and native IDs. |
| LA02-R2 · SD-02 Owner decision · §§1, 3 | Separate private Owner authority from public ordinary use of the same identity, Home and allowed apps. | DELTA | [LA02-M1](P02.md#la02-m1) | I1 LA02-W1 | isOwner, authorizeApp and member projections currently rely on account ID alone. Entry and authenticated ceiling must constrain effective access. |
| LA02-R3 · SD-02 Owner decision · SD-06, SD-09 | Enforce actual path on administrative HTTP/API/WS, private display and MCP access. | DELTA | [LA02-M1](P02.md#la02-m1) | I1 LA02-W1 | The current WS context carries a principal alone. Target admission and scope decisions must include trusted entry. MCP keeps separate bearer auth. |
| LA02-R4 · SD-02 P2-01 · §7 | Use the same client and issuer at the two exact registered HTTPS callbacks and resume protected app login. | DELTA | [LA02-M1](P02.md#la02-m1) | I1 LA02-W2 | Router and binding assume one exact redirect. Preserve strict flow checks and approved legacy binding while adding the second context. |
| LA02-R5 · SD-02 §§2, 4 | Preserve immutable IDs, native Home layout, explicit deletion and private recovery. | REUSE | [LA02-M2](P02.md#la02-m2) | I2 | User.createUser, AccountIdentity and native cleanup already retain individual account state and tombstones. |
| LA02-R6 · SD-02 §§3–4 · R2-16–18 | Invite, explicitly link, enroll and manage active household users, self-service and sessions. | DELTA | [LA02-M2](P02.md#la02-m2) | I2 LA02-W3 | Creation is local today and bootstrap is temporary. Bind provider management to the existing Users UI, member records and private operator controls. |
| LA02-R7 · SD-02 §4 | Enforce disable, restore eligibility and revocation without deleting files. | DELTA | [LA02-M2](P02.md#la02-m2) | I2 LA02-W3 | Stored status and native revocation primitives exist but admission currently checks existence in multiple paths. |
| LA02-R8 · SD-02 §§3–4 · R2-25 | Edit provider groups and display effective membership in native Users. | DELTA | [LA02-M2](P02.md#la02-m2) | I2 LA02-W4 | UsersAccessPanel has injectable actions. The shipped Settings route supplies no ownerAccess. |
| LA02-R9 · SD-02 §§2–4 · R2-12 | Retain legacy user and all-member permissions and path containment. | REUSE | [LA02-M3](P02.md#la02-m3) | I2 | Existing share lists, wildcard semantics, private user roots and held-directory containment remain authoritative for legacy records. |
| LA02-R10 · SD-02 §§3–4 | Authorize applications for individual and group targets across views, handoffs and connections. | DELTA | [LA02-M3](P02.md#la02-m3) | I2 LA02-W5 | Current appMemberShares holds direct recipients. Extend effective resolution and the existing access-change sweep. |
| LA02-R11 · SD-02 §4 · PH-019 | Enforce individual and group RO/RW folder access with private spaces and overlap semantics. | DELTA | [LA02-M3](P02.md#la02-m3) | I2 LA02-W6 | MemberShares has the access decision interface. Current production grants are RW only. P03 extends storage-specific eligibility. |
| LA02-R12 · SD-02 §4 · R2-23 | Manage SMB access and selected exports within actual protocol permissions. | DELTA | [LA02-M3](P02.md#la02-m3) | I2 LA02-W7 | Self-owned shares and credentials exist. The current share template is writable with forced root and lacks derived shared-folder limits. · Exposing an additional mounted subfolder to a managed SMB member also needs LA03-W4 |
| LA02-R13 · SD-02 §5 · R2-20 | Manage separate owned OIDC clients with exact app callbacks and scope. | DELTA | [LA02-M4](P02.md#la02-m4) | I2 LA02-W8 | The prepared client only targets immich-web and is not wired to the production app action. Reuse scoped policy readback. · Binding an app client to a P01-derived address also needs LA01-W1 |
| LA02-R14 · SD-02 §§5–7 · PH-016 | Provide actual automatic and manual supported-app sign-in, account linking and lifecycle. | DELTA | [LA02-M4](P02.md#la02-m4) | I2 LA02-W9 | Manifest support alone does not deliver configuration. Use app-native settings and demonstrate a desired compatible app without selecting a compulsory pilot. |
| LA02-R15 · SD-02 §5 Native service clients | Retain gateway-own-login for unsupported apps and independent native protocols. | REUSE | [LA02-M4](P02.md#la02-m4) | I2 | Gateway and app login already coexist. P01 handles protected publication and service mode. P07 owns selected client integrations. |
| LA02-R16 · SD-02 §§1, 5 · R2-21 | Named Immich pilot, default LDAP, universal protocol SSO and enterprise IAM. | DEFERRED | [LA02-M4](P02.md#la02-m4) | — | Existing example remains lineage only. Generic supported-app SSO remains active. |

## P03 · Storage, Files & Cloud

SD-03 v1.1 · [Specification](P03.md)

**[LA03-M1](P03.md#la03-m1) · Mounted storage in Files**
Files owns native mount preferences and network configuration. Live OS mounts and hardware status determine availability. Verified mounted roots and DestinationRef resolution for Files, apps, machines, Cloud and P04.

**[LA03-M2](P03.md#la03-m2) · Personal and shared folders**
MemberShares owns file grants under P02. Files validates backing and containment for each selected folder. Authorized mounted subfolders to existing Files and P02 Samba enforcement.

**[LA03-M3](P03.md#la03-m3) · Application data and folder selection**
App stores native dataRootLocation, move marker and service mount choices. Files validates storage. Supported app-data moves and bound per-service folders for native Apps and daily services.

**[LA03-M4](P03.md#la03-m4) · VM disk placement**
Machines stores diskPath and the selected parent backing in its existing machine definition. Validated custom or catalog disk location to the existing native guest lifecycle in P06.

**[LA03-M5](P03.md#la03-m5) · Personal Cloud access**
CloudManager owns per-account records and jobs. CloudAuth and CloudRclone own provider configuration and transfer. Files controls local writes. Authenticated remote listing, selected download and non-destructive import alongside existing protected mirrors.

| Requirement and source | Outcome | Disposition | Module | Increment and Work | Source evidence and boundary |
| --- | --- | --- | --- | --- | --- |
| LA03-R1 · SD-03 §§2–3 | Keep independent USB storage and supported Files formats | REUSE | [LA03-M1](P03.md#la03-m1) | I4 | ExternalStorage already filters USB devices, mounts allowed filesystems, supplies synthetic ownership where needed and coordinates safe removal. |
| LA03-R2 · SD-03 §§3–5 | Select and revalidate an exact backing for long-lived references | DELTA | [LA03-M1](P03.md#la03-m1) | I4 LA03-W1 | Files resolves UUID or configured endpoint for subdirectories. Exact root selection, parent identity and live network source verification remain. |
| LA03-R3 · SD-03 §3 | Attach an eligible independent SATA/NVMe partition without data conversion | DELTA | [LA03-M1](P03.md#la03-m1) | I4 LA03-W2 | Internal inventory and RAID exist. Files discovery is USB-only and its formatting path shares that filter. |
| LA03-R4 · SD-03 §5 | Connect existing SMB shares | REUSE | [LA03-M1](P03.md#la03-m1) | I4 | NetworkStorage.addShare and its watcher already persist, mount and reconnect CIFS shares with server credentials. |
| LA03-R5 · SD-03 §5 | Use private NFS client mounts with explicit access mode | DELTA | [LA03-M1](P03.md#la03-m1) | I4 LA03-W3 | The existing mount implementation and dialog are CIFS-only. The image inventory omits nfs-common. |
| LA03-R6 · SD-03 §§3,5,8 | Unified storage catalog, automatic storage migration, generalized quotas and NFS exports | DEFERRED | [LA03-M1](P03.md#la03-m1) | — | Existing independent mount choices are sufficient. No pooling or automatic selection is authorized. |
| LA03-R7 · SD-03 §3 | Preserve personal and shared Home access | REUSE | [LA03-M2](P03.md#la03-m2) | I4 | Native owner and per-member roots and legacy shared paths already exist. P02 owns the new role and grant behavior. |
| LA03-R8 · SD-03 §§3,5 | Select a mounted subfolder for user/group RO or RW across Files and eligible SMB | DELTA | [LA03-M2](P03.md#la03-m2) | I4 LA03-W4 | MemberShares currently restricts External and Network to entire categories. P02 owns permission and Samba enforcement. · Exposing an additional mounted subfolder to a managed SMB member also needs LA02-W7 |
| LA03-R9 · SD-03 §4 | Move supported data roots to ext4 and mount individual folders | REUSE | [LA03-M3](P03.md#la03-m3) | I4 | App.moveDataRoot already coordinates lifecycle for opted-in manifests. Folder Access and advanced mounts already select declared sources and modes. |
| LA03-R10 · SD-03 §§3–4 | Retain app and eligible service volume choices on verified storage | DELTA | [LA03-M3](P03.md#la03-m3) | I4 LA03-W5 | Folder and custom mount settings store paths. Extend backing verification through settings, app updates and runtime resolution. |
| LA03-R11 · SD-03 §4 | Preserve internal VM default and custom image location choice | REUSE | [LA03-M4](P03.md#la03-m4) | I4 | Custom image creation accepts diskDirectory and checks writable location and capacity. External disks are excluded from implicit snapshots. |
| LA03-R12 · SD-03 §4 | Choose verified disk placement for catalog and custom VMs | DELTA | [LA03-M4](P03.md#la03-m4) | I4 LA03-W6 | Machines.create rejects diskDirectory for osId and machine definitions retain only a path. |
| LA03-R13 · SD-03 §6 | Preserve per-user provider browsing primitives and one-time or scheduled inbound mirrors | REUSE | [LA03-M5](P03.md#la03-m5) | I4 | CloudManager.browse, account queues, create and CloudRclone.sync already cover remote enumeration, protected mirrors and existing providers. |
| LA03-R14 · SD-03 §§6–7 | Browse actual remote contents, open, download or import a chosen file or folder safely | DELTA | [LA03-M5](P03.md#la03-m5) | I4 LA03-W7 | CloudAccountListing shows local sync destinations. A sync can delete local files, so import needs distinct semantics. |
| LA03-R15 · SD-03 §§6–8 | Offer normal Google Drive setup without requiring a mirror | DELTA | [LA03-M5](P03.md#la03-m5) | I4 LA03-W8 | The provider and read-only OAuth flow exist but the normal wizard marks Google Drive as coming soon. |
| LA03-R16 · SD-03 §§6–8 | Activate an authorized working Google Drive connection for this fork | CONDITIONAL | [LA03-M5](P03.md#la03-m5) | I4 LA03-W9 | The permitted client, callback and external consent are unconfirmed. This affects provider activation only. |
| LA03-R17 · SD-03 §§1,5–8 | Missing two-way sync, S3 as a Files provider and cloud-backed database or VM mounts | DEFERRED | [LA03-M5](P03.md#la03-m5) | — | Retain working provider behavior. S3 repositories belong to P04. There is no current writable-cloud requirement. |

## P04 · Native backup, restore and migration

SD-04 v1.1 · [Specification](P04.md)

**[LA04-M1](P04.md#la04-m1) · Repository access**
Backups owns repository associations and target connection lifecycle. Files owns stable mount identity. Independent encrypted repository access for backup, browsing and recovery.

**[LA04-M2](P04.md#la04-m2) · Coherent native capture**
Backups owns the run and its primary snapshot. Rauthy and native store retain authority over their state. Matched private issuer payload and saved permissions for one restorable installation.

**[LA04-M3](P04.md#la04-m3) · Staged activation and backup recovery**
Backups owns exact selected manifest and target placement. Startup migrations alone publish the installation. One coherent restart for restore and offline transfer, with fresh sign-in and saved access.

**[LA04-M4](P04.md#la04-m4) · Additional source composition**
Backups owns explicit selection and primary coverage record. P03 resolves storage identities. Retained child snapshots available through one backup choice and validated destination mappings.

**[LA04-M5](P04.md#la04-m5) · Offline Migration Assistant**
Migration owns read-only source discovery, compatibility and staged transfer. Startup migrations own activation. An intact stopped source and equivalent usable installation on a compatible target.

**[LA04-M6](P04.md#la04-m6) · Mac client backups**
Samba owns files.shares and generated exports. P02 owns effective permissions. A dedicated private Time Machine destination on selected eligible storage.

**[LA04-M7](P04.md#la04-m7) · Independent OS recovery**
Rugix owns boot groups. The signed update path and native startup own trial acceptance. Owner-operated recovery preserving existing installation data when the dashboard fails.

| Requirement and source | Outcome | Disposition | Module | Increment and Work | Source evidence and boundary |
| --- | --- | --- | --- | --- | --- |
| LA04-R1 · SD-04 §§1–3 | Encrypted native scheduled and manual filesystem backups including mounted NAS | REUSE | [LA04-M1](P04.md#la04-m1) | I3 | backupOnInterval, backup, addRepository and repository already implement the baseline. This does not include managed issuer state. |
| LA04-R2 · SD-04 §3 Targets | Independent local destination with offline recovery access | CONFIGURE | [LA04-M1](P04.md#la04-m1) | I3 LA04-W1 | Reuse R1-06 where still applicable. Confirm actual media independence and retain reconnect capability. |
| LA04-R3 · SD-04 §3 Targets | Stable filesystem binding including additional eligible local disks | DELTA | [LA04-M1](P04.md#la04-m1) | I5 LA04-W11 | Existing reconnect uses a virtual pathname. Bind the real filesystem or mounted share, keeping repository compatibility. |
| LA04-R4 · SD-04 §3 Targets | S3-compatible repository | DELTA | [LA04-M1](P04.md#la04-m1) | I5 LA04-W6 | Built-in backend exists. Current filesystem-only setup, sandbox and reconnect need the S3 variant. |
| LA04-R5 · SD-04 §3 Targets | Trusted SFTP repository | DELTA | [LA04-M1](P04.md#la04-m1) | I5 LA04-W13 | Kopia supports SFTP. Current setup lacks remote path, host trust, credential handling and reconnect. |
| LA04-R6 · SD-04 §2 | Kopia scheduling, database snapshot and machine preparation | REUSE | [LA04-M2](P04.md#la04-m2) | I3 | #backup already serializes runs, checks SQLite and uses machine overlays with cleanup. |
| LA04-R7 · SD-04 §3 Rauthy integration | One matching native, Rauthy and binding capture for every protected primary | DELTA | [LA04-M2](P04.md#la04-m2) | I3 LA04-W2 LA04-W12 | #29 validates an isolated held pair only. Ordinary backups omit the managed external state and do not supply automatic coupling. |
| LA04-R8 · SD-04 §§2–3 | Exact primary selection and individual Home or application file recovery | REUSE | [LA04-M3](P04.md#la04-m3) | I3 | #getSelectedBackup and mountBackup preserve the chosen manifest and Files browsing independently of whole-install eligibility. |
| LA04-R9 · SD-04 §3 Whole-install restore | Restore the selected installation including on a new SSD or server | DELTA | [LA04-M3](P04.md#la04-m3) | I3 LA04-W3 LA04-W4 | The R2 hold prevents activation. Existing transfer and exchange do not activate matching external identity or report final restart. |
| LA04-R10 · SD-04 §3 P2-03 | Explicit disks and folders in one retained logical restore point | DELTA | [LA04-M4](P04.md#la04-m4) | I5 LA04-W7 | One-filesystem primary capture needs separately pinned snapshots and a protected source-to-manifest map. |
| LA04-R11 · SD-04 §3 P2-03 | Recover opted-in additional data on mapped compatible storage | DELTA | [LA04-M4](P04.md#la04-m4) | I5 LA04-W8 | Current single-root restore cannot resolve required extra manifests or remap their targets. |
| LA04-R12 · SD-04 §2 | Non-mutating hardware read, source version and current free-space checks | REUSE | [LA04-M5](P04.md#la04-m5) | I5 | #34 and #35 behavior already exists. Existing checks do not qualify the corrected x86 path. |
| LA04-R13 · SD-04 §3 P2-02 | Direct migration of a cleanly stopped supported current-fork x86/ZFS source | DELTA | [LA04-M5](P04.md#la04-m5) | I5 LA04-W9 | First-partition marker and Home/Pro eligibility miss the supported source and target. Add positive compatibility and matching issuer transfer. |
| LA04-R14 · SD-04 §2 | Native Mac-compatible SMB transport | REUSE | [LA04-M6](P04.md#la04-m6) | I5 | shareConfig already enables fruit. Retain the existing Mac client and private credentials. |
| LA04-R15 · SD-04 §3 Time Machine | Select dedicated storage and optional reported size | DELTA | [LA04-M6](P04.md#la04-m6) | I5 LA04-W10 | Ordinary shares lack explicit dedicated destination binding and optional limit semantics. |
| LA04-R16 · SD-00 §3 P04 and EDS-01 I3 | Signed trial, persistent backing checks and native fallback | REUSE | [LA04-M7](P04.md#la04-m7) | I3 | The native GRUB trial already stays provisional on recovery. Existing disposable evidence does not establish physical console readiness. |
| LA04-R17 · SD-04 §3 and EDS-01 I3 | A practical boot and OTA repair route independent of dashboard login | CONFIGURE | [LA04-M7](P04.md#la04-m7) | I3 LA04-W5 | Configure actual console and compatible independent media access while protecting current data. |
| LA04-R18 · SD-04 §§1,3 | Historical approval, currentness and automatic rights reconciliation | DEFERRED | [LA04-M3](P04.md#la04-m3) | — | Superseded and excluded from this delivery. A selected point supplies its own saved state. |
| LA04-R19 · SD-04 §3 P2-02 | Arbitrary source formats, live migration and disk imaging | DEFERRED | [LA04-M5](P04.md#la04-m5) | — | Only the supported stopped native installation and backup recovery paths apply. |

## P05 · Network profiles and workload egress

SD-05 v1.0 · [Specification](P05.md)

**[LA05-M1](P05.md#la05-m1) · Physical profiles and strict forwarding**
NetworkManager owns real links and L3 configuration. System Settings persist profile identity, preferences and confirmed network intent. Active binding, status and scoped routing policy for eligible workloads.

**[LA05-M2](P05.md#la05-m2) · Workload attachments**
Apps and Machines each own their optional profile reference. Docker and libvirt own runtime networks. A verified source binding for each selected app or NAT VM, preserving gateway and private console behavior.

**[LA05-M3](P05.md#la05-m3) · Private overlay and one selective exit**
Installed Tailscale owns the host Tailnet and active node. Guest clients own independent state. Settings may designate a single eligible physical profile. Continued private access, independent VM networking and conditional inherited exit for selected workloads.

| Requirement and source | Outcome | Disposition | Module | Increment and Work | Source evidence and boundary |
| --- | --- | --- | --- | --- | --- |
| LA05-R1 · SD-05 §1–2 | Keep ordinary Ethernet, USB LAN, Wi-Fi and default networking. | REUSE | [LA05-M1](P05.md#la05-m1) | I6 | getNetworkInterfaces reads physical devices and bridge addressing. Wi-Fi connection and wired DHCP/static operations exist. Default workloads need no selectors. |
| LA05-R2 · SD-05 §1, 3–4 | Name and persist simultaneous physical profiles, including local-only connection and route preference. | DELTA | [LA05-M1](P05.md#la05-m1) | I6 LA05-W1 | Static schema requires a gateway and DNS. Boot re-creates NM UUIDs. Stable binding, local-only settings and effective state are missing. |
| LA05-R3 · SD-05 §3–5 | Prevent strict selections leaking via other links, resolver paths or unsupported families on loss and restart. | DELTA | [LA05-M1](P05.md#la05-m1) | I6 LA05-W1 | Host connection settings alone do not install scoped source policy, terminal denial or reconcile provider state. |
| LA05-R4 · SD-05 §2–3 | Preserve app gateway, NAT, wired bridge, forwards and existing workload settings. | REUSE | [LA05-M2](P05.md#la05-m2) | I6 | resolveAppTarget can inspect Docker networks. buildMachineNetworkXml, clean-traffic, machine leases and native forwarding already exist. |
| LA05-R5 · SD-05 §1, 3–5 | Let an Owner choose one supported app's outbound profile independently. | DELTA | [LA05-M2](P05.md#la05-m2) | I6 LA05-W2 | The common external Compose network is shared. Each eligible project's actual traffic needs scoped attachment and lifecycle handling. |
| LA05-R6 · SD-05 §1, 3–5 | Select a NAT VM uplink independently of wired LAN membership. | DELTA | [LA05-M2](P05.md#la05-m2) | I6 LA05-W3 | networkMode selects NAT or bridged only. The shared network has one DNS option. |
| LA05-R7 · SD-05 §1–2, 4 | Retain current host Tailnet access without a host internet tunnel. | REUSE | [LA05-M3](P05.md#la05-m3) | I6 | The client owns overlay reachability. getTailscaleBrowserHostname reads metadata and app-subdomains excludes the private app. Preserve the existing authorized path. |
| LA05-R8 · SD-05 §1, 3, 5 | Use a separate guest Tailnet or exit with a direct underlay. | CONFIGURE | [LA05-M3](P05.md#la05-m3) | I6 LA05-W4 | Guest OS and direct NAT can host a native client with guest-specific authorization. |
| LA05-R9 · SD-05 §3–5 | Bind at most one active Umbrel Exit Node to one actual physical profile, including tunnel underlay and explicit local access. | CONDITIONAL | [LA05-M3](P05.md#la05-m3) | I6 LA05-W5 | Upstream client operates at device scope. Selective, loss-safe routing on the installed host topology is unconfirmed. |
| LA05-R10 · SD-05 §3, 5 | Multiple managed clients, exit pools, per-app sidecars and remote-device administration. | DEFERRED | [LA05-M3](P05.md#la05-m3) | — | Outside the one-client design. A dedicated isolated alternative needs separate topology approval. |

## P06 · Personal VMs, private sessions and headless services

SD-06 v1.0 · [Specification](P06.md)

**[LA06-M1](P06.md#la06-m1) · Native Machines and full guest profiles**
Native MachineStore owns machine definitions and persistent disk references. KVM/QEMU and libvirt execute them. Full desktop guests, lifecycle and resource controls for the Owner and authorized display consumers.

**[LA06-M2](P06.md#la06-m2) · Managed VM display access**
MachineStore owns explicit assignment. Native P02 principal and verified ingress decide access. MachineConsoleSessions owns live display control. A private account-filtered Machines view and authorized browser console, also usable by P08.

**[LA06-M3](P06.md#la06-m3) · Guest remote access and application sessions**
The individual guest owns local accounts, session processes, installed software, user files and remote protocol sign-in. Private full-guest display and persistent Linux GUI application access from familiar devices where supported.

**[LA06-M4](P06.md#la06-m4) · Independent headless containers**
Native Apps owns packaged lifecycle. Owner-managed Compose separately owns a standalone project and its volume configuration. Background service with its own restart and data policy independent of GUI sessions.

| Requirement and source | Outcome | Disposition | Module | Increment and Work | Source evidence and boundary |
| --- | --- | --- | --- | --- | --- |
| LA06-R1 · SD-06 §1–3, 5 | Retain full KVM/libvirt machines, persistence and existing CPU, RAM, disk, USB, network and autostart settings. | REUSE | [LA06-M1](P06.md#la06-m1) | I7 | Machine definitions already drive transient domains, disk and settings. Catalog disk placement belongs to LA03-W6 and extra NAT egress selection to LA05-W3. |
| LA06-R2 · SD-06 §1, 3, 5, 7 | Provide usable full Windows and Linux desktop guests using authorized images. | CONFIGURE | [LA06-M1](P06.md#la06-m1) | I7 LA06-W1 | Native OS picker and custom image support exist. Guest-specific trusted media, settings, installation and account choices are required. |
| LA06-R3 · SD-06 §2–4 | Keep authenticated browser console, audio, touch, clipboard and separate fullscreen access. | REUSE | [LA06-M2](P06.md#la06-m2) | I7 | MachineDisplay already opens noVNC through native sockets with single-controller supersession. P08 separately owns optional windows. |
| LA06-R4 · SD-06 §3–4, 7 | Assign machines to individual household users with active session enforcement and private remote access only. | DELTA | [LA06-M2](P06.md#la06-m2) | I7 LA06-W2 | Existing list, events, machine tickets and actions are owner-oriented. Assignment, scoped display projections, verified remote ingress and revoke-on-change are missing. |
| LA06-R5 · SD-06 §4 | Offer supported private full-guest RDP and appropriate device redirection. | CONFIGURE | [LA06-M3](P06.md#la06-m3) | I7 LA06-W3 | Native guest features and client options exist subject to guest edition and private access. Sharing and a separate login differ. |
| LA06-R6 · SD-06 §1, 3, 5–6 | Run a persistent personal server guest with minimal GUI runtime and normal application sign-in. | CONFIGURE | [LA06-M3](P06.md#la06-m3) | I7 LA06-W4 | Ubuntu and Debian server profiles provide a base. The display, user session and application dependencies belong in that guest. |
| LA06-R7 · SD-06 §4, 6–7 | Provide private browser and native Mac, iPad, iPhone and Android thin-client access with same-session reconnect. | CONDITIONAL | [LA06-M3](P06.md#la06-m3) | I7 LA06-W5 | No source demonstrates one working shared session across the intended display and clients. Guest virtual display continuity must be established. |
| LA06-R8 · SD-06 §6–7 | Use official ChatGPT and Codex, VS Code, JetBrains IDEs and Antigravity where supported. | CONFIGURE | [LA06-M3](P06.md#la06-m3) | I7 LA06-W6 | Vendor guest packages exist. Use a compatible desktop if the headless runtime lacks support. Actual guest sign-in and work remain unverified. |
| LA06-R9 · SD-06 §6–7 | Use Zed when compatible with the guest graphics environment. | CONDITIONAL | [LA06-M3](P06.md#la06-m3) | I7 LA06-W9 | Vulkan 1.3 and desktop portals in the selected guest have not been established. |
| LA06-R10 · SD-06 §2, 6 | Retain native Apps/Compose for supported packages. | REUSE | [LA06-M4](P06.md#la06-m4) | I7 | AppRepository and Apps already manage package data, installation and lifecycle. |
| LA06-R11 · SD-06 §6–7 | Run independent headless services without browser or GUI VM dependencies. | CONFIGURE | [LA06-M4](P06.md#la06-m4) | I7 LA06-W7 | An Owner-managed Compose project can run independently without a new host control surface. |
| LA06-R12 · SD-06 §2, 6 | Support native lifecycle for a truly portless service if an actual package requires it. | CONDITIONAL | [LA06-M4](P06.md#la06-m4) | I7 LA06-W8 | Manifest types require a port, while validation is partial. A no-endpoint variant is justified only by a real native package requirement. |
| LA06-R13 · SD-06 §4, 6 | Separate remote-device platform, host-wide Compose UI, proprietary display clients and VDI. | DEFERRED | [LA06-M3](P06.md#la06-m3) | — | Guest-native clients and native Apps cover the accepted boundaries. No new management or display platform. |

## P07 · Daily services and collaboration

SD-07 v0.3 · [Specification](P07.md)

**[LA07-M1](P07.md#la07-m1) · Mail, calendar and contacts**
Stalwart holds local recipients, mail, calendar and address book state. Existing providers retain outside accounts. Native mail and PIM clients, with optional JMAP webmail and separately authorized external delivery.

**[LA07-M2](P07.md#la07-m2) · Sync libraries and office**
Seafile owns files, versions, tokens and shares. Document Server edits through Seafile's authenticated connector. Native device library sync and protected desktop-browser collaboration.

**[LA07-M3](P07.md#la07-m3) · Media and book access**
Files owns original folders. Each service owns its metadata, playback state and native library permissions. Native video, music and EPUB/PDF use plus optional specialist audio clients.

| Requirement and source | Outcome | Disposition | Module | Increment and Work | Source evidence and boundary |
| --- | --- | --- | --- | --- | --- |
| LA07-R1 · SD-07 §1 | Install and manage normal shared service instances through Apps | REUSE | [LA07-M1](P07.md#la07-m1) | I8 | Catalog manifests already supply Stalwart, Seafile, Jellyfin and optional audio packages. Apps exposes per-service settings. Version-specific setup remains below. |
| LA07-R2 · SD-07 §1, 3 | Keep native app-data placement and explicit folder choices | REUSE | [LA07-M2](P07.md#la07-m2) | I8 | Use supported data roots and folder slots. Additional backing checks and supplemental source protection belong to P03 and P04. |
| LA07-R3 · SD-07 §1–2, 5 | Own mail and PIM available from familiar device clients | CONFIGURE | [LA07-M1](P07.md#la07-m1) | I8 LA07-W1 | Catalog launcher points to administration and default URLs use local HTTP. Configure the service itself and its separate private protocol endpoints. |
| LA07-R4 · SD-07 §2 | An optional browser client opens the existing mailbox | CONDITIONAL | [LA07-M1](P07.md#la07-m1) | I8 LA07-W2 | The catalog snapshot lacks a dedicated app. Bulwark offers native JMAP and OAuth options. |
| LA07-R5 · SD-07 §2 | Existing provider accounts available together from native clients | CONDITIONAL | [LA07-M1](P07.md#la07-m1) | I8 LA07-W3 | Browser switching, imports and mailbox sync jobs lack evidence of complete two-way mail and PIM behavior. |
| LA07-R6 · SD-07 §2 | Future own-domain sending and receipt through suitable infrastructure | CONDITIONAL | [LA07-M1](P07.md#la07-m1) | I8 LA07-W4 | Current external routing, SMTP eligibility, sender reputation and DNS are unverified. An HTTP reverse proxy provides no SMTP delivery guarantee. |
| LA07-R7 · SD-07 §1, 3, 5 | Personal and shared versioned libraries usable from devices | CONFIGURE | [LA07-M2](P07.md#la07-m2) | I8 LA07-W5 | Catalog services and data root exist. Device-facing Seafile and SeaDoc URLs and library grants need real configuration. |
| LA07-R8 · SD-07 §3, 5 | Collaborative desktop-browser editing of DOCX, XLSX and PPTX | CONFIGURE | [LA07-M2](P07.md#la07-m2) | I8 LA07-W6 | No standalone package in the inspected catalog. The supported Seafile connector uses Document Server and shared JWT configuration. |
| LA07-R9 · SD-07 §1, 4–5 | Video and music available in native players | CONFIGURE | [LA07-M3](P07.md#la07-m3) | I8 LA07-W7 | The catalog already exposes a read-only media slot alongside Downloads. Grant and library configuration are required. |
| LA07-R10 · SD-07 §1, 4–5 | EPUB and PDF books readable from a selected collection | CONFIGURE | [LA07-M3](P07.md#la07-m3) | I8 LA07-W8 | A compatible official image and OPDS are available. The catalog snapshot has no dedicated package. |
| LA07-R11 · SD-07 §4 | Dedicated music client support | CONDITIONAL | [LA07-M3](P07.md#la07-m3) | I8 LA07-W9 | Navidrome is already packaged. Jellyfin covers the primary music requirement. |
| LA07-R12 · SD-07 §4 | Private audiobooks with resumed listening | CONDITIONAL | [LA07-M3](P07.md#la07-m3) | I8 LA07-W10 | Audiobookshelf is packaged with separate audiobook and podcast mounts and metadata. |
| LA07-R13 · SD-07 §2 | Custom account synchronizer, Thunderbird VM and forced mail migration | DEFERRED | [LA07-M1](P07.md#la07-m1) | — | Outside the accepted server-side integration boundary. |
| LA07-R14 · SD-07 §3 | Paid or additional office suites and mobile-browser editing | DEFERRED | [LA07-M2](P07.md#la07-m2) | — | The approved desktop workflow uses ONLYOFFICE Docs Community Edition. |
| LA07-R15 · SD-07 §4 | Photo portal and automatic media ingestion | DEFERRED | [LA07-M3](P07.md#la07-m3) | — | Only explicitly selected library folders are in scope. |
| LA07-R16 · SD-07 §4 | Standalone remote-control server and central device/user administration | DEFERRED | [LA07-M3](P07.md#la07-m3) | — | PH-022 device management is deferred. P06 retains private VM access. |

## P08 · Desktop and VM console windows

SD-08 v1.2 · [Specification](P08.md)

**[LA08-M1](P08.md#la08-m1) · Machines display placement**
The authenticated desktop owns transient view placement. Machines owns VM and console state. Independent private VM frames alongside one native sheet for authorized desktop users.

| Requirement and source | Outcome | Disposition | Module | Increment and Work | Source evidence and boundary |
| --- | --- | --- | --- | --- | --- |
| LA08-R1 · SD-08 v1.2 · focused reassessment | Preserve desktop, Dock, a single routed sheet, normal Machines view and separate full-screen and touch access. | REUSE | [LA08-M1](P08.md#la08-m1) | I7 | WindowHost gates non-front slots. Current routes already render MachineDisplay in the card and standalone page. Retain the ordinary navigation and separate-view journey. |
| LA08-R2 · SD-08 v1.2 · option 2 | Float independent VM consoles beside Files with title, focus, move, resize, minimize, restore, maximize and close. | DELTA | [LA08-M1](P08.md#la08-m1) | I7 LA08-W1 | MachinesLayout currently switches a single card. MachineConsole focuses unconditionally on reconnect. Transfer ownership and scope input to one active viewer. |
| LA08-R3 · SD-08 v1.2 · limits | General system windows, embedded web apps, individual remote GUI windows and persistent desktop layout. | DEFERRED | [LA08-M1](P08.md#la08-m1) | — | Option 2 is limited to VM consoles. Standalone app launch and guest clients remain available. |

## P09 · Management and scoped optimization

SD-09 v1.1 · [Specification](P09.md)

**[LA09-M1](P09.md#la09-m1) · Native operations and resource visibility**
System, Apps, Machines and Search retain settings, scoped status and lifecycle. Live Usage is a projection. Device diagnostics, sizing and authorized actions for owners, filtered usage for members.

**[LA09-M2](P09.md#la09-m2) · Private owner MCP**
Mcp owns opt-in state, shared grants and labeled revocable credentials. P02 owns effective administration and trusted ingress. Optional native owner tools for a trusted private client.

**[LA09-M3](P09.md#la09-m3) · Signed updates and maintenance**
Update owns selected channel, release verification, candidate pinning and installation status. Trusted OTA delivery for all compatible increments with P04 recovery.

**[LA09-M4](P09.md#la09-m4) · Community application packages**
Each trusted store repository owns package metadata and Compose. Apps owns installation and lifecycle, each external product owns its release and data contract. Separate native store and launcher entries with product icons, authenticated service and persistent state.

| Requirement and source | Outcome | Disposition | Module | Increment and Work | Source evidence and boundary |
| --- | --- | --- | --- | --- | --- |
| LA09-R1 · SD-09 §1 | Retain Settings, diagnostics, SSH, logs, terminals, notifications and scoped Live Usage | REUSE | [LA09-M1](P09.md#la09-m1) | I1 | System and server already expose native diagnostics. CPU, memory and disk include Machines. Hidden workloads fold into Other for members. Preserve those projections across changes. |
| LA09-R2 · SD-09 §1–2 | Preserve app management, persistent start choice and native VM sizing | REUSE | [LA09-M1](P09.md#la09-m1) | I7 | App.shouldAutoStart and Machines.updateSettings persist ordinary choices, including grow-only VM disk behavior. Preserve in every affected increment. |
| LA09-R3 · SD-09 §2 | Use actual workload evidence and supported settings for any needed optimization | REUSE | [LA09-M1](P09.md#la09-m1) | I7 | Existing search toggles, worker exclusions, cgroups, zram and ARC tuning suffice as a starting point. No measured issue warrants a new change. |
| LA09-R4 · SD-09 §3 | Keep native MCP optional and off by default with labeled tokens and shared grants | REUSE | [LA09-M2](P09.md#la09-m2) | I1 | Mcp stores one permission set, checks tokens per operation and resets on backup restore. Disabling alone retains credentials. |
| LA09-R5 · SD-09 §1, 3 | Restrict owner settings, private resource details and MCP to the intended entry contexts | DELTA | [LA09-M2](P09.md#la09-m2) | I1 LA02-W1 | MCP independently mounts a bearer router. Include its private-path rule and effective authority for privileged projections in the P02 entry change. |
| LA09-R6 · SD-09 §4 | Keep signed OTA channels and review upstream changes selectively | REUSE | [LA09-M3](P09.md#la09-m3) | I1 | Preserve native checked manifest hash, fork version checks and verified bundle across increments. Boot recovery belongs to P04. |
| LA09-R7 · SD-09 §5 | Install ready product packages through Community App Stores | REUSE | [LA09-M4](P09.md#la09-m4) | I8 | Native store metadata, prefix matching, ordered resolution, launcher, settings and updates can serve distinct packages. |
| LA09-R8 · SD-09 §5 | Provide a native Privatica AC package with its name and icon | CONDITIONAL | [LA09-M4](P09.md#la09-m4) | I8 LA09-W1 | A deployable Privatica AC release, package inputs and trusted host access have not been established. |
| LA09-R9 · SD-09 §5 | Provide a native lightweight TAM package with its name and icon | CONDITIONAL | [LA09-M4](P09.md#la09-m4) | I8 LA09-W2 | A deployable lightweight TAM release, package inputs and trusted host access have not been established. |
| LA09-R10 · SD-09 §2, 5 | Separate management platform, runtime replacement, new store or broad optimization campaign | DEFERRED | [LA09-M1](P09.md#la09-m1) | — | Retain current stack. Scope fixes only to evidenced workload problems. |
| LA09-R11 · SD-09 §3 | Per-user or per-token MCP grants and generic policy layer | DEFERRED | [LA09-M2](P09.md#la09-m2) | — | Labeled credentials share grants. No isolated member administration is promised. |
| LA09-R12 · SD-09 §4 | Custom updater | DEFERRED | [LA09-M3](P09.md#la09-m3) | — | Preserve signed fork OTA and recovery. |
| LA09-R13 · SD-09 §5 | Develop other Privatica or TAM products within the fork | DEFERRED | [LA09-M4](P09.md#la09-m4) | — | External products provide their own artifacts and support boundaries. |
