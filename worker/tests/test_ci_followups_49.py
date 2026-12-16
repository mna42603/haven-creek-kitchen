"""CI follow-ups for #49: hashed dev lock, named pytest output, unexpected skips."""
import re
import subprocess
import sys
from pathlib import Path

from packaging.requirements import Requirement
from packaging.version import Version

from tests.skip_policy import (
    WINDOWS_JUNCTION_SKIP,
    is_allowed_skip,
    skip_reason,
    unexpected_skips,
)

WORKER = Path(__file__).resolve().parents[1]
REPO = WORKER.parent


def _lock_pins(path):
    pins = {}
    for line in path.read_text().splitlines():
        match = re.match(r"^([A-Za-z0-9._-]+)==(\S+)", line)
        if match:
            pins[match.group(1).lower()] = match.group(2).rstrip("\\").strip()
    return pins


def _direct_requirements(path):
    for raw in path.read_text().splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line or line.startswith("-r ") or line.startswith("-c "):
            continue
        yield Requirement(line)


def test_dev_lock_satisfies_direct_requirement_ranges():
    pins = _lock_pins(WORKER / "requirements-dev.lock")
    for name in ("requirements.txt", "requirements-dev.txt"):
        for req in _direct_requirements(WORKER / name):
            pin = pins[req.name.lower()]
            assert Version(pin) in req.specifier


def test_worker_tests_workflow_installs_hashed_dev_lock_and_names_tests():
    text = (REPO / ".github" / "workflows" / "worker-tests.yml").read_text()
    install_lines = [line.strip() for line in text.splitlines() if "pip install" in line]
    assert install_lines == [
        "run: python -m pip install --disable-pip-version-check --require-hashes -r requirements-dev.lock"
    ]
    assert "python -m pytest -q -rA" in text
    assert "persist-credentials: false" in text
    assert "cancel-in-progress: ${{ github.event_name == 'pull_request' }}" in text
    assert "name: worker-tests-gate" in text


def test_pdf_tests_do_not_skip_a_missing_pymupdf():
    for name in ("test_native_pdf.py", "test_hardening_44.py"):
        text = (WORKER / "tests" / name).read_text()
        assert "importorskip" not in text
        assert "import pymupdf" in text


def test_only_the_non_windows_junction_skip_is_allowed():
    assert is_allowed_skip(WINDOWS_JUNCTION_SKIP, "linux")
    assert not is_allowed_skip(WINDOWS_JUNCTION_SKIP, "win32")
    assert not is_allowed_skip("could not import pymupdf", "linux")
    assert not is_allowed_skip("symlinks cannot be created here", "win32")
    report = type("R", (), {"longrepr": ("t.py", 60, "Skipped: " + WINDOWS_JUNCTION_SKIP)})()
    assert skip_reason(report) == WINDOWS_JUNCTION_SKIP
    assert unexpected_skips([("tests/t.py::test_j", WINDOWS_JUNCTION_SKIP)], "linux") == []
    assert unexpected_skips([("tests/t.py::test_j", WINDOWS_JUNCTION_SKIP)], "win32") == [
        ("tests/t.py::test_j", WINDOWS_JUNCTION_SKIP)
    ]
    assert unexpected_skips([("tests/t.py::test_pdf", "could not import pymupdf")], "linux") == [
        ("tests/t.py::test_pdf", "could not import pymupdf")
    ]


def test_unexpected_skip_fails_the_session(tmp_path):
    (tmp_path / "test_bad_skip.py").write_text(
        "import pytest\n\ndef test_silent():\n    pytest.skip('could not import pymupdf')\n"
    )
    (tmp_path / "conftest.py").write_text(
        "import sys\n"
        f"sys.path.insert(0, {str(WORKER)!r})\n"
        "from tests.skip_policy import SkipPolicy\n"
        "def pytest_configure(config):\n"
        "    config.pluginmanager.register(SkipPolicy(), 'hck-skip-policy')\n"
    )
    proc = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-rA", "test_bad_skip.py"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
    )
    combined = proc.stdout + proc.stderr
    assert proc.returncode != 0, combined
    assert "could not import pymupdf" in combined
    assert "UNEXPECTED SKIP" in combined


def test_expected_windows_only_skip_keeps_a_passing_session():
    proc = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-q",
            "-rA",
            "tests/test_junction_cleanup_62.py::test_cleanup_never_chmods_or_deletes_through_a_junction",
        ],
        cwd=WORKER,
        capture_output=True,
        text=True,
    )
    combined = proc.stdout + proc.stderr
    assert proc.returncode == 0, combined
    if sys.platform != "win32":
        assert WINDOWS_JUNCTION_SKIP in combined
        assert "UNEXPECTED SKIP" not in combined
