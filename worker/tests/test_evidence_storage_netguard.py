from pathlib import Path
import os
import tempfile
import socket
import stat

import pytest

from hck_worker.evidence import Evidence
from hck_worker.netguard import NetworkBlocked, loopback_only
from hck_worker.storage import DerivedStore, IntegrityError, OriginalStore, attempt_workspace, sha256_bytes


def test_abstention_never_carries_a_guess():
    e = Evidence(pageId="p1", box=[0.1, 0.1, 0.2, 0.05], raw="1/3", engine="x/1", abstain=True, reason="unreadable")
    assert e.raw is None and e.uncertain and e.abstain


def test_evidence_validation():
    with pytest.raises(ValueError):
        Evidence(pageId="p1", box=[0, 0, 1, 1], raw=None, engine="x/1")  # empty must be abstention
    with pytest.raises(ValueError):
        Evidence(pageId="p1", box=[0, 0, 1, 1], raw="a", engine="x/1", uncertain=True)  # needs reason
    with pytest.raises(ValueError):
        Evidence(pageId="p1", box=[0, 0, 1, 1], raw="a", engine="x/1", reason="looks fine")
    e = Evidence(pageId="p1", box=[-0.2, 0.5, 2, 0.9], raw="  1 cup\x07 milk\n", engine="x/1", confidence=3)
    assert e.box == [0.0, 0.5, 1.0, 0.5]
    assert e.raw == "1 cup milk" and e.confidence == 1.0


def test_originals_are_write_once_and_read_only(tmp_path):
    store = OriginalStore(tmp_path / "originals")
    data = b"synthetic original"
    digest = store.put(data)
    assert digest == sha256_bytes(data)
    path = store.path_for(digest)
    assert not (path.stat().st_mode & stat.S_IWUSR)
    assert store.put(data) == digest  # idempotent
    assert store.get(digest) == data
    with pytest.raises(IntegrityError):
        store.put(b"other bytes", expected_sha256=digest)


def test_derived_crops_live_outside_originals(tmp_path):
    originals = OriginalStore(tmp_path / "originals")
    with pytest.raises(ValueError):
        DerivedStore(tmp_path / "originals" / "crops", originals)
    derived = DerivedStore(tmp_path / "derived", originals)
    derived.put("p1-r0.png", b"crop")
    assert (tmp_path / "derived" / "p1-r0.png").exists()
    with pytest.raises(ValueError):
        derived.put("../escape.png", b"x")


def test_attempt_workspace_is_removed_even_on_failure():
    with pytest.raises(RuntimeError):
        with attempt_workspace() as d:
            (d / "page.jpg").write_bytes(b"x")
            kept = d
            raise RuntimeError("power cut")
    assert not kept.exists()


def test_netguard_blocks_external_and_allows_loopback():
    srv = socket.socket()
    srv.bind(("127.0.0.1", 0))
    srv.listen(1)
    port = srv.getsockname()[1]
    with loopback_only():
        with pytest.raises(NetworkBlocked):
            socket.create_connection(("192.0.2.10", 443), timeout=1)  # TEST-NET-1, never routed
        c = socket.create_connection(("127.0.0.1", port), timeout=1)
        c.close()
    srv.close()
    assert socket.socket.connect.__name__ == "connect"  # restored


def test_attempt_workspace_removes_read_only_originals_and_crops():
    """Regression for #43: read-only originals must not survive cleanup (Windows cannot unlink them)."""
    from hck_worker.storage import OriginalStore, remove_tree

    with attempt_workspace() as d:
        kept = d
        store = OriginalStore(d / "originals")
        digest = store.put(b"synthetic original")
        original = store.path_for(digest)
        assert not (original.stat().st_mode & stat.S_IWUSR)
        (d / "derived").mkdir()
        crop = d / "derived" / "p1-r0.png"
        crop.write_bytes(b"crop")
        os.chmod(crop, stat.S_IREAD)
    assert not kept.exists()
    assert not original.exists()

    # same check when the attempt ends in an error
    with pytest.raises(RuntimeError):
        with attempt_workspace() as d:
            kept = d
            OriginalStore(d / "originals").put(b"another synthetic original")
            raise RuntimeError("power cut")
    assert not kept.exists()

    # the fallback path used on Python < 3.12
    import hck_worker.storage as storage

    d = Path(tempfile.mkdtemp(prefix="hck-attempt-"))
    OriginalStore(d / "originals").put(b"fallback synthetic original")
    real = storage.sys_version_onexc
    storage.sys_version_onexc = lambda: False
    try:
        assert remove_tree(d) is True
    finally:
        storage.sys_version_onexc = real
    assert not d.exists()


def _simulate_windows_readonly_rule(monkeypatch):
    """Windows refuses to unlink a file that has the read-only attribute.

    Linux allows it when the directory is writable, so emulate the Windows rule to
    exercise the cleanup handler on every platform.
    """
    real_unlink, real_remove = os.unlink, os.remove

    def guard(real):
        def wrapper(path, *a, dir_fd=None, **kw):
            try:
                mode = os.stat(path, dir_fd=dir_fd).st_mode
            except OSError:
                mode = None
            if mode is not None and stat.S_ISREG(mode) and not (mode & stat.S_IWRITE):
                raise PermissionError(13, "Access is denied (simulated Windows read-only file)", str(path))
            return real(path, *a, dir_fd=dir_fd, **kw)
        return wrapper

    monkeypatch.setattr(os, "unlink", guard(real_unlink))
    monkeypatch.setattr(os, "remove", guard(real_remove))


def test_cleanup_under_simulated_windows_readonly_rule(monkeypatch):
    _simulate_windows_readonly_rule(monkeypatch)
    with attempt_workspace() as d:
        kept = d
        store = OriginalStore(d / "originals")
        original = store.path_for(store.put(b"synthetic original"))
        assert not (original.stat().st_mode & stat.S_IWRITE)
    assert not kept.exists()

    import hck_worker.storage as storage

    d = Path(tempfile.mkdtemp(prefix="hck-attempt-"))
    OriginalStore(d / "originals").put(b"fallback synthetic original")
    monkeypatch.setattr(storage, "sys_version_onexc", lambda: False)  # Python < 3.12 path
    assert storage.remove_tree(d) is True
    assert not d.exists()


def test_cleanup_failure_is_logged_without_names(monkeypatch, caplog):
    import hck_worker.storage as storage

    d = Path(tempfile.mkdtemp(prefix="hck-attempt-"))
    OriginalStore(d / "originals").put(b"synthetic original")

    def refuse(*a, **kw):
        raise PermissionError(13, "Access is denied", "secret-name")

    monkeypatch.setattr(os, "unlink", refuse)
    monkeypatch.setattr(os, "remove", refuse)
    with caplog.at_level("WARNING", logger="hck_worker.storage"):
        assert storage.remove_tree(d) is False
    assert "secret-name" not in caplog.text and d.name not in caplog.text
    monkeypatch.undo()
    storage.remove_tree(d)



# ------------------------------------------------------------ #56 symlinks
def _symlink_or_skip(target, link, target_is_directory=False):
    try:
        os.symlink(target, link, target_is_directory=target_is_directory)
    except (OSError, NotImplementedError) as exc:
        if os.environ.get("CI"):
            # In CI a missing symlink right must not hide the symlink test (#62 N4).
            pytest.fail(f"symlinks cannot be created in CI ({type(exc).__name__})")
        pytest.skip(f"symlinks cannot be created here ({type(exc).__name__})")


def test_cleanup_retry_never_chmods_through_a_symlink(tmp_path, monkeypatch):
    import hck_worker.storage as storage

    outside = tmp_path / "outside-readonly.txt"
    outside.write_bytes(b"synthetic outside file")
    outside.chmod(stat.S_IRUSR | stat.S_IRGRP)
    before = stat.S_IMODE(os.lstat(outside).st_mode)
    d = tmp_path / "hck-attempt-symlink"
    d.mkdir()
    link = d / "link-to-outside"
    _symlink_or_skip(outside, link)

    # Directly exercise the retry handler as rmtree would call it on a PermissionError.
    calls = []
    with pytest.raises(PermissionError):
        storage._clear_readonly_and_retry(lambda p: calls.append(p), str(link), PermissionError(13, "denied"))
    assert calls == []
    assert stat.S_IMODE(os.lstat(outside).st_mode) == before

    # And through remove_tree with the Windows read-only rule simulated. The link may be
    # removed or left behind, but the outside file's mode must not change.
    _simulate_windows_readonly_rule(monkeypatch)
    storage.remove_tree(d)
    monkeypatch.undo()
    assert stat.S_IMODE(os.lstat(outside).st_mode) == before
    assert outside.read_bytes() == b"synthetic outside file"
    storage.remove_tree(d)


def test_cleanup_retry_only_adds_the_write_bit(tmp_path):
    import hck_worker.storage as storage

    f = tmp_path / "readonly-with-group-read"
    f.write_bytes(b"x")
    f.chmod(stat.S_IRUSR | stat.S_IRGRP | stat.S_IROTH)
    before = stat.S_IMODE(os.lstat(f).st_mode)
    seen = []
    storage._clear_readonly_and_retry(lambda p: seen.append(stat.S_IMODE(os.lstat(p).st_mode)), str(f),
                                      PermissionError(13, "denied"))
    assert len(seen) == 1
    assert seen[0] & stat.S_IWRITE, "write bit added"
    assert seen[0] & before == before, "no existing permission bit removed"
    if os.name != "nt":
        # Windows chmod only toggles the read-only attribute and reports 0o666 once writable.
        assert seen[0] == before | stat.S_IWRITE
