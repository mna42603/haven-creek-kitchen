"""Desktop pilot vision reader: availability check and clean fallback (#92)."""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
import pytest

from hck_worker import __main__ as main_mod
from hck_worker.engines.base import RawRead
from hck_worker.engines.ollama_vision import vision_model_status
from hck_worker.pipeline import process_image
from hck_worker.preprocess import decode_image

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"


class TagsServer:
    def __init__(self, models, status=200):
        self.models, self.status, self.paths = models, status, []
        outer = self

        class H(BaseHTTPRequestHandler):
            def do_GET(self):
                outer.paths.append(self.path)
                body = json.dumps({"models": [{"name": n, "model": n} for n in outer.models]}).encode()
                self.send_response(outer.status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *a):
                pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def closed_port_url():
    srv = TagsServer([])
    url = srv.url
    srv.close()
    return url


def test_status_ready_when_model_installed():
    srv = TagsServer(["qwen3-vl:2b", "qwen3-vl:2b-instruct"])
    try:
        assert vision_model_status("qwen3-vl:2b-instruct", srv.url) == "ready"
        assert srv.paths == ["/api/tags"]
    finally:
        srv.close()


def test_status_not_installed_when_only_other_models():
    srv = TagsServer(["qwen3-vl:2b"])
    try:
        assert vision_model_status("qwen3-vl:2b-instruct", srv.url) == "not_installed"
    finally:
        srv.close()


def test_status_not_running_when_ollama_is_down():
    assert vision_model_status("qwen3-vl:2b-instruct", closed_port_url()) == "not_running"


def test_status_not_running_for_non_loopback_endpoint():
    assert vision_model_status("qwen3-vl:2b-instruct", "http://192.0.2.10:11434") == "not_running"


def engines_with(monkeypatch, status):
    monkeypatch.setenv("HCK_ENGINES", "paddle,ollama")
    import hck_worker.engines.ollama_vision as ov
    import hck_worker.engines.paddle as pd

    monkeypatch.setattr(ov, "vision_model_status", lambda model: status)

    class FakePaddle:
        name, version = "paddleocr", "test"

    monkeypatch.setattr(pd, "PaddleEngine", FakePaddle)
    return main_mod.build_engines()


def test_build_engines_adds_vision_when_ready(monkeypatch):
    page, region = engines_with(monkeypatch, "ready")
    assert [e.name for e in page] == ["paddleocr"]
    assert [e.name for e in region] == ["ollama"]


@pytest.mark.parametrize("status,words", [
    ("not_running", "Ollama is not running"),
    ("not_installed", "is not installed"),
])
def test_build_engines_falls_back_with_plain_message(monkeypatch, capsys, status, words):
    page, region = engines_with(monkeypatch, status)
    assert [e.name for e in page] == ["paddleocr"]
    assert region == []
    err = capsys.readouterr().err
    assert "Private reader skipped" in err and words in words and words in err
    assert "text reader only" in err


class FailingRegion:
    name, version = "ollama", "test"

    def __init__(self):
        self.calls = 0

    def read_region(self, rgb):
        self.calls += 1
        raise ConnectionRefusedError("synthetic: Ollama stopped")


class GoodRegion:
    name, version = "mock-region", "1"

    def read_region(self, rgb):
        return RawRead((0, 0, 1, 1), "synthetic line", None, False)


def test_region_engine_failure_does_not_fail_the_page():
    rgb = decode_image((FIXTURES / "clean_print.jpg").read_bytes())
    baseline = process_image(rgb, "p1", region_engines=[GoodRegion()])
    failing = FailingRegion()
    result = process_image(rgb, "p1", region_engines=[failing])
    assert failing.calls == 1, "a failed engine is not called again for every line"
    lines = [e for e in result.evidence if e.kind == "line"]
    assert len(lines) == len([e for e in baseline.evidence if e.kind == "line"])
    assert all(e.raw is None and e.abstain for e in lines), "no reading from the failed engine, never a guess"


class PageStub:
    name, version = "paddleocr", "test"

    def __init__(self, regions):
        self.regions = regions

    def read_page(self, rgb):
        return [RawRead(tuple(r.box), r.text, 0.99) for r in self.regions]


def test_other_engine_reading_survives_region_engine_failure():
    rgb = decode_image((FIXTURES / "clean_print.jpg").read_bytes())
    good = process_image(rgb, "p1", region_engines=[GoodRegion()])
    page = PageStub([e for e in good.evidence if e.kind == "line"])
    # Page reads carry boxes in working pixels; reuse the segmented line boxes from a first pass.
    from hck_worker.engines.base import RawRead as RR
    regions = []
    for e in page.regions:
        x, y, w, h = e.box
        regions.append(RR((x * rgb.shape[1], y * rgb.shape[0], w * rgb.shape[1], h * rgb.shape[0]), "synthetic line", 0.99))
    page.regions = regions
    failing = FailingRegion()
    result = process_image(rgb, "p1", page_engines=[page], region_engines=[failing])
    assert failing.calls == 1
    lines = [e for e in result.evidence if e.kind == "line"]
    assert lines and sum(e.raw == "synthetic line" for e in lines) >= len(lines) // 2


def test_long_read_extends_the_lease(monkeypatch, tmp_path):
    """Each finished region can extend the lease, at most once a minute (#92)."""
    import hck_worker.worker as wm

    calls = []

    class Client:
        def heartbeat(self, job_id, lease):
            calls.append((job_id, lease))
            return 999

    clock = {"t": 1000.0}
    monkeypatch.setattr(wm.time, "monotonic", lambda: clock["t"])
    w = wm.Worker(Client(), tmp_path)
    job = {"id": "j1", "lease": "L", "expires": 1}
    progress = w._keep_lease(job)
    progress()
    assert calls == [] and job["expires"] == 1
    clock["t"] += 61
    progress()
    progress()
    assert calls == [("j1", "L")] and job["expires"] == 999


def test_pipeline_reports_progress_per_region():
    rgb = decode_image((FIXTURES / "clean_print.jpg").read_bytes())
    seen = []
    result = process_image(rgb, "p1", region_engines=[GoodRegion()], on_progress=lambda: seen.append(1))
    lines = [e for e in result.evidence if e.kind == "line"]
    assert len(seen) == len(lines) > 0


class RawServer:
    """Loopback server answering /api/tags with a fixed raw body, or hanging."""

    def __init__(self, body=b"", hang=0.0):
        self.body, self.hang = body, hang
        outer = self

        class H(BaseHTTPRequestHandler):
            def do_GET(self):
                if outer.hang:
                    time.sleep(outer.hang)
                try:
                    self.send_response(200)
                    self.send_header("Content-Length", str(len(outer.body)))
                    self.end_headers()
                    self.wfile.write(outer.body)
                except OSError:
                    pass

            def log_message(self, *a):
                pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.httpd.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


import time


@pytest.mark.parametrize("body", [
    b'{"models": [{"name": "qwen3-vl:2b-instruct"',  # truncated JSON
    b'<html>not json</html>',
    b'\xff\xfe\x00',
    b'{"models": 5}',
    b'{"models": {"name": "qwen3-vl:2b-instruct"}}',
    b'["qwen3-vl:2b-instruct"]',
    b'null',
])
def test_status_unexpected_reply_falls_back(body):
    srv = RawServer(body)
    try:
        assert vision_model_status("qwen3-vl:2b-instruct", srv.url) == "not_running"
    finally:
        srv.close()


def test_status_timeout_falls_back():
    srv = RawServer(b'{"models": []}', hang=2.0)
    try:
        t0 = time.monotonic()
        assert vision_model_status("qwen3-vl:2b-instruct", srv.url, timeout=0.3) == "not_running"
        assert time.monotonic() - t0 < 1.8
    finally:
        srv.close()


def test_unexpected_reply_prints_private_reader_skipped(monkeypatch, capsys):
    monkeypatch.setenv("HCK_ENGINES", "paddle,ollama")
    import hck_worker.engines.ollama_vision as ov
    import hck_worker.engines.paddle as pd

    srv = RawServer(b'not json')
    monkeypatch.setattr(ov, "vision_model_status",
                        lambda model: vision_model_status(model, srv.url))

    class FakePaddle:
        name, version = "paddleocr", "test"

    monkeypatch.setattr(pd, "PaddleEngine", FakePaddle)
    try:
        page, region = main_mod.build_engines()
    finally:
        srv.close()
    assert [e.name for e in page] == ["paddleocr"] and region == []
    assert "Private reader skipped: Ollama is not running on this PC" in capsys.readouterr().err


def test_failed_vision_engine_is_marked_in_result_engines(tmp_path):
    from hck_worker.worker import Worker

    class Page:
        name, version = "paddleocr", "test"

        def read_page(self, rgb):
            return []

    w = Worker(None, tmp_path, page_engines=[Page()], region_engines=[FailingRegion()])
    rgb = decode_image((FIXTURES / "clean_print.jpg").read_bytes())
    result = process_image(rgb, "p1", page_engines=[Page()], region_engines=w.region_engines)
    assert result.failed_engines == ["ollama"]
    w._failed_engines = set(result.failed_engines)
    engines = w._engines()
    assert {"name": "ollama", "version": "test", "failed": True} in engines
    assert {"name": "paddleocr", "version": "test"} in engines


def test_working_vision_engine_is_not_marked_failed():
    rgb = decode_image((FIXTURES / "clean_print.jpg").read_bytes())
    result = process_image(rgb, "p1", region_engines=[GoodRegion()])
    assert result.failed_engines == []
