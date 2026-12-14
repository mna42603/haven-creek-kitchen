import os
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
