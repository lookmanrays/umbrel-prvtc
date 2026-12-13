# Managed Rauthy service

The OS build packages the unmodified Rauthy 0.38.3 executable from the
digest-pinned upstream OCI image. The build verifies the target ELF's SHA-256.
Rauthy runs directly under systemd with a dedicated system user. The static unit
has no boot activation hook. It provides loopback HTTPS for an approved ingress
and limits network access to loopback.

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

## Backup inclusion

Pair the supported native Hiqlite checkpoint with the matching protected
`config/` files, encryption keyring, TLS/RP settings and client registration
references during the accepted write hold. Include that pair in the
independently encrypted backup with the matching Umbrel links and grants.
The stock daemon-directory backup does not cover this Rugix system service
path. Omit the bootstrap export, owner input, reservation and interrupted
staging state from the routine paired backup. Re-establish the root-owned
first-start reservation during explicit restore so database loss continues
to hold provisioning. Keep restore private until the native database,
keyring, newer revocations, Umbrel grants and relying-party sessions are
reconciled. R2-27/R2-35 still own integrated restore and bulk-session
invalidation checks.

Immich Web's documented HTTPS callbacks are `/auth/login` for web sign-in
and `/user-settings` for linking an existing account in the web client. The
pilot needs both paths on the exact approved Immich origin.
[Immich OAuth configuration](https://docs.immich.app/administration/oauth/)
