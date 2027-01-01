#!/usr/bin/env python3

import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import tarfile
import zipfile


ROOT = Path(__file__).resolve().parents[2]
WEB_BUNDLE = ROOT / "apps/web/web"
ARCHIVES = {
    "linux-x64": "arahkan-linux-x64.tar.gz",
    "macos-arm64": "arahkan-macos-arm64.tar.gz",
    "windows-x64": "arahkan-windows-x64.zip",
}
NPM_PLATFORM_PACKAGES = (
    ("linux-x64", "arahkan-linux-x64", "arahkan-daemon"),
    ("macos-arm64", "arahkan-darwin-arm64", "arahkan-daemon"),
    ("windows-x64", "arahkan-win32-x64", "arahkan-daemon.exe"),
)
VERSION_MARKER = re.compile(
    r'^(pub const VERSION: str = ")(\d+\.\d+\.\d+)(?:-[\w.-]+)?(" // x-release-please-version)$',
    re.MULTILINE,
)


def write_text(path: Path, content: str) -> None:
    with path.open("w", encoding="utf-8", newline="\n") as output:
        output.write(content)


def stamp() -> None:
    number = os.environ.get("GITHUB_RUN_NUMBER", "")
    if not re.fullmatch(r"[1-9][0-9]*", number):
        raise ValueError("GITHUB_RUN_NUMBER must be a positive decimal integer")

    path = ROOT / "pkg/domain/version.blood"
    source = path.read_text(encoding="utf-8")
    matches = list(VERSION_MARKER.finditer(source))
    if len(matches) != 1:
        raise ValueError("expected one release version marker")

    marker = matches[0]
    version = f"{marker[2]}-preview.{number}"
    stamped = VERSION_MARKER.sub(lambda match: f"{match[1]}{version}{match[3]}", source)
    write_text(path, stamped)
    for variable, key in (("GITHUB_ENV", "ARAHKAN_PREVIEW_VERSION"), ("GITHUB_OUTPUT", "version")):
        if destination := os.environ.get(variable):
            with Path(destination).open("a", encoding="utf-8", newline="\n") as output:
                output.write(f"{key}={version}\n")
    print(version)


def digest(path: Path) -> str:
    checksum = hashlib.sha256()
    with path.open("rb") as content:
        for chunk in iter(lambda: content.read(1024 * 1024), b""):
            checksum.update(chunk)
    return checksum.hexdigest()


def package(platform: str, binary: Path, output: Path) -> None:
    if not binary.is_file() or binary.stat().st_size == 0:
        raise ValueError(f"expected a built Gateway at {binary}")

    windows = platform == "windows-x64"
    web_bundle = WEB_BUNDLE
    web_files = ("index.html", "arahkan-host.js", "dashboard-session.js", "styles.css", "surface.wasm", "ui.wgsl")
    for name in web_files:
        path = web_bundle / name
        if not path.is_file() or path.stat().st_size == 0:
            raise ValueError(
                f"expected the prebuilt Dashboard bundle at {path}; "
                "build surface.wasm (scripts/ci/check-web-wasm.sh) before packaging"
            )
    files = (
        ("arahkan-daemon.exe" if windows else "arahkan-daemon", binary, 0o755),
        ("arahkan.toml.example", ROOT / "docs/examples/arahkan.toml", 0o644),
        ("LICENSE", ROOT / "LICENSE", 0o644),
        *((f"web/{name}", web_bundle / name, 0o644) for name in web_files),
    )
    output.mkdir(parents=True, exist_ok=True)
    archive = output / ARCHIVES[platform]
    if windows:
        with zipfile.ZipFile(archive, "w") as bundle:
            for name, path, mode in files:
                entry = zipfile.ZipInfo(name)
                entry.external_attr = mode << 16
                bundle.writestr(entry, path.read_bytes(), zipfile.ZIP_DEFLATED, compresslevel=3)
    else:
        with archive.open("wb") as raw:
            with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0, compresslevel=3) as compressed:
                with tarfile.open(fileobj=compressed, mode="w") as bundle:
                    for name, path, mode in files:
                        entry = tarfile.TarInfo(name)
                        entry.mode = mode
                        entry.size = path.stat().st_size
                        with path.open("rb") as content:
                            bundle.addfile(entry, content)
    write_text(archive.with_name(f"{archive.name}.sha256"), f"{digest(archive)}  {archive.name}\n")


def verify(directory: Path) -> None:
    expected = {name for archive in ARCHIVES.values() for name in (archive, f"{archive}.sha256")}
    entries = {path.name for path in directory.iterdir()}
    if entries != expected:
        raise ValueError(f"unexpected preview artifacts (missing {expected - entries}, extra {entries - expected})")

    checksums = []
    for archive in sorted(ARCHIVES.values()):
        expected_line = f"{digest(directory / archive)}  {archive}"
        if (directory / f"{archive}.sha256").read_text(encoding="utf-8").splitlines() != [expected_line]:
            raise ValueError(f"checksum mismatch for {archive}")
        checksums.append(expected_line)
    write_text(directory / "SHA256SUMS.txt", "\n".join(checksums) + "\n")


def stage_npm(version: str, directory: Path, output: Path) -> None:
    if not re.fullmatch(r"\d+\.\d+\.\d+-preview\.[1-9][0-9]*", version):
        raise ValueError("expected a numbered Gateway preview version")
    verify(directory)
    output.mkdir(parents=True)
    source = ROOT / "distribution/npm"

    root_out = output / "arahkan"
    root_out.mkdir(parents=True)
    manifest = json.loads((source / "package.json").read_text(encoding="utf-8"))
    manifest["version"] = version
    manifest["optionalDependencies"] = {
        pkg_name: version for _, pkg_name, _ in NPM_PLATFORM_PACKAGES
    }
    write_text(root_out / "package.json", json.dumps(manifest, indent=2) + "\n")
    shutil.copyfile(source / "cli.cjs", root_out / "cli.cjs")
    (root_out / "cli.cjs").chmod(0o755)
    shutil.copyfile(ROOT / "docs/examples/arahkan.toml", root_out / "arahkan.toml.example")
    shutil.copyfile(ROOT / "LICENSE", root_out / "LICENSE")
    shutil.copyfile(ROOT / "README.md", root_out / "README.md")

    # The shared Web Dashboard bundle ships in the root launcher package, taken
    # from the tested preview archive rather than the checkout.
    with tarfile.open(directory / ARCHIVES["linux-x64"], "r:gz") as bundle:
        web_members = [
            member for member in bundle.getmembers()
            if member.isfile() and member.name.startswith("web/")
        ]
        if not web_members:
            raise ValueError("preview archive carries no Dashboard bundle under web/")
        root_resolved = root_out.resolve()
        for member in web_members:
            target = (root_out / member.name).resolve()
            if not target.is_relative_to(root_resolved):
                raise ValueError(f"unsafe archive member path {member.name}")
            target.parent.mkdir(parents=True, exist_ok=True)
            content = bundle.extractfile(member)
            if content is None:
                raise ValueError(f"could not extract {member.name} from preview archive")
            with content, target.open("wb") as out:
                shutil.copyfileobj(content, out)
            if target.stat().st_size == 0:
                raise ValueError(f"empty Dashboard bundle file {member.name}")

    for platform, pkg_name, binary_name in NPM_PLATFORM_PACKAGES:
        archive = ARCHIVES[platform]
        pkg_out = output / pkg_name
        pkg_out.mkdir(parents=True)
        pkg_manifest_path = source / "packages" / pkg_name / "package.json"
        pkg_manifest = json.loads(pkg_manifest_path.read_text(encoding="utf-8"))
        if pkg_manifest.get("name") != pkg_name:
            raise ValueError(f"template manifest {pkg_manifest_path} has unexpected name")
        if not pkg_manifest.get("os") or not pkg_manifest.get("cpu"):
            raise ValueError(f"template manifest {pkg_manifest_path} must declare os and cpu")
        pkg_manifest["version"] = version
        write_text(pkg_out / "package.json", json.dumps(pkg_manifest, indent=2) + "\n")
        shutil.copyfile(ROOT / "LICENSE", pkg_out / "LICENSE")

        binary = pkg_out / "bin" / binary_name
        binary.parent.mkdir(parents=True)
        if platform == "windows-x64":
            with zipfile.ZipFile(directory / archive) as bundle:
                with bundle.open(binary_name) as content, binary.open("wb") as target:
                    shutil.copyfileobj(content, target)
        else:
            with tarfile.open(directory / archive, "r:gz") as bundle:
                entry = bundle.getmember(binary_name)
                if not entry.isfile():
                    raise ValueError(f"expected a regular executable in {archive}")
                extracted = bundle.extractfile(entry)
                if extracted is None:
                    raise ValueError(f"could not extract {binary_name} from {archive}")
                with extracted, binary.open("wb") as target:
                    shutil.copyfileobj(extracted, target)
        if binary.stat().st_size == 0:
            raise ValueError(f"expected a nonempty executable in {archive}")
        binary.chmod(0o755)


def main() -> None:
    parser = argparse.ArgumentParser(description="Package tested Gateway preview builds.")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("stamp")
    package_parser = commands.add_parser("package")
    package_parser.add_argument("platform", choices=ARCHIVES)
    package_parser.add_argument("binary", type=Path)
    package_parser.add_argument("output", type=Path)
    verify_parser = commands.add_parser("verify")
    verify_parser.add_argument("directory", type=Path)
    npm_parser = commands.add_parser("stage-npm")
    npm_parser.add_argument("version")
    npm_parser.add_argument("directory", type=Path)
    npm_parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.command == "stamp":
        stamp()
    elif args.command == "package":
        package(args.platform, args.binary, args.output)
    elif args.command == "verify":
        verify(args.directory)
    else:
        stage_npm(args.version, args.directory, args.output)


if __name__ == "__main__":
    main()
