"""Seal or verify a held Umbrel identity and native Hiqlite backup pair."""

import argparse
from contextlib import closing
from datetime import datetime, timedelta
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import sqlite3
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
import tomllib
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from start import require, require_mode_only, trusted_file

MANIFEST = "pair.json"
STORE = "umbrel.yaml"
DATABASE = "checkpoint.db"
CONFIG = "config/config.toml"
REQUIRED = {STORE, DATABASE, CONFIG}
OPTIONAL_CONFIG = {"secrets.toml", "probe-ca.crt"}
RAUTHY = "0.38.3"
EXPECTED_KEYS = {
    "version", "rauthy", "installation", "sourceBuild", "issuer", "configRoot",
    "nativeSnapshot", "hold", "files",
}


def matches(value, pattern):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def digest(value):
    return matches(value, r"[a-f0-9]{64}")


def private_directory(path, device=None):
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == info.st_gid == 0
            and stat.S_IMODE(info.st_mode) == 0o700 and path.resolve(strict=True) == path
            and (device is None or info.st_dev == device), "The pair directory must be private and root-owned")
    require_mode_only(path, directory=True)
    return info.st_dev


def private_file(path, device=None):
    trusted_file(path, 0, 0, 0o600, device=device)
    info = path.lstat()
    require(info.st_nlink == 1 and info.st_size > 0, "A pair file is empty or linked")
    return info.st_size


def read_metadata(path, device=None):
    require(private_file(path, device) <= 64 * 1024, "Pair metadata is too large")
    return path.read_bytes()


def file_digest(path, device):
    private_file(path, device)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NOATIME | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as source:
        before = os.fstat(source.fileno())
        checksum = hashlib.file_digest(source, "sha256").hexdigest()
        after = path.lstat()
        require((before.st_dev, before.st_ino, before.st_size, before.st_ctime_ns)
                == (after.st_dev, after.st_ino, after.st_size, after.st_ctime_ns),
                "A pair file changed while being read")
    return checksum


def unique_fields(fields):
    result = dict(fields)
    require(len(result) == len(fields), "Duplicate fields in the pair receipt")
    return result


def parse_receipt(payload):
    receipt = json.loads(payload, object_pairs_hook=unique_fields)
    require(isinstance(receipt, dict) and receipt.keys() == EXPECTED_KEYS,
            "The pair receipt has unexpected fields")
    require(type(receipt["version"]) is int and receipt["version"] == 1 and receipt["rauthy"] == RAUTHY,
            "The pair version is unsupported")
    require(digest(receipt["installation"]) and matches(receipt["sourceBuild"], r"[a-f0-9]{40}")
            and matches(receipt["nativeSnapshot"], r"[a-f0-9]{32}"),
            "The pair must identify the installation, build and exact native snapshot")
    hold = receipt["hold"]
    require(isinstance(hold, dict) and hold.keys() == {"id", "from", "to"} and digest(hold["id"]),
            "The recorded quiescent window is missing")
    start, end = datetime.fromisoformat(hold["from"]), datetime.fromisoformat(hold["to"])
    require(start.utcoffset() == end.utcoffset() == timedelta(0) and start < end,
            "The quiescent window must have ordered UTC timestamps")
    config_root = PurePosixPath(receipt["configRoot"])
    require(config_root.root == "/" and ".." not in config_root.parts and str(config_root) == receipt["configRoot"],
            "The configuration root must be canonical")
    files = receipt["files"]
    require(isinstance(files, dict) and REQUIRED <= files.keys() and all(digest(value) for value in files.values()),
            "The pair must identify every required file by content digest")
    return receipt


def config_files(bundle, device, receipt):
    config = tomllib.loads(read_metadata(bundle / CONFIG, device).decode())
    require("secrets_file" not in config and not config.get("bootstrap") and not config.get("dev"),
            "Bootstrap or externally selected secrets cannot be restored from a pair")
    cluster = config.get("cluster", {})
    require(cluster.get("node_id") == 1 and cluster.get("node_id_from") is None
            and cluster.get("nodes") == ["1 127.0.0.1:8100 127.0.0.1:8200"]
            and not cluster.get("backup_restore"), "Use one local Hiqlite node with no persistent restore setting")
    server, rp, tls = (config.get(key, {}) for key in ("server", "webauthn", "tls"))
    origin = "https://" + server.get("pub_url", "")
    parsed = urlsplit(origin)
    authority = parsed.hostname if parsed.port is None else f"{parsed.hostname}:{parsed.port}"
    require(parsed.hostname and parsed.netloc == authority and not (parsed.path or parsed.query or parsed.fragment)
            and server.get("scheme", "https") == "https"
            and rp.get("rp_origin") == origin and rp.get("rp_id") == parsed.hostname
            and receipt["issuer"] == origin + "/auth/v1/" and not tls.get("generate_self_signed"),
            "The pair's issuer, RP and TLS configuration do not agree")
    assets = [tls.get(key, "") for key in ("cert_path", "key_path")]
    assets += [cluster[key] for key in ("tls_raft_key", "tls_api_key") if key in cluster]
    allowed = OPTIONAL_CONFIG | {"config.toml"}
    for asset in assets:
        path = PurePosixPath(asset)
        require(str(path) == asset and str(path.parent) == receipt["configRoot"] and path.name not in {".", ".."},
                "The pair's TLS material must be in its configuration directory")
        allowed.add(path.name)
    actual = {file.name for file in (bundle / "config").iterdir()}
    require(actual <= allowed and all(PurePosixPath(asset).name in actual for asset in assets),
            "The pair is missing required TLS material or contains unrelated configuration files")
    return {f"config/{name}" for name in actual}


def check_checkpoint(path):
    # Selected files are native standalone checkpoint output. Do not open the live database or apply its WAL.
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        require(db.execute("PRAGMA quick_check(1)").fetchall() == [("ok",)], "The Hiqlite checkpoint is invalid")
        require(all(db.execute(
            "SELECT EXISTS(SELECT id FROM users), EXISTS(SELECT kid FROM jwks), EXISTS(SELECT id FROM clients)"
        ).fetchone()), "The checkpoint lacks initialized issuer state")


def verify_files(bundle, receipt, *, sealed):
    device = private_directory(bundle)
    private_directory(bundle / "config", device)
    top_level = {STORE, DATABASE, "config"}
    if sealed:
        top_level.add(MANIFEST)
    require({path.name for path in bundle.iterdir()} == top_level, "The pair contains missing or unexpected entries")
    files = receipt["files"]
    expected = {STORE, DATABASE} | config_files(bundle, device, receipt)
    require(files.keys() == expected, "The stored files differ from the approved pair selection")
    require(all(file_digest(bundle / name, device) == files[name] for name in expected),
            "A stored file differs from the approved pair selection")
    check_checkpoint(bundle / DATABASE)


def verify_native_snapshot(repository_config, receipt):
    private_file(repository_config)
    with TemporaryDirectory(prefix="umbrel-native-store-") as directory:
        scratch = Path(directory).resolve(strict=True)
        device = private_directory(scratch)
        restored = scratch / STORE
        # A stock snapshot can carry wider mode bits than the protected pair.
        # Read only the selected store and keep the restore under the private umask.
        subprocess.run(
            ["kopia", f"--config-file={repository_config}", "snapshot", "restore",
             "--skip-owners", "--skip-permissions", f"{receipt['nativeSnapshot']}/{STORE}", str(restored)],
            check=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        require(file_digest(restored, device) == receipt["files"][STORE],
                "The native snapshot store differs from the paired store")


def seal(bundle, approval, repository_config):
    payload = read_metadata(approval)
    receipt = parse_receipt(payload)
    verify_files(bundle, receipt, sealed=False)
    verify_native_snapshot(repository_config, receipt)
    with (bundle / MANIFEST).open("xb") as manifest:
        manifest.write(payload)
        manifest.flush()
        os.fsync(manifest.fileno())
    directory = os.open(bundle, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
    return hashlib.sha256(payload).hexdigest()


def verify(bundle, expected_digest, installation, build, issuer, native_snapshot, repository_config):
    device = private_directory(bundle)
    payload = read_metadata(bundle / MANIFEST, device)
    require(digest(expected_digest) and hashlib.sha256(payload).hexdigest() == expected_digest,
            "The restored receipt differs from the independently retained receipt")
    receipt = parse_receipt(payload)
    require((installation, build, issuer, native_snapshot) == (
        receipt["installation"], receipt["sourceBuild"], receipt["issuer"], receipt["nativeSnapshot"],
    ), "The pair does not match the authorized recovery context")
    verify_files(bundle, receipt, sealed=True)
    verify_native_snapshot(repository_config, receipt)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    seal_args = commands.add_parser("seal")
    seal_args.add_argument("bundle", type=Path)
    seal_args.add_argument("approval", type=Path)
    seal_args.add_argument("--repository-config", type=Path, required=True)
    verify_args = commands.add_parser("verify")
    verify_args.add_argument("bundle", type=Path)
    verify_args.add_argument("--repository-config", type=Path, required=True)
    for key in ("receipt-sha256", "installation", "build", "issuer", "native-snapshot"):
        verify_args.add_argument(f"--{key}", required=True)
    options = parser.parse_args()
    os.umask(0o077)
    try:
        require(os.geteuid() == 0, "The pair operation requires local root custody")
        if options.command == "seal":
            print(seal(options.bundle, options.approval, options.repository_config))
        else:
            verify(options.bundle, options.receipt_sha256, options.installation, options.build,
                   options.issuer, options.native_snapshot, options.repository_config)
            print("Verified staged pair. Normal access remains held.")
    except (OSError, ValueError, TypeError, AttributeError, sqlite3.Error, subprocess.SubprocessError):
        # Parser and filesystem errors can contain private config or paths.
        print("Backup pair held: verify private file custody, checkpoint and approved receipt.", file=sys.stderr)
        return os.EX_CONFIG
    return 0


if __name__ == "__main__":
    sys.exit(main())
