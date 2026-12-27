#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST="${REPO_ROOT}/native/arahkan-tls-ffi/Cargo.toml"
OUT_DIR="${REPO_ROOT}/pkg/tls-ffi/vendor/lib"
OUT_LIB="${OUT_DIR}/libarahkan_tls_ffi.a"

if [[ "$(uname -s)" == Darwin ]]; then
  # Blood's macOS linker targets 15.0. Apply the same default to Cargo and
  # Clang so native dependency objects do not inherit the runner's SDK version.
  export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-15.0}"
fi

AWS_LC_SYS_CMAKE_BUILDER=0 cargo build \
  --manifest-path "${MANIFEST}" \
  --release \
  --locked

mkdir -p "${OUT_DIR}"
cp "${REPO_ROOT}/native/arahkan-tls-ffi/target/release/libarahkan_tls_ffi.a" "${OUT_LIB}"
echo "Built ${OUT_LIB}"
