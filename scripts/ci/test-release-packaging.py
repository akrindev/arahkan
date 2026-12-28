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

        archive = packaging.package_binary("0.1.0-alpha.0", "linux-x64", binary, out)
        assert archive.name == "arahkan-0.1.0-alpha.0-linux-x64.tar.gz"
        with tarfile.open(archive, "r:gz") as bundle:
            names = bundle.getnames()
        assert names == ["arahkan-daemon", "arahkan.toml.example", "LICENSE"], names

        again = packaging.package_binary("0.1.0-alpha.0", "linux-x64", binary, tmp / "out2")
        assert archive.read_bytes() == again.read_bytes(), "archives must be deterministic"

        windows = packaging.package_binary("0.1.0", "windows-x64", binary, out)
        with zipfile.ZipFile(windows) as bundle:
            assert bundle.namelist() == ["arahkan-daemon.exe", "arahkan.toml.example", "LICENSE"]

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
            assert "issue #32" in str(error)
        else:
            raise AssertionError("missing Web bundle must fail closed")

        bundle_dir = tmp / "web"
        bundle_dir.mkdir()
        (bundle_dir / "surface.wasm").write_bytes(b"\x00asm")
        (bundle_dir / "index.html").write_text("<!doctype html>", encoding="utf-8")
        web = packaging.package_web("0.1.0", bundle_dir, out)
        assert web.name == "arahkan-0.1.0-web.tar.gz"

        assert packaging.core_version("0.1.0-alpha.0") == "0.1.0"
        assert packaging.core_version("1.2.3") == "1.2.3"
        plist = (ROOT / "distribution/macos/Info.plist").read_text(encoding="utf-8")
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

    print("release packaging self-tests passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
