"""Fail the worker suite on a skip that CI does not already expect.

The only skip that passes today is the NTFS junction test on non-Windows.
A missing optional import, including pymupdf, must fail the run instead of
showing up as a quiet skip. On Windows that junction test runs, so the same
reason is unexpected there.
"""
import sys

import pytest

WINDOWS_JUNCTION_SKIP = "NTFS junctions exist only on Windows"


def skip_reason(report) -> str:
    longrepr = getattr(report, "longrepr", None)
    if isinstance(longrepr, tuple) and len(longrepr) >= 3:
        text = str(longrepr[2])
    else:
        text = str(longrepr or "")
    text = text.strip()
    prefix = "Skipped:"
    if text.startswith(prefix):
        text = text[len(prefix):].strip()
    return text


def is_allowed_skip(reason: str, platform: str) -> bool:
    return platform != "win32" and reason == WINDOWS_JUNCTION_SKIP


def unexpected_skips(records, platform: str):
    seen = set()
    bad = []
    for nodeid, reason in records:
        key = (nodeid, reason)
        if key in seen or is_allowed_skip(reason, platform):
            seen.add(key)
            continue
        seen.add(key)
        bad.append(key)
    return bad


class SkipPolicy:
    def __init__(self):
        self.records = []

    def pytest_runtest_logreport(self, report):
        if report.skipped and report.when in {"setup", "call"}:
            self.records.append((report.nodeid, skip_reason(report)))

    def pytest_collectreport(self, report):
        if report.skipped:
            self.records.append((report.nodeid, skip_reason(report)))

    @pytest.hookimpl(trylast=True)
    def pytest_sessionfinish(self, session, exitstatus):
        bad = unexpected_skips(self.records, sys.platform)
        if not bad:
            return
        reporter = session.config.pluginmanager.getplugin("terminalreporter")
        lines = ["Unexpected skips fail the worker suite:"]
        lines += [f"UNEXPECTED SKIP {nodeid}: {reason}" for nodeid, reason in bad]
        message = "\n".join(lines)
        if reporter is not None:
            reporter.write_line(message, red=True)
        else:
            sys.stderr.write(message + "\n")
        if session.exitstatus == 0:
            session.exitstatus = pytest.ExitCode.TESTS_FAILED
