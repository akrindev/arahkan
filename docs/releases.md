# Releases

Stage 0 releases follow ADR 0008.

- release-please (`release-please-config.json`,
  `.release-please-manifest.json`, generic release type) maintains the
  Release PR titled `chore: releases <version>` and `CHANGELOG.md`
  from Conventional Commit history. It stamps the full version into
  `pkg/domain/version.blood` (generic marker) and the split npm
  manifests under `distribution/npm/` (`package.json` and
  `packages/arahkan-*/package.json`, JSON extra-files). The macOS
  `Info.plist` and the WiX MSI accept numeric `x.y.z` only, so
  packaging stamps them with the core version derived from the
  release version instead of a release-please marker.
- `.github/workflows/release.yml` builds the Stage 0 matrix only when
  release-please created a release on a push to `main`, or on manual
  dispatch. A plain push to `main` stops after release-please.
  Dispatch is always a dry run with no publish or version input: it
  builds and verifies the manifest version without publishing
  anything, and the publish job only uploads to a Release that
  release-please created.
- Build jobs run with `contents: read` and no publish secrets. The
  publish job runs in the `release` environment, re-verifies SHA-256
  digests, attests assets and the container image with
  `actions/attest-build-provenance`, and only then uploads.

## Stage 0 artifact matrix

| Artifact | Notes |
| --- | --- |
| `arahkan-<ver>-linux-x64.tar.xz` | glibc, deterministic LZMA2 (`.tar.xz`) |
| `arahkan-<ver>-linux-x64-baseline.tar.xz` | glibc, `BLOOD_CPU=generic`, deterministic LZMA2 |
| `arahkan-<ver>-linux-arm64.tar.xz` | glibc, deterministic LZMA2 |
| `arahkan-<ver>-linux-x64-musl.tar.xz` | static musl, verified no `PT_INTERP`/`DT_NEEDED` |
| `arahkan-<ver>-linux-arm64-musl.tar.xz` | static musl |
| `ghcr.io/akrindev/arahkan:<ver>` | multi-arch `linux/amd64` + `linux/arm64`, scratch |
| `arahkan-<ver>-macos-arm64.dmg` | `Arahkan.app`, `ULMO` (LZMA), ad-hoc `codesign -` |
| `arahkan-<ver>-macos-arm64.tar.xz` | CLI tarball, deterministic LZMA2 |
| `arahkan-<ver>-windows-x64.zip` | portable, deterministic maximum DEFLATE (level 9) |
| `arahkan-<ver>-windows-x64.msi` | WiX installer (`CompressionLevel="high"` LZX), unsigned in Stage 0 |
| `arahkan-<ver>-web.tar.xz` | standalone Web bundle, deterministic LZMA2, never a placeholder |
| `SHA256SUMS.txt` | digests for every published asset |

CI also cross-compiles the isolated Android `arm64-v8a` library seam
(`pkg/platform-android`) and verifies 16 KiB `PT_LOAD` alignment.
Deviation notes (ADR 0008): the Web tarball ships once the Dashboard
bundle lands (PR #51 / issue #32), and Android `x86_64` CI plus the
`build.gradle.kts` version marker arrive with the Android application
in v0.2.
