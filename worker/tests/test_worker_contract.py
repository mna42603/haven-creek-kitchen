"""Worker against a loopback mock of the proposed #21 contract."""
import json
import tempfile
from pathlib import Path

import pytest

from hck_worker.client import AuthError, JobClient
from hck_worker.engines.mock import ScriptedRegionEngine
from hck_worker.worker import Worker

from .conftest import fixture_bytes
from .mock_server import TOKEN, MockJobServer

PAGES = [{"id": "p1", "sourceId": "s1", "index": 0, "side": "front", "rotation": 0, "crop": [0, 0, 1, 1]}]


class PowerCut(BaseException):
    """Simulates the desktop shutting down (not caught by the worker)."""


def server(**kw):
    return MockJobServer({"s1": fixture_bytes("clean_print.jpg")}, PAGES, **kw)


def make_worker(srv, state, **kw):
    engine = ScriptedRegionEngine(["Buttermilk Biscuits", "2 cups all-purpose flour", "1 tbsp baking powder", "1/2 tsp salt",
                                   "6 tbsp cold butter", "3/4 cup buttermilk", "Bake at 450 F for 12 minutes."])
    return Worker(JobClient(srv.url, TOKEN), state, region_engines=[engine], clock=srv.clock, **kw)


@pytest.fixture
def attempt_tmp(tmp_path, monkeypatch):
    """Give this test its own temp root so concurrent suites cannot interfere (#43)."""
    root = tmp_path / "attempts"
    root.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(root))
    for var in ("TMPDIR", "TEMP", "TMP"):
        monkeypatch.setenv(var, str(root))
    return root


def attempt_dirs(root):
    return set(Path(root).glob("hck-attempt-*"))


def test_happy_path_posts_one_result_with_evidence(tmp_path, attempt_tmp):
    before = attempt_dirs(attempt_tmp)
    with server() as srv:
        w = make_worker(srv, tmp_path)
        assert w.run_once() == "result:200"
        assert len(srv.accepted) == 1
        body = srv.accepted[0]
        assert body["lease"] == "lease-1" and body["version"] == 2 and body["hashes"] == [srv.pages[0]["sha256"]]
        assert body["pipeline"] == "v1" and body["resultId"]
        lines = [e for e in body["evidence"] if e["kind"] == "line"]
        assert [e["raw"] for e in lines][1] == "2 cups all-purpose flour"
        assert all(len(e["box"]) == 4 and all(0 <= v <= 1 for v in e["box"]) for e in body["evidence"])
        assert w.run_once() == "idle"
    assert attempt_dirs(attempt_tmp) == before  # temp originals/crops cleared
    assert not list((tmp_path / "journal").glob("*.json"))


def test_bad_token_stops_without_retry_loop(tmp_path):
    with server() as srv:
        w = Worker(JobClient(srv.url, "wrong"), tmp_path, clock=srv.clock)
        with pytest.raises(AuthError):
            w.run_once()
        w.run_forever(sleep=lambda s: pytest.fail("should not sleep-retry on 401"))
        assert len(srv.log) == 2


def test_hash_mismatch_reports_error_not_evidence(tmp_path):
    with server() as srv:
        srv.sources["s1"] = b"tampered or truncated bytes"  # differs from the leased sha256
        w = make_worker(srv, tmp_path)
        assert w.run_once() == "result:200"
        body = srv.accepted[0]
        assert body["error"] is True and body["code"] == "hash_mismatch" and body["retryable"] is True
        assert "evidence" not in body


def test_power_cut_after_journal_recovers_without_duplicates(tmp_path):
    with server() as srv:
        w = make_worker(srv, tmp_path, hooks={"after_journal": lambda job: (_ for _ in ()).throw(PowerCut())})
        with pytest.raises(PowerCut):
            w.run_once()
        assert srv.accepted == []
        journal = list((tmp_path / "journal").glob("*.json"))
        assert len(journal) == 1 and TOKEN not in journal[0].read_text()
        saved = json.loads(journal[0].read_text())["body"]
        # desktop restarts
        w2 = make_worker(srv, tmp_path)
        assert w2.recover() == [("j1", 200)]
        assert len(srv.accepted) == 1 and srv.accepted[0] == saved
        # a duplicate delivery of the same result is harmless
        assert w2.client.post_result("j1", saved).status == 200
        assert len(srv.accepted) == 1
        assert w2.run_once() == "idle"


def test_power_cut_mid_recognition_retries_after_lease_expiry(tmp_path):
    with server() as srv:
        w = make_worker(srv, tmp_path, hooks={"after_page": lambda job, page: (_ for _ in ()).throw(PowerCut())})
        with pytest.raises(PowerCut):
            w.run_once()
        assert not list((tmp_path / "journal").glob("*.json"))
        w2 = make_worker(srv, tmp_path)
        assert w2.run_once() == "idle"  # lease still held
        srv.advance(300_001)
        assert w2.run_once() == "result:200"
        assert len(srv.accepted) == 1 and srv.accepted[0]["lease"] == "lease-2"


def test_lease_expiring_during_recognition_is_not_posted(tmp_path):
        with server(heartbeat=False, progress=False) as srv:
            w = make_worker(srv, tmp_path, hooks={"after_page": lambda job, page: srv.advance(290_000)})
            assert w.run_once() == "result:None"
        assert srv.accepted == [] and not [p for p in srv.log if p[1].endswith("/result")]


def test_stale_result_from_old_lease_is_rejected(tmp_path):
    with server() as srv:
        w = make_worker(srv, tmp_path, hooks={"after_journal": lambda job: (_ for _ in ()).throw(PowerCut())})
        with pytest.raises(PowerCut):
            w.run_once()
        srv.advance(300_001)
        fresh = make_worker(srv, tmp_path / "other-desktop")
        assert fresh.run_once() == "result:200"  # attempt 2 completes first
        assert make_worker(srv, tmp_path).recover() == [("j1", 409)]  # late replay of attempt 1
        assert len(srv.accepted) == 1 and not list((tmp_path / "journal").glob("*.json"))


def test_heartbeat_extends_lease(tmp_path):
    with server() as srv:
        job = srv and JobClient(srv.url, TOKEN).lease("t", ["v1"])
        srv.advance(200_000)
        new = JobClient(srv.url, TOKEN).heartbeat(job["id"], job["lease"])
        assert new == srv.now_ms + 300_000
    with server(heartbeat=False) as srv:
        job = JobClient(srv.url, TOKEN).lease("t", ["v1"])
        assert JobClient(srv.url, TOKEN).heartbeat(job["id"], job["lease"]) is None


def test_client_refuses_insecure_or_credentialed_urls():
    # TEST-NET-1 literal: the client pins named hosts at startup (#41), and CI runners do not resolve names.
    for url in ["http://family.example.com", "https://user:pw@192.0.2.10", "https://192.0.2.10/?t=1"]:
        with pytest.raises(ValueError):
            JobClient(url, "t")
    with pytest.raises(ValueError):
        JobClient("https://192.0.2.10", "")
    assert "redacted" in repr(JobClient("https://192.0.2.10", "secret-value"))
    assert "secret-value" not in repr(JobClient("https://192.0.2.10", "secret-value"))


def test_replay_after_restart_is_byte_identical_including_key_order(tmp_path):
    with server() as srv:
        posted = []
        original = None
        w = make_worker(srv, tmp_path, hooks={"after_journal": lambda job: (_ for _ in ()).throw(PowerCut())})
        with pytest.raises(PowerCut):
            w.run_once()
        first = json.loads(next((tmp_path / "journal").glob("*.json")).read_text())["body"]
        w2 = make_worker(srv, tmp_path)
        assert w2.recover() == [("j1", 200)]
        assert list(srv.accepted[0].keys()) == list(first.keys())
        assert json.dumps(srv.accepted[0]) == json.dumps(first)


def test_oversized_result_is_not_sent(tmp_path):
    with server() as srv:
        client = JobClient(srv.url, TOKEN, max_result_bytes=10)
        r = client.post_result("j1", {"lease": "x", "evidence": [{"raw": "1/2 cup"}]})
        assert r.status == 413
        assert not [p for p in srv.log if p[1].endswith("/result")]
