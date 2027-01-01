#!/usr/bin/env python3
"""Self-tests for Stage 0 release packaging and ELF alignment checks."""

import importlib.util
from pathlib import Path
import struct
import sys
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]


def load(name: str, relative: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / relative)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


packaging = load("package_release", "scripts/ci/package-release.py")
preview = load("gateway_preview", "scripts/ci/gateway-preview.py")
verify_npm = load("verify_npm_packages", "scripts/ci/verify-npm-packages.py")
alignment = load("check_elf_alignment", "scripts/ci/check-elf-alignment.py")


def synthetic_elf(p_align: int) -> bytes:
    header = bytearray(64)
    header[:4] = b"\x7fELF"
    header[4] = 2  # 64-bit
    header[5] = 1  # little-endian
    struct.pack_into("<H", header, 18, 183)  # AArch64
    struct.pack_into("<Q", header, 32, 64)  # e_phoff
    struct.pack_into("<H", header, 54, 56)  # e_phentsize
    struct.pack_into("<H", header, 56, 1)  # e_phnum
    program = bytearray(56)
    struct.pack_into("<I", program, 0, 1)  # PT_LOAD
    struct.pack_into("<Q", program, 48, p_align)
    return bytes(header) + bytes(program)


def main() -> int:
    with tempfile.TemporaryDirectory() as raw:
        tmp = Path(raw)
        binary = tmp / "arahkan-daemon"
        binary.write_bytes(b"fake-daemon-binary")
        out = tmp / "out"

        bundle_dir = tmp / "web"
        bundle_dir.mkdir()
        (bundle_dir / "surface.wasm").write_bytes(b"\x00asm")
        (bundle_dir / "index.html").write_text("<!doctype html>", encoding="utf-8")
        (bundle_dir / "arahkan-host.js").write_text("// host", encoding="utf-8")
        (bundle_dir / "dashboard-session.js").write_text("// session", encoding="utf-8")
        (bundle_dir / "styles.css").write_text("/* css */", encoding="utf-8")
        (bundle_dir / "ui.wgsl").write_text("// wgsl", encoding="utf-8")

        old_packaging_bundle = packaging.WEB_BUNDLE
        old_preview_bundle = preview.WEB_BUNDLE
        packaging.WEB_BUNDLE = bundle_dir
        preview.WEB_BUNDLE = bundle_dir
        try:
            archive = packaging.package_binary("0.1.0-alpha.0", "linux-x64", binary, out)
            assert archive.name == "arahkan-0.1.0-alpha.0-linux-x64.tar.gz"
            with tarfile.open(archive, "r:gz") as bundle:
                names = bundle.getnames()
            assert names[:3] == ["arahkan-daemon", "arahkan.toml.example", "LICENSE"], names
            assert "web/index.html" in names and "web/surface.wasm" in names, names
            assert "web/dashboard-session.js" in names, names

            again = packaging.package_binary("0.1.0-alpha.0", "linux-x64", binary, tmp / "out2")
            assert archive.read_bytes() == again.read_bytes(), "archives must be deterministic"

            windows = packaging.package_binary("0.1.0", "windows-x64", binary, out)
            with zipfile.ZipFile(windows) as bundle:
                win_names = bundle.namelist()
                assert win_names[:3] == ["arahkan-daemon.exe", "arahkan.toml.example", "LICENSE"]
                assert "web/index.html" in win_names and "web/surface.wasm" in win_names

            desktop = tmp / "arahkan-desktop"
            desktop.write_bytes(b"fake-desktop-binary")
            linux_desktop = packaging.package_binary(
                "0.1.0", "linux-x64", binary, tmp / "out-desktop", desktop=desktop
            )
            with tarfile.open(linux_desktop, "r:gz") as bundle:
                linux_desktop_names = bundle.getnames()
            assert linux_desktop_names[:4] == [
                "arahkan-daemon",
                "arahkan-desktop",
                "arahkan.toml.example",
                "LICENSE",
            ], linux_desktop_names
            linux_desktop_again = packaging.package_binary(
                "0.1.0", "linux-x64", binary, tmp / "out-desktop2", desktop=desktop
            )
            assert linux_desktop.read_bytes() == linux_desktop_again.read_bytes()

            win_desktop = packaging.package_binary(
                "0.1.0", "windows-x64", binary, tmp / "out-desktop", desktop=desktop
            )
            with zipfile.ZipFile(win_desktop) as bundle:
                win_desktop_names = bundle.namelist()
            assert win_desktop_names[:4] == [
                "arahkan-daemon.exe",
                "arahkan-desktop.exe",
                "arahkan.toml.example",
                "LICENSE",
            ], win_desktop_names

            packaging.verify(out, [archive.name, windows.name])
            sums = (out / "SHA256SUMS.txt").read_text(encoding="utf-8").splitlines()
            assert len(sums) == 2 and all("  arahkan-" in line for line in sums)

            archive.write_bytes(archive.read_bytes() + b"tamper")
            try:
                packaging.verify(out, [archive.name])
            except ValueError:
                pass
            else:
                raise AssertionError("tampered archive must fail checksum verification")

            try:
                packaging.package_web("0.1.0", tmp / "missing-web", out)
            except ValueError as error:
                assert "missing" in str(error)
            else:
                raise AssertionError("missing Web bundle must fail closed")

            web = packaging.package_web("0.1.0", bundle_dir, out)
            assert web.name == "arahkan-0.1.0-web.tar.gz"

            assert packaging.core_version("0.1.0-alpha.0") == "0.1.0"
            assert packaging.core_version("1.2.3") == "1.2.3"
            plist = (ROOT / "distribution/macos/Info.plist").read_text(encoding="utf-8")
            assert "<key>CFBundleExecutable</key>\n\t<string>arahkan-desktop</string>" in plist
            try:
                packaging.package_macos_app(
                    "0.1.0", binary, tmp / "macos-out", tmp / "macos-work", tmp / "missing-desktop"
                )
            except ValueError as error:
                assert "Desktop binary" in str(error)
            else:
                raise AssertionError("missing macOS desktop binary must fail closed")
            assert not (tmp / "macos-work" / "Arahkan.app").exists()
            stamped = packaging.stamp_plist(plist, "9.8.7-alpha.1")
            assert stamped.count("<string>9.8.7</string>") == 2, stamped
            assert "alpha" not in stamped
            try:
                packaging.stamp_plist("<plist><dict/></plist>", "9.8.7")
            except ValueError:
                pass
            else:
                raise AssertionError("unstamped Info.plist must fail closed")

            good = tmp / "libarahkan.so"
            good.write_bytes(synthetic_elf(16384))
            assert alignment.check(good) == [16384]
            bad = tmp / "libbad.so"
            bad.write_bytes(synthetic_elf(4096))
            try:
                alignment.check(bad)
            except ValueError:
                pass
            else:
                raise AssertionError("4 KiB PT_LOAD alignment must be rejected")

            # The split npm packages must isolate native binaries into per-platform
            # optionalDependencies packages while keeping the root package free of
            # native binaries and carrying the Web Dashboard bundle + cli.cjs.
            preview_dir = tmp / "preview"
            for platform in preview.ARCHIVES:
                preview.package(platform, binary, preview_dir)
            npm_out = tmp / "npm"
            preview.stage_npm("0.1.0-preview.1", preview_dir, npm_out)

            import json as _json
            import stat as _stat

            root_dir = npm_out / "arahkan"
            for name in ("index.html", "arahkan-host.js", "dashboard-session.js", "styles.css", "surface.wasm", "ui.wgsl"):
                staged = root_dir / "web" / name
                assert staged.is_file() and staged.stat().st_size > 0, staged
            assert (root_dir / "cli.cjs").is_file()
            assert (root_dir / "arahkan.toml.example").is_file()
            assert not (root_dir / "native").exists(), "root npm package must not contain native/"
            for path in root_dir.rglob("*"):
                assert path.name not in ("arahkan-daemon", "arahkan-daemon.exe"), path

            root_manifest = _json.loads((root_dir / "package.json").read_text(encoding="utf-8"))
            assert root_manifest["name"] == "arahkan"
            assert root_manifest["version"] == "0.1.0-preview.1"
            assert root_manifest["files"] == ["cli.cjs", "web/", "arahkan.toml.example"], root_manifest["files"]
            expected_platforms = {
                "arahkan-linux-x64": (["linux"], ["x64"], "bin/arahkan-daemon", True),
                "arahkan-darwin-arm64": (["darwin"], ["arm64"], "bin/arahkan-daemon", True),
                "arahkan-win32-x64": (["win32"], ["x64"], "bin/arahkan-daemon.exe", False),
            }
            assert root_manifest["optionalDependencies"] == {
                pkg: "0.1.0-preview.1" for pkg in expected_platforms
            }, root_manifest["optionalDependencies"]

            for pkg_name, (exp_os, exp_cpu, rel_bin, check_exec) in expected_platforms.items():
                pkg_dir = npm_out / pkg_name
                pkg_manifest = _json.loads((pkg_dir / "package.json").read_text(encoding="utf-8"))
                assert pkg_manifest["name"] == pkg_name
                assert pkg_manifest["version"] == "0.1.0-preview.1"
                assert pkg_manifest["os"] == exp_os, pkg_manifest
                assert pkg_manifest["cpu"] == exp_cpu, pkg_manifest
                assert pkg_manifest["files"] == ["bin/"], pkg_manifest
                staged_bin = pkg_dir / rel_bin
                assert staged_bin.is_file() and staged_bin.stat().st_size > 0, staged_bin
                if check_exec:
                    assert staged_bin.stat().st_mode & _stat.S_IXUSR, staged_bin
                assert (pkg_dir / "LICENSE").is_file()

            # Checked-in npm manifests must stay synchronized with release-please manifest.
            manifest_ver = _json.loads(
                (ROOT / ".release-please-manifest.json").read_text(encoding="utf-8")
            )["."]
            checked_root = _json.loads(
                (ROOT / "distribution/npm/package.json").read_text(encoding="utf-8")
            )
            assert checked_root["version"] == manifest_ver
            assert checked_root["optionalDependencies"] == {
                pkg: manifest_ver for pkg in expected_platforms
            }
            for pkg_name in expected_platforms:
                checked_plat = _json.loads(
                    (ROOT / "distribution/npm/packages" / pkg_name / "package.json").read_text(
                        encoding="utf-8"
                    )
                )
                assert checked_plat["version"] == manifest_ver

            rp_config = _json.loads(
                (ROOT / "release-please-config.json").read_text(encoding="utf-8")
            )
            extra_entries = {
                (item["path"], item.get("jsonpath"))
                for item in rp_config["packages"]["."]["extra-files"]
            }
            assert ("distribution/npm/package.json", "$.version") in extra_entries
            for pkg_name in expected_platforms:
                assert (
                    "distribution/npm/package.json",
                    f"$.optionalDependencies['{pkg_name}']",
                ) in extra_entries
                assert (
                    f"distribution/npm/packages/{pkg_name}/package.json",
                    "$.version",
                ) in extra_entries

            cli = (ROOT / "distribution/npm/cli.cjs").read_text(encoding="utf-8")
            assert "require.resolve" in cli and "ARAHKAN_WEB_ROOT" in cli and '"web"' in cli

            # Tarball verification must accept valid split tarballs and fail closed on
            # native binaries in the root tarball or oversized root tarballs (>500 KiB).
            def make_npm_tgz(src_dir: Path, dest_tgz: Path) -> None:
                with tarfile.open(dest_tgz, "w:gz") as tf:
                    for item in sorted(src_dir.rglob("*")):
                        if item.is_file():
                            tf.add(item, arcname=f"package/{item.relative_to(src_dir).as_posix()}")

            tgz_dir = tmp / "npm-tgz"
            tgz_dir.mkdir()
            for pkg_name in ("arahkan", *expected_platforms):
                make_npm_tgz(npm_out / pkg_name, tgz_dir / f"{pkg_name}-0.1.0-preview.1.tgz")
            report = verify_npm.verify_tarballs(tgz_dir, "0.1.0-preview.1")
            assert report["root_bytes"] < verify_npm.MAX_ROOT_TARBALL_BYTES

            # Injecting a native ELF binary into the root tarball must fail closed.
            bad_root_dir = tmp / "bad-root"
            bad_root_dir.mkdir()
            for item in (npm_out / "arahkan").rglob("*"):
                rel = item.relative_to(npm_out / "arahkan")
                dst = bad_root_dir / rel
                if item.is_dir():
                    dst.mkdir(parents=True, exist_ok=True)
                else:
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    dst.write_bytes(item.read_bytes())
            (bad_root_dir / "native").mkdir()
            (bad_root_dir / "native" / "arahkan-daemon").write_bytes(synthetic_elf(16384))
            bad_tgz_dir = tmp / "bad-tgz"
            bad_tgz_dir.mkdir()
            for pkg_name in expected_platforms:
                (bad_tgz_dir / f"{pkg_name}-0.1.0-preview.1.tgz").write_bytes(
                    (tgz_dir / f"{pkg_name}-0.1.0-preview.1.tgz").read_bytes()
                )
            make_npm_tgz(bad_root_dir, bad_tgz_dir / "arahkan-0.1.0-preview.1.tgz")
            try:
                verify_npm.verify_tarballs(bad_tgz_dir, "0.1.0-preview.1")
            except ValueError as error:
                assert "native" in str(error).lower() or "binary" in str(error).lower(), error
            else:
                raise AssertionError("root tarball carrying a native binary must fail verification")

            # Oversized root tarball (>= 500 KiB) must fail closed.
            big_tgz_dir = tmp / "big-tgz"
            big_tgz_dir.mkdir()
            for pkg_name in expected_platforms:
                (big_tgz_dir / f"{pkg_name}-0.1.0-preview.1.tgz").write_bytes(
                    (tgz_dir / f"{pkg_name}-0.1.0-preview.1.tgz").read_bytes()
                )
            big_root = tmp / "big-root"
            big_root.mkdir()
            for item in (npm_out / "arahkan").rglob("*"):
                rel = item.relative_to(npm_out / "arahkan")
                dst = big_root / rel
                if item.is_dir():
                    dst.mkdir(parents=True, exist_ok=True)
                else:
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    dst.write_bytes(item.read_bytes())
            import os as _os
            (big_root / "web" / "padding.bin").write_bytes(_os.urandom(600 * 1024))
            make_npm_tgz(big_root, big_tgz_dir / "arahkan-0.1.0-preview.1.tgz")
            try:
                verify_npm.verify_tarballs(big_tgz_dir, "0.1.0-preview.1")
            except ValueError as error:
                assert "500" in str(error) or "size" in str(error).lower(), error
            else:
                raise AssertionError("oversized root tarball must fail verification")
        finally:
            packaging.WEB_BUNDLE = old_packaging_bundle
            preview.WEB_BUNDLE = old_preview_bundle

    print("release packaging self-tests passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
