#!/usr/bin/env python3
"""Measures raw and stripped binary sizes, writes a Markdown job summary,
and enforces documented soft (warning) and hard (failure) size budgets.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from typing import Literal, TextIO

MIB = 1024 * 1024

StripStatus = Literal["stripped", "skipped", "raw-fallback"]
BudgetStatus = Literal["OK", "WARN", "FAIL"]


def _mib_to_bytes(value: float | None, label: str) -> int | None:
    if value is None:
        return None
    if not math.isfinite(value) or value <= 0:
        raise ValueError(f"{label} budget must be a finite positive number")
    size_bytes = round(value * MIB)
    if size_bytes <= 0:
        raise ValueError(f"{label} budget must be positive")
    return size_bytes


@dataclass(frozen=True)
class SizeBudget:
    soft_bytes: int | None
    hard_bytes: int | None

    @classmethod
    def from_mib(cls, soft_mib: float | None, hard_mib: float | None) -> SizeBudget:
        soft_bytes = _mib_to_bytes(soft_mib, "soft")
        hard_bytes = _mib_to_bytes(hard_mib, "hard")
        if soft_bytes is not None and hard_bytes is not None and soft_bytes > hard_bytes:
            raise ValueError(
                f"soft budget ({soft_mib:.2f} MiB) must not exceed hard budget ({hard_mib:.2f} MiB)"
            )
        return cls(soft_bytes=soft_bytes, hard_bytes=hard_bytes)

    def evaluate(self, measured_bytes: int) -> BudgetStatus:
        if self.hard_bytes is not None and measured_bytes > self.hard_bytes:
            return "FAIL"
        if self.soft_bytes is not None and measured_bytes > self.soft_bytes:
            return "WARN"
        return "OK"


# Documented standalone native binary budgets (stripped size in MiB).
# Keeps standalone binaries below the 15 MiB architectural ceiling while
# warning early at 12 MiB so gradual footprint growth stays visible in CI.
DEFAULT_BUDGETS: dict[str, SizeBudget] = {
    "arahkan-daemon": SizeBudget.from_mib(12.0, 15.0),
    "arahkan-desktop": SizeBudget.from_mib(12.0, 15.0),
}


@dataclass(frozen=True)
class BinaryMeasurement:
    name: str
    raw_bytes: int
    stripped_bytes: int
    strip_status: StripStatus
    budget: SizeBudget
    status: BudgetStatus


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


def resolve_default_budget(name: str) -> SizeBudget | None:
    normalized = name.lower()
    if normalized.endswith(".exe"):
        normalized = normalized[:-4]
    for prefix, budget in DEFAULT_BUDGETS.items():
        if normalized == prefix or normalized.startswith(f"{prefix}-"):
            return budget
    return None


def auto_strip_commands(copy_path: Path, host_platform: str | None = None) -> list[list[str]]:
    """Returns ordered candidate strip commands for the host OS.

    macOS Mach-O binaries linking system frameworks reject bare `strip` when
    indirect symbol table entries are referenced, so `-x` and `-S` are tried
    first. Windows prefers LLVM's `llvm-strip` over any GNU/MSYS `strip` on PATH.
    """
    plat = host_platform or sys.platform
    target = str(copy_path)
    candidates: list[list[str]] = []

    if plat == "darwin":
        if tool := shutil.which("strip"):
            candidates.append([tool, "-x", target])
            candidates.append([tool, "-S", target])
        if tool := shutil.which("llvm-strip"):
            candidates.append([tool, target])
    elif plat.startswith("win"):
        if tool := shutil.which("llvm-strip"):
            candidates.append([tool, target])
        if tool := shutil.which("strip"):
            candidates.append([tool, target])
    else:
        if tool := shutil.which("strip"):
            candidates.append([tool, target])
        if tool := shutil.which("llvm-strip"):
            candidates.append([tool, target])

    return candidates


def measure_stripped_size(path: Path, strip_tool: str) -> tuple[int, StripStatus]:
    raw_bytes = path.stat().st_size
    if strip_tool == "none":
        return raw_bytes, "skipped"

    explicit = strip_tool != "auto"
    if explicit:
        resolved = shutil.which(strip_tool) or (strip_tool if Path(strip_tool).is_file() else None)
        if resolved is None:
            raise ValueError(f"strip tool not found: {strip_tool!r}")

    with tempfile.TemporaryDirectory(prefix="arahkan-size-") as tmp_dir:
        copy_path = Path(tmp_dir) / path.name
        commands = [[resolved, str(copy_path)]] if explicit else auto_strip_commands(copy_path)
        if not commands:
            return raw_bytes, "raw-fallback"

        for cmd in commands:
            shutil.copyfile(path, copy_path)
            copy_path.chmod(0o755)
            result = subprocess.run(cmd, capture_output=True, text=True, check=False)
            if result.returncode != 0:
                if explicit:
                    detail = (result.stderr or result.stdout).strip()
                    raise ValueError(f"strip tool {cmd[0]!r} failed ({result.returncode}): {detail}")
                continue
            stripped_bytes = copy_path.stat().st_size
            if stripped_bytes <= 0 or stripped_bytes > raw_bytes:
                if explicit:
                    raise ValueError(
                        f"strip tool {cmd[0]!r} produced unexpected size {stripped_bytes} (raw {raw_bytes})"
                    )
                continue
            return stripped_bytes, "stripped"

    return raw_bytes, "raw-fallback"


def resolve_budget(
    name: str,
    soft_limit_mib: float | None,
    hard_limit_mib: float | None,
) -> SizeBudget:
    default = resolve_default_budget(name)
    default_soft_mib = (default.soft_bytes / MIB) if (default and default.soft_bytes is not None) else None
    default_hard_mib = (default.hard_bytes / MIB) if (default and default.hard_bytes is not None) else None
    eff_soft = soft_limit_mib if soft_limit_mib is not None else default_soft_mib
    eff_hard = hard_limit_mib if hard_limit_mib is not None else default_hard_mib
    return SizeBudget.from_mib(eff_soft, eff_hard)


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

    budget = resolve_budget(name, soft_limit_mib, hard_limit_mib)
    stripped_bytes, strip_status = measure_stripped_size(path, strip_tool)
    status = budget.evaluate(stripped_bytes)
    return BinaryMeasurement(
        name=name,
        raw_bytes=raw_bytes,
        stripped_bytes=stripped_bytes,
        strip_status=strip_status,
        budget=budget,
        status=status,
    )


def render_markdown(platform: str, measurements: list[BinaryMeasurement]) -> str:
    lines = [
        f"### Binary Size Summary (`{platform}`)",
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
            f"{format_budget(item.budget.soft_bytes)} | {format_budget(item.budget.hard_bytes)} | {item.status} |"
        )
    return "\n".join(lines) + "\n"


def format_measured_label(strip_status: StripStatus) -> str:
    if strip_status == "stripped":
        return "stripped size"
    return f"raw size ({strip_status})"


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

    markdown = render_markdown(args.platform, measurements)
    out.write(markdown)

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

    # GitHub Actions parses workflow commands (::warning:: / ::error::) from stdout.
    hard_failed = False
    for item in sorted(measurements, key=lambda m: m.name):
        label = format_measured_label(item.strip_status)
        if item.status == "FAIL":
            hard_failed = True
            print(
                f"::error::{args.platform} {item.name} {label} "
                f"{format_size(item.stripped_bytes)} exceeds hard budget "
                f"{format_budget(item.budget.hard_bytes)}",
                file=out,
            )
        elif item.status == "WARN":
            print(
                f"::warning::{args.platform} {item.name} {label} "
                f"{format_size(item.stripped_bytes)} exceeds soft budget "
                f"{format_budget(item.budget.soft_bytes)} "
                f"(hard budget {format_budget(item.budget.hard_bytes)})",
                file=out,
            )

    return 1 if hard_failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
