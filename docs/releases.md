# Releases

Stage 0 releases follow ADR 0008.

- release-please (`release-please-config.json`,
  `.release-please-manifest.json`, generic release type with
  `x-release-please-version` markers) maintains the Release PR titled
  `chore: releases <version>` and `CHANGELOG.md` from Conventional
  Commit history.
- `.github/workflows/release.yml` builds the Stage 0 matrix on every
  push to `main` and on manual dispatch. Dispatch defaults to
  `publish: false`, a dry run that builds and verifies every artifact
  without publishing anything.
- Build jobs run with `contents: read` and no publish secrets. The
  publish job runs in the `release` environment, re-verifies SHA-256
  digests, attests assets and the container image with
  `actions/attest-build-provenance`, and only then uploads.

## Stage 0 artifact matrix

| Artifact | Notes |
| --- | --- |
| `arahkan-<ver>-linux-x64.tar.gz` | glibc |
| `arahkan-<ver>-linux-x64-baseline.tar.gz` | glibc, `BLOOD_CPU=generic` |
| `arahkan-<ver>-linux-arm64.tar.gz` | glibc |
| `arahkan-<ver>-linux-x64-musl.tar.gz` | static musl, verified no `PT_INTERP`/`DT_NEEDED` |
| `arahkan-<ver>-linux-arm64-musl.tar.gz` | static musl |
| `ghcr.io/akrindev/arahkan:<ver>` | multi-arch `linux/amd64` + `linux/arm64`, scratch |
| `arahkan-<ver>-macos-arm64.dmg` | `Arahkan.app`, ad-hoc `codesign -` |
| `arahkan-<ver>-macos-arm64.tar.gz` | CLI tarball |
| `arahkan-<ver>-windows-x64.zip` | portable |
| `arahkan-<ver>-windows-x64.msi` | WiX installer, unsigned in Stage 0 |
| `arahkan-<ver>-web.tar.gz` | standalone Web bundle; absent until the Dashboard lands (issue #32), never a placeholder |
| `SHA256SUMS.txt` | digests for every published asset |

CI also cross-compiles the isolated Android `arm64-v8a` library seam
(`pkg/platform-android`) and verifies 16 KiB `PT_LOAD` alignment.
