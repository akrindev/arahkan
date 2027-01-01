#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST="${REPO_ROOT}/native/arahkan-tls-ffi/Cargo.toml"
OUT_DIR="${REPO_ROOT}/pkg/tls-ffi/vendor/lib"
OUT_LIB="${OUT_DIR}/libarahkan_tls_ffi.a"
# Optional Rust target triple for cross builds (for example
# x86_64-unknown-linux-musl). The archive always lands at OUT_LIB, so the
# caller builds one target per checkout and packages before rebuilding.
TARGET="${ARAHKAN_TLS_TARGET:-}"

if [[ "$(uname -s)" == Darwin ]]; then
  # Blood's macOS linker targets 15.0. Apply the same default to Cargo and
  # Clang so native dependency objects do not inherit the runner's SDK version.
  export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-15.0}"
fi

CARGO_ARGS=(build --manifest-path "${MANIFEST}" --release --locked)
BUILT_LIB="${REPO_ROOT}/native/arahkan-tls-ffi/target/release/libarahkan_tls_ffi.a"
if [[ -n "${TARGET}" ]]; then
  CARGO_ARGS+=(--target "${TARGET}")
  BUILT_LIB="${REPO_ROOT}/native/arahkan-tls-ffi/target/${TARGET}/release/libarahkan_tls_ffi.a"
fi

AWS_LC_SYS_CMAKE_BUILDER=0 AWS_LC_SYS_SMALL=1 cargo "${CARGO_ARGS[@]}"

mkdir -p "${OUT_DIR}"
cp "${BUILT_LIB}" "${OUT_LIB}"
echo "Built ${OUT_LIB}${TARGET:+ for ${TARGET}}"
