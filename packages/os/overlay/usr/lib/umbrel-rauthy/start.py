"""Start the pinned Rauthy binary only on initialized local Hiqlite state."""

from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import stat
import subprocess
import sys

MOUNT = Path("/run/rugix/mounts/data")
PERSISTED = MOUNT / "state/default/persist/data/umbrel-os"
SERVICE = PERSISTED / "rauthy"
STATE = SERVICE / "state"
CONFIG = SERVICE / "config/config.toml"
DATABASE_NAME = "hiqlite.db"
DATABASE = STATE / "state_machine/db" / DATABASE_NAME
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
    require(stat.S_IMODE(STATE.stat().st_mode) == 0o700 and STATE.stat().st_uid == os.getuid(),
            "The Rauthy state directory must be private and owned by the service user")
    config = CONFIG.stat()
    require(stat.S_ISREG(config.st_mode) and config.st_uid == 0
            and config.st_gid == os.getgid() and stat.S_IMODE(config.st_mode) == 0o640,
            "The Rauthy configuration must be a private root-owned file")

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
    except (OSError, ValueError, sqlite3.Error, subprocess.SubprocessError) as error:
        print(f"Umbrel Rauthy held for recovery: {error}", file=sys.stderr)
        return os.EX_CONFIG

    os.execve(BINARY, arguments(), environment(STATE))


if __name__ == "__main__":
    sys.exit(main())
