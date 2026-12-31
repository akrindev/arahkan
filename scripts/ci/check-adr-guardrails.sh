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
    ("http.ws_client", re.compile(r"\b(?:http\.)?ws_client\b")),
    ("tls.io.*", re.compile(r"\btls\.io(?:\.[A-Za-z0-9_]+)?\b")),
    ("std.crypto", re.compile(r"\bstd\.crypto(?:\.[A-Za-z0-9_]+)?\b")),
]

# ADR 0003 & Blood pre-alpha warning: Unaudited TLS/crypto packages forbidden as direct deps.
FORBIDDEN_DEP_NAMES = {
    "tls",
    "tls.io",
    "http.tls",
    "jwt",
    "bls",
    "kzg",
    "merkle",
    "secp256k1",
}

# ADR 0001: Pure zero-capability core packages.
PURE_CORE_PACKAGES = [
    pathlib.Path("pkg/domain/package.blood"),
    pathlib.Path("pkg/protocol/package.blood"),
    pathlib.Path("pkg/router/package.blood"),
    pathlib.Path("pkg/quota/package.blood"),
    pathlib.Path("pkg/ui-shared/package.blood"),
    pathlib.Path("pkg/desktop-shell/package.blood"),
]


def mask_regular_string_preserving_interp(seg: str) -> str:
    """Masks literal characters in a Blood string while keeping `${...}` expressions visible."""
    out: list[str] = []
    i = 0
    n = len(seg)
    while i < n:
        c = seg[i]
        if c == "\\" and i + 1 < n:
            out.append("  ")
            i += 2
            continue
        if c == "$" and i + 1 < n and seg[i + 1] == "$":
            out.append("  ")
            i += 2
            continue
        if c == "$" and i + 1 < n and seg[i + 1] == "{":
            depth = 1
            out.append("  ")
            i += 2
            while i < n and depth > 0:
                ch = seg[i]
                if ch == "{":
                    depth += 1
                    out.append(ch)
                elif ch == "}":
                    depth -= 1
                    out.append(" " if depth == 0 else ch)
                else:
                    out.append(ch)
                i += 1
            continue
        out.append("\n" if c == "\n" else " ")
        i += 1
    return "".join(out)


def strip_comments_preserving_strings(text: str, mask_strings: bool = False) -> str:
    """Strips Blood // line comments while respecting regular and raw string literals."""
    out: list[str] = []
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        # Raw string literal: r#"..."# or r"..." (no interpolation in Blood raw strings).
        if ch == "r" and i + 1 < n and text[i + 1] in ('"', "#"):
            j = i + 1
            hashes = 0
            while j < n and text[j] == "#":
                hashes += 1
                j += 1
            if j < n and text[j] == '"':
                start = i
                j += 1
                end_seq = '"' + ("#" * hashes)
                end_idx = text.find(end_seq, j)
                if end_idx == -1:
                    seg = text[start:]
                    i = n
                else:
                    end_idx += len(end_seq)
                    seg = text[start:end_idx]
                    i = end_idx
                if mask_strings:
                    out.append("".join("\n" if c == "\n" else " " for c in seg))
                else:
                    out.append(seg)
                continue
        # Regular or triple-quoted string literal (may contain `${...}` expressions).
        if ch == '"':
            start = i
            if text[i : i + 3] == '"""':
                end_idx = text.find('"""', i + 3)
                if end_idx == -1:
                    seg = text[start:]
                    i = n
                else:
                    seg = text[start : end_idx + 3]
                    i = end_idx + 3
            else:
                j = i + 1
                while j < n:
                    if text[j] == "\\" and j + 1 < n:
                        j += 2
                        continue
                    if text[j] == '"':
                        j += 1
                        break
                    j += 1
                seg = text[start:j]
                i = j
            if mask_strings:
                out.append(mask_regular_string_preserving_interp(seg))
            else:
                out.append(seg)
            continue
        # Blood line comment // ... (Blood forbids /* */ comments).
        if ch == "/" and i + 1 < n and text[i + 1] == "/":
            nl = text.find("\n", i)
            if nl == -1:
                break
            out.append("\n")
            i = nl + 1
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def extract_balanced_blocks(text: str, keyword: str) -> list[str]:
    """Extracts `<keyword> { ... }` blocks handling nested braces."""
    blocks: list[str] = []
    for match in re.finditer(rf"\b{re.escape(keyword)}\s*\{{", text):
        depth = 0
        start = match.end() - 1
        i = start
        in_str = False
        while i < len(text):
            c = text[i]
            if in_str:
                if c == "\\" and i + 1 < len(text):
                    i += 2
                    continue
                if c == '"':
                    in_str = False
            else:
                if c == '"':
                    in_str = True
                elif c == "{":
                    depth += 1
                elif c == "}":
                    depth -= 1
                    if depth == 0:
                        blocks.append(text[start + 1 : i])
                        break
            i += 1
    return blocks


def strip_nested_blocks(body: str) -> str:
    """Replaces nested {...} and [...] contents with placeholders to inspect top-level keys."""
    out: list[str] = []
    brace_depth = 0
    bracket_depth = 0
    in_str = False
    i = 0
    while i < len(body):
        c = body[i]
        if in_str:
            if brace_depth == 0 and bracket_depth == 0:
                out.append(c)
            if c == "\\" and i + 1 < len(body):
                if brace_depth == 0 and bracket_depth == 0:
                    out.append(body[i + 1])
                i += 2
                continue
            if c == '"':
                in_str = False
            i += 1
            continue
        if c == '"':
            in_str = True
            if brace_depth == 0 and bracket_depth == 0:
                out.append(c)
            i += 1
            continue
        if c == "{":
            brace_depth += 1
            if brace_depth == 1 and bracket_depth == 0:
                out.append("{}")
            i += 1
            continue
        if c == "}":
            brace_depth = max(0, brace_depth - 1)
            i += 1
            continue
        if c == "[":
            bracket_depth += 1
            if brace_depth == 0 and bracket_depth == 1:
                out.append("[")
            i += 1
            continue
        if c == "]":
            if brace_depth == 0 and bracket_depth == 1:
                out.append("]")
            bracket_depth = max(0, bracket_depth - 1)
            i += 1
            continue
        if brace_depth == 0:
            if bracket_depth == 0:
                out.append(c)
            elif not c.isspace():
                out.append("x")
        i += 1
    return "".join(out)


# 1. Scan all production .blood files under pkg/ and apps/.
for top in ("pkg", "apps"):
    base = root / top
    if not base.is_dir():
        continue
    for path in sorted(base.rglob("*.blood")):
        rel = path.relative_to(root).as_posix()
        raw = path.read_text(encoding="utf-8")

        if path.name == "package.blood":
            cleaned = strip_comments_preserving_strings(raw, mask_strings=False)
            for dep_body in extract_balanced_blocks(cleaned, "Dep"):
                name_match = re.search(r'\bname\s*:\s*"([^"]+)"', dep_body)
                if name_match and name_match.group(1) in FORBIDDEN_DEP_NAMES:
                    errors.append(
                        f"[ADR 0003] {rel}: forbidden direct dependency on unaudited TLS/crypto package '{name_match.group(1)}'"
                    )
            continue

        code_only = strip_comments_preserving_strings(raw, mask_strings=True)
        for lineno, line in enumerate(code_only.splitlines(), start=1):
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
    cleaned = strip_comments_preserving_strings(full.read_text(encoding="utf-8"), mask_strings=False)
    pkg_blocks = extract_balanced_blocks(cleaned, "Package")
    if len(pkg_blocks) != 1:
        errors.append(f"[ADR 0001] {rel}: expected exactly one Package manifest block")
        continue
    top_level = strip_nested_blocks(pkg_blocks[0])
    if not re.search(r"\bcaps\s*:\s*\[\s*\]", top_level):
        errors.append(f"[ADR 0001] {rel}: pure core package must declare top-level `caps: []`")
    if re.search(r"\btest_caps\s*:\s*\[\s*[^\s\]]", top_level):
        errors.append(f"[ADR 0001] {rel}: pure core package cannot declare non-empty `test_caps`")
    if re.search(r"\bgrants\s*:\s*\[\s*[^\s\]]", top_level):
        errors.append(f"[ADR 0001] {rel}: pure core package cannot declare `grants`")
    if re.search(r"\b(?:ffi|allow_ffi|allow_callbacks)\s*:", top_level):
        errors.append(f"[ADR 0001] {rel}: pure core package cannot declare FFI configuration")
    if re.search(r"\b(?:caps|test_caps)\s*:\s*\[[^\]]*\.", cleaned):
        errors.append(f"[ADR 0001] {rel}: pure core package cannot grant non-empty capabilities")

if errors:
    for err in errors:
        print(f"ERROR: {err}", file=sys.stderr)
    sys.exit(1)

print("ok: ADR 0001 and ADR 0003 guardrails passed")
PY
