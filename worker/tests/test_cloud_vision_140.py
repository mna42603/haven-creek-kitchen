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
    DEFAULT_BASE_URL,
    RECIPE_SCHEMA,
    CallCaps,
    CloudVisionAdapter,
    CloudVisionCapped,
    CloudVisionError,
    choose_tier,
    cloud_vision_enabled,
    escalation_decision,
    escalation_reason,
    invoke_vision_fallback,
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
    assert "readerTier" not in body
    assert "readerReason" not in body


MENU_PROMPT = (
    "Read this synthetic menu photo. Return JSON with keys: items "
    "(array of objects with name and price)."
)
MENU_SCHEMA = {"type": "object", "required": ["items"]}
MENU_JSON = json.dumps({"items": [{"name": "oat bowl", "price": "4.50"}]})
PRICE_PROMPT = (
    "Read this synthetic price sheet. Return JSON with keys: rows "
    "(array of objects with sku and price)."
)
PRICE_SCHEMA = {"type": "object", "required": ["rows"]}
PRICE_JSON = json.dumps({"rows": [{"sku": "SYN-1", "price": "1.25"}]})


def test_openrouter_is_the_default_route_and_unknown_hosts_fail_closed(monkeypatch, tmp_path):
    monkeypatch.setenv("HCK_CLOUD_VISION_ENABLED", "1")
    monkeypatch.delenv("HCK_CLOUD_VISION_BASE_URL", raising=False)
    monkeypatch.setenv("HCK_CLOUD_VISION_API_KEY", SECRET)
    monkeypatch.setenv("HCK_CLOUD_VISION_MODEL", "synthetic-vision")
    monkeypatch.setenv("HCK_STATE_DIR", str(tmp_path))
    config = load_config(state_dir=tmp_path)
    assert config is not None
    assert config.host == "openrouter.ai"
    assert config.base_url == DEFAULT_BASE_URL
    monkeypatch.setenv("HCK_CLOUD_VISION_BASE_URL", "https://vision.example.invalid/v1")
    assert load_config(state_dir=tmp_path) is None
    monkeypatch.setenv("HCK_CLOUD_VISION_ALLOWED_HOSTS", "vision.example.invalid")
    allowed = load_config(state_dir=tmp_path)
    assert allowed is not None
    assert allowed.host == "vision.example.invalid"


def test_ssrf_private_address_is_refused(tmp_path, monkeypatch):
    monkeypatch.setenv("HCK_CLOUD_VISION_ENABLED", "1")
    monkeypatch.setenv("HCK_CLOUD_VISION_BASE_URL", "https://10.0.0.8/v1")
    monkeypatch.setenv("HCK_CLOUD_VISION_ALLOWED_HOSTS", "10.0.0.8")
    monkeypatch.setenv("HCK_CLOUD_VISION_API_KEY", SECRET)
    monkeypatch.setenv("HCK_CLOUD_VISION_MODEL", "synthetic-vision")
    monkeypatch.setenv("HCK_STATE_DIR", str(tmp_path))
    adapter = CloudVisionAdapter(load_config(state_dir=tmp_path))
    with pytest.raises(CloudVisionError) as err:
        adapter.complete("Read this synthetic card.", [b"\xff\xd8fake"])
    assert err.value.code == "ssrf_refused"
    assert SECRET not in str(err.value)


def test_caps_and_spend_persist_across_restarts(tmp_path):
    clock = {"now": datetime(2026, 12, 19, tzinfo=timezone.utc)}
    path = tmp_path / "caps.json"
    first = CallCaps(path, daily_cap=2, monthly_cap=3, clock=lambda: clock["now"],
                     daily_spend_cap=0.10, monthly_spend_cap=0.20)
    first.charge(0.05)
    restarted = CallCaps(path, daily_cap=2, monthly_cap=3, clock=lambda: clock["now"],
                         daily_spend_cap=0.10, monthly_spend_cap=0.20)
    assert restarted.remaining(0.05) is True
    restarted.charge(0.05)
    again = CallCaps(path, daily_cap=2, monthly_cap=3, clock=lambda: clock["now"],
                     daily_spend_cap=0.10, monthly_spend_cap=0.20)
    with pytest.raises(CloudVisionCapped):
        again.charge(0.05)
    clock["now"] = datetime(2026, 12, 20, tzinfo=timezone.utc)
    next_day = CallCaps(path, daily_cap=2, monthly_cap=3, clock=lambda: clock["now"],
                        daily_spend_cap=0.10, monthly_spend_cap=0.20)
    next_day.charge(0.05)
    clock["now"] = datetime(2026, 12, 21, tzinfo=timezone.utc)
    month_capped = CallCaps(path, daily_cap=2, monthly_cap=3, clock=lambda: clock["now"],
                            daily_spend_cap=0.10, monthly_spend_cap=0.20)
    with pytest.raises(CloudVisionCapped):
        month_capped.charge(0.05)


def test_schema_agnostic_menu_and_price_sheet(tmp_path, monkeypatch):
    with MockVision(reply=MENU_JSON) as vision:
        enable_cloud(monkeypatch, vision.url, tmp_path)
        text = invoke_vision_fallback(MENU_PROMPT, [b"\xff\xd8menu"], schema=MENU_SCHEMA,
                                      state_dir=tmp_path)
        assert json.loads(text)["items"][0]["name"] == "oat bowl"
        sent = json.loads(vision.httpd.calls[0]["body"])
        assert sent["messages"][0]["content"][0]["text"] == MENU_PROMPT
        assert SECRET not in json.dumps(sent)
    with MockVision(reply=PRICE_JSON) as vision:
        enable_cloud(monkeypatch, vision.url, tmp_path)
        text = invoke_vision_fallback(PRICE_PROMPT, [b"\xff\xd8sheet"], schema=PRICE_SCHEMA,
                                      state_dir=tmp_path)
        assert json.loads(text)["rows"][0]["sku"] == "SYN-1"
    with MockVision(reply=RECIPE_JSON) as vision:
        enable_cloud(monkeypatch, vision.url, tmp_path)
        adapter = CloudVisionAdapter(load_config(state_dir=tmp_path))
        adapter.complete("Read this synthetic recipe.", [b"\xff\xd8recipe"], schema=RECIPE_SCHEMA)


def test_complexity_routing_fast_vs_flagship(tmp_path, monkeypatch):
    assert choose_tier("quantity_disagreement") == "fast"
    assert choose_tier("uncertainty") == "fast"
    assert choose_tier("nonsensical") == "flagship"
    assert choose_tier("parse_failed") == "flagship"
    assert choose_tier("manual") == "flagship"
    with MockVision() as vision:
        enable_cloud(monkeypatch, vision.url, tmp_path,
                     HCK_CLOUD_VISION_FAST_MODEL="synthetic-fast",
                     HCK_CLOUD_VISION_FLAGSHIP_MODEL="synthetic-flagship")
        adapter = CloudVisionAdapter(load_config(state_dir=tmp_path))
        adapter.complete("Read this synthetic card.", [b"\xff\xd8fake"], tier="fast")
        adapter.complete("Read this synthetic card.", [b"\xff\xd8fake"], tier="flagship")
        models = [json.loads(call["body"])["model"] for call in vision.httpd.calls]
        assert models == ["synthetic-fast", "synthetic-flagship"]


def test_quantity_disagreement_and_clean_local_pass(tmp_path, monkeypatch):
    recipe = {"ingredients": [{"item": "oats", "uncertain": True,
                               "review_reasons": ["Pass-1 transcription and structured quantity disagree; confirm the amount"]}],
              "steps": ["Stir."]}
    quality = {"pass2_json_status": "ok", "flagged_ratio": 1.0}
    assert escalation_reason(recipe, quality, "1 cup oats\nStir.") == "quantity_disagreement"
    clean = FakeFour(
        recipe={"title": "Local oats", "ingredients": [{"raw": "1 cup oats", "item": "oats"}], "steps": ["Stir."]},
        quality={"pipeline_version": "four-pass-1", "pass2_json_status": "ok", "ingredient_count": 1,
                 "flagged_count": 0, "flagged_ratio": 0.0, "pass3_used": True, "pass4_triggered": False,
                 "pass4_checked_count": 0, "pass4_added_flags": 0, "abstained": False, "uncertain_spans_count": 0},
        transcription="1 cup oats\nStir.",
    )
    with MockVision() as vision, MockJobServer({"s1": fixture_bytes("clean_print.jpg")}, PAGES) as srv:
        enable_cloud(monkeypatch, vision.url, tmp_path, HCK_CLOUD_VISION_AUTO="1")
        worker = make_worker(srv, tmp_path, four=clean)
        worker.run_once()
        body = posted(srv)
    assert vision.httpd.calls == []
    assert body["readerEngine"] == "local"
    monkeypatch.setenv("HCK_CLOUD_VISION_AUTO", "1")
    assert escalation_decision(reader_mode="local", recipe=clean.recipe, quality=clean.quality,
                               transcription=clean.transcription) is None


def test_automatic_escalation_records_tier_and_reason(tmp_path, monkeypatch):
    with MockVision() as vision, MockJobServer({"s1": fixture_bytes("clean_print.jpg")}, PAGES) as srv:
        enable_cloud(monkeypatch, vision.url, tmp_path, HCK_CLOUD_VISION_AUTO="1",
                     HCK_CLOUD_VISION_FAST_MODEL="synthetic-fast",
                     HCK_CLOUD_VISION_FLAGSHIP_MODEL="synthetic-flagship")
        worker = make_worker(srv, tmp_path)
        worker.run_once()
        body = posted(srv)
    assert body["readerEngine"] == "cloud_fallback"
    assert body["readerTier"] == "flagship"
    assert body["readerReason"] == "parse_failed"
    assert body["readerModel"] == "synthetic-flagship"
    sent = json.loads(vision.httpd.calls[0]["body"])
    assert sent["model"] == "synthetic-flagship"
