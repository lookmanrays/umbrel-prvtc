# Managed Rauthy service

The OS build packages the unmodified Rauthy 0.38.3 executable from the
digest-pinned upstream OCI image. The build verifies the target ELF's SHA-256.
Rauthy runs directly under systemd with a dedicated system user. It provides
loopback HTTPS for an approved ingress and limits network access to loopback.

The normal service consumes these existing paths in Rugix's persistent Umbrel
data tree, also visible under `/data/umbrel-os/rauthy`:

| Path | Expected ownership and use |
|---|---|
| `config/config.toml` | `root:umbrel-rauthy`, mode `0640`. Set the approved issuer, hostname, RP ID, TLS/keyring and single local Hiqlite node settings. |
| `config/secrets.toml` | Optional private companion secrets, read-only to the service. |
| `state/` | `umbrel-rauthy:umbrel-rauthy`, mode `0700`. One existing initialized Hiqlite state. |

Use the system account allocated by sysusers on the installed host when
provisioning or restoring ownership. Keep the parent and configuration directory
root-owned. The service uses the verified `state/state_machine/db/hiqlite.db`,
pins its local database and listener settings, and holds when durable state is
missing or Hiqlite reports an unclean stop.

Credential files use mode-based access. Keep extended access ACLs off the
owner input, config, TLS keys and encrypted bootstrap export. Keep default
ACLs off the Rauthy, configuration and state directories so new files cannot
inherit named access. Provisioning and ordinary startup verify these rules on
the effective filesystem and hold when ACL access is present or unverifiable.
Preserve the same permissions when rotating credentials or restoring files.

## Owner first start

Use the authenticated local privileged recovery path after the installation's
first start has been authorized. Keep the ordinary service and ingress held.

1. Prepare `/data/umbrel-os/rauthy/config` on the expected Rugix mount. Put the
   approved issuer, RP ID/origin, TLS settings, encryption keyring and single
   Hiqlite node settings in the native Rauthy config. Configure node 1 with
   `nodes = ["1 127.0.0.1:8100 127.0.0.1:8200"]` and set
   `[mfa].admin_force_mfa = true`. Keep bootstrap options out of this config.
   The config, optional `secrets.toml`, TLS certificate/key and optional
   `probe-ca.crt` must be regular files owned by `root:umbrel-rauthy` with
   mode `0640`. Use the canonical Rugix paths for the absolute TLS paths.
   Supply the private CA certificate as `probe-ca.crt` when needed.
2. Use the pinned Rauthy `hash-password` command on a private console to
   prepare an Argon2id verifier. Write only the TOML strings `admin_email`
   and `password_argon2id` to `/run/umbrel-rauthy-first-start.toml` with
   owner `root:root` and mode `0600`. Keep the plaintext password in the
   owner's credential custody.
3. Explicitly start `umbrel-rauthy-provision.service`. It initializes once
   in a private network namespace, verifies TLS discovery and checks the
   stopped database before atomically publishing the initialized state.
   Remove the owner input after the attempt. A surviving `.first-start`
   reservation holds a second attempt even if `state/` is absent. Preserve
   interrupted evidence for explicit recovery. The normal service has its
   separate activation gate.

The temporary key names are `bootstrap-users`, `bootstrap-clients` and
`bootstrap-secrets`. Their allowed actions are respectively user
create/read/update, client create/read/update, and client-secret read. API
expiry and the encrypted export have a ten-minute lifetime. Use the native
`rauthy bootstrap get` with `--kind api-key --id <key-name> --field token
--format raw`. Set `SECRETS_FILE` to the canonical companion config path and
`BOOTSTRAP_GENERATED_SECRETS_FILE` to the canonical
`state/bootstrap.secrets.enc` path. Use the installed package directory as
the working directory and pass the canonical `--config-file`. Pipe the output
directly into the authorized local consumer, with no logging or shell history
of token values. Use the native `bootstrap purge` with the same paths after
handoff. Purging the export leaves the API credentials valid until expiry or
explicit provider revocation. Enroll the operator's factor and rotate the
first password using the normal private Rauthy interfaces.

## Restart an approved Dashboard binding

The existing root-owned Dashboard binding at
`/data/umbrel-os/rauthy-dashboard/dashboard-oidc.json` opts the installation
into managed startup. Keep its parent directory private with mode `0700` and
the binding private with mode `0600`. Store both without extended ACLs. The
binding's canonical issuer must match the configured HTTPS host on port 8443
and WebAuthn origin. Use the same private ingress and browser trust as before.

On ordinary Umbrel startup, the packaged pre-start command checks installation
admission, reestablishes the exact issuer's loopback hostname mapping, and
queues the ordinary Rauthy service. It supplies the existing OIDC configuration
and optional `probe-ca.crt` to the Dashboard without waiting for the provider.
The linked sign-in flow checks HTTPS discovery and tokens when used. Native
sign-in stays available while Rauthy starts or if it is unavailable. An
explicit Dashboard OIDC or Node CA environment setting takes precedence.
Provisioning is a separate operator action.

## Paired backup and isolated restore

Use the authenticated local recovery path. During one verified writer hold,
take the stock independent encrypted Umbrel backup and request a native
Hiqlite checkpoint through Rauthy's authenticated backup operation. Confirm
that the selected checkpoint completed in that same window and retain the
exact native Umbrel snapshot ID. The stock backup covers the daemon data
directory. The Rugix Rauthy service path needs its own paired snapshot.

In private staging, place the exact checkpoint at `checkpoint.db`, the
matching native identity store at `umbrel.yaml`, and the protected issuer
configuration under `config/`. Include `config.toml`, its fixed companion
`secrets.toml` when used, the referenced TLS material and optional probe CA.
Use root-owned directories with mode `0700` and regular root-owned files with
mode `0600`, without extended or inherited ACLs. The pair excludes live DB
and WAL, bootstrap export, owner input, and provisioning state. Keep this
plaintext stage private until it has been copied to the encrypted repository.

Prepare a separate private approval JSON from the verified capture records.
Use the exact fields below. `installation` is the independently verified
installation identity as a SHA-256, `sourceBuild` the exact source Git
commit, `nativeSnapshot` the stock Kopia snapshot manifest ID, and
`configRoot` the canonical path used by the issuer's configured TLS references.
`hold.id` identifies the approved hold record by SHA-256. `hold.from` and
`hold.to` are ordered UTC timestamps with offsets. `files` maps every
relative payload path to its SHA-256. Retain the approval and checkpoint
ordering outside the scope of any proposed restore.

```json
{
  "version": 1,
  "rauthy": "0.38.3",
  "installation": "<installation SHA-256>",
  "sourceBuild": "<verified Git commit>",
  "issuer": "https://issuer.example.invalid/auth/v1/",
  "configRoot": "<canonical issuer configuration path>",
  "nativeSnapshot": "<stock Kopia manifest ID>",
  "hold": {"id": "<hold record SHA-256>", "from": "<UTC start>", "to": "<UTC end>"},
  "files": {
    "umbrel.yaml": "<SHA-256>",
    "checkpoint.db": "<SHA-256>",
    "config/config.toml": "<SHA-256>",
    "config/server.crt": "<SHA-256>",
    "config/server.key": "<SHA-256>"
  }
}
```

```sh
receipt_sha256=$(python3 -I /usr/lib/umbrel-rauthy/backup-pair.py seal \
  "$pair_stage" "$approval_json" --repository-config "$repository_config") &&
  kopia --config-file="$repository_config" snapshot create --json "$pair_stage"
```

Use the existing independently encrypted repository and its protected
configuration. Retain the seal's receipt SHA-256, both snapshot manifest IDs,
the pair's root object ID, and the common checkpoint record in independent
custody. The helper uses the stock `kopia` on the local root path to restore
only `umbrel.yaml` from the exact selected native snapshot into private
scratch. The staged store and the restored native store must match the
receipt's digest before Kopia can upload the pair. The authenticated
maintenance caller establishes the writer hold, observes the source build
and chooses the checkpoints.

If sealing fails or is interrupted, keep the old stage private and out of
the repository. Reconcile any existing paired snapshot after an interrupted
upload. If a new capture is needed, start with a fresh private stage and
repeat the checks. An incomplete `pair.json` never authorizes upload or
restore.

Reconnect independently to the encrypted repository for the restore test.
Confirm the paired snapshot manifest ID resolves to the retained root object
ID in `kopia snapshot list --json`. Restore that object into a new disposable
private directory using the expected context from independent custody.

```sh
kopia --config-file="$restore_repository_config" snapshot restore "$paired_root_object" "$restore_stage" &&
  python3 -I /usr/lib/umbrel-rauthy/backup-pair.py verify "$restore_stage" \
    --repository-config "$restore_repository_config" \
    --receipt-sha256 "$receipt_sha256" --installation "$installation" \
    --build "$verified_build" --issuer "$expected_issuer" --native-snapshot "$native_snapshot"
```

Use the protected configuration of the independently reconnected read-only
repository. Verification checks the retained receipt and target context,
then compares the staged store with a fresh readback of that exact native
snapshot. A valid snapshot with different native contents holds recovery.

Keep the destination isolated from ordinary Umbrel and issuer paths. Use the
same pinned issuer build in a private service context with an empty state
directory and the verified config and keyring available at their expected
paths. Set `HQL_BACKUP_RESTORE=file:/absolute/path/to/checkpoint.db` only for
that private process. Check trusted issuer discovery and the expected restored
identities and clients. Stop the process cleanly, discard the one-shot setting,
and verify a normal restart in the same private context. Check that the normal
service remains held. The packaged normal unit only starts with initialized
state and uses a clean environment.

Keep surviving newer Umbrel state separately protected. Reconcile from the
latest complete trusted authority and preserve denies, later revocations and
tombstones before any activation. A restore may also reintroduce provider
sessions, credentials or identities. The pinned bulk withdrawal returned HTTP
500. The prior per-user check covered two synthetic users and their operator.
R2-35 must verify complete eligible issuer identity coverage, individual
results if using per-user withdrawal, refresh credentials, already-issued
tokens and each relying party's own sessions. Preserve the first-start
reservation during any later separately authorized installed recovery. R2-28
owns the installed startup and activation fence.
[Pinned Rauthy recovery](https://github.com/sebadob/rauthy/blob/a41d67c50a4370eb0127faac7eb9da0678e92256/book/src/config/backup.md)

Immich Web's documented HTTPS callbacks are `/auth/login` for web sign-in
and `/user-settings` for linking an existing account in the web client. The
pilot needs both paths on the exact approved Immich origin.
[Immich OAuth configuration](https://docs.immich.app/administration/oauth/)
