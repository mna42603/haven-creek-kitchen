"""Regression tests for #62 N2: cleanup must never chmod or delete through a Windows junction."""
import os
import stat
import subprocess
import sys

import pytest

import hck_worker.storage as storage

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="NTFS junctions exist only on Windows")


def _make_junction(link, target):
    """Create a directory junction. Any failure fails the test; it never skips."""
    try:
        import _winapi

        _winapi.CreateJunction(str(target), str(link))
        return
    except (ImportError, AttributeError, OSError):
        pass
    result = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)],
                            capture_output=True, text=True)
    if result.returncode != 0 or not os.path.lexists(link):
        pytest.fail(f"could not create a junction (mklink exit {result.returncode})")


def _outside(tmp_path):
    outside = tmp_path / "outside-readonly-dir"
    outside.mkdir()
    (outside / "kept.txt").write_bytes(b"synthetic outside file")
    (outside / "nested").mkdir()
    (outside / "nested" / "also-kept.txt").write_bytes(b"synthetic nested file")
    outside.chmod(stat.S_IREAD | stat.S_IEXEC)
    return outside


def _snapshot(outside):
    files = sorted(str(p.relative_to(outside)) for p in outside.rglob("*"))
    contents = {str(p.relative_to(outside)): p.read_bytes() for p in outside.rglob("*") if p.is_file()}
    return stat.S_IMODE(os.lstat(outside).st_mode), files, contents


def test_junction_check_falls_back_safely_without_isjunction(tmp_path, monkeypatch):
    """Runs everywhere: a plain directory is not a link, and a symlink still is."""
    d = tmp_path / "plain"
    d.mkdir()
    assert storage._is_link_or_junction(d) is False
    monkeypatch.delattr(os.path, "isjunction", raising=False)
    assert storage._is_link_or_junction(d) is False
    link = tmp_path / "link"
    try:
        os.symlink(d, link, target_is_directory=True)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks cannot be created here")
    assert storage._is_link_or_junction(link) is True


@windows_only
def test_cleanup_never_chmods_or_deletes_through_a_junction(tmp_path):
    outside = _outside(tmp_path)
    before = _snapshot(outside)
    d = tmp_path / "hck-attempt-junction"
    d.mkdir()
    junction = d / "junction-to-outside"
    try:
        _make_junction(junction, outside)
        assert os.path.isjunction(junction), "test setup must create a real junction"
        assert not os.path.islink(junction), "junctions are not reported by islink (the #62 N2 gap)"
        assert storage._is_link_or_junction(junction) is True

        # The rmtree retry handler, as rmtree calls it on a PermissionError.
        calls = []
        with pytest.raises(PermissionError):
            storage._clear_readonly_and_retry(os.rmdir, str(junction), PermissionError(13, "denied"))
        assert _snapshot(outside) == before

        # _remove_file on the junction: must not chmod the target.
        # os.unlink removes a junction itself on Windows. Any OSError other than the
        # junction already being gone is unexpected and fails the test (#81 P2-1).
        try:
            storage._remove_file(junction)
        except FileNotFoundError:
            pass
        assert _snapshot(outside) == before

        # Full cleanup of the attempt folder.
        if not os.path.lexists(junction):
            _make_junction(junction, outside)
        storage.remove_tree(d)
        assert _snapshot(outside) == before
        assert outside.is_dir()
    finally:
        if os.path.lexists(junction):
            os.rmdir(junction)
        outside.chmod(stat.S_IWRITE | stat.S_IREAD | stat.S_IEXEC)
        storage.remove_tree(d)


def test_cleanup_refuses_a_path_reported_as_a_junction(tmp_path, monkeypatch):
    """Runs on every OS: if isjunction reports a directory, cleanup must not chmod it or retry."""
    outside = tmp_path / "junction-stand-in"
    outside.mkdir()
    outside.chmod(stat.S_IREAD | stat.S_IEXEC)
    before = stat.S_IMODE(os.lstat(outside).st_mode)
    monkeypatch.setattr(os.path, "isjunction", lambda p: os.fspath(p) == str(outside), raising=False)
    calls = []
    with pytest.raises(PermissionError):
        storage._clear_readonly_and_retry(lambda p: calls.append(p), str(outside), PermissionError(13, "denied"))
    assert calls == []
    assert stat.S_IMODE(os.lstat(outside).st_mode) == before
    outside.chmod(stat.S_IWRITE | stat.S_IREAD | stat.S_IEXEC)


# ------------------------------------------------------------ #81 follow-ups
def test_remove_file_refuses_a_junction_and_never_chmods(tmp_path, monkeypatch):
    """Cross-platform P2-1: _remove_file on a path reported as a junction re-raises and does not chmod."""
    target = tmp_path / "junction-stand-in"
    target.mkdir()
    target.chmod(stat.S_IREAD | stat.S_IEXEC)
    before = stat.S_IMODE(os.lstat(target).st_mode)
    monkeypatch.setattr(os.path, "isjunction", lambda p: os.fspath(p) == str(target), raising=False)

    def denied(path, *a, **kw):
        raise PermissionError(13, "denied", str(path))

    monkeypatch.setattr(os, "unlink", denied)
    chmods = []
    real_chmod = os.chmod
    monkeypatch.setattr(os, "chmod", lambda p, m, *a, **kw: chmods.append(os.fspath(p)))
    try:
        with pytest.raises(PermissionError):
            storage._remove_file(target)
    finally:
        monkeypatch.setattr(os, "chmod", real_chmod)
    assert chmods == []
    assert stat.S_IMODE(os.lstat(target).st_mode) == before
    target.chmod(stat.S_IWRITE | stat.S_IREAD | stat.S_IEXEC)


def test_isjunction_error_fails_closed(tmp_path, monkeypatch):
    """P2-2: if os.path.isjunction raises, the path is treated as a link."""
    d = tmp_path / "plain"
    d.mkdir()

    def broken(path):
        raise OSError(5, "cannot read reparse data")

    monkeypatch.setattr(os.path, "isjunction", broken, raising=False)
    assert storage._is_link_or_junction(d) is True


def test_windows_directory_reparse_point_is_treated_as_a_link(tmp_path, monkeypatch):
    """P2-3: on Windows a directory reparse point that isjunction does not report is still a link."""
    d = tmp_path / "reparse-stand-in"
    d.mkdir()
    monkeypatch.setattr(os.path, "isjunction", lambda p: False, raising=False)
    monkeypatch.setattr(os, "name", "nt")
    real_lstat = os.lstat

    class FakeStat:
        def __init__(self, st):
            self.st_mode = st.st_mode
            self.st_file_attributes = 0x400

    monkeypatch.setattr(os, "lstat", lambda p, *a, **kw: FakeStat(real_lstat(p)) if os.fspath(p) == str(d) else real_lstat(p))
    assert storage._is_link_or_junction(d) is True


def test_derived_put_replaces_a_hardlink_instead_of_writing_through_it(tmp_path):
    """P2-4: a hardlink in the derived dir to an outside file must not overwrite that file."""
    from hck_worker.storage import DerivedStore, OriginalStore

    outside = tmp_path / "outside.txt"
    outside.write_bytes(b"synthetic outside content")
    originals = OriginalStore(tmp_path / "originals")
    derived = DerivedStore(tmp_path / "derived", originals)
    link = derived.root / "p1-r0.png"
    os.link(outside, link)
    assert os.lstat(outside).st_nlink == 2
    derived.put("p1-r0.png", b"derived crop bytes")
    assert outside.read_bytes() == b"synthetic outside content"
    assert link.read_bytes() == b"derived crop bytes"
    assert os.lstat(link).st_nlink == 1
    assert sorted(p.name for p in derived.root.iterdir()) == ["p1-r0.png"]
