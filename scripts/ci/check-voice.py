#!/usr/bin/env python3
"""Validates third-person Conventional Commit subjects and bans first-person pronouns."""

from __future__ import annotations

import argparse
import pathlib
import re
import subprocess
import sys

CONVENTIONAL_RE = re.compile(
    r"^(feat|fix|docs|chore|refactor|test|ci|build|perf|style|revert)"
    r"(\([a-z0-9._/-]+\))?!?: (.+)$"
)

# Token boundaries exclude `/` and `-` so technical terms like `I/O`, `sans-I/O`,
# `en-US`, `us-east-1`, and `read-me` are not split into false-positive pronouns.
BOUNDARY_LEFT = r"(?<![A-Za-z0-9_/-])"
BOUNDARY_RIGHT = r"(?![A-Za-z0-9_/-])"

# Case-insensitive first-person pronouns and contractions.
FIRST_PERSON_CI_RE = re.compile(
    BOUNDARY_LEFT
    + r"(?:we|we['\u2019](?:re|ve|ll|d)|our|ours|ourselves|us|my|mine|myself|me)"
    + BOUNDARY_RIGHT,
    re.IGNORECASE,
)

# Case-sensitive standalone 'I' and its contractions.
FIRST_PERSON_I_RE = re.compile(
    BOUNDARY_LEFT + r"I(?:['\u2019](?:m|ve|ll|d))?" + BOUNDARY_RIGHT
)

NON_THIRD_PERSON_VERB_ENDINGS = ("ss", "us", "is", "os")
NON_VERB_S_WORDS = {
    "tls",
    "docs",
    "alias",
    "https",
    "ws",
    "dns",
    "cors",
    "logs",
    "tests",
    "deps",
    "caps",
    "opts",
    "args",
    "vars",
    "keys",
    "ids",
    "urls",
    "uris",
    "apis",
    "apps",
    "pkgs",
    "specs",
    "adrs",
    "prs",
    "issues",
    "files",
    "paths",
    "bytes",
    "bits",
    "tokens",
    "models",
    "routes",
    "targets",
    "headers",
    "metrics",
    "widgets",
    "windows",
    "macos",
    "linux",
    "this",
}
WORD_RE = re.compile(r"[A-Za-z][A-Za-z-]*")
GIT_SCISSORS_RE = re.compile(r"^#\s*-+\s*>8\s*-+\s*$")


def strip_fenced_code_blocks(text: str) -> str:
    """Strips CommonMark fenced code blocks (closing fence >= opening length)."""
    lines = text.splitlines(keepends=True)
    out: list[str] = []
    fence_char = ""
    fence_len = 0
    for line in lines:
        stripped = line.lstrip(" \t")
        if not fence_char:
            m = re.match(r"^(`{3,}|~{3,})", stripped)
            if m:
                fence = m.group(1)
                fence_char = fence[0]
                fence_len = len(fence)
                continue
            out.append(line)
        else:
            m = re.match(rf"^{re.escape(fence_char)}{{{fence_len},}}[ \t]*\r?\n?$", stripped)
            if m:
                fence_char = ""
                fence_len = 0
    return "".join(out)


def strip_markdown_noise(text: str) -> str:
    """Strips code fences (3+ backticks/tildes), HTML comments, blockquotes, inline code, and URLs."""
    out = strip_fenced_code_blocks(text)
    out = re.sub(r"(?s)<!--.*?-->", "", out)
    out = re.sub(r"(?m)^[ \t]*>.*$", "", out)
    out = re.sub(r"`[^`\n]+`", "", out)
    out = re.sub(r"(?:https?|file)://[^\s)>\]]+", "", out)
    out = re.sub(r"mailto:[^\s)>\]]+", "", out)
    return out


def find_first_person(text: str) -> list[str]:
    cleaned = strip_markdown_noise(text)
    hits: list[str] = []
    for match in FIRST_PERSON_CI_RE.finditer(cleaned):
        hits.append(match.group(0))
    for match in FIRST_PERSON_I_RE.finditer(cleaned):
        hits.append(match.group(0))
    return hits


def looks_like_third_person_verb(word: str) -> bool:
    low = word.lower()
    if low == "has":
        return True
    if low in NON_VERB_S_WORDS:
        return False
    return len(low) >= 3 and low.endswith("s") and not low.endswith(NON_THIRD_PERSON_VERB_ENDINGS)


def is_third_person_description(desc: str) -> bool:
    stripped = desc.strip()
    if not stripped:
        return False

    # Case 1: Starts directly with a third-person singular present verb (e.g. "adds ...", "fixes ...").
    first_match = re.match(r"^([A-Za-z][A-Za-z-]*)\b", stripped)
    if first_match and looks_like_third_person_verb(first_match.group(1)):
        return True

    # Case 2: Third-person noun-phrase clause (e.g. "The gateway falls back ...",
    # "Gateway serves ...", "`serve_loopback` binds ..."): require a third-person verb
    # within the clause (within the first 6 non-code words after the subject lead).
    if stripped.startswith("`") or (first_match and stripped[0].isupper()):
        without_code = re.sub(r"`[^`\n]+`", " ", stripped)
        words = WORD_RE.findall(without_code)
        # Skip the leading word if not code-prefixed so "The ..." / "Gateway ..." checks subsequent verb.
        candidates = words if stripped.startswith("`") else words[1:7]
        return any(looks_like_third_person_verb(w) for w in candidates)

    return False


def validate_subject(label: str, subject: str, errors: list[str]) -> None:
    line = subject.strip()
    if not line:
        errors.append(f"{label}: subject line is empty")
        return

    if line.startswith(("Merge ", "Revert ")):
        return

    hits = find_first_person(line)
    if hits:
        errors.append(
            f"{label}: contains forbidden first-person pronoun(s) {sorted(set(hits))}: {line!r}"
        )

    m = CONVENTIONAL_RE.match(line)
    if not m:
        errors.append(
            f"{label}: must use Conventional Commit format "
            f"'<type>(<optional-scope>): <third-person description>': {line!r}"
        )
        return

    desc = m.group(3)
    if not is_third_person_description(desc):
        errors.append(
            f"{label}: description must start with a third-person singular verb "
            f"(e.g., 'adds ...', 'fixes ...') or a third-person clause with a verb ('The gateway falls back ...'): {line!r}"
        )


def validate_body(label: str, body: str, errors: list[str]) -> None:
    hits = find_first_person(body)
    if hits:
        errors.append(
            f"{label}: contains forbidden first-person pronoun(s) {sorted(set(hits))}"
        )


def strip_git_commit_comments(raw_msg: str) -> list[str]:
    """Truncates at Git's verbose scissors line and drops `#` comment lines."""
    lines: list[str] = []
    for ln in raw_msg.splitlines():
        if GIT_SCISSORS_RE.match(ln):
            break
        if ln.lstrip().startswith("#"):
            continue
        lines.append(ln)
    while lines and not lines[0].strip():
        lines.pop(0)
    return lines


def validate_commit_message(label: str, raw_msg: str, errors: list[str]) -> None:
    lines = strip_git_commit_comments(raw_msg)
    if not lines:
        errors.append(f"{label}: commit message is empty")
        return

    subject = lines[0].strip()
    if subject.startswith(("Merge ", "Revert ")):
        return

    body = "\n".join(lines[1:])
    validate_subject(label, subject, errors)
    validate_body(label, body, errors)


def validate_git_range(base_sha: str, head_sha: str, errors: list[str]) -> None:
    cmd = [
        "git",
        "log",
        "--no-merges",
        "--format=%H%x1f%B%x1e",
        f"{base_sha}..{head_sha}",
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        errors.append(
            f"git log {base_sha}..{head_sha} failed ({res.returncode}): {res.stderr.strip()}"
        )
        return

    records = [r for r in res.stdout.split("\x1e") if r.strip()]
    for record in records:
        if "\x1f" not in record:
            continue
        sha, msg = record.split("\x1f", 1)
        short = sha.strip()[:10]
        validate_commit_message(f"commit {short}", msg, errors)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--commit-msg-file", type=pathlib.Path)
    parser.add_argument("--pr-title", type=str)
    parser.add_argument("--pr-body-file", type=pathlib.Path)
    parser.add_argument("--base-sha", type=str)
    parser.add_argument("--head-sha", type=str)
    args = parser.parse_args()

    errors: list[str] = []

    if (args.base_sha is not None) != (args.head_sha is not None):
        parser.error("--base-sha and --head-sha must be provided together")

    if args.base_sha is not None and args.head_sha is not None:
        if not args.base_sha.strip() or not args.head_sha.strip():
            errors.append("--base-sha and --head-sha must be non-empty")
        else:
            validate_git_range(args.base_sha, args.head_sha, errors)

    if args.commit_msg_file is not None:
        raw = args.commit_msg_file.read_text(encoding="utf-8")
        validate_commit_message(str(args.commit_msg_file), raw, errors)

    if args.pr_title is not None:
        validate_subject("PR title", args.pr_title, errors)

    if args.pr_body_file is not None:
        body = args.pr_body_file.read_text(encoding="utf-8")
        validate_body("PR body", body, errors)

    if (
        args.commit_msg_file is None
        and args.pr_title is None
        and args.pr_body_file is None
        and args.base_sha is None
    ):
        parser.error("provide --commit-msg-file or PR/commit arguments")

    if errors:
        for err in errors:
            print(f"ERROR: {err}", file=sys.stderr)
        return 1

    print("ok: third-person voice and Conventional Commit checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
