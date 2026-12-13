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
missing or Hiqlite reports an unclean stop. First provisioning and recovery use
separately approved operations with the normal service stopped. Retain the
matching keyring and configuration with the state recovery evidence. Keep
restored state private until revocations, Umbrel grants and relying-party
sessions are reconciled. Bulk Rauthy session invalidation remains open under
R2-27/R2-35.

Immich Web's documented HTTPS callbacks are `/auth/login` for web sign-in
and `/user-settings` for linking an existing account in the web client. The
pilot needs both paths on the exact approved Immich origin.
[Immich OAuth configuration](https://docs.immich.app/administration/oauth/)
