"""Start the pinned Rauthy binary only on initialized local Hiqlite state."""

from contextlib import closing
import errno
import json
import os
from pathlib import Path
import sqlite3
import stat
import subprocess
import sys
import tomllib

MOUNT = Path("/run/rugix/mounts/data")
PERSISTED = MOUNT / "state/default/persist/data/umbrel-os"
SERVICE = PERSISTED / "rauthy"
STATE = SERVICE / "state"
CONFIG = SERVICE / "config/config.toml"
DATABASE_NAME = "hiqlite.db"
DATABASE = STATE / "state_machine/db" / DATABASE_NAME
BOOTSTRAP_EXPORT = "bootstrap.secrets.enc"
PACKAGE = Path("/usr/lib/umbrel-rauthy")
BINARY = str(PACKAGE / "rauthy")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def mount_at(option, path):
    result = subprocess.run(
        ["/usr/bin/findmnt", "--json", "--list", "--output", "TARGET,FSTYPE,OPTIONS,FS-OPTIONS", option, str(path)],
        check=True,
        capture_output=True,
        timeout=5,
    )
    rows = json.loads(result.stdout)["filesystems"]
    require(len(rows) == 1, "The expected Rugix mount is ambiguous")
    return rows[0]


def verify_data_mount():
    backing = mount_at("--mountpoint", MOUNT)
    require(backing["fstype"] in {"ext4", "zfs"} and "rw" in backing["fs-options"].split(","),
            "The Rugix data mount is not writable persistent storage")
    require(not os.path.lexists(MOUNT / ".rugix/data-mount-error.log")
            and not os.path.lexists("/run/rugix/state/.rugix/overlay-fallback-error.log"),
            "Rugix reported storage fallback")
    data_view = Path("/data/umbrel-os")
    require(not data_view.is_symlink() and data_view.samefile(PERSISTED),
            "The Umbrel data view does not identify the expected Rugix state")


def require_mode_only(path, *, directory=False):
    mount = mount_at("--target", path)
    filesystem = mount["fstype"]
    options = set(mount["fs-options"].split(","))
    disabled = filesystem in {"ext4", "zfs"} and "noacl" in options
    require(filesystem in {"ext4", "tmpfs"}
            or (filesystem == "zfs" and (disabled or {"xattr", "posixacl"} <= options)),
            "The credential filesystem's POSIX ACL policy cannot be verified")

    attributes = ("access", "default") if directory else ("access",)
    for attribute in attributes:
        try:
            os.getxattr(path, f"system.posix_acl_{attribute}", follow_symlinks=False)
        except OSError as error:
            if error.errno == errno.ENODATA or (error.errno == errno.EOPNOTSUPP and disabled):
                continue
            raise ValueError("The credential path's POSIX ACL cannot be read") from None
        raise ValueError("Extended POSIX ACLs are forbidden on Rauthy credential paths")


def trusted_file(path, uid, gid, mode, *, optional=False, device=None):
    try:
        info = path.lstat()
    except FileNotFoundError:
        if optional:
            return
        raise
    require(stat.S_ISREG(info.st_mode) and info.st_uid == uid and info.st_gid == gid
            and stat.S_IMODE(info.st_mode) == mode and path.resolve(strict=True) == path
            and (device is None or info.st_dev == device),
            "First-start input or configuration ownership, mode or path is invalid")
    require_mode_only(path)


def read_private_config(group):
    device = MOUNT.stat().st_dev
    for path in (SERVICE, CONFIG.parent):
        info = path.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022
                and path.resolve(strict=True) == path and info.st_dev == device,
                "The provisioning parent or configuration directory is untrusted")
        require_mode_only(path, directory=True)
    trusted_file(CONFIG, 0, group, 0o640, device=device)
    with CONFIG.open("rb") as source:
        config = tomllib.load(source)
    require("secrets_file" not in config, "Use only the fixed optional companion secrets file")
    for name in ("secrets.toml", "probe-ca.crt"):
        trusted_file(CONFIG.with_name(name), 0, group, 0o640, optional=True, device=device)

    tls = config.get("tls", {})
    cluster = config.get("cluster", {})
    require(isinstance(tls, dict) and isinstance(cluster, dict), "TLS or cluster settings are invalid")
    require(not tls.get("generate_self_signed"), "Configure the approved TLS certificate and key")
    paths = [tls.get(key, "") for key in ("cert_path", "key_path")]
    paths += [cluster[key] for key in ("tls_raft_key", "tls_api_key") if key in cluster]
    for asset in paths:
        path = Path(asset)
        require(path.parent == CONFIG.parent, "TLS material must be in the private configuration directory")
        trusted_file(path, 0, group, 0o640, device=device)
    return config


def verify_storage():
    verify_data_mount()
    require(DATABASE.is_file(), "The expected Hiqlite database is missing")
    active = mount_at("--target", DATABASE)
    require(active["target"] in {str(MOUNT), str(STATE)} and "rw" in active["options"].split(","),
            "The Hiqlite database is outside the writable state mount")
    device = MOUNT.stat().st_dev
    for path in (SERVICE, STATE, CONFIG, DATABASE):
        require(path.resolve(strict=True) == path and path.stat().st_dev == device,
                "The Rauthy path is outside the expected Rugix filesystem")
    state = STATE.stat()
    require(stat.S_IMODE(state.st_mode) == 0o700 and state.st_uid == os.getuid() and state.st_gid == os.getgid(),
            "The Rauthy state directory must be private and owned by the service user")
    require_mode_only(STATE, directory=True)
    trusted_file(STATE / BOOTSTRAP_EXPORT, os.getuid(), os.getgid(), 0o600, optional=True, device=device)
    read_private_config(os.getgid())

    # Hiqlite's stale lock can trigger an automatic rebuild. Hold for explicit recovery.
    require(not os.path.lexists(STATE / "state_machine/lock"), "Hiqlite requires explicit recovery after an unclean stop")
    # Read the existing database and its WAL. Even a clean Hiqlite stop can leave
    # committed initialization records in the WAL.
    with closing(sqlite3.connect(DATABASE.as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        # Rauthy 0.38.3 treats an empty jwks table as first-time bootstrap.
        has_users, has_signing_keys = db.execute(
            "SELECT EXISTS(SELECT id FROM users), EXISTS(SELECT kid FROM jwks)"
        ).fetchone()
        require(has_users, "The expected Hiqlite database has no initialized users")
        require(has_signing_keys, "The expected Hiqlite database has no initialized signing keys")


def use_package_directory():
    # Upstream reads a .env file from its working directory or a parent.
    os.chdir(PACKAGE)
    require(not any(os.path.lexists(directory / ".env") for directory in (PACKAGE, *PACKAGE.parents)),
            "The normal Rauthy service cannot use an ambient .env file")


def environment(state):
    # An inherited restore or bootstrap environment must never be applied.
    return {
        "HIQLITE": "true",
        "HQL_DATA_DIR": str(state),
        "HQL_FILENAME_DB": DATABASE_NAME,
        "HQL_LISTEN_ADDR_API": "127.0.0.1",
        "HQL_LISTEN_ADDR_RAFT": "127.0.0.1",
        "BOOTSTRAP_RECONCILE": "false",
        "LISTEN_ADDRESS": "127.0.0.1",
        "LISTEN_SCHEME": "https",
    }


def arguments():
    return [BINARY, "serve", "--config-file", str(CONFIG),
            "--secrets-file", str(CONFIG.with_name("secrets.toml"))]


def main():
    try:
        verify_storage()
        use_package_directory()
    except (OSError, ValueError, TypeError, sqlite3.Error, subprocess.SubprocessError) as error:
        print(f"Umbrel Rauthy held for recovery: {error}", file=sys.stderr)
        return os.EX_CONFIG

    os.execve(BINARY, arguments(), environment(STATE))


if __name__ == "__main__":
    sys.exit(main())
