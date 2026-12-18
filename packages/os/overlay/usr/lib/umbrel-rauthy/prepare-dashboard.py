"""Reapply an existing, owner-approved private Dashboard binding at startup."""

import grp
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit

# Isolated Python omits the script directory. Import only the packaged sibling.
sys.path.insert(0, "/usr/lib/umbrel-rauthy")
from start import (CONFIG, MOUNT, PERSISTED, read_private_config, require,
                   require_mode_only, trusted_file, verify_data_mount)

BINDING = PERSISTED / "rauthy-dashboard/dashboard-oidc.json"
CA = CONFIG.with_name("probe-ca.crt")
HOSTS = Path("/etc/hosts")
ENV_FILE = Path("/run/umbrel-rauthy-dashboard/oidc.env")
CONFIG_ENV = "UMBREL_DASHBOARD_OIDC_CONFIG"
CA_ENV = "NODE_EXTRA_CA_CERTS"
PORT = 8443
LOOPBACK = "127.0.0.1"
AUTH_PATH = "/auth/v1/"


def trusted_binding():
    verify_data_mount()
    parent = BINDING.parent
    info = parent.lstat()
    device = MOUNT.stat().st_dev
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == info.st_gid == 0
            and stat.S_IMODE(info.st_mode) == 0o700 and info.st_dev == device
            and parent.resolve(strict=True) == parent, "Dashboard binding directory is untrusted")
    require_mode_only(parent, directory=True)
    trusted_file(BINDING, 0, 0, 0o600, device=device)
    # Reuse the native storage admission and exact Dashboard config parser.
    # Emit only the canonical issuer from the protected binding.
    return subprocess.run(
        ["/usr/local/bin/node", "--input-type=module", "-e", """
            import {assertCleanWholeInstallState} from '/opt/umbreld/source/modules/startup-migrations/whole-install.ts'
            import {NATIVE_DATA_DIRECTORY} from '/opt/umbreld/source/modules/system/native-trial-storage.ts'
            import {readDashboardOidc} from '/opt/umbreld/source/modules/auth/dashboard-oidc.ts'

            await assertCleanWholeInstallState(NATIVE_DATA_DIRECTORY, 'service')
            const config = await readDashboardOidc(process.argv[1])
            process.stdout.write(config.issuer)
        """, str(BINDING)],
        check=True, capture_output=True, text=True, timeout=5,
    ).stdout


def managed_hostname(issuer, profile):
    hostname = urlsplit(issuer).hostname
    require(hostname and len(hostname) <= 253 and "." in hostname and all(
        re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
        for label in hostname.split(".")
    ), "Expected a private issuer DNS hostname")
    authority = f"{hostname}:{PORT}"
    origin = f"https://{authority}"
    server, webauthn = profile["server"], profile["webauthn"]
    require(issuer == origin + AUTH_PATH and server["pub_url"] == authority
            and server["port_https"] == PORT and webauthn["rp_origin"] == origin
            and webauthn["rp_id"] == hostname, "Dashboard and managed issuer disagree")
    return hostname


def ensure_loopback_hosts_entry(hostname):
    original = HOSTS.lstat()
    require(stat.S_ISREG(original.st_mode) and original.st_uid == 0
            and not original.st_mode & 0o022, "Host mappings are not root-controlled")
    text = HOSTS.read_text(encoding="utf-8")
    addresses = set()
    for line in text.splitlines():
        fields = line.partition("#")[0].split()
        if fields and hostname in (name.lower().rstrip(".") for name in fields[1:]):
            addresses.add(fields[0])
    require(not addresses or addresses == {LOOPBACK}, "Issuer has a conflicting host mapping")
    if addresses:
        return
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=HOSTS.parent,
                                     delete=False) as staged:
        candidate = Path(staged.name)
        try:
            os.fchown(staged.fileno(), original.st_uid, original.st_gid)
            os.fchmod(staged.fileno(), stat.S_IMODE(original.st_mode))
            staged.write(text + ("" if text.endswith("\n") else "\n") + f"{LOOPBACK} {hostname}\n")
            staged.flush()
            current = HOSTS.lstat()
            require(current.st_ino == original.st_ino and current.st_dev == original.st_dev
                    and current.st_ctime_ns == original.st_ctime_ns
                    and HOSTS.read_text(encoding="utf-8") == text,
                    "Host mappings changed during issuer activation")
            candidate.replace(HOSTS)
        finally:
            candidate.unlink(missing_ok=True)


def prepare():
    ENV_FILE.unlink(missing_ok=True)
    if CONFIG_ENV in os.environ or CA_ENV in os.environ or not os.path.lexists(BINDING):
        return

    issuer = trusted_binding()
    profile = read_private_config(grp.getgrnam("umbrel-rauthy").gr_gid)
    hostname = managed_hostname(issuer, profile)
    cafile = str(CA) if CA.exists() else None
    ensure_loopback_hosts_entry(hostname)
    addresses = {address[4][0] for address in socket.getaddrinfo(hostname, PORT, type=socket.SOCK_STREAM)}
    require(addresses == {LOOPBACK}, "Issuer does not resolve exclusively to loopback")
    # The provider owns its state gate and service lifecycle. Slow startup
    # must neither delay native login nor suppress OIDC until a daemon restart.
    subprocess.run(["/usr/bin/systemctl", "--no-ask-password", "--no-block",
                    "start", "umbrel-rauthy.service"], check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=4)

    # systemd reads this file again before it execs the native daemon.
    # Publish both settings together after admission and start-job submission.
    environment = f"{CONFIG_ENV}={BINDING}\n"
    if cafile:
        environment += f"{CA_ENV}={cafile}\n"
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=ENV_FILE.parent,
                                     delete=False) as staged:
        candidate = Path(staged.name)
        try:
            staged.write(environment)
            staged.flush()
            candidate.replace(ENV_FILE)
        finally:
            candidate.unlink(missing_ok=True)


if __name__ == "__main__":
    try:
        prepare()
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        # Exceptions can include data from protected configuration.
        print("Managed Dashboard sign-in held; continuing native Umbrel startup.", file=sys.stderr)
