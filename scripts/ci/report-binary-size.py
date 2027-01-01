#!/usr/bin/env python3
"""Measures raw and stripped binary sizes, writes a Markdown job summary,
and enforces documented soft (warning) and hard (failure) size budgets.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from typing import TextIO

MIB = 1024 * 1024

# Documented standalone native binary budgets (stripped size in MiB).
# Keeps standalone binaries below the 15 MiB architectural ceiling while
# warning early at 12 MiB so gradual footprint growth stays visible in CI.
DEFAULT_BUDGETS_MIB: dict[str, tuple[float, float]] = {
    "arahkan-daemon": (12.0, 15.0),
    "arahkan-desktop": (12.0, 15.0),
}


@dataclass(frozen=True)
class BinaryMeasurement:
    name: str
    path: Path
    raw_bytes: int
    stripped_bytes: int
    strip_status: str
    soft_limit_bytes: int | None
    hard_limit_bytes: int | None
    status: str


def format_size(size_bytes: int) -> str:
    return f"{size_bytes / MIB:.2f} MiB ({size_bytes:,} B)"


def format_budget(limit_bytes: int | None) -> str:
    if limit_bytes is None:
        return "-"
    return f"{limit_bytes / MIB:.2f} MiB"


def parse_binary_spec(spec: str) -> tuple[str, Path]:
    if "=" in spec:
        name, raw_path = spec.split("=", 1)
        name = name.strip()
        raw_path = raw_path.strip()
        if not name or not raw_path:
            raise ValueError(f"invalid --binary specification {spec!r}; expected NAME=PATH or PATH")
        return name, Path(raw_path)
    path = Path(spec.strip())
    if not str(path) or not path.name:
        raise ValueError(f"invalid --binary specification {spec!r}")
    return path.name, path


def resolve_default_budget(name: str) -> tuple[float, float] | None:
    normalized = name.lower()
    if normalized.endswith(".exe"):
        normalized = normalized[:-4]
    for prefix, limits in DEFAULT_BUDGETS_MIB.items():
        if normalized == prefix or normalized.startswith(f"{prefix}-"):
            return limits
    return None


def measure_stripped_size(path: Path, strip_tool: str) -> tuple[int, str]:
    raw_bytes = path.stat().st_size
    if strip_tool == "none":
        return raw_bytes, "skipped"

    explicit = strip_tool != "auto"
    if explicit:
        resolved = shutil.which(strip_tool) or (strip_tool if Path(strip_tool).is_file() else None)
        if resolved is None:
            raise ValueError(f"strip tool not found: {strip_tool!r}")
        tool = resolved
    else:
        tool = shutil.which("strip") or shutil.which("llvm-strip")
        if tool is None:
            return raw_bytes, "raw-fallback"

    with tempfile.TemporaryDirectory(prefix="arahkan-size-") as tmp_dir:
        copy_path = Path(tmp_dir) / path.name
        shutil.copyfile(path, copy_path)
        copy_path.chmod(0o755)
        cmd = [tool, str(copy_path)]
        result = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if result.returncode != 0:
            if explicit:
                detail = (result.stderr or result.stdout).strip()
                raise ValueError(f"strip tool {tool!r} failed ({result.returncode}): {detail}")
            return raw_bytes, "raw-fallback"
        stripped_bytes = copy_path.stat().st_size
        if stripped_bytes <= 0 or stripped_bytes > raw_bytes:
            if explicit:
                raise ValueError(
                    f"strip tool {tool!r} produced unexpected size {stripped_bytes} (raw {raw_bytes})"
                )
            return raw_bytes, "raw-fallback"
        return stripped_bytes, "stripped"


def evaluate_budget(
    stripped_bytes: int,
    soft_limit_bytes: int | None,
    hard_limit_bytes: int | None,
) -> str:
    if hard_limit_bytes is not None and stripped_bytes > hard_limit_bytes:
        return "FAIL"
    if soft_limit_bytes is not None and stripped_bytes > soft_limit_bytes:
        return "WARN"
    return "OK"


def measure_binary(
    name: str,
    path: Path,
    *,
    strip_tool: str = "auto",
    soft_limit_mib: float | None = None,
    hard_limit_mib: float | None = None,
) -> BinaryMeasurement:
    if not path.is_file():
        raise ValueError(f"binary not found at {path}")
    raw_bytes = path.stat().st_size
    if raw_bytes <= 0:
        raise ValueError(f"binary at {path} is empty")

    default_budget = resolve_default_budget(name)
    eff_soft_mib = soft_limit_mib if soft_limit_mib is not None else (default_budget[0] if default_budget else None)
    eff_hard_mib = hard_limit_mib if hard_limit_mib is not None else (default_budget[1] if default_budget else None)

    if eff_soft_mib is not None and (not math.isfinite(eff_soft_mib) or eff_soft_mib <= 0):
        raise ValueError("soft budget must be a finite positive number")
    if eff_hard_mib is not None and (not math.isfinite(eff_hard_mib) or eff_hard_mib <= 0):
        raise ValueError("hard budget must be a finite positive number")
    soft_bytes = round(eff_soft_mib * MIB) if eff_soft_mib is not None else None
    hard_bytes = round(eff_hard_mib * MIB) if eff_hard_mib is not None else None
    if soft_bytes is not None and soft_bytes <= 0:
        raise ValueError("soft budget must be positive")
    if hard_bytes is not None and hard_bytes <= 0:
        raise ValueError("hard budget must be positive")
    if soft_bytes is not None and hard_bytes is not None and soft_bytes > hard_bytes:
        raise ValueError(
            f"soft budget ({eff_soft_mib:.2f} MiB) must not exceed hard budget ({eff_hard_mib:.2f} MiB)"
        )

    stripped_bytes, strip_status = measure_stripped_size(path, strip_tool)
    status = evaluate_budget(stripped_bytes, soft_bytes, hard_bytes)
    return BinaryMeasurement(
        name=name,
        path=path,
        raw_bytes=raw_bytes,
        stripped_bytes=stripped_bytes,
        strip_status=strip_status,
        soft_limit_bytes=soft_bytes,
        hard_limit_bytes=hard_bytes,
        status=status,
    )


def render_markdown(platform: str, measurements: list[BinaryMeasurement], title: str | None = None) -> str:
    heading = title or f"Binary Size Summary (`{platform}`)"
    lines = [
        f"### {heading}",
        "",
        "| Binary | Raw | Stripped | Soft Budget | Hard Budget | Status |",
        "| --- | ---: | ---: | ---: | ---: | --- |",
    ]
    for item in sorted(measurements, key=lambda m: m.name):
        stripped_cell = format_size(item.stripped_bytes)
        if item.strip_status != "stripped":
            stripped_cell = f"{stripped_cell} ({item.strip_status})"
        lines.append(
            f"| `{item.name}` | {format_size(item.raw_bytes)} | {stripped_cell} | "
            f"{format_budget(item.soft_limit_bytes)} | {format_budget(item.hard_limit_bytes)} | {item.status} |"
        )
    return "\n".join(lines) + "\n"


def render_json(platform: str, measurements: list[BinaryMeasurement]) -> str:
    payload = {
        "platform": platform,
        "binaries": [
            {
                "name": item.name,
                "raw_bytes": item.raw_bytes,
                "stripped_bytes": item.stripped_bytes,
                "strip_status": item.strip_status,
                "soft_limit_bytes": item.soft_limit_bytes,
                "hard_limit_bytes": item.hard_limit_bytes,
                "status": item.status,
            }
            for item in sorted(measurements, key=lambda m: m.name)
        ],
    }
    return json.dumps(payload, indent=2, sort_keys=False) + "\n"


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Measure raw and stripped binary sizes and enforce CI size budgets."
    )
    parser.add_argument("--platform", required=True, help="Target platform identifier (e.g. linux-x64)")
    parser.add_argument(
        "--binary",
        action="append",
        required=True,
        dest="binaries",
        help="Binary to measure as NAME=PATH or PATH (repeatable)",
    )
    parser.add_argument("--soft-mib", type=float, default=None, help="Override soft warning budget in MiB")
    parser.add_argument("--hard-mib", type=float, default=None, help="Override hard failure budget in MiB")
    parser.add_argument(
        "--strip-tool",
        default="auto",
        help="Strip executable to run on a temporary copy ('auto', 'none', or executable path)",
    )
    parser.add_argument(
        "--summary-file",
        type=Path,
        default=None,
        help="Markdown file to append summary to (defaults to $GITHUB_STEP_SUMMARY when set)",
    )
    parser.add_argument("--no-summary", action="store_true", help="Do not append to $GITHUB_STEP_SUMMARY")
    parser.add_argument("--json-out", type=Path, default=None, help="Optional path for deterministic JSON output")
    parser.add_argument("--title", default=None, help="Optional Markdown heading override")
    return parser


def main(
    argv: list[str] | None = None,
    *,
    stdout: TextIO | None = None,
    stderr: TextIO | None = None,
) -> int:
    out = stdout if stdout is not None else sys.stdout
    err = stderr if stderr is not None else sys.stderr
    parser = build_parser()
    try:
        args = parser.parse_args(argv)
    except SystemExit as exc:
        return int(exc.code) if isinstance(exc.code, int) else 2

    try:
        measurements: list[BinaryMeasurement] = []
        seen_names: set[str] = set()
        for spec in args.binaries:
            name, path = parse_binary_spec(spec)
            if name in seen_names:
                raise ValueError(f"duplicate binary label {name!r}")
            seen_names.add(name)
            measurements.append(
                measure_binary(
                    name,
                    path,
                    strip_tool=args.strip_tool,
                    soft_limit_mib=args.soft_mib,
                    hard_limit_mib=args.hard_mib,
                )
            )
    except ValueError as exc:
        print(f"error: {exc}", file=err)
        return 2

    markdown = render_markdown(args.platform, measurements, title=args.title)
    out.write(markdown)

    if args.json_out is not None:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(render_json(args.platform, measurements), encoding="utf-8", newline="\n")

    summary_target: Path | None = None
    if not args.no_summary:
        if args.summary_file is not None:
            summary_target = args.summary_file
        elif env_summary := os.environ.get("GITHUB_STEP_SUMMARY"):
            summary_target = Path(env_summary)

    if summary_target is not None:
        summary_target.parent.mkdir(parents=True, exist_ok=True)
        with summary_target.open("a", encoding="utf-8", newline="\n") as handle:
            handle.write(markdown)

    hard_failed = False
    for item in sorted(measurements, key=lambda m: m.name):
        if item.status == "FAIL":
            hard_failed = True
            print(
                f"::error::{args.platform} {item.name} stripped size "
                f"{format_size(item.stripped_bytes)} exceeds hard budget "
                f"{format_budget(item.hard_limit_bytes)}",
                file=err,
            )
        elif item.status == "WARN":
            print(
                f"::warning::{args.platform} {item.name} stripped size "
                f"{format_size(item.stripped_bytes)} exceeds soft budget "
                f"{format_budget(item.soft_limit_bytes)} "
                f"(hard budget {format_budget(item.hard_limit_bytes)})",
                file=err,
            )

    return 1 if hard_failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
