"""Worker stage reports for live scan progress."""
from hck_worker.client import JobClient
from hck_worker.pipeline import verify_quantities

from .mock_server import TOKEN
from .test_worker_contract import PAGES, make_worker, server


def test_worker_reports_reading_structuring_and_verifying(tmp_path):
    with server() as srv:
        w = make_worker(srv, tmp_path)
        assert w.run_once() == "result:200"
        stages = [p.get("stage") for p in srv.progress if p.get("stage")]
        assert "reading_pages" in stages
        assert stages.index("reading_pages") < stages.index("structuring") < stages.index("verifying")
        reading = next(p for p in srv.progress if p.get("stage") == "reading_pages")
        assert reading["page"] == 1 and reading["totalPages"] == 1
        assert TOKEN not in str(srv.progress)


def test_progress_falls_back_when_server_lacks_progress_route(tmp_path):
    with server(progress=False) as srv:
        w = make_worker(srv, tmp_path)
        assert w.run_once() == "result:200"
        assert any(path.endswith("/progress") and status == 404 for _, path, status in srv.log)
        assert any(path.endswith("/heartbeat") and status == 200 for _, path, status in srv.log)
        stages = [p.get("stage") for p in srv.progress if p.get("stage")]
        assert "reading_pages" in stages and "verifying" in stages


def test_heartbeat_404_still_completes_the_job(tmp_path):
    with server(heartbeat=False, progress=False) as srv:
        w = make_worker(srv, tmp_path)
        assert w.run_once() == "result:200"
        assert len(srv.accepted) == 1


def test_failed_read_still_reports_stages_then_error(tmp_path):
    with server() as srv:
        srv.sources["s1"] = b"tampered or truncated bytes"
        w = make_worker(srv, tmp_path)
        assert w.run_once() == "result:200"
        assert srv.accepted[0]["error"] is True
        assert any(p.get("stage") == "reading_pages" for p in srv.progress)


def test_verify_quantities_counts_readable_lines_without_changing_them():
    evidence = [{"raw": "1/2 cup oats"}, {"raw": None, "abstain": True}, {"raw": "salt"}]
    assert verify_quantities(evidence) == 2
    assert evidence[0]["raw"] == "1/2 cup oats"


def test_client_progress_uses_heartbeat_when_progress_missing():
    with server(progress=False) as srv:
        job = JobClient(srv.url, TOKEN).lease("t", ["v1"])
        expires = JobClient(srv.url, TOKEN).heartbeat(job["id"], job["lease"], {"stage": "structuring"})
        assert expires == srv.now_ms + 300_000
        assert srv.progress[-1]["stage"] == "structuring"
