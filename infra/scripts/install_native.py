#!/usr/bin/env python3
"""Rootless local infrastructure installer for Rentok.

Downloads and extracts, without root or Docker:
  - PostgreSQL 18 + PostGIS 3.6 (Ubuntu arm64 .deb packages, user-space extraction)
  - Redis 8 (redis-server + redis-tools)
  - Supabase Auth / GoTrue v2.200.0 (official linux arm64 static binary + migrations)

Everything lands under <repo>/.local-infra (gitignored). Shared-library gaps are
resolved against the Ubuntu Contents index; missing libraries are fetched as
additional .deb packages until all binaries link cleanly.
"""

from __future__ import annotations

import gzip
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import urllib.error
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
INFRA_DIR = REPO_ROOT / ".local-infra"
CACHE_DIR = INFRA_DIR / "cache"
DEB_DIR = CACHE_DIR / "debs"
CONTENTS_DIR = CACHE_DIR / "contents"
ROOTFS = INFRA_DIR / "root"
BIN_DIR = INFRA_DIR / "bin"
GOTRUE_DIR = INFRA_DIR / "gotrue"
STATE_FILE = CACHE_DIR / "installed-packages.json"

DISTRO_SUITE = "resolute"
MIRROR = "http://archive.ubuntu.com/ubuntu"
CONTENTS_URLS = [
    f"{MIRROR}/dists/{DISTRO_SUITE}/Contents-arm64.gz",
    f"{MIRROR}/dists/{DISTRO_SUITE}-updates/Contents-arm64.gz",
]

TARGET_PACKAGES = [
    "postgresql-18",
    "postgresql-client-18",
    "postgresql-18-postgis-3",
    "postgresql-18-postgis-3-scripts",
    "redis-tools",
    "redis-server",
]

GOTRUE_VERSION = "v2.200.0"
GOTRUE_URL = (
    f"https://github.com/supabase/auth/releases/download/{GOTRUE_VERSION}/auth-{GOTRUE_VERSION}-arm64.tar.gz"
)

PG_BIN = ROOTFS / "usr/lib/postgresql/18/bin"
PG_LIB = ROOTFS / "usr/lib/postgresql/18/lib"
ARCH_LIB = ROOTFS / "usr/lib/aarch64-linux-gnu"
LIB_DIRS = [ARCH_LIB, ROOTFS / "usr/lib", PG_LIB]

# Shared objects that are optional at runtime or only used by optional PostGIS modules.
SCAN_EXCLUDE = re.compile(r"(llvmjit|postgis_raster|postgis_sfcgal|postgis_topology|address_standardizer|_postgis_raster)")
SCAN_EXCLUDE_FILES = {
    "pg_upgrade",  # links kerberos/sasl bits only needed by pg_upgrade
}


def log(msg: str) -> None:
    print(f"[infra-install] {msg}", flush=True)


def die(msg: str) -> None:
    print(f"[infra-install] ERROR: {msg}", file=sys.stderr, flush=True)
    sys.exit(1)


def run(cmd: list[str], **kwargs) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, text=True, **kwargs)


def ensure_dirs() -> None:
    for d in (INFRA_DIR, CACHE_DIR, DEB_DIR, CONTENTS_DIR, ROOTFS, BIN_DIR, GOTRUE_DIR):
        d.mkdir(parents=True, exist_ok=True)


def load_state() -> dict:
    if STATE_FILE.exists():
        try:
            return json.loads(STATE_FILE.read_text())
        except json.JSONDecodeError:
            pass
    return {"packages": {}, "gotrue": None}


def save_state(state: dict) -> None:
    STATE_FILE.write_text(json.dumps(state, indent=2, sort_keys=True) + "\n")


def download(url: str, dest: Path, timeout: int = 300) -> None:
    if dest.exists() and dest.stat().st_size > 0:
        return
    log(f"downloading {url}")
    tmp = dest.with_suffix(dest.suffix + ".part")
    req = urllib.request.Request(url, headers={"User-Agent": "rentok-local-infra/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp, tmp.open("wb") as out:
        shutil.copyfileobj(resp, out, length=1 << 20)
    tmp.rename(dest)


def apt_download(package: str) -> Path:
    """Download the newest .deb for `package` using apt-get download (no root needed)."""
    env = dict(os.environ, LC_ALL="C")
    res = run(
        ["apt-get", "download", package],
        cwd=DEB_DIR,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    if res.returncode != 0:
        die(f"apt-get download {package} failed:\n{res.stderr.strip()}")
    matches = sorted(DEB_DIR.glob(f"{package}_*.deb"), key=lambda p: p.stat().st_mtime)
    if not matches:
        die(f"no .deb produced for {package}")
    return matches[-1]


def deb_field(deb: Path, field: str) -> str:
    res = run(["dpkg-deb", "-f", str(deb), field], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if res.returncode != 0:
        die(f"cannot read {field} of {deb}: {res.stderr.strip()}")
    return res.stdout.strip()


def ensure_package(package: str, state: dict, force: bool = False) -> bool:
    """Ensure package is extracted into ROOTFS. Returns True if newly installed."""
    if package in state["packages"] and not force:
        return False
    deb = apt_download(package)
    version = deb_field(deb, "Version")
    pkg_name = deb_field(deb, "Package")
    log(f"extracting {pkg_name} {version}")
    res = run(["dpkg-deb", "-x", str(deb), str(ROOTFS)], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if res.returncode != 0:
        die(f"dpkg-deb -x failed for {deb}: {res.stderr.strip()}")
    state["packages"][pkg_name] = {"version": version, "deb": deb.name}
    save_state(state)
    return True


def ldd_env() -> dict:
    env = dict(os.environ)
    env["LD_LIBRARY_PATH"] = ":".join(str(d) for d in LIB_DIRS if d.exists())
    return env


def scan_candidates() -> list[Path]:
    files: list[Path] = []
    if PG_BIN.exists():
        for p in sorted(PG_BIN.iterdir()):
            if p.is_file() and not p.is_symlink() and p.name not in SCAN_EXCLUDE_FILES:
                files.append(p)
    for rel in ("usr/bin/redis-server", "usr/bin/redis-cli", "usr/bin/redis-check-aof", "usr/bin/redis-check-rdb"):
        p = ROOTFS / rel
        if p.exists():
            files.append(p)
    if PG_LIB.exists():
        files.extend(p for p in sorted(PG_LIB.glob("*.so*")) if p.is_file())
        for sub in ("postgis-3.so",):
            p = PG_LIB / sub
            if p.exists() and p not in files:
                files.append(p)
    if ARCH_LIB.exists():
        files.extend(
            p
            for p in sorted(ARCH_LIB.iterdir())
            if p.is_file() and not p.is_symlink() and ".so" in p.name
        )
    return [f for f in files if not SCAN_EXCLUDE.search(f.name)]


def scan_missing() -> dict[str, list[str]]:
    """Return {soname: [referencing files]} for libraries ldd cannot resolve."""
    missing: dict[str, list[str]] = {}
    env = ldd_env()
    for path in scan_candidates():
        res = run(["ldd", str(path)], env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        if res.returncode != 0 and not res.stdout:
            continue
        for line in res.stdout.splitlines():
            m = re.match(r"^\s*(\S+)\s+=>\s+not found\s*$", line)
            if m:
                missing.setdefault(m.group(1), []).append(path.name)
            else:
                m2 = re.match(r"^\s*(\S+)\s+not found\s*$", line)
                if m2:
                    missing.setdefault(m2.group(1), []).append(path.name)
    return missing


def ensure_contents(state: dict) -> None:
    for url in CONTENTS_URLS:
        dest = CONTENTS_DIR / url.rsplit("/dists/", 1)[1].replace("/", "_")
        if dest.exists() and dest.stat().st_size > 0:
            continue
        try:
            download(url, dest, timeout=600)
        except urllib.error.HTTPError as exc:
            log(f"contents index not available ({url}): HTTP {exc.code}")
        except Exception as exc:  # noqa: BLE001 - network best effort
            log(f"contents index download failed ({url}): {exc}")


def resolve_from_contents(missing: set[str]) -> dict[str, str]:
    """Map missing sonames to Ubuntu packages using cached Contents indexes."""
    # match spec: (regex on basename, package preference regex)
    specs = []
    for name in sorted(missing):
        root = name.split(".so", 1)[0]
        specs.append((name, re.compile(r"^" + re.escape(name) + r"(\..*)?$"), re.compile(r"^" + re.escape(root))))

    found: dict[str, list[tuple[str, str, bool]]] = {name: [] for name, _, _ in specs}
    indexes = sorted(CONTENTS_DIR.glob("*Contents-arm64.gz"))
    if not indexes:
        die("no Contents indexes available to resolve missing libraries: " + ", ".join(sorted(missing)))

    def is_dev_or_tooling(pkg: str) -> bool:
        return bool(
            re.search(
                r"(-dev|-dbg|-doc|-static|-plugin|-dbgsym|plugin-|-tools|-all|-tests?$|hdf5-)",
                pkg,
            )
        )

    for idx in indexes:
        # An index pass collects strict matches first; fuzzy matches only count when a lib has no strict match yet.
        remaining = {name for name, _, _ in specs if not any(strict for _, _, strict in found[name])}
        strict_remaining = {name for name, _, _ in specs if not any(strict for _, _, strict in found[name])}
        if not strict_remaining:
            break
        log(f"scanning {idx.name} for {len(strict_remaining)} unresolved libraries")
        with gzip.open(idx, "rt", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if ".so" not in line:
                    continue
                parts = line.rstrip("\n").split()
                if len(parts) < 2:
                    continue
                path = parts[0]
                base = path.rsplit("/", 1)[-1]
                if ".so" not in base:
                    continue
                for name, strict, fuzzy in specs:
                    if name not in remaining:
                        continue
                    is_strict = bool(strict.match(base))
                    if is_strict or fuzzy.match(base):
                        for pkg_raw in parts[1].split(","):
                            pkg = pkg_raw.strip().split("/")[-1]
                            if pkg:
                                found[name].append((path, pkg, is_strict))
                                if is_strict:
                                    remaining.discard(name)
                                break

    resolved: dict[str, str] = {}
    unresolved: list[str] = []
    for name, _strict, _fuzzy in specs:
        candidates = found[name]
        if not candidates:
            unresolved.append(name)
            continue
        strict_candidates = [c for c in candidates if c[2]]
        pool = strict_candidates or candidates
        runtime_candidates = [c for c in pool if not is_dev_or_tooling(c[1])]
        pool = runtime_candidates or pool
        lib_candidates = [c for c in pool if c[0].startswith("usr/lib/")]
        pool = lib_candidates or pool
        arch_pool = [c for c in pool if c[0].startswith("usr/lib/aarch64-linux-gnu/")] or pool
        arch_pool.sort(key=lambda item: (0 if item[1].startswith("lib") else 1, len(item[1]), item[0]))
        resolved[name] = arch_pool[0][1]
    if unresolved:
        die(
            "unable to resolve shared libraries from Ubuntu Contents index: "
            + ", ".join(unresolved)
            + f"\n(referenced by: {json.dumps({k: missing[k] for k in unresolved}, indent=2)})"
        )
    return resolved


POSTGIS_CONTROL_EXTENSIONS = [
    "postgis",
    "postgis_raster",
    "postgis_sfcgal",
    "postgis_tiger_geocoder",
    "postgis_topology",
    "address_standardizer",
    "address_standardizer_data_us",
]


def create_postgis_control_links() -> None:
    """Replicate the postgis -scripts postinst `update-alternatives` links without root.

    Ubuntu ships `postgis-3.control` and normally symlinks `postgis.control` to it in postinst.
    """
    ext_dir = ROOTFS / "usr/share/postgresql/18/extension"
    for name in POSTGIS_CONTROL_EXTENSIONS:
        link = ext_dir / f"{name}.control"
        target = ext_dir / f"{name}-3.control"
        if target.exists() and not link.exists() and not link.is_symlink():
            link.symlink_to(target.name)
            log(f"linked {link.name} -> {target.name}")


def install_gotrue(state: dict) -> None:
    tarball = CACHE_DIR / f"auth-{GOTRUE_VERSION}-arm64.tar.gz"
    download(GOTRUE_URL, tarball, timeout=300)
    binary = GOTRUE_DIR / "auth"
    migrations = GOTRUE_DIR / "migrations"
    if state.get("gotrue") == GOTRUE_VERSION and binary.exists() and migrations.exists():
        log(f"gotrue {GOTRUE_VERSION} already installed")
        return
    log(f"extracting gotrue {GOTRUE_VERSION}")
    with tarfile.open(tarball, "r:gz") as tf:
        for member in tf.getmembers():
            if member.name in ("auth", "gotrue") or member.name.startswith("migrations/"):
                tf.extract(member, GOTRUE_DIR, filter="data")
    (GOTRUE_DIR / "gotrue").unlink(missing_ok=True)
    binary.chmod(0o755)
    link = BIN_DIR / "gotrue"
    link.unlink(missing_ok=True)
    link.symlink_to(binary)
    res = run([str(binary), "version"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    version_out = res.stdout.strip()
    if GOTRUE_VERSION.lstrip("v") not in version_out:
        die(f"unexpected gotrue version output: {version_out!r} / stderr: {res.stderr.strip()}")
    state["gotrue"] = GOTRUE_VERSION
    save_state(state)
    log(f"gotrue {version_out} ready")


def main() -> None:
    ensure_dirs()
    state = load_state()

    for pkg in TARGET_PACKAGES:
        ensure_package(pkg, state)

    ensure_contents(state)

    for iteration in range(1, 30):
        missing = scan_missing()
        if not missing:
            log("all scanned binaries resolve cleanly")
            break
        log(f"iteration {iteration}: {len(missing)} missing libraries: {', '.join(sorted(missing))}")
        mapping = resolve_from_contents(set(missing.keys()))
        installed_any = False
        for lib, pkg in sorted(mapping.items()):
            if pkg in state["packages"]:
                # already extracted yet the library is still missing -> cannot progress
                continue
            log(f"  {lib} -> {pkg}")
            installed_any = ensure_package(pkg, state)
        if not installed_any:
            # Re-scan once to produce a stable failure message
            still = scan_missing()
            if still:
                die(
                    "missing libraries remain after resolving packages: "
                    + json.dumps(still, indent=2)
                )
            break
    else:
        die("dependency resolution did not converge")

    create_postgis_control_links()
    install_gotrue(state)

    log("installed packages:")
    for pkg, meta in sorted(state["packages"].items()):
        log(f"  {pkg} {meta['version']}")
    log("done. Run `pnpm infra:up` (or `bash infra/scripts/dev-infra.sh up`) to start services.")


if __name__ == "__main__":
    main()
