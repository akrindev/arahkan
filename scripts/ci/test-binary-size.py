#!/usr/bin/env python3
"""Self-tests for CI binary size measurement, summary output, and budget guards."""

from __future__ import annotations

import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def load_reporter():
    path = ROOT / "scripts/ci/report-binary-size.py"
    spec = importlib.util.spec_from_file_location("report_binary_size", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["report_binary_size"] = module
    spec.loader.exec_module(module)
    return module


def make_fake_stripper(directory: Path, trim_bytes: int) -> Path:
    """Creates an executable script that trims trailing bytes to simulate `strip`."""
    script = directory / "fake-strip.py"
    script.write_text(
        f"#!/usr/bin/env python3\n"
        f"import pathlib, sys\n"
        f"p = pathlib.Path(sys.argv[1])\n"
        f"data = p.read_bytes()\n"
        f"p.write_bytes(data[:max(1, len(data) - {trim_bytes})])\n",
        encoding="utf-8",
        newline="\n",
    )
    script.chmod(script.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return script


def test_measures_raw_and_stripped_without_mutating_input_and_writes_summary() -> None:
    reporter = load_reporter()
    with tempfile.TemporaryDirectory() as raw:
        tmp = Path(raw)
        daemon = tmp / "arahkan-daemon"
        payload = b"A" * 1024 + b"\x00" * 256
        daemon.write_bytes(payload)
        before_sha = hashlib.sha256(payload).hexdigest()

        stripper = make_fake_stripper(tmp, trim_bytes=256)
        summary = tmp / "step-summary.md"

        stdout = io.StringIO()
        stderr = io.StringIO()
        rc = reporter.main(
            [
                "--platform",
                "linux-x64",
                "--binary",
                f"arahkan-daemon={daemon}",
                "--strip-tool",
                str(stripper),
                "--summary-file",
                str(summary),
            ],
            stdout=stdout,
            stderr=stderr,
        )

        assert rc == 0, f"expected exit 0, got {rc} (stderr={stderr.getvalue()!r})"
        assert hashlib.sha256(daemon.read_bytes()).hexdigest() == before_sha, (
            "binary measurement must never mutate the input executable"
        )
        rendered = summary.read_text(encoding="utf-8")
        assert rendered == stdout.getvalue(), "summary file must match stdout markdown"
        assert "### Binary Size Summary (`linux-x64`)" in rendered
        assert "`arahkan-daemon`" in rendered
        assert "1,280 B" in rendered
        assert "1,024 B" in rendered
        assert "| OK |" in rendered


def test_enforces_soft_warning_and_hard_failure_ceilings() -> None:
    reporter = load_reporter()
    with tempfile.TemporaryDirectory() as raw:
        tmp = Path(raw)
        # 2,000 bytes raw; fake stripper trims 1,000 -> 1,000 bytes stripped.
        # Soft = 800 B (~0.0007629 MiB), Hard = 1,200 B (~0.0011444 MiB) => WARN, exit 0.
        sample = tmp / "arahkan-daemon"
        sample.write_bytes(b"B" * 2000)
        stripper = make_fake_stripper(tmp, trim_bytes=1000)
        summary_warn = tmp / "warn.md"

        out_warn = io.StringIO()
        err_warn = io.StringIO()
        rc_warn = reporter.main(
            [
                "--platform",
                "macos-arm64",
                "--binary",
                f"arahkan-daemon={sample}",
                "--strip-tool",
                str(stripper),
                "--soft-mib",
                str(800 / reporter.MIB),
                "--hard-mib",
                str(1200 / reporter.MIB),
                "--summary-file",
                str(summary_warn),
            ],
            stdout=out_warn,
            stderr=err_warn,
        )
        assert rc_warn == 0, f"soft ceiling must warn without failing (rc={rc_warn})"
        assert "::warning::" in err_warn.getvalue(), f"expected ::warning:: annotation, got {err_warn.getvalue()!r}"
        assert "| WARN |" in summary_warn.read_text(encoding="utf-8")

        # Hard = 900 B => stripped 1,000 B exceeds hard ceiling => FAIL, exit 1, summary still written.
        summary_fail = tmp / "fail.md"
        out_fail = io.StringIO()
        err_fail = io.StringIO()
        rc_fail = reporter.main(
            [
                "--platform",
                "windows-x64",
                "--binary",
                f"arahkan-daemon.exe={sample}",
                "--strip-tool",
                str(stripper),
                "--soft-mib",
                str(800 / reporter.MIB),
                "--hard-mib",
                str(900 / reporter.MIB),
                "--summary-file",
                str(summary_fail),
            ],
            stdout=out_fail,
            stderr=err_fail,
        )
        assert rc_fail == 1, f"hard ceiling breach must fail with exit 1 (rc={rc_fail})"
        assert "::error::" in err_fail.getvalue(), f"expected ::error:: annotation, got {err_fail.getvalue()!r}"
        assert "| FAIL |" in summary_fail.read_text(encoding="utf-8")


def test_default_budgets_apply_to_daemon_and_desktop_variants() -> None:
    reporter = load_reporter()
    for name in (
        "arahkan-daemon",
        "arahkan-daemon.exe",
        "arahkan-daemon-baseline",
        "arahkan-desktop",
        "arahkan-desktop.exe",
        "arahkan-desktop-baseline",
    ):
        limits = reporter.resolve_default_budget(name)
        assert limits == (12.0, 15.0), f"unexpected default budget for {name}: {limits}"
    assert reporter.resolve_default_budget("libarahkan.so") is None


def test_deterministic_json_and_markdown_regardless_of_argument_order() -> None:
    reporter = load_reporter()
    with tempfile.TemporaryDirectory() as raw:
        tmp = Path(raw)
        daemon = tmp / "arahkan-daemon"
        desktop = tmp / "arahkan-desktop"
        daemon.write_bytes(b"D" * 4096)
        desktop.write_bytes(b"U" * 2048)

        json1 = tmp / "out1.json"
        json2 = tmp / "out2.json"
        out1, out2 = io.StringIO(), io.StringIO()

        rc1 = reporter.main(
            [
                "--platform",
                "linux-x64",
                "--binary",
                f"arahkan-desktop={desktop}",
                "--binary",
                f"arahkan-daemon={daemon}",
                "--strip-tool",
                "none",
                "--no-summary",
                "--json-out",
                str(json1),
            ],
            stdout=out1,
            stderr=io.StringIO(),
        )
        rc2 = reporter.main(
            [
                "--platform",
                "linux-x64",
                "--binary",
                f"arahkan-daemon={daemon}",
                "--binary",
                f"arahkan-desktop={desktop}",
                "--strip-tool",
                "none",
                "--no-summary",
                "--json-out",
                str(json2),
            ],
            stdout=out2,
            stderr=io.StringIO(),
        )
        assert rc1 == 0 and rc2 == 0
        assert out1.getvalue() == out2.getvalue(), "markdown output must be deterministic"
        assert json1.read_bytes() == json2.read_bytes(), "JSON report must be deterministic"
        parsed = json.loads(json1.read_text(encoding="utf-8"))
        assert parsed["platform"] == "linux-x64"
        assert [b["name"] for b in parsed["binaries"]] == ["arahkan-daemon", "arahkan-desktop"]
        assert parsed["binaries"][0]["raw_bytes"] == 4096
        assert parsed["binaries"][0]["stripped_bytes"] == 4096
        assert parsed["binaries"][0]["strip_status"] == "skipped"


def test_fails_closed_on_invalid_inputs_and_handles_strip_fallback_and_env_summary() -> None:
    reporter = load_reporter()
    with tempfile.TemporaryDirectory() as raw:
        tmp = Path(raw)
        missing = tmp / "does-not-exist"
        empty = tmp / "empty"
        empty.write_bytes(b"")
        valid = tmp / "arahkan-daemon"
        valid.write_bytes(b"not-an-elf-binary-payload")

        # Missing binary fails closed with exit 2.
        assert (
            reporter.main(
                ["--platform", "linux-x64", "--binary", f"arahkan-daemon={missing}", "--no-summary"],
                stdout=io.StringIO(),
                stderr=io.StringIO(),
            )
            == 2
        )
        # Empty binary fails closed with exit 2.
        assert (
            reporter.main(
                ["--platform", "linux-x64", "--binary", f"arahkan-daemon={empty}", "--no-summary"],
                stdout=io.StringIO(),
                stderr=io.StringIO(),
            )
            == 2
        )
        # soft > hard fails closed with exit 2.
        assert (
            reporter.main(
                [
                    "--platform",
                    "linux-x64",
                    "--binary",
                    f"arahkan-daemon={valid}",
                    "--soft-mib",
                    "16",
                    "--hard-mib",
                    "15",
                    "--strip-tool",
                    "none",
                    "--no-summary",
                ],
                stdout=io.StringIO(),
                stderr=io.StringIO(),
            )
            == 2
        )
        # Non-finite budget fails closed with exit 2.
        assert (
            reporter.main(
                [
                    "--platform",
                    "linux-x64",
                    "--binary",
                    f"arahkan-daemon={valid}",
                    "--hard-mib",
                    "inf",
                    "--strip-tool",
                    "none",
                    "--no-summary",
                ],
                stdout=io.StringIO(),
                stderr=io.StringIO(),
            )
            == 2
        )
        # Duplicate binary name fails closed with exit 2.
        assert (
            reporter.main(
                [
                    "--platform",
                    "linux-x64",
                    "--binary",
                    f"arahkan-daemon={valid}",
                    "--binary",
                    f"arahkan-daemon={valid}",
                    "--strip-tool",
                    "none",
                    "--no-summary",
                ],
                stdout=io.StringIO(),
                stderr=io.StringIO(),
            )
            == 2
        )

        # Auto strip on non-ELF synthetic payload falls back cleanly without failing.
        env_summary = tmp / "env-summary.md"
        old_env = os.environ.get("GITHUB_STEP_SUMMARY")
        os.environ["GITHUB_STEP_SUMMARY"] = str(env_summary)
        try:
            rc = reporter.main(
                ["--platform", "windows-x64", "--binary", f"arahkan-daemon.exe={valid}"],
                stdout=io.StringIO(),
                stderr=io.StringIO(),
            )
            assert rc == 0
            text = env_summary.read_text(encoding="utf-8")
            assert "(raw-fallback)" in text
        finally:
            if old_env is None:
                os.environ.pop("GITHUB_STEP_SUMMARY", None)
            else:
                os.environ["GITHUB_STEP_SUMMARY"] = old_env


def main() -> int:
    test_measures_raw_and_stripped_without_mutating_input_and_writes_summary()
    test_enforces_soft_warning_and_hard_failure_ceilings()
    test_default_budgets_apply_to_daemon_and_desktop_variants()
    test_deterministic_json_and_markdown_regardless_of_argument_order()
    test_fails_closed_on_invalid_inputs_and_handles_strip_fallback_and_env_summary()
    print("binary size telemetry self-tests passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
