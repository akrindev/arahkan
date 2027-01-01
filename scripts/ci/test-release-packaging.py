#!/usr/bin/env python3
"""Self-tests for Stage 0 release packaging and ELF alignment checks."""

import gzip
import importlib.util
import json
import os
from pathlib import Path
import shutil
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest import mock
import xml.etree.ElementTree as ET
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


def write_compressible_payload(path: Path) -> bytes:
    """Writes a deterministic binary-like fixture large enough to compare compression."""
    block = (
        b"\x7fELF\x02\x01\x01\x00"
        + b"arahkan-gateway-section-table-padding\x00" * 12
        + bytes(range(256))
    )
    chunks = [block + struct.pack("<I", index) * 32 for index in range(512)]
    payload = b"".join(chunks)
    path.write_bytes(payload)
    return payload


def reference_tar_gz_size(archive: Path, files: list[tuple[str, Path, int]]) -> int:
    """Computes baseline gzip level-6 .tar.gz size for the same archive inputs."""
    with archive.open("wb") as raw:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0, compresslevel=6) as compressed:
            with tarfile.open(fileobj=compressed, mode="w") as bundle:
                for name, path, mode in files:
                    entry = tarfile.TarInfo(name)
                    entry.mode = mode
                    entry.mtime = 0
                    entry.size = path.stat().st_size
                    with path.open("rb") as content:
                        bundle.addfile(entry, content)
    return archive.stat().st_size


class ReleasePackagingTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmpdir.name)
        self.binary = self.tmp / "arahkan-daemon"
        self.binary_payload = write_compressible_payload(self.binary)
        self.desktop = self.tmp / "arahkan-desktop"
        self.desktop_payload = write_compressible_payload(self.desktop)
        self.out = self.tmp / "out"

        self.bundle_dir = self.tmp / "web"
        self.bundle_dir.mkdir()
        (self.bundle_dir / "surface.wasm").write_bytes(b"\x00asm" + b"\x01\x00" * 4096)
        (self.bundle_dir / "index.html").write_text("<!doctype html>\n" * 64, encoding="utf-8")
        (self.bundle_dir / "arahkan-host.js").write_text("// host\n" * 64, encoding="utf-8")
        (self.bundle_dir / "dashboard-session.js").write_text("// session\n" * 64, encoding="utf-8")
        (self.bundle_dir / "styles.css").write_text("/* css */\n" * 64, encoding="utf-8")
        shutil.copyfile(ROOT / "apps/web/web/favicon.png", self.bundle_dir / "favicon.png")
        (self.bundle_dir / "ui.wgsl").write_text("// wgsl\n" * 64, encoding="utf-8")

        self._old_packaging_bundle = packaging.WEB_BUNDLE
        self._old_preview_bundle = preview.WEB_BUNDLE
        packaging.WEB_BUNDLE = self.bundle_dir
        preview.WEB_BUNDLE = self.bundle_dir

    def tearDown(self) -> None:
        packaging.WEB_BUNDLE = self._old_packaging_bundle
        preview.WEB_BUNDLE = self._old_preview_bundle
        self._tmpdir.cleanup()

    def test_linux_binary_archive_is_deterministic_tar_xz_and_smaller_than_gzip(self) -> None:
        archive = packaging.package_binary("0.1.0-alpha.0", "linux-x64", self.binary, self.out)
        self.assertEqual(archive.name, "arahkan-0.1.0-alpha.0-linux-x64.tar.xz")

        with tarfile.open(archive, "r:xz") as bundle:
            members = bundle.getmembers()
            names = [member.name for member in members]
            self.assertEqual(names[:3], ["arahkan-daemon", "arahkan.toml.example", "LICENSE"])
            self.assertIn("web/index.html", names)
            self.assertIn("web/surface.wasm", names)
            self.assertIn("web/dashboard-session.js", names)
            for member in members:
                self.assertEqual(member.mtime, 0, f"expected zero mtime for {member.name}")
                self.assertEqual(member.uid, 0, f"expected zero uid for {member.name}")
                self.assertEqual(member.gid, 0, f"expected zero gid for {member.name}")
                self.assertEqual(member.uname, "", f"expected empty uname for {member.name}")
                self.assertEqual(member.gname, "", f"expected empty gname for {member.name}")
                expected_mode = 0o755 if member.name == "arahkan-daemon" else 0o644
                self.assertEqual(member.mode, expected_mode, f"unexpected mode for {member.name}")
            extracted_daemon = bundle.extractfile("arahkan-daemon")
            assert extracted_daemon is not None
            self.assertEqual(extracted_daemon.read(), self.binary_payload)

        again = packaging.package_binary("0.1.0-alpha.0", "linux-x64", self.binary, self.tmp / "out2")
        self.assertEqual(archive.read_bytes(), again.read_bytes(), "tar.xz archives must be deterministic")

        baseline_gz_size = reference_tar_gz_size(
            self.tmp / "baseline.tar.gz",
            packaging.daemon_files(self.binary, windows=False),
        )
        self.assertLess(
            archive.stat().st_size,
            baseline_gz_size,
            f"expected .tar.xz ({archive.stat().st_size} B) to be smaller than gzip-6 .tar.gz ({baseline_gz_size} B)",
        )

    def test_linux_desktop_archive_is_deterministic_tar_xz(self) -> None:
        linux_desktop = packaging.package_binary(
            "0.1.0", "linux-x64", self.binary, self.tmp / "out-desktop", desktop=self.desktop
        )
        self.assertEqual(linux_desktop.name, "arahkan-0.1.0-linux-x64.tar.xz")
        with tarfile.open(linux_desktop, "r:xz") as bundle:
            names = bundle.getnames()
            self.assertEqual(
                names[:4],
                ["arahkan-daemon", "arahkan-desktop", "arahkan.toml.example", "LICENSE"],
            )
            extracted_desktop = bundle.extractfile("arahkan-desktop")
            assert extracted_desktop is not None
            self.assertEqual(extracted_desktop.read(), self.desktop_payload)

        again = packaging.package_binary(
            "0.1.0", "linux-x64", self.binary, self.tmp / "out-desktop2", desktop=self.desktop
        )
        self.assertEqual(linux_desktop.read_bytes(), again.read_bytes())

    def test_windows_zip_is_deterministic_deflate_max(self) -> None:
        windows = packaging.package_binary("0.1.0", "windows-x64", self.binary, self.out)
        self.assertEqual(windows.name, "arahkan-0.1.0-windows-x64.zip")
        with zipfile.ZipFile(windows) as bundle:
            win_names = bundle.namelist()
            self.assertEqual(win_names[:3], ["arahkan-daemon.exe", "arahkan.toml.example", "LICENSE"])
            self.assertIn("web/index.html", win_names)
            self.assertIn("web/surface.wasm", win_names)
            self.assertIn("web/favicon.png", win_names)
            for info in bundle.infolist():
                self.assertEqual(info.compress_type, zipfile.ZIP_DEFLATED)
                self.assertEqual(info.date_time, (1980, 1, 1, 0, 0, 0))
                self.assertEqual(info.create_system, 3)
            self.assertEqual(bundle.read("arahkan-daemon.exe"), self.binary_payload)

        windows_again = packaging.package_binary("0.1.0", "windows-x64", self.binary, self.tmp / "out-win2")
        self.assertEqual(windows.read_bytes(), windows_again.read_bytes())

        win_desktop = packaging.package_binary(
            "0.1.0", "windows-x64", self.binary, self.tmp / "out-desktop", desktop=self.desktop
        )
        with zipfile.ZipFile(win_desktop) as bundle:
            self.assertEqual(
                bundle.namelist()[:4],
                ["arahkan-daemon.exe", "arahkan-desktop.exe", "arahkan.toml.example", "LICENSE"],
            )
            self.assertEqual(bundle.read("arahkan.ico"), (ROOT / "distribution/windows/arahkan.ico").read_bytes())

        # Deflate level 9 must compress the fixture strictly smaller than level 6.
        level6_zip = self.tmp / "level6.zip"
        with zipfile.ZipFile(level6_zip, "w") as bundle:
            for name, path, mode in packaging.daemon_files(self.binary, windows=True):
                entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
                entry.create_system = 3
                entry.external_attr = mode << 16
                bundle.writestr(entry, path.read_bytes(), zipfile.ZIP_DEFLATED, compresslevel=6)
        self.assertLess(
            windows.stat().st_size,
            level6_zip.stat().st_size,
            f"expected deflate-9 zip ({windows.stat().st_size} B) to be smaller than deflate-6 ({level6_zip.stat().st_size} B)",
        )

    def test_verify_sidecars_and_reject_tampering(self) -> None:
        archive = packaging.package_binary("0.1.0-alpha.0", "linux-x64", self.binary, self.out)
        windows = packaging.package_binary("0.1.0", "windows-x64", self.binary, self.out)
        packaging.verify(self.out, [archive.name, windows.name])
        sums = (self.out / "SHA256SUMS.txt").read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(sums), 2)
        self.assertTrue(all("  arahkan-" in line for line in sums))

        archive.write_bytes(archive.read_bytes() + b"tamper")
        with self.assertRaises(ValueError):
            packaging.verify(self.out, [archive.name])

    def test_web_bundle_is_deterministic_tar_xz_and_fails_closed(self) -> None:
        with self.assertRaisesRegex(ValueError, "missing"):
            packaging.package_web("0.1.0", self.tmp / "missing-web", self.out)

        web = packaging.package_web("0.1.0", self.bundle_dir, self.out)
        self.assertEqual(web.name, "arahkan-0.1.0-web.tar.xz")
        with tarfile.open(web, "r:xz") as bundle:
            self.assertIn("index.html", bundle.getnames())
            self.assertIn("favicon.png", bundle.getnames())
            self.assertIn("surface.wasm", bundle.getnames())
            for member in bundle.getmembers():
                self.assertEqual(member.mtime, 0)
                self.assertEqual(member.mode, 0o644)

        web_again = packaging.package_web("0.1.0", self.bundle_dir, self.tmp / "out-web2")
        self.assertEqual(web.read_bytes(), web_again.read_bytes())

    def test_version_and_plist_stamping(self) -> None:
        self.assertEqual(packaging.core_version("0.1.0-alpha.0"), "0.1.0")
        self.assertEqual(packaging.core_version("1.2.3"), "1.2.3")
        plist = (ROOT / "distribution/macos/Info.plist").read_text(encoding="utf-8")
        self.assertIn("<key>CFBundleExecutable</key>\n\t<string>arahkan-desktop</string>", plist)
        self.assertIn("<key>CFBundleIconFile</key>\n\t<string>Arahkan.icns</string>", plist)
        with self.assertRaisesRegex(ValueError, "Desktop binary"):
            packaging.package_macos_app(
                "0.1.0", self.binary, self.tmp / "macos-out", self.tmp / "macos-work", self.tmp / "missing-desktop"
            )
        self.assertFalse((self.tmp / "macos-work" / "Arahkan.app").exists())
        stamped = packaging.stamp_plist(plist, "9.8.7-alpha.1")
        self.assertEqual(stamped.count("<string>9.8.7</string>"), 2)
        self.assertNotIn("alpha", stamped)
        with self.assertRaises(ValueError):
            packaging.stamp_plist("<plist><dict/></plist>", "9.8.7")

    def test_macos_dmg_uses_ulmo_and_verifies_mounted_app_signature(self) -> None:
        calls: list[list[str]] = []
        work = self.tmp / "macos-work"

        def fake_run(cmd: list[str], check: bool = False, **_kwargs: object) -> subprocess.CompletedProcess[str]:
            calls.append(list(cmd))
            if cmd[:2] == ["hdiutil", "create"]:
                Path(cmd[-1]).write_bytes(b"ULMO-disk-image-bytes")
            elif cmd[:2] == ["hdiutil", "attach"]:
                mount_index = cmd.index("-mountpoint") + 1
                mount_point = Path(cmd[mount_index])
                shutil.copytree(work / "Arahkan.app", mount_point / "Arahkan.app", symlinks=True)
            elif cmd[:2] == ["hdiutil", "detach"]:
                mount_point = Path(cmd[-1])
                mounted_app = mount_point / "Arahkan.app"
                if mounted_app.exists():
                    shutil.rmtree(mounted_app)
            return subprocess.CompletedProcess(cmd, 0)

        with mock.patch.object(packaging.subprocess, "run", side_effect=fake_run):
            artifacts = packaging.package_macos_app(
                "0.1.0", self.binary, self.out, work, desktop=self.desktop
            )

        dmg, cli = artifacts
        self.assertEqual(dmg.name, "arahkan-0.1.0-macos-arm64.dmg")
        self.assertEqual(cli.name, "arahkan-0.1.0-macos-arm64.tar.xz")
        self.assertEqual(
            (work / "Arahkan.app/Contents/Resources/Arahkan.icns").read_bytes(),
            (ROOT / "distribution/macos/Arahkan.icns").read_bytes(),
        )
        packaging.verify(self.out, [dmg.name, cli.name])

        create_cmds = [cmd for cmd in calls if cmd[:2] == ["hdiutil", "create"]]
        self.assertEqual(len(create_cmds), 1)
        format_index = create_cmds[0].index("-format") + 1
        self.assertEqual(create_cmds[0][format_index], "ULMO")
        self.assertNotIn("UDZO", create_cmds[0])

        verify_cmds = [cmd for cmd in calls if cmd[:2] == ["hdiutil", "verify"]]
        self.assertEqual(verify_cmds, [["hdiutil", "verify", str(dmg)]])

        attach_cmds = [cmd for cmd in calls if cmd[:2] == ["hdiutil", "attach"]]
        self.assertEqual(len(attach_cmds), 1)
        self.assertIn("-readonly", attach_cmds[0])
        self.assertIn("-nobrowse", attach_cmds[0])

        codesign_verify_cmds = [
            cmd for cmd in calls if cmd[:4] == ["codesign", "--verify", "--deep", "--strict"]
        ]
        self.assertEqual(len(codesign_verify_cmds), 2, calls)
        self.assertNotEqual(codesign_verify_cmds[0][-1], codesign_verify_cmds[1][-1])

        detach_cmds = [cmd for cmd in calls if cmd[:2] == ["hdiutil", "detach"]]
        self.assertEqual(len(detach_cmds), 1)

    def test_macos_dmg_detaches_on_mounted_codesign_failure(self) -> None:
        calls: list[list[str]] = []
        work = self.tmp / "macos-fail-work"
        verify_count = 0

        def fake_run(cmd: list[str], check: bool = False, **_kwargs: object) -> subprocess.CompletedProcess[str]:
            nonlocal verify_count
            calls.append(list(cmd))
            if cmd[:2] == ["hdiutil", "create"]:
                Path(cmd[-1]).write_bytes(b"ULMO-disk-image-bytes")
            elif cmd[:2] == ["hdiutil", "attach"]:
                mount_index = cmd.index("-mountpoint") + 1
                mount_point = Path(cmd[mount_index])
                shutil.copytree(work / "Arahkan.app", mount_point / "Arahkan.app", symlinks=True)
            elif cmd[:2] == ["codesign", "--verify"]:
                verify_count += 1
                if verify_count == 2:
                    raise subprocess.CalledProcessError(1, cmd)
            return subprocess.CompletedProcess(cmd, 0)

        with mock.patch.object(packaging.subprocess, "run", side_effect=fake_run):
            with self.assertRaises(subprocess.CalledProcessError):
                packaging.package_macos_app(
                    "0.1.0", self.binary, self.out, work, desktop=self.desktop
                )

        detach_cmds = [cmd for cmd in calls if cmd[:2] == ["hdiutil", "detach"]]
        self.assertEqual(len(detach_cmds), 1)
        self.assertFalse((self.out / "arahkan-0.1.0-macos-arm64.dmg.sha256").exists())

    def test_elf_alignment_checks(self) -> None:
        good = self.tmp / "libarahkan.so"
        good.write_bytes(synthetic_elf(16384))
        self.assertEqual(alignment.check(good), [16384])
        bad = self.tmp / "libbad.so"
        bad.write_bytes(synthetic_elf(4096))
        with self.assertRaises(ValueError):
            alignment.check(bad)

    def test_preview_archives_are_deterministic_tar_xz_and_deflate_max_zip(self) -> None:
        self.assertEqual(preview.ARCHIVES["linux-x64"], "arahkan-linux-x64.tar.xz")
        self.assertEqual(preview.ARCHIVES["macos-arm64"], "arahkan-macos-arm64.tar.xz")
        self.assertEqual(preview.ARCHIVES["windows-x64"], "arahkan-windows-x64.zip")

        preview_dir = self.tmp / "preview"
        preview_dir2 = self.tmp / "preview2"
        for platform in preview.ARCHIVES:
            preview.package(platform, self.binary, preview_dir)
            preview.package(platform, self.binary, preview_dir2)

        for platform, filename in preview.ARCHIVES.items():
            first = preview_dir / filename
            second = preview_dir2 / filename
            self.assertEqual(first.read_bytes(), second.read_bytes(), f"{platform} preview must be deterministic")
            if filename.endswith(".tar.xz"):
                with tarfile.open(first, "r:xz") as bundle:
                    for member in bundle.getmembers():
                        self.assertEqual(member.mtime, 0)
                        self.assertEqual(member.uid, 0)
                        self.assertEqual(member.gid, 0)
                    extracted = bundle.extractfile("arahkan-daemon")
                    assert extracted is not None
                    self.assertEqual(extracted.read(), self.binary_payload)
            else:
                with zipfile.ZipFile(first) as bundle:
                    for info in bundle.infolist():
                        self.assertEqual(info.compress_type, zipfile.ZIP_DEFLATED)
                        self.assertEqual(info.date_time, (1980, 1, 1, 0, 0, 0))
                        self.assertEqual(info.create_system, 3)
                    self.assertEqual(bundle.read("arahkan-daemon.exe"), self.binary_payload)

    def stage_npm_packages(self, version: str) -> Path:
        preview_dir = self.tmp / "npm-preview"
        for platform in preview.ARCHIVES:
            preview.package(platform, self.binary, preview_dir)
        npm_out = self.tmp / "npm-stage"
        preview.stage_npm(version, preview_dir, npm_out)
        return npm_out

    def test_stages_split_npm_packages_from_preview_archives(self) -> None:
        version = "0.1.0-preview.1"
        npm_out = self.stage_npm_packages(version)
        root_dir = npm_out / "arahkan"
        for source in self.bundle_dir.iterdir():
            self.assertEqual((root_dir / "web" / source.name).read_bytes(), source.read_bytes())
        self.assertTrue((root_dir / "cli.cjs").is_file())
        self.assertTrue((root_dir / "arahkan.toml.example").is_file())
        self.assertFalse((root_dir / "native").exists())
        for path in root_dir.rglob("*"):
            self.assertNotIn(path.name, ("arahkan-daemon", "arahkan-daemon.exe"))

        platforms = {
            "arahkan-linux-x64": ("linux", "x64", "arahkan-daemon"),
            "arahkan-darwin-arm64": ("darwin", "arm64", "arahkan-daemon"),
            "arahkan-windows-x64": ("win32", "x64", "arahkan-daemon.exe"),
        }
        manifest = json.loads((root_dir / "package.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["name"], "arahkan")
        self.assertEqual(manifest["version"], version)
        self.assertEqual(manifest["files"], ["cli.cjs", "web/", "arahkan.toml.example"])
        self.assertEqual(manifest["optionalDependencies"], dict.fromkeys(platforms, version))

        for name, (os_name, cpu, binary_name) in platforms.items():
            with self.subTest(package=name):
                pkg_dir = npm_out / name
                platform_manifest = json.loads((pkg_dir / "package.json").read_text(encoding="utf-8"))
                self.assertEqual(platform_manifest["name"], name)
                self.assertEqual(platform_manifest["version"], version)
                self.assertEqual(platform_manifest["os"], [os_name])
                self.assertEqual(platform_manifest["cpu"], [cpu])
                self.assertEqual(platform_manifest["files"], ["bin/"])
                binary = pkg_dir / "bin" / binary_name
                self.assertEqual(binary.read_bytes(), self.binary_payload)
                if os_name != "win32":
                    self.assertTrue(binary.stat().st_mode & stat.S_IXUSR)
                self.assertTrue((pkg_dir / "LICENSE").is_file())

        cli = (root_dir / "cli.cjs").read_text(encoding="utf-8")
        self.assertIn("require.resolve", cli)
        self.assertIn("ARAHKAN_WEB_ROOT", cli)
        self.assertIn('"web"', cli)

    def test_npm_versions_match_release_please(self) -> None:
        manifest = json.loads((ROOT / ".release-please-manifest.json").read_text(encoding="utf-8"))
        version = manifest["."]
        root = "distribution/npm/package.json"
        root_manifest = json.loads((ROOT / root).read_text(encoding="utf-8"))
        self.assertEqual(root_manifest["version"], version)
        self.assertEqual(root_manifest["optionalDependencies"], dict.fromkeys(verify_npm.PLATFORM_SPECS, version))

        config = json.loads((ROOT / "release-please-config.json").read_text(encoding="utf-8"))
        extra_entries = {
            (item["path"], item.get("jsonpath"))
            for item in config["packages"]["."]["extra-files"]
        }
        self.assertIn((root, "$.version"), extra_entries)
        for name in verify_npm.PLATFORM_SPECS:
            path = f"distribution/npm/packages/{name}/package.json"
            platform_manifest = json.loads((ROOT / path).read_text(encoding="utf-8"))
            self.assertEqual(platform_manifest["version"], version)
            self.assertIn((root, f"$.optionalDependencies['{name}']"), extra_entries)
            self.assertIn((path, "$.version"), extra_entries)

    def test_verifies_split_npm_tarballs(self) -> None:
        version = "0.1.0-preview.1"
        npm_out = self.stage_npm_packages(version)
        tgz_dir = self.tmp / "npm-tgz"
        tgz_dir.mkdir()

        def make_npm_tgz(name: str) -> None:
            src_dir = npm_out / name
            with tarfile.open(tgz_dir / f"{name}-{version}.tgz", "w:gz") as bundle:
                for path in sorted(src_dir.rglob("*")):
                    if path.is_file():
                        bundle.add(path, arcname=f"package/{path.relative_to(src_dir).as_posix()}")

        for name in verify_npm.PUBLISH_ORDER:
            make_npm_tgz(name)
        report = verify_npm.verify_tarballs(tgz_dir, version)
        self.assertLess(report["root_bytes"], verify_npm.MAX_ROOT_TARBALL_BYTES)

        root = npm_out / "arahkan"
        native = root / "native"
        native.mkdir()
        (native / "arahkan-daemon").write_bytes(synthetic_elf(16384))
        make_npm_tgz("arahkan")
        with self.assertRaisesRegex(ValueError, "native binary"):
            verify_npm.verify_tarballs(tgz_dir, version)
        shutil.rmtree(native)

        (root / "web" / "padding.bin").write_bytes(os.urandom(600 * 1024))
        make_npm_tgz("arahkan")
        with self.assertRaisesRegex(ValueError, "exceeds 500 KiB"):
            verify_npm.verify_tarballs(tgz_dir, version)

    @unittest.skipUnless(shutil.which("npm"), "requires npm")
    def test_packs_split_npm_packages_from_relative_staging_path(self) -> None:
        version = "0.1.0-preview.1"
        staged = self.stage_npm_packages(version)
        subprocess.run(
            [
                sys.executable, str(ROOT / "scripts/ci/verify-npm-packages.py"),
                staged.name, "npm-tarballs", version, "--skip-bun-smoke",
            ],
            cwd=self.tmp,
            env={**os.environ, "GIT_ALLOW_PROTOCOL": "file"},
            check=True,
        )

    def test_windows_wix_uses_high_lzx_cabinet_compression(self) -> None:
        wxs_path = ROOT / "distribution/windows/arahkan.wxs"
        root = ET.fromstring(wxs_path.read_text(encoding="utf-8"))
        ns = {"wix": "http://wixtoolset.org/schemas/v4/wxs"}
        media_templates = root.findall(".//wix:MediaTemplate", ns)
        self.assertEqual(len(media_templates), 1)
        media = media_templates[0]
        self.assertEqual(media.attrib.get("EmbedCab"), "yes")
        self.assertEqual(media.attrib.get("CompressionLevel"), "high")

    def test_windows_wix_installs_desktop_and_start_menu_shortcuts(self) -> None:
        wxs_path = ROOT / "distribution/windows/arahkan.wxs"
        root = ET.fromstring(wxs_path.read_text(encoding="utf-8"))
        ns = {"wix": "http://wixtoolset.org/schemas/v4/wxs"}

        icon = root.find(".//wix:Icon[@Id='Arahkan.ico']", ns)
        self.assertIsNotNone(icon)
        self.assertEqual(icon.attrib.get("SourceFile"), "$(var.IconPath)")
        product_icon = root.find(".//wix:Property[@Id='ARPPRODUCTICON']", ns)
        self.assertIsNotNone(product_icon)
        self.assertEqual(product_icon.attrib.get("Value"), "Arahkan.ico")

        def shortcut_component(standard_directory_id: str) -> ET.Element:
            standard = root.find(
                f".//wix:StandardDirectory[@Id='{standard_directory_id}']", ns
            )
            self.assertIsNotNone(
                standard, f"missing StandardDirectory {standard_directory_id}"
            )
            component = standard.find(".//wix:Component", ns)
            self.assertIsNotNone(
                component, f"missing shortcut component in {standard_directory_id}"
            )
            shortcut = component.find("wix:Shortcut", ns)
            self.assertIsNotNone(
                shortcut, f"missing shortcut in {standard_directory_id}"
            )
            self.assertEqual(shortcut.attrib.get("Name"), "Arahkan")
            self.assertEqual(shortcut.attrib.get("Target"), "[#DesktopExe]")
            self.assertEqual(shortcut.attrib.get("Icon"), "Arahkan.ico")
            self.assertEqual(
                shortcut.attrib.get("WorkingDirectory"), "INSTALLFOLDER"
            )
            return component

        desktop_component = shortcut_component("DesktopFolder")
        program_menu_component = shortcut_component("ProgramMenuFolder")

        program_menu = root.find(
            ".//wix:StandardDirectory[@Id='ProgramMenuFolder']", ns
        )
        program_menu_dir = program_menu.find("wix:Directory", ns)
        self.assertIsNotNone(program_menu_dir)
        self.assertEqual(program_menu_dir.attrib.get("Name"), "Arahkan")
        remove_folder = program_menu_component.find("wix:RemoveFolder", ns)
        self.assertIsNotNone(remove_folder)
        self.assertEqual(
            remove_folder.attrib.get("Directory"),
            program_menu_dir.attrib.get("Id"),
        )
        self.assertEqual(remove_folder.attrib.get("On"), "uninstall")

        feature = root.find(".//wix:Feature[@Id='MainFeature']", ns)
        self.assertIsNotNone(feature)
        referenced = {
            ref.attrib.get("Id") for ref in feature.findall("wix:ComponentRef", ns)
        }
        self.assertIn(desktop_component.attrib.get("Id"), referenced)
        self.assertIn(program_menu_component.attrib.get("Id"), referenced)

    def test_tar_cli_extracts_packaged_tar_xz_cleanly(self) -> None:
        if shutil.which("tar") is None or shutil.which("xz") is None:
            self.skipTest("tar or xz not available")
        archive = packaging.package_binary("0.1.0", "linux-x64", self.binary, self.out)
        extract_dir = self.tmp / "extracted"
        extract_dir.mkdir()
        subprocess.run(
            ["tar", "-xJf", str(archive), "-C", str(extract_dir)],
            check=True,
        )
        self.assertEqual((extract_dir / "arahkan-daemon").read_bytes(), self.binary_payload)
        self.assertTrue((extract_dir / "web/surface.wasm").is_file())

    def test_release_and_ci_workflows_match_tar_xz_artifacts(self) -> None:
        release_yml = (ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8")
        self.assertNotIn(".tar.gz", release_yml)
        for expected in (
            "arahkan-$RELEASE_VERSION-linux-x64.tar.xz",
            "arahkan-$RELEASE_VERSION-linux-x64-baseline.tar.xz",
            "arahkan-$RELEASE_VERSION-linux-arm64.tar.xz",
            "arahkan-$RELEASE_VERSION-linux-x64-musl.tar.xz",
            "arahkan-$RELEASE_VERSION-linux-arm64-musl.tar.xz",
            "arahkan-$RELEASE_VERSION-macos-arm64.tar.xz",
            "arahkan-$RELEASE_VERSION-web.tar.xz",
            "dist/arahkan-*.tar.xz",
            'tar -xJf "dist/arahkan-$RELEASE_VERSION-linux-x64-musl.tar.xz"',
            'tar -xJf "dist/arahkan-$RELEASE_VERSION-linux-arm64-musl.tar.xz"',
        ):
            self.assertIn(expected, release_yml)

        ci_yml = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        self.assertNotIn("gateway-preview/*.tar.gz", ci_yml)
        self.assertNotIn("arahkan-linux-x64.tar.gz", ci_yml)
        self.assertNotIn("arahkan-macos-arm64.tar.gz", ci_yml)
        self.assertIn("gateway-preview/*.tar.xz", ci_yml)
        self.assertIn('"arahkan-linux-x64.tar.xz"', ci_yml)
        self.assertIn('"arahkan-macos-arm64.tar.xz"', ci_yml)


if __name__ == "__main__":
    unittest.main()
