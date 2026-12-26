#!/usr/bin/env bash
set -euo pipefail

ROOT="."
while [ $# -gt 0 ]; do
  case "$1" in
    --root)
      ROOT="${2:?missing path after --root}"
      shift 2
      ;;
    *)
      echo "usage: $0 [--root DIR]" >&2
      exit 2
      ;;
  esac
done

python3 - "$ROOT" <<'PY'
import pathlib
import re
import sys

root = pathlib.Path(sys.argv[1]).resolve()
errors: list[str] = []

# ADR 0003: Forbidden unaudited Blood TLS and cryptography symbols in production source files.
FORBIDDEN_CODE_PATTERNS = [
    ("http.Client.{Host,Live,Reactor}", re.compile(r"\bhttp\.Client\.(?:Host|Live|Reactor)\b")),
    ("http.ClientFetch", re.compile(r"\b(?:http\.)?ClientFetch\b")),
    ("http.H2Socket", re.compile(r"\b(?:http\.)?H2Socket\b")),
    ("http.tls.Live", re.compile(r"\bhttp\.tls\.Live\b")),
    ("tls.io.*", re.compile(r"\btls\.io(?:\.[A-Za-z0-9_]+)?\b")),
    ("std.crypto", re.compile(r"\bstd\.crypto(?:\.[A-Za-z0-9_]+)?\b")),
]

# ADR 0003: Direct dependencies on unaudited TLS/crypto packages in production manifests.
FORBIDDEN_DIRECT_DEPS = re.compile(
    r'Dep\s*\{[^}]*\bname\s*:\s*"(?:tls|tls\.io|http\.tls|jwt)"'
)

# ADR 0001: Pure zero-capability core packages.
PURE_CORE_PACKAGES = [
    pathlib.Path("pkg/domain/package.blood"),
    pathlib.Path("pkg/protocol/package.blood"),
    pathlib.Path("pkg/router/package.blood"),
]

def strip_line_comments(text: str) -> str:
    return "\n".join(re.sub(r"//.*$", "", line) for line in text.splitlines())

# 1. Scan all production .blood files under pkg/ and apps/.
for top in ("pkg", "apps"):
    base = root / top
    if not base.is_dir():
        continue
    for path in sorted(base.rglob("*.blood")):
        rel = path.relative_to(root).as_posix()
        raw = path.read_text(encoding="utf-8")
        cleaned = strip_line_comments(raw)

        if path.name == "package.blood":
            if FORBIDDEN_DIRECT_DEPS.search(cleaned):
                errors.append(
                    f"[ADR 0003] {rel}: forbidden direct dependency on unaudited TLS/crypto package"
                )
            continue

        for lineno, line in enumerate(cleaned.splitlines(), start=1):
            for label, pattern in FORBIDDEN_CODE_PATTERNS:
                if pattern.search(line):
                    errors.append(
                        f"[ADR 0003] {rel}:{lineno}: forbidden reference to {label}"
                    )

# 2. Verify ADR 0001 pure zero-capability manifests.
for rel_path in PURE_CORE_PACKAGES:
    full = root / rel_path
    rel = rel_path.as_posix()
    if not full.is_file():
        errors.append(f"[ADR 0001] {rel}: missing pure core package manifest")
        continue
    cleaned = strip_line_comments(full.read_text(encoding="utf-8"))
    if not re.search(r"\bcaps\s*:\s*\[\s*\]", cleaned):
        errors.append(f"[ADR 0001] {rel}: pure core package must declare `caps: []`")
    if re.search(r"\bcaps\s*:\s*\[[^\]]*\.", cleaned):
        errors.append(f"[ADR 0001] {rel}: pure core package cannot grant non-empty capabilities")
    if re.search(r"\b(?:ffi|allow_ffi|allow_callbacks)\s*:", cleaned):
        errors.append(f"[ADR 0001] {rel}: pure core package cannot declare FFI configuration")

if errors:
    for err in errors:
        print(f"ERROR: {err}", file=sys.stderr)
    sys.exit(1)

print("ok: ADR 0001 and ADR 0003 guardrails passed")
PY
