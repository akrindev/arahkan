#!/usr/bin/env python3
"""Packages Stage 0 release artifacts deterministically.

Every artifact gets a `<name>.sha256` sidecar so the isolated publish job
can verify digests before anything is uploaded. Archives carry fixed
timestamps and modes so identical inputs produce identical bytes.
"""

import argparse
import hashlib
import lzma
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
VERSION_RE = re.compile(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?")
XZ_PRESET = 6
ZIP_DEFLATE_LEVEL = 9
PLATFORMS = {
    "linux-x64",
    "linux-x64-baseline",
    "linux-arm64",
    "linux-x64-musl",
    "linux-arm64-musl",
    "macos-arm64",
    "windows-x64",
}


def check_version(version: str) -> str:
    if not VERSION_RE.fullmatch(version):
        raise ValueError(f"invalid release version {version!r}")
    return version


def core_version(version: str) -> str:
    """Numeric x.y.z core for formats that reject prerelease suffixes.

    macOS CFBundleShortVersionString/CFBundleVersion and MSI
    ProductVersion accept numeric components only, so a prerelease such
    as 0.1.0-alpha.0 ships there as 0.1.0 while artifact names and the
    daemon keep the full version.
    """
    return check_version(version).split("-", 1)[0]


def stamp_plist(plist: str, version: str) -> str:
    """Stamps both bundle version keys with the core release version.

    Fails closed unless exactly the two stamped keys are rewritten, so a
    renamed key or dropped stamp comment cannot silently ship the
    checked-in placeholder version.
    """
    stamped, count = re.subn(
        r"(<string>)[0-9]+\.[0-9]+\.[0-9]+(</string> <!-- stamped with the core release version by scripts/ci/package-release\.py -->)",
        rf"\g<1>{core_version(version)}\g<2>",
        plist,
    )
    if count != 2:
        raise ValueError(f"expected 2 stamped Info.plist version keys, rewrote {count}")
    return stamped


def digest(path: Path) -> str:
    checksum = hashlib.sha256()
    with path.open("rb") as content:
        for chunk in iter(lambda: content.read(1024 * 1024), b""):
            checksum.update(chunk)
    return checksum.hexdigest()


def write_sidecar(archive: Path) -> None:
    archive.with_name(f"{archive.name}.sha256").write_text(
        f"{digest(archive)}  {archive.name}\n", encoding="utf-8", newline="\n"
    )


def require_file(path: Path, label: str) -> Path:
    if not path.is_file() or path.stat().st_size == 0:
        raise ValueError(f"expected a nonempty {label} at {path}")
    return path


def write_tar_xz(archive: Path, files: list[tuple[str, Path, int]]) -> None:
    archive.parent.mkdir(parents=True, exist_ok=True)
    with archive.open("wb") as raw:
        with lzma.LZMAFile(
            raw, mode="wb", format=lzma.FORMAT_XZ, preset=XZ_PRESET
        ) as compressed:
            with tarfile.open(fileobj=compressed, mode="w") as bundle:
                for name, path, mode in files:
                    entry = tarfile.TarInfo(name)
                    entry.mode = mode
                    entry.mtime = 0
                    entry.uid = 0
                    entry.gid = 0
                    entry.uname = ""
                    entry.gname = ""
                    entry.size = path.stat().st_size
                    with path.open("rb") as content:
                        bundle.addfile(entry, content)
    write_sidecar(archive)


def write_zip(archive: Path, files: list[tuple[str, Path, int]]) -> None:
    archive.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive, "w") as bundle:
        for name, path, mode in files:
            entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (mode & 0xFFFF) << 16
            bundle.writestr(
                entry,
                path.read_bytes(),
                zipfile.ZIP_DEFLATED,
                compresslevel=ZIP_DEFLATE_LEVEL,
            )
    write_sidecar(archive)


WEB_BUNDLE_FILES = (
    "index.html",
    "arahkan-host.js",
    "dashboard-session.js",
    "styles.css",
    "favicon.png",
    "surface.wasm",
    "ui.wgsl",
)
WEB_BUNDLE = ROOT / "apps/web/web"


def web_bundle_files() -> list[tuple[str, Path, int]]:
    bundle = WEB_BUNDLE
    return [
        (f"web/{name}", require_file(bundle / name, f"Dashboard bundle file {name}"), 0o644)
        for name in WEB_BUNDLE_FILES
    ]


def daemon_files(binary: Path, windows: bool, desktop: Path | None = None) -> list[tuple[str, Path, int]]:
    files = [
        ("arahkan-daemon.exe" if windows else "arahkan-daemon", require_file(binary, "Gateway binary"), 0o755),
    ]
    if desktop is not None:
        files.append(
            ("arahkan-desktop.exe" if windows else "arahkan-desktop", require_file(desktop, "Desktop binary"), 0o755)
        )
    files.extend([
        ("arahkan.toml.example", ROOT / "docs/examples/arahkan.toml", 0o644),
        ("LICENSE", ROOT / "LICENSE", 0o644),
        *web_bundle_files(),
    ])
    if windows and desktop is not None:
        files.append(("arahkan.ico", ROOT / "distribution/windows/arahkan.ico", 0o644))
    return files


def package_binary(
    version: str,
    platform: str,
    binary: Path,
    output: Path,
    desktop: Path | None = None,
) -> Path:
    check_version(version)
    if platform not in PLATFORMS:
        raise ValueError(f"unknown release platform {platform!r}")
    windows = platform == "windows-x64"
    suffix = "zip" if windows else "tar.xz"
    archive = output / f"arahkan-{version}-{platform}.{suffix}"
    files = daemon_files(binary, windows, desktop=desktop)
    if windows:
        write_zip(archive, files)
    else:
        write_tar_xz(archive, files)
    print(archive.name)
    return archive


def verify_macos_dmg(dmg: Path, mount_point: Path) -> None:
    """Verifies a macOS disk image, mounts it read-only, and checks Arahkan.app."""
    subprocess.run(["hdiutil", "verify", str(dmg)], check=True)
    mount_point.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "hdiutil",
            "attach",
            "-nobrowse",
            "-readonly",
            "-mountpoint",
            str(mount_point),
            str(dmg),
        ],
        check=True,
    )
    try:
        mounted_app = mount_point / "Arahkan.app"
        if not mounted_app.is_dir():
            raise ValueError(f"mounted disk image is missing {mounted_app}")
        subprocess.run(
            ["codesign", "--verify", "--deep", "--strict", str(mounted_app)],
            check=True,
        )
    finally:
        detach = subprocess.run(["hdiutil", "detach", str(mount_point)], check=False)
        if detach.returncode != 0:
            subprocess.run(["hdiutil", "detach", "-force", str(mount_point)], check=True)


def package_macos_app(
    version: str,
    binary: Path,
    output: Path,
    work: Path,
    desktop: Path,
) -> list[Path]:
    """Builds Arahkan.app (ad-hoc signed), a .dmg, and the CLI tarball."""
    check_version(version)
    require_file(binary, "Gateway binary")
    require_file(desktop, "Desktop binary")
    app = work / "Arahkan.app"
    macos_dir = app / "Contents" / "MacOS"
    macos_dir.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(binary, macos_dir / "arahkan-daemon")
    (macos_dir / "arahkan-daemon").chmod(0o755)
    shutil.copyfile(desktop, macos_dir / "arahkan-desktop")
    (macos_dir / "arahkan-desktop").chmod(0o755)
    resources_web = app / "Contents" / "Resources" / "web"
    resources_web.mkdir(parents=True)
    shutil.copyfile(ROOT / "distribution/macos/Arahkan.icns", resources_web.parent / "Arahkan.icns")
    for _name, source, _mode in web_bundle_files():
        shutil.copyfile(source, resources_web / source.name)
    plist = stamp_plist(
        (ROOT / "distribution/macos/Info.plist").read_text(encoding="utf-8"), version
    )
    (app / "Contents" / "Info.plist").write_text(plist, encoding="utf-8", newline="\n")
    # Stage 0 ad-hoc signing; Developer ID signing arrives with Stage 1.
    subprocess.run(["codesign", "--force", "--deep", "--sign", "-", str(app)], check=True)
    subprocess.run(["codesign", "--verify", "--deep", "--strict", str(app)], check=True)

    output.mkdir(parents=True, exist_ok=True)
    dmg = output / f"arahkan-{version}-macos-arm64.dmg"
    staging = work / "dmg-root"
    staging.mkdir(exist_ok=True)
    shutil.copytree(app, staging / "Arahkan.app", symlinks=True)
    subprocess.run(
        ["hdiutil", "create", "-volname", "Arahkan", "-srcfolder", str(staging),
         "-ov", "-format", "ULMO", str(dmg)],
        check=True,
    )
    verify_macos_dmg(dmg, work / "dmg-mount")
    write_sidecar(dmg)
    cli = package_binary(version, "macos-arm64", binary, output, desktop=desktop)
    print(dmg.name)
    return [dmg, cli]


def package_web(version: str, bundle_dir: Path, output: Path) -> Path:
    """Packages the standalone Web Dashboard bundle.

    Fails closed when any bundle file is missing: a placeholder archive
    must never ship as the real Dashboard bundle.
    """
    check_version(version)
    required = list(WEB_BUNDLE_FILES)
    missing = [name for name in required if not (bundle_dir / name).is_file()]
    if missing:
        raise ValueError(
            f"standalone Web bundle is missing {missing} under {bundle_dir}"
        )
    files = sorted(
        (
            (path.relative_to(bundle_dir).as_posix(), path, 0o644)
            for path in bundle_dir.rglob("*")
            if path.is_file()
        ),
        key=lambda item: item[0],
    )
    archive = output / f"arahkan-{version}-web.tar.xz"
    write_tar_xz(archive, files)
    print(archive.name)
    return archive


def verify(directory: Path, expected: list[str]) -> None:
    """Verifies every expected artifact against its SHA-256 sidecar and
    writes the combined SHA256SUMS.txt for publication."""
    lines = []
    for name in sorted(expected):
        archive = require_file(directory / name, "release artifact")
        sidecar = directory / f"{name}.sha256"
        if not sidecar.is_file():
            raise ValueError(f"missing checksum sidecar for {name}")
        recorded = sidecar.read_text(encoding="utf-8").splitlines()
        actual = f"{digest(archive)}  {name}"
        if recorded != [actual]:
            raise ValueError(f"checksum mismatch for {name}")
        lines.append(actual)
    (directory / "SHA256SUMS.txt").write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print(f"verified {len(lines)} artifacts")


def main() -> int:
    parser = argparse.ArgumentParser(description="Package Stage 0 release artifacts.")
    commands = parser.add_subparsers(dest="command", required=True)

    binary_parser = commands.add_parser("binary")
    binary_parser.add_argument("version")
    binary_parser.add_argument("platform", choices=sorted(PLATFORMS))
    binary_parser.add_argument("binary", type=Path)
    binary_parser.add_argument("output", type=Path)
    binary_parser.add_argument("--desktop", type=Path, default=None)

    macos_parser = commands.add_parser("macos")
    macos_parser.add_argument("version")
    macos_parser.add_argument("binary", type=Path)
    macos_parser.add_argument("output", type=Path)
    macos_parser.add_argument("work", type=Path)
    macos_parser.add_argument("--desktop", type=Path, required=True)

    web_parser = commands.add_parser("web")
    web_parser.add_argument("version")
    web_parser.add_argument("bundle", type=Path)
    web_parser.add_argument("output", type=Path)

    sidecar_parser = commands.add_parser("sidecar")
    sidecar_parser.add_argument("archive", type=Path)

    verify_parser = commands.add_parser("verify")
    verify_parser.add_argument("directory", type=Path)
    verify_parser.add_argument("expected", nargs="+")

    args = parser.parse_args()
    try:
        if args.command == "binary":
            package_binary(args.version, args.platform, args.binary, args.output, desktop=args.desktop)
        elif args.command == "macos":
            package_macos_app(args.version, args.binary, args.output, args.work, desktop=args.desktop)
        elif args.command == "sidecar":
            write_sidecar(require_file(args.archive, "release artifact"))
            print(f"{args.archive.name}.sha256")
        elif args.command == "web":
            package_web(args.version, args.bundle, args.output)
        else:
            verify(args.directory, args.expected)
    except (ValueError, subprocess.CalledProcessError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
