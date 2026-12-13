"""Explicit, private first start for the pinned Rauthy package."""

from contextlib import closing
import http.client
import json
import os
from pathlib import Path
import pwd
import re
import socket
import sqlite3
import ssl
import subprocess
import sys
import time
import tomllib
from urllib.parse import urlsplit

# Python isolated mode excludes the script directory. Import only the installed sibling.
sys.path.insert(0, "/usr/lib/umbrel-rauthy")
from start import (BOOTSTRAP_EXPORT, CONFIG, DATABASE, SERVICE, STATE, arguments,
                   environment, read_private_config, require, trusted_file,
                   use_package_directory, verify_data_mount)

OWNER_INPUT = Path("/run/umbrel-rauthy-first-start.toml")
RESERVATION = SERVICE / ".first-start"
TOKEN_TTL = 600
SCOPES = {
    "bootstrap-users": ("Users", ["create", "read", "update"]),
    "bootstrap-clients": ("Clients", ["create", "read", "update"]),
    "bootstrap-secrets": ("Secrets", ["read"]),
}


def input_config(group):
    trusted_file(OWNER_INPUT, 0, 0, 0o600)
    with OWNER_INPUT.open("rb") as source:
        owner = tomllib.load(source)
    email = owner.get("admin_email", "")
    verifier = owner.get("password_argon2id", "")
    require(isinstance(email, str) and re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email),
            "First start requires an explicit administrator email")
    require(isinstance(verifier, str)
            and re.fullmatch(r"\$argon2id\$v=19\$m=[0-9]+,t=[0-9]+,p=[0-9]+\$[A-Za-z0-9+/]{16,}\$[A-Za-z0-9+/]{32,}", verifier),
            "First start requires a native Argon2id password verifier")

    config = read_private_config(group)
    require(not config.get("bootstrap") and not config.get("dev"),
            "Keep bootstrap and development settings out of persistent config")
    require(config.get("mfa", {}).get("admin_force_mfa") is True,
            "Explicit administrator MFA is required")
    cluster = config.get("cluster", {})
    require(cluster.get("node_id") == 1 and cluster.get("node_id_from") is None
            and cluster.get("nodes") == ["1 127.0.0.1:8100 127.0.0.1:8200"],
            "First start requires the single local Hiqlite node")
    server = config.get("server", {})
    origin = "https://" + server.get("pub_url", "")
    try:
        url = urlsplit(origin)
        port = url.port
    except ValueError:
        raise ValueError("The canonical HTTPS issuer is malformed") from None
    rp = config.get("webauthn", {})
    authority = url.hostname if port is None else f"{url.hostname}:{port}"
    require(url.hostname and url.netloc == authority and not (url.path or url.query or url.fragment)
            and rp.get("rp_origin") == origin and rp.get("rp_id") == url.hostname,
            "The canonical HTTPS issuer and WebAuthn origin must agree")

    ca = CONFIG.with_name("probe-ca.crt")
    context = ssl.create_default_context(cafile=str(ca) if ca.exists() else None)
    return email, verifier, origin, url.hostname, context


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def await_issuer(child, hostname, origin, context):
    deadline = time.monotonic() + 30
    while child.poll() is None and time.monotonic() < deadline:
        connection = http.client.HTTPSConnection(hostname, 8443, timeout=1, context=context)
        # Connect inside the private namespace while retaining the canonical TLS server name.
        connection._create_connection = lambda *_: socket.create_connection(("127.0.0.1", 8443), 1)
        with closing(connection):
            try:
                connection.request("GET", "/auth/v1/.well-known/openid-configuration")
                response = connection.getresponse()
                if response.status == 200 and json.load(response)["issuer"] == origin + "/auth/v1/":
                    return
            except (OSError, http.client.HTTPException):
                pass
        time.sleep(0.25)
    raise ValueError("The private issuer did not become ready through trusted TLS")


def provision():
    interfaces = Path("/proc/net/dev").read_text().splitlines()[2:]
    require(os.geteuid() == 0 and {line.split(":", 1)[0].strip() for line in interfaces} == {"lo"},
            "Run first start as the owner through the private provisioning unit")
    verify_data_mount()
    require(not os.path.lexists(STATE) and not os.path.lexists(RESERVATION),
            "Rauthy state or a first-start reservation already exists; use recovery")
    use_package_directory()
    account = pwd.getpwnam("umbrel-rauthy")
    email, verifier, origin, hostname, context = input_config(account.pw_gid)

    # mkdir is exclusive. Keep this durable reservation after success or interruption.
    RESERVATION.mkdir(mode=0o700)
    sync_directory(SERVICE)
    os.chown(RESERVATION, 0, account.pw_gid)
    RESERVATION.chmod(0o750)
    stage = RESERVATION / "state"
    stage.mkdir(mode=0o700)
    os.chown(stage, account.pw_uid, account.pw_gid)
    expires = int(time.time()) + TOKEN_TTL
    seed = RESERVATION / "api_keys.json"
    seed.write_text(json.dumps([
        {"name": name, "exp": expires, "secret": "generate",
         "access": [{"group": scope, "access_rights": rights}]}
        for name, (scope, rights) in SCOPES.items()
    ]))
    os.chown(seed, 0, account.pw_gid)
    seed.chmod(0o640)

    env = environment(stage) | {
        "BOOTSTRAP_ADMIN_EMAIL": email,
        "BOOTSTRAP_ADMIN_PASSWORD_ARGON2ID": verifier,
        "BOOTSTRAP_DIR": str(RESERVATION),
        "BOOTSTRAP_GENERATED_SECRETS_TTL": f"{TOKEN_TTL}s",
        "LISTEN_PORT_HTTPS": "8443",
        "PROXY_MODE": "false",
    }
    with subprocess.Popen(arguments(), env=env, user=account.pw_uid, group=account.pw_gid, extra_groups=[],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as child:
        try:
            await_issuer(child, hostname, origin, context)
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=25)
                except subprocess.TimeoutExpired:
                    child.kill()
                    raise
        require(child.returncode == 0, "Rauthy did not stop cleanly after first start")

    database = stage / DATABASE.relative_to(STATE)
    require(not os.path.lexists(stage / "state_machine/lock"), "Hiqlite left a recovery marker")
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        require(db.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
                and db.execute("SELECT kid FROM jwks LIMIT 1").fetchone(),
                "The staged identity and signing state is incomplete")
        require(dict(db.execute("SELECT name, expires FROM api_keys")) == dict.fromkeys(SCOPES, expires),
                "The staged API key expiry contract was not applied")
    trusted_file(stage / BOOTSTRAP_EXPORT, account.pw_uid, account.pw_gid, 0o600, device=stage.stat().st_dev)
    require(expires > time.time(), "The generated bootstrap tokens have expired")

    seed.unlink()
    sync_directory(stage)
    subprocess.run(["/usr/bin/mv", "--no-copy", "--update=none-fail", "-T", "--", stage, STATE],
                   check=True)
    sync_directory(RESERVATION)
    sync_directory(SERVICE)
    print("Rauthy first start completed. Normal service activation is separate.")


if __name__ == "__main__":
    try:
        provision()
    except ValueError as error:
        print(f"Umbrel Rauthy first start held: {error}", file=sys.stderr)
        sys.exit(os.EX_CONFIG)
    except (OSError, KeyError, TypeError, sqlite3.Error, subprocess.SubprocessError):
        print("Umbrel Rauthy first start held: inspect protected input and staged state", file=sys.stderr)
        sys.exit(os.EX_CONFIG)
