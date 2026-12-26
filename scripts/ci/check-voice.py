#!/usr/bin/env python3
"""Validates third-person Conventional Commit subjects and bans first-person pronouns."""

from __future__ import annotations

import argparse
import pathlib
import re
import subprocess
import sys

CONVENTIONAL_RE = re.compile(
    r"^(feat|fix|docs|chore|refactor|test|ci|build|perf|style)"
    r"(\([a-z0-9._/-]+\))?!?: (.+)$"
)

# Case-insensitive first-person pronouns and contractions.
FIRST_PERSON_CI_RE = re.compile(
    r"\b(?:we|we['\u2019](?:re|ve|ll|d)|our|ours|ourselves|us|my|mine|myself|me)\b",
    re.IGNORECASE,
)

# Case-sensitive standalone 'I' and its contractions.
FIRST_PERSON_I_RE = re.compile(r"\bI(?:['\u2019](?:m|ve|ll|d))?\b")

# Third-person singular present verb or approved third-person subject lead.
THIRD_PERSON_LEAD_WORDS = {"The", "Arahkan"}
FIRST_WORD_RE = re.compile(r"^([A-Za-z][A-Za-z-]*)\b")
NON_THIRD_PERSON_VERB_ENDINGS = ("ss", "us", "is", "os")


def strip_markdown_noise(text: str) -> str:
    """Strips code fences, HTML comments, blockquotes, inline code, and URLs."""
    # 1. Fenced code blocks (``` or ~~~).
    out = re.sub(r"(?ms)^[ \t]*```[^\n]*\n.*?^[ \t]*```[ \t]*$", "", text)
    out = re.sub(r"(?ms)^[ \t]*~~~[^\n]*\n.*?^[ \t]*~~~[ \t]*$", "", out)
    # 2. HTML comments.
    out = re.sub(r"(?s)<!--.*?-->", "", out)
    # 3. Markdown blockquotes.
    out = re.sub(r"(?m)^[ \t]*>.*$", "", out)
    # 4. Inline code spans.
    out = re.sub(r"`[^`\n]+`", "", out)
    # 5. URLs and mailto links.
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


def is_third_person_description(desc: str) -> bool:
    stripped = desc.strip()
    if not stripped:
        return False
    m = FIRST_WORD_RE.match(stripped)
    if not m:
        return False
    first = m.group(1)
    if first in THIRD_PERSON_LEAD_WORDS:
        return True
    low = first.lower()
    if low == "has":
        return True
    if len(low) >= 3 and low.endswith("s") and not low.endswith(NON_THIRD_PERSON_VERB_ENDINGS):
        return True
    return False


def validate_subject(label: str, subject: str, errors: list[str]) -> None:
    line = subject.strip()
    if not line:
        errors.append(f"{label}: subject line is empty")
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
            f"(e.g., 'adds ...', 'fixes ...') or third-person clause ('The ...'): {line!r}"
        )


def validate_body(label: str, body: str, errors: list[str]) -> None:
    hits = find_first_person(body)
    if hits:
        errors.append(
            f"{label}: contains forbidden first-person pronoun(s) {sorted(set(hits))}"
        )


def validate_commit_message(label: str, raw_msg: str, errors: list[str]) -> None:
    lines = [ln for ln in raw_msg.splitlines() if not ln.lstrip().startswith("#")]
    while lines and not lines[0].strip():
        lines.pop(0)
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

    if args.commit_msg_file is not None:
        raw = args.commit_msg_file.read_text(encoding="utf-8")
        validate_commit_message(str(args.commit_msg_file), raw, errors)

    if args.pr_title is not None:
        validate_subject("PR title", args.pr_title, errors)

    if args.pr_body_file is not None:
        body = args.pr_body_file.read_text(encoding="utf-8")
        validate_body("PR body", body, errors)

    if args.base_sha and args.head_sha:
        validate_git_range(args.base_sha, args.head_sha, errors)

    if (
        args.commit_msg_file is None
        and args.pr_title is None
        and args.pr_body_file is None
        and not (args.base_sha and args.head_sha)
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
