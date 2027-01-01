#!/usr/bin/env python3
"""Packs and verifies the split Arahkan packages and their npm and Bun launchers."""

from __future__ import annotations

import argparse
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
import threading
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[2]
MAX_ROOT_TARBALL_BYTES = 500 * 1024

PLATFORM_SPECS = {
    "arahkan-linux-x64": {
        "os": ["linux"],
        "cpu": ["x64"],
        "bin": "bin/arahkan-daemon",
        "exec": True,
    },
    "arahkan-darwin-arm64": {
        "os": ["darwin"],
        "cpu": ["arm64"],
        "bin": "bin/arahkan-daemon",
        "exec": True,
    },
    "arahkan-windows-x64": {
        "os": ["win32"],
        "cpu": ["x64"],
        "bin": "bin/arahkan-daemon.exe",
        "exec": False,
    },
}

PUBLISH_ORDER = (
    "arahkan-linux-x64",
    "arahkan-darwin-arm64",
    "arahkan-windows-x64",
    "arahkan",
)

NATIVE_MAGIC_PREFIXES = (
    b"\x7fELF",          # ELF
    b"\xcf\xfa\xed\xfe",  # Mach-O 64-bit LE
    b"\xfe\xed\xfa\xcf",  # Mach-O 64-bit BE
    b"\xca\xfe\xba\xbe",  # Mach-O fat binary
    b"MZ",                # Windows PE
)


def host_platform_package() -> str:
    sys_name = platform.system().lower()
    machine = platform.machine().lower()
    os_key = {"linux": "linux", "darwin": "darwin", "windows": "win32"}.get(sys_name, sys_name)
    arch_key = {"x86_64": "x64", "amd64": "x64", "aarch64": "arm64", "arm64": "arm64"}.get(
        machine, machine
    )
    key = f"{os_key}-{arch_key}"
    mapping = {
        "linux-x64": "arahkan-linux-x64",
        "darwin-arm64": "arahkan-darwin-arm64",
        "win32-x64": "arahkan-windows-x64",
    }
    if key not in mapping:
        raise RuntimeError(f"unsupported host platform for Bun smoke test: {key}")
    return mapping[key]


def pack_all(staged_dir: Path, tarball_dir: Path, version: str) -> dict[str, Path]:
    # npm interprets a bare two-part path as GitHub shorthand.
    staged_dir = staged_dir.resolve()
    tarball_dir.mkdir(parents=True, exist_ok=True)
    packed: dict[str, Path] = {}
    env = dict(os.environ)
    with tempfile.TemporaryDirectory(prefix="arahkan-npm-pack-cache-") as npm_cache:
        env.setdefault("npm_config_cache", npm_cache)
        for pkg_name in PUBLISH_ORDER:
            pkg_dir = staged_dir / pkg_name
            if not (pkg_dir / "package.json").is_file():
                raise ValueError(f"missing staged npm package directory: {pkg_dir}")
            res = subprocess.run(
                ["npm", "pack", str(pkg_dir), "--pack-destination", str(tarball_dir)],
                capture_output=True,
                text=True,
                env=env,
                check=False,
            )
            if res.returncode != 0:
                raise RuntimeError(
                    f"npm pack failed for {pkg_name} ({res.returncode}):\n{res.stderr}\n{res.stdout}"
                )
            expected_tgz = tarball_dir / f"{pkg_name}-{version}.tgz"
            if not expected_tgz.is_file():
                raise ValueError(f"expected packed tarball {expected_tgz} (stdout={res.stdout!r})")
            packed[pkg_name] = expected_tgz
    return packed


def _read_tar_member_bytes(tf: tarfile.TarFile, name: str) -> bytes:
    try:
        member = tf.getmember(name)
    except KeyError as exc:
        raise ValueError(f"missing archive member {name}") from exc
    if not member.isfile():
        raise ValueError(f"expected regular file member {name}")
    fh = tf.extractfile(member)
    if fh is None:
        raise ValueError(f"could not read archive member {name}")
    with fh:
        return fh.read()


def verify_tarballs(tarball_dir: Path, version: str) -> dict[str, object]:
    root_tgz = tarball_dir / f"arahkan-{version}.tgz"
    if not root_tgz.is_file():
        raise ValueError(f"missing root tarball {root_tgz}")

    root_bytes = root_tgz.stat().st_size
    if root_bytes >= MAX_ROOT_TARBALL_BYTES:
        raise ValueError(
            f"root tarball {root_tgz.name} size ({root_bytes} bytes) exceeds 500 KiB limit ({MAX_ROOT_TARBALL_BYTES} bytes)"
        )

    with tarfile.open(root_tgz, "r:gz") as tf:
        members = [m for m in tf.getmembers() if m.isfile()]
        names = {m.name for m in members}
        for member in members:
            parts = Path(member.name).parts
            if "native" in parts or member.name.endswith(("/arahkan-daemon", "/arahkan-daemon.exe")):
                raise ValueError(f"root tarball must not contain native binary member: {member.name}")
            fh = tf.extractfile(member)
            if fh is not None:
                with fh:
                    head = fh.read(4)
                if any(head.startswith(magic) for magic in NATIVE_MAGIC_PREFIXES):
                    raise ValueError(
                        f"root tarball contains native executable payload in member: {member.name}"
                    )

        for required in (
            "package/package.json",
            "package/cli.cjs",
            "package/arahkan.toml.example",
            "package/web/index.html",
            "package/web/favicon.png",
            "package/web/surface.wasm",
        ):
            if required not in names:
                raise ValueError(f"root tarball missing required file: {required}")

        root_manifest = json.loads(_read_tar_member_bytes(tf, "package/package.json").decode("utf-8"))
        if root_manifest.get("name") != "arahkan":
            raise ValueError(f"unexpected root package name: {root_manifest.get('name')!r}")
        if root_manifest.get("version") != version:
            raise ValueError(
                f"root package version {root_manifest.get('version')!r} != expected {version!r}"
            )
        if root_manifest.get("bin") != {"arahkan": "cli.cjs"}:
            raise ValueError(f"unexpected root bin field: {root_manifest.get('bin')!r}")
        if "native/" in root_manifest.get("files", []):
            raise ValueError("root package files list must not include native/")
        expected_opt = {pkg: version for pkg in PLATFORM_SPECS}
        if root_manifest.get("optionalDependencies") != expected_opt:
            raise ValueError(
                f"root optionalDependencies mismatch: {root_manifest.get('optionalDependencies')!r} != {expected_opt!r}"
            )

    platform_bytes: dict[str, int] = {}
    for pkg_name, spec in PLATFORM_SPECS.items():
        pkg_tgz = tarball_dir / f"{pkg_name}-{version}.tgz"
        if not pkg_tgz.is_file():
            raise ValueError(f"missing platform tarball {pkg_tgz}")
        platform_bytes[pkg_name] = pkg_tgz.stat().st_size
        with tarfile.open(pkg_tgz, "r:gz") as tf:
            manifest = json.loads(_read_tar_member_bytes(tf, "package/package.json").decode("utf-8"))
            if manifest.get("name") != pkg_name:
                raise ValueError(f"unexpected platform package name: {manifest.get('name')!r}")
            if manifest.get("version") != version:
                raise ValueError(
                    f"{pkg_name} version {manifest.get('version')!r} != expected {version!r}"
                )
            if manifest.get("os") != spec["os"]:
                raise ValueError(f"{pkg_name} os {manifest.get('os')!r} != {spec['os']!r}")
            if manifest.get("cpu") != spec["cpu"]:
                raise ValueError(f"{pkg_name} cpu {manifest.get('cpu')!r} != {spec['cpu']!r}")
            if manifest.get("files") != ["bin/"]:
                raise ValueError(f"{pkg_name} files {manifest.get('files')!r} != ['bin/']")
            bin_member_name = f"package/{spec['bin']}"
            try:
                bin_member = tf.getmember(bin_member_name)
            except KeyError as exc:
                raise ValueError(f"{pkg_name} tarball missing {bin_member_name}") from exc
            if not bin_member.isfile() or bin_member.size == 0:
                raise ValueError(f"{pkg_name} tarball has empty binary {bin_member_name}")
            if spec["exec"] and not (bin_member.mode & 0o100):
                raise ValueError(
                    f"{pkg_name} tarball binary {bin_member_name} is not executable (mode={oct(bin_member.mode)})"
                )

    return {"root_bytes": root_bytes, "platform_bytes": platform_bytes}


class LocalNpmRegistry:
    """Ephemeral loopback HTTP npm registry serving exact packed tarballs."""

    def __init__(self, tarball_dir: Path, version: str) -> None:
        self.tarball_dir = tarball_dir
        self.version = version
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self._tarballs: dict[str, bytes] = {}
        self._manifests: dict[str, dict[str, object]] = {}

        for pkg_name in PUBLISH_ORDER:
            tgz_path = tarball_dir / f"{pkg_name}-{version}.tgz"
            data = tgz_path.read_bytes()
            self._tarballs[tgz_path.name] = data
            with tarfile.open(tgz_path, "r:gz") as tf:
                self._manifests[pkg_name] = json.loads(
                    _read_tar_member_bytes(tf, "package/package.json").decode("utf-8")
                )

    def __enter__(self) -> str:
        tarballs = self._tarballs
        manifests = self._manifests
        version = self.version

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:  # noqa: A002
                return

            def do_GET(self) -> None:  # noqa: N802
                req_path = unquote(self.path.split("?", 1)[0])
                if req_path.startswith("/tarballs/"):
                    filename = req_path[len("/tarballs/"):]
                    payload = tarballs.get(filename)
                    if payload is None:
                        self.send_error(404)
                        return
                    self.send_response(200)
                    self.send_header("Content-Type", "application/octet-stream")
                    self.send_header("Content-Length", str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload)
                    return

                pkg_name = req_path.lstrip("/")
                manifest = manifests.get(pkg_name)
                if manifest is None:
                    self.send_error(404)
                    return
                tgz_name = f"{pkg_name}-{version}.tgz"
                raw = tarballs[tgz_name]
                shasum = hashlib.sha1(raw).hexdigest()
                integrity = "sha512-" + base64.b64encode(hashlib.sha512(raw).digest()).decode("ascii")
                host, port = self.server.server_address
                version_doc = dict(manifest)
                version_doc["dist"] = {
                    "tarball": f"http://{host}:{port}/tarballs/{tgz_name}",
                    "shasum": shasum,
                    "integrity": integrity,
                }
                packument = {
                    "name": pkg_name,
                    "dist-tags": {"latest": version},
                    "versions": {version: version_doc},
                }
                body = json.dumps(packument).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        host, port = self._server.server_address
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return f"http://{host}:{port}"

    def __exit__(self, *exc: object) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
        if self._thread is not None:
            self._thread.join(timeout=5)


def smoke_test_npm(tarball_dir: Path, version: str) -> None:
    with tempfile.TemporaryDirectory(prefix="arahkan-npm-smoke-") as raw_tmp:
        tmp = Path(raw_tmp)
        prefix = tmp / "prefix"
        with LocalNpmRegistry(tarball_dir, version) as registry_url:
            subprocess.run(
                ["npm", "install", "-g", "--prefix", str(prefix), "--cache", str(tmp / "cache"),
                 "--registry", registry_url, "--no-audit", "--no-fund", f"arahkan@{version}"],
                check=True,
            )
        bin_path = prefix / ("arahkan.cmd" if os.name == "nt" else "bin/arahkan")
        expected = f"arahkan-daemon {version}"
        installed = subprocess.check_output([str(bin_path), "--version"], cwd=tmp, text=True).strip()
        if installed != expected:
            raise RuntimeError(f"npm-installed launcher reported {installed!r}, expected {expected!r}")


def smoke_test_bun(tarball_dir: Path, version: str) -> None:
    if shutil.which("bun") is None:
        raise RuntimeError("bun is required for Bun global install smoke test")

    host_pkg = host_platform_package()
    other_pkgs = [pkg for pkg in PLATFORM_SPECS if pkg != host_pkg]

    with tempfile.TemporaryDirectory(prefix="arahkan-bun-smoke-") as raw_tmp:
        tmp = Path(raw_tmp)
        with LocalNpmRegistry(tarball_dir, version) as registry_url:
            # 1. Positive global install via Bun resolving optionalDependencies.
            global_dir = tmp / "global"
            bin_dir = tmp / "bin"
            cache_dir = tmp / "bun-cache"
            env = dict(os.environ)
            env["BUN_INSTALL_GLOBAL_DIR"] = str(global_dir)
            env["BUN_INSTALL_BIN"] = str(bin_dir)
            env["PATH"] = f"{bin_dir}{os.pathsep}{env.get('PATH', '')}"

            install = subprocess.run(
                [
                    "bun",
                    "add",
                    "-g",
                    "--registry",
                    registry_url,
                    "--no-cache",
                    "--cache-dir",
                    str(cache_dir),
                    f"arahkan@{version}",
                ],
                capture_output=True,
                text=True,
                env=env,
                check=False,
            )
            if install.returncode != 0:
                raise RuntimeError(
                    f"bun add -g failed ({install.returncode}):\n{install.stdout}\n{install.stderr}"
                )

            node_modules = global_dir / "node_modules"
            if not (node_modules / host_pkg).exists():
                raise RuntimeError(
                    f"expected host platform package {host_pkg} under {node_modules}"
                )
            for other in other_pkgs:
                if (node_modules / other).exists():
                    raise RuntimeError(
                        f"unexpected non-host platform package {other} installed under {node_modules}"
                    )

            arahkan_bin = bin_dir / ("arahkan.exe" if os.name == "nt" else "arahkan")
            ver_res = subprocess.run(
                [str(arahkan_bin), "--version"],
                capture_output=True,
                text=True,
                env=env,
                check=False,
            )
            expected_ver = f"arahkan-daemon {version}"
            if ver_res.returncode != 0 or ver_res.stdout.strip() != expected_ver:
                raise RuntimeError(
                    f"arahkan --version failed (rc={ver_res.returncode}, stdout={ver_res.stdout!r}, stderr={ver_res.stderr!r}; expected {expected_ver!r})"
                )

            smoke_cwd = tmp / "init-smoke"
            smoke_cwd.mkdir()
            init1 = subprocess.run(
                [str(arahkan_bin), "--init"],
                cwd=smoke_cwd,
                capture_output=True,
                text=True,
                env=env,
                check=False,
            )
            if init1.returncode != 0:
                raise RuntimeError(
                    f"arahkan --init failed ({init1.returncode}): {init1.stdout}\n{init1.stderr}"
                )
            expected_cfg = (ROOT / "docs/examples/arahkan.toml").read_bytes()
            actual_cfg = (smoke_cwd / "arahkan.toml").read_bytes()
            if actual_cfg != expected_cfg:
                raise RuntimeError("arahkan --init output does not match docs/examples/arahkan.toml")

            init2 = subprocess.run(
                [str(arahkan_bin), "--init"],
                cwd=smoke_cwd,
                capture_output=True,
                text=True,
                env=env,
                check=False,
            )
            if init2.returncode == 0:
                raise RuntimeError("arahkan --init overwrote an existing configuration")

            # 2. Negative global install with --omit=optional verifies clear diagnostic.
            no_opt_global = tmp / "no-opt-global"
            no_opt_bin = tmp / "no-opt-bin"
            no_opt_cache = tmp / "no-opt-cache"
            no_opt_env = dict(os.environ)
            no_opt_env["BUN_INSTALL_GLOBAL_DIR"] = str(no_opt_global)
            no_opt_env["BUN_INSTALL_BIN"] = str(no_opt_bin)
            no_opt_env["PATH"] = f"{no_opt_bin}{os.pathsep}{no_opt_env.get('PATH', '')}"

            no_opt_install = subprocess.run(
                [
                    "bun",
                    "add",
                    "-g",
                    "--omit=optional",
                    "--registry",
                    registry_url,
                    "--no-cache",
                    "--cache-dir",
                    str(no_opt_cache),
                    f"arahkan@{version}",
                ],
                capture_output=True,
                text=True,
                env=no_opt_env,
                check=False,
            )
            if no_opt_install.returncode != 0:
                raise RuntimeError(
                    f"bun add -g --omit=optional failed ({no_opt_install.returncode}):\n"
                    f"{no_opt_install.stdout}\n{no_opt_install.stderr}"
                )
            if (no_opt_global / "node_modules" / host_pkg).exists():
                raise RuntimeError(
                    f"expected --omit=optional to skip {host_pkg}"
                )
            no_opt_bin_path = no_opt_bin / ("arahkan.exe" if os.name == "nt" else "arahkan")
            missing_res = subprocess.run(
                [str(no_opt_bin_path), "--version"],
                capture_output=True,
                text=True,
                env=no_opt_env,
                check=False,
            )
            if missing_res.returncode == 0:
                raise RuntimeError("expected arahkan --version to fail when optional package is omitted")
            if host_pkg not in missing_res.stderr or "optional" not in missing_res.stderr.lower():
                raise RuntimeError(
                    f"missing-optional diagnostic did not name {host_pkg} and optional dependencies: {missing_res.stderr!r}"
                )

    cli_test = subprocess.run(
        ["bun", str(ROOT / "scripts/ci/test-npm-cli.mjs")],
        capture_output=True,
        text=True,
        check=False,
    )
    if cli_test.returncode != 0:
        raise RuntimeError(
            f"test-npm-cli.mjs failed ({cli_test.returncode}):\n{cli_test.stdout}\n{cli_test.stderr}"
        )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("staged_dir", type=Path)
    parser.add_argument("tarball_dir", type=Path)
    parser.add_argument("version")
    parser.add_argument("--skip-bun-smoke", action="store_true")
    args = parser.parse_args()

    pack_all(args.staged_dir, args.tarball_dir, args.version)
    report = verify_tarballs(args.tarball_dir, args.version)
    root_bytes = report["root_bytes"]
    platform_bytes = report["platform_bytes"]
    print(
        f"verified split npm tarballs for {args.version}: "
        f"arahkan={root_bytes} B (< {MAX_ROOT_TARBALL_BYTES} B), "
        + ", ".join(f"{k}={v} B" for k, v in platform_bytes.items())
    )
    if not args.skip_bun_smoke:
        smoke_test_npm(args.tarball_dir, args.version)
        smoke_test_bun(args.tarball_dir, args.version)
        print(f"ok: npm and Bun split-package install smoke tests passed for {args.version}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
