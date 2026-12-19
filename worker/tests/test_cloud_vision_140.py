"""Synthetic tests for optional cloud vision fallback (#140)."""
from __future__ import annotations

import json
import logging
import socket
import threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from hck_worker.client import JobClient
from hck_worker.cloud_vision import (
    CallCaps,
    CloudVisionAdapter,
    CloudVisionCapped,
    CloudVisionError,
    cloud_vision_enabled,
    is_tough_result,
    load_config,
    should_escalate,
    validate_base_url,
)
from hck_worker.netguard import NetworkBlocked, loopback_only
from hck_worker.worker import Worker

from .mock_server import TOKEN, MockJobServer
from .conftest import fixture_bytes

PAGES = [{"id": "p1", "sourceId": "s1", "index": 0, "side": "front", "rotation": 0, "crop": [0, 0, 1, 1]}]
SECRET = "synthetic-cloud-key-not-real"
RECIPE_JSON = json.dumps({
    "title": "Oat bowl",
    "yield": "1 bowl",
    "oven_temp_f": None,
    "ingredients": [{"raw": "1 cup oats", "quantity": "1", "unit": "cup", "item": "oats",
                     "notes": None, "component": "main", "uncertain": False}],
    "steps": ["Stir."],
    "uncertain_spans": [],
    "abstained": False,
})


class FakeFour:
    def __init__(self, recipe=None, quality=None, transcription="[?] [?]\n[?]"):
        self.recipe = recipe or {"title": None, "ingredients": [], "steps": [], "abstained": True}
        self.quality = quality or {
            "pipeline_version": "four-pass-1", "pass2_json_status": "failed",
            "ingredient_count": 0, "flagged_count": 0, "flagged_ratio": 0.0,
            "pass3_used": False, "pass4_triggered": False, "pass4_checked_count": 0,
            "pass4_added_flags": 0, "abstained": True, "uncertain_spans_count": 0,
        }
        self.transcription = transcription

    def read(self, pages, on_progress=None, keep_lease=None):
        page_id = pages[0]["id"]
        return {
            "transcription": self.transcription,
            "recipe": self.recipe,
            "quality": self.quality,
            "evidence": [{
                "pageId": page_id, "box": [0, 0, 1, 1], "raw": None, "alternatives": [],
                "engine": "four-pass/four-pass-1", "uncertain": True, "reason": "no_engine_reading",
                "abstain": True, "kind": "line",
            }],
            "engines": [{"name": "ollama", "version": "local-model"}],
        }


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length)
        self.server.calls.append({
            "path": self.path,
            "auth": self.headers.get("Authorization"),
            "body": body,
        })
        if self.server.mode == "redirect":
            self.send_response(302)
            self.send_header("Location", "https://evil.example.invalid/steal")
            self.end_headers()
            return
        if self.server.mode == "slow":
            threading.Event().wait(self.server.delay)
        if self.server.mode == "error":
            self.send_response(500)
            self.end_headers()
            self.wfile.write(b'{"error":"no"}')
            return
        payload = json.dumps({
            "choices": [{"message": {"role": "assistant", "content": self.server.reply}}],
        }).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


class MockVision:
    def __init__(self, reply=RECIPE_JSON, mode="ok", delay=0):
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self.httpd.calls = []
        self.httpd.reply = reply
        self.httpd.mode = mode
        self.httpd.delay = delay
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    @property
    def url(self):
        return f"http://127.0.0.1:{self.httpd.server_address[1]}/v1"

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()


def enable_cloud(monkeypatch, url, tmp_path, **extra):
    monkeypatch.setenv("HCK_CLOUD_VISION_ENABLED", "1")
    monkeypatch.setenv("HCK_CLOUD_VISION_BASE_URL", url)
    monkeypatch.setenv("HCK_CLOUD_VISION_API_KEY", SECRET)
    monkeypatch.setenv("HCK_CLOUD_VISION_MODEL", "synthetic-vision")
    monkeypatch.setenv("HCK_CLOUD_VISION_ALLOW_HTTP", "1")
    monkeypatch.setenv("HCK_STATE_DIR", str(tmp_path))
    for key, value in extra.items():
        monkeypatch.setenv(key, str(value))


def make_worker(srv, state, four=None):
    return Worker(JobClient(srv.url, TOKEN), state, four_pass=four or FakeFour(), clock=srv.clock)


def posted(srv):
    assert srv.accepted, "worker posted no result"
    return srv.accepted[-1]


def test_default_off_makes_zero_cloud_calls_and_keeps_netguard_closed(tmp_path, monkeypatch):
    monkeypatch.delenv("HCK_CLOUD_VISION_ENABLED", raising=False)
    monkeypatch.delenv("HCK_CLOUD_VISION_AUTO", raising=False)
    assert cloud_vision_enabled() is False
    assert load_config() is None
    called = {"n": 0}

    def boom(*_a, **_k):
        called["n"] += 1
        raise AssertionError("cloud adapter must not run when disabled")

    monkeypatch.setattr(CloudVisionAdapter, "complete", boom)
    with MockJobServer({"s1": fixture_bytes("clean_print.jpg")}, PAGES) as srv:
        worker = make_worker(srv, tmp_path)
        assert worker.run_once().startswith("result:")
        body = posted(srv)
    assert called["n"] == 0
    assert body["readerEngine"] == "local"
    assert should_escalate(reader_mode="cloud_fallback", recipe={"ingredients": [], "steps": []},
                           quality={"pass2_json_status": "failed"}, transcription="[?]") is False
    with loopback_only():
        sock = socket.socket()
        try:
            with pytest.raises(NetworkBlocked):
                sock.connect(("192.0.2.10", 443))
        finally:
            sock.close()


def test_https_and_no_redirect_url_validation():
    assert validate_base_url("https://vision.example.invalid/v1")[0] == "https"
    for bad in (
        "http://vision.example.invalid/v1",
        "https://user:pass@vision.example.invalid/v1",
        "https://vision.example.invalid/v1?x=1",
        "https://vision.example.invalid/v1#frag",
        "https://vision.example.invalid/v1/../secret",
        "ftp://vision.example.invalid/v1",
    ):
        with pytest.raises(CloudVisionError):
            validate_base_url(bad)
    scheme, host, port, path = validate_base_url("http://127.0.0.1:9/v1", allow_http=True)
    assert (scheme, host, port, path) == ("http", "127.0.0.1", 9, "/v1")
    with pytest.raises(CloudVisionError):
        validate_base_url("http://127.0.0.1:9/v1", allow_http=False)


def test_daily_and_monthly_caps_fail_closed(tmp_path):
    clock = {"now": datetime(2026, 12, 19, tzinfo=timezone.utc)}
    caps = CallCaps(tmp_path / "caps.json", daily_cap=1, monthly_cap=2, clock=lambda: clock["now"])
    caps.charge()
    with pytest.raises(CloudVisionCapped):
        caps.charge()
    clock["now"] = datetime(2026, 12, 20, tzinfo=timezone.utc)
    caps.charge()
    clock["now"] = datetime(2026, 12, 21, tzinfo=timezone.utc)
    with pytest.raises(CloudVisionCapped):
        caps.charge()


def test_timeout_and_error_do_not_leak_api_key(tmp_path, monkeypatch, caplog):
    caplog.set_level(logging.WARNING)
    with MockVision(mode="error") as vision:
        enable_cloud(monkeypatch, vision.url, tmp_path, HCK_CLOUD_VISION_TIMEOUT_S="2")
        adapter = CloudVisionAdapter(load_config(state_dir=tmp_path))
        with pytest.raises(CloudVisionError) as err:
            adapter.complete("Read this synthetic card.", [b"\xff\xd8fake"])
        assert SECRET not in str(err.value)
        assert SECRET not in repr(adapter.config)
        assert SECRET not in caplog.text
        assert b"fake" not in caplog.text.encode()
    with MockVision(mode="slow", delay=2) as vision:
        enable_cloud(monkeypatch, vision.url, tmp_path, HCK_CLOUD_VISION_TIMEOUT_S="0.2")
        adapter = CloudVisionAdapter(load_config(state_dir=tmp_path))
        with pytest.raises(CloudVisionError) as err:
            adapter.complete("Read this synthetic card.", [b"\xff\xd8fake"])
        assert SECRET not in str(err.value)


def test_redirects_are_refused(tmp_path, monkeypatch):
    with MockVision(mode="redirect") as vision:
        enable_cloud(monkeypatch, vision.url, tmp_path)
        adapter = CloudVisionAdapter(load_config(state_dir=tmp_path))
        with pytest.raises(CloudVisionError) as err:
            adapter.complete("Read this synthetic card.", [b"\xff\xd8fake"])
        assert err.value.code == "redirect_refused"


def test_tough_card_detection_and_auto_flag():
    assert is_tough_result({"ingredients": [], "steps": []}, {"pass2_json_status": "ok"}, "ok")
    assert is_tough_result({"ingredients": [{"item": "oats"}], "steps": ["Stir."]},
                           {"pass2_json_status": "failed"}, "1 cup oats")
    assert is_tough_result({"ingredients": [{"item": "oats"}], "steps": ["Stir."]},
                           {"pass2_json_status": "ok"}, "[?]\n[?]\n[?]", threshold=0.35)
    assert not is_tough_result(
        {"ingredients": [{"item": "oats"}], "steps": ["Stir."]},
        {"pass2_json_status": "ok"},
        "1 cup oats\nStir.",
        threshold=0.35,
    )


def test_automatic_tough_card_escalation(tmp_path, monkeypatch):
    with MockVision() as vision, MockJobServer({"s1": fixture_bytes("clean_print.jpg")}, PAGES) as srv:
        enable_cloud(monkeypatch, vision.url, tmp_path, HCK_CLOUD_VISION_AUTO="1")
        worker = make_worker(srv, tmp_path)
        worker.run_once()
        body = posted(srv)
    assert vision.httpd.calls, "expected one cloud call"
    assert SECRET not in json.dumps(body)
    assert body["readerEngine"] == "cloud_fallback"
    assert body["readerModel"] == "synthetic-vision"
    assert body["recipe"]["title"] == "Oat bowl"


def test_manual_cloud_fallback_job(tmp_path, monkeypatch):
    clean = FakeFour(
        recipe={"title": "Local oats", "ingredients": [{"raw": "1 cup oats", "item": "oats"}], "steps": ["Stir."]},
        quality={"pipeline_version": "four-pass-1", "pass2_json_status": "ok", "ingredient_count": 1,
                 "flagged_count": 0, "flagged_ratio": 0.0, "pass3_used": True, "pass4_triggered": False,
                 "pass4_checked_count": 0, "pass4_added_flags": 0, "abstained": False, "uncertain_spans_count": 0},
        transcription="1 cup oats\nStir.",
    )
    with MockVision() as vision, MockJobServer({"s1": fixture_bytes("clean_print.jpg")}, PAGES) as srv:
        enable_cloud(monkeypatch, vision.url, tmp_path)
        worker = make_worker(srv, tmp_path, four=clean)
        real_lease = worker.client.lease

        def marked(worker_id, pipelines):
            job = real_lease(worker_id, pipelines)
            if job:
                job["readerMode"] = "cloud_fallback"
            return job

        worker.client.lease = marked
        worker.run_once()
        body = posted(srv)
    assert body["readerEngine"] == "cloud_fallback"
    assert body["recipe"]["ingredients"][0]["item"] == "oats"


def test_capped_cloud_keeps_local_result(tmp_path, monkeypatch):
    with MockVision() as vision, MockJobServer({"s1": fixture_bytes("clean_print.jpg")}, PAGES) as srv:
        enable_cloud(monkeypatch, vision.url, tmp_path, HCK_CLOUD_VISION_AUTO="1",
                     HCK_CLOUD_VISION_DAILY_CAP="0")
        worker = make_worker(srv, tmp_path)
        worker.run_once()
        body = posted(srv)
    assert vision.httpd.calls == []
    assert body["readerEngine"] == "local"


def test_metadata_records_local_engine_by_default(tmp_path, monkeypatch):
    monkeypatch.delenv("HCK_CLOUD_VISION_ENABLED", raising=False)
    clean = FakeFour(
        recipe={"title": "Local oats", "ingredients": [{"raw": "1 cup oats", "item": "oats"}], "steps": ["Stir."]},
        quality={"pipeline_version": "four-pass-1", "pass2_json_status": "ok", "ingredient_count": 1,
                 "flagged_count": 0, "flagged_ratio": 0.0, "pass3_used": True, "pass4_triggered": False,
                 "pass4_checked_count": 0, "pass4_added_flags": 0, "abstained": False, "uncertain_spans_count": 0},
        transcription="1 cup oats\nStir.",
    )
    with MockJobServer({"s1": fixture_bytes("clean_print.jpg")}, PAGES) as srv:
        worker = make_worker(srv, tmp_path, four=clean)
        worker.run_once()
        body = posted(srv)
    assert body["readerEngine"] == "local"
    assert body.get("readerModel") == "local-model"
