"""Idle poll cap and in-job heartbeat so a healthy reader stays online (#157)."""
from __future__ import annotations

import random
import threading
import time

from hck_worker.client import ClientError, JobClient
from hck_worker.worker import (
    DEFAULT_HEARTBEAT_INTERVAL_S,
    ERROR_BACKOFF_CAP_S,
    HEARTBEAT_THREAD_NAME,
    IDLE_POLL_CAP_S,
    IDLE_POLL_MAX_SLEEP_S,
    Backoff,
    Worker,
)

from .mock_server import TOKEN
from .test_worker_contract import make_worker, server

ONLINE_MS = 90_000  # family/captures/progress.js; do not raise this here.


def _heartbeat_threads():
    return [t for t in threading.enumerate() if t.name == HEARTBEAT_THREAD_NAME]


def _slow_four_pass(hold_s: float, error: BaseException | None = None):
    class SlowFour:
        def read(self, pages, on_progress=None, keep_lease=None):
            if on_progress:
                on_progress("reading_pages", 1, len(pages) or 1)
            time.sleep(hold_s)
            if error is not None:
                raise error
            page_id = pages[0]["id"]
            return {
                "transcription": "synthetic oats",
                "recipe": {
                    "title": "Oat bowl",
                    "yield": "1 bowl",
                    "oven_temp_f": None,
                    "ingredients": [{"raw": "1 cup oats", "quantity": "1", "unit": "cup",
                                     "item": "oats", "notes": None, "component": "main",
                                     "uncertain": False}],
                    "steps": ["Stir."],
                    "uncertain_spans": [],
                    "abstained": False,
                },
                "quality": {
                    "pipeline_version": "four-pass-1", "pass2_json_status": "ok",
                    "ingredient_count": 1, "flagged_count": 0, "flagged_ratio": 0.0,
                    "pass3_used": False, "pass4_triggered": False, "pass4_checked_count": 0,
                    "pass4_added_flags": 0, "abstained": False, "uncertain_spans_count": 0,
                },
                "evidence": [{
                    "pageId": page_id, "box": [0, 0, 1, 1], "raw": "1 cup oats",
                    "alternatives": [], "engine": "four-pass/four-pass-1",
                    "uncertain": False, "reason": None, "kind": "line",
                }],
                "engines": [{"name": "ollama", "version": "local-model"}],
            }

    return SlowFour()


def test_idle_poll_cap_stays_below_online_window():
    assert IDLE_POLL_CAP_S <= 30.0
    assert IDLE_POLL_CAP_S <= 45.0
    assert IDLE_POLL_MAX_SLEEP_S < ONLINE_MS / 1000
    assert DEFAULT_HEARTBEAT_INTERVAL_S <= 45.0
    idle = Backoff(base=15.0, cap=IDLE_POLL_CAP_S, rng=random.Random(0))
    delays = [idle.next() for _ in range(12)]
    assert delays
    assert max(delays) <= IDLE_POLL_MAX_SLEEP_S
    assert max(delays) <= 45.0
    assert all(delay < ONLINE_MS / 1000 for delay in delays)


def test_error_backoff_can_exceed_idle_cap_and_resets_on_recovery():
    err = Backoff(base=15.0, cap=ERROR_BACKOFF_CAP_S, rng=random.Random(1))
    delays = [err.next() for _ in range(8)]
    assert max(delays) > 45.0
    assert max(delays) <= ERROR_BACKOFF_CAP_S * 1.2
    err.reset()
    assert err.next() <= 15.0 * 1.2


def test_run_forever_idle_sleeps_stay_under_online_window(tmp_path):
    class Idle:
        def lease(self, *a):
            return None

    sleeps = []
    worker = Worker(Idle(), tmp_path)

    def sleep(seconds):
        sleeps.append(seconds)
        if len(sleeps) >= 8:
            raise KeyboardInterrupt

    try:
        worker.run_forever(sleep=sleep)
    except KeyboardInterrupt:
        pass
    assert len(sleeps) == 8
    assert max(sleeps) <= IDLE_POLL_MAX_SLEEP_S
    assert all(delay < ONLINE_MS / 1000 for delay in sleeps)
    assert worker.error_backoff.n == 0


def test_run_forever_error_backoff_grows_then_resets(tmp_path):
    class Flaky:
        def __init__(self):
            self.calls = 0

        def lease(self, *a):
            self.calls += 1
            if self.calls <= 6:
                raise ClientError(503, "unavailable")
            return None

    sleeps = []
    worker = Worker(Flaky(), tmp_path)

    def sleep(seconds):
        sleeps.append(seconds)
        if len(sleeps) >= 8:
            raise KeyboardInterrupt

    try:
        worker.run_forever(sleep=sleep)
    except KeyboardInterrupt:
        pass
    error_sleeps = sleeps[:6]
    idle_sleeps = sleeps[6:]
    assert max(error_sleeps) > 45.0
    assert max(idle_sleeps) <= IDLE_POLL_MAX_SLEEP_S
    assert worker.error_backoff.n == 0
    # A later failure starts the error series over instead of staying at the long delay.
    worker.consecutive_failures = 0
    first_after_reset = worker.error_backoff.next()
    assert first_after_reset <= 15.0 * 1.2


def test_background_heartbeat_runs_during_slow_read_and_joins(tmp_path):
    with server() as srv:
        worker = make_worker(srv, tmp_path, four_pass=_slow_four_pass(0.35), heartbeat_interval=0.05)
        before = srv.log[:]
        assert worker.run_once() == "result:200"
        assert _heartbeat_threads() == []
        beats = [entry for entry in srv.log[len(before):]
                 if entry[1].endswith("/heartbeat") or entry[1].endswith("/progress")]
        lease_only = [body for body in srv.progress if not body]
        assert len(beats) >= 3
        assert lease_only, "background keepalive should send a lease-only heartbeat"
        stages = [body.get("stage") for body in srv.progress if body.get("stage")]
        assert "reading_pages" in stages
        assert srv.accepted and srv.accepted[0].get("error") is not True
        assert TOKEN not in str(srv.progress)


def test_background_heartbeat_stops_when_slow_read_raises(tmp_path):
    with server() as srv:
        worker = make_worker(
            srv, tmp_path,
            four_pass=_slow_four_pass(0.25, error=RuntimeError("synthetic reader failure")),
            heartbeat_interval=0.05,
        )
        before = len(srv.progress)
        assert worker.run_once() == "result:200"
        assert _heartbeat_threads() == []
        assert len(srv.progress) > before
        assert srv.accepted[0]["error"] is True
        assert srv.accepted[0]["code"] == "engine_unavailable"


def test_transient_heartbeat_errors_do_not_fail_the_job(tmp_path):
    with server() as srv:
        client = JobClient(srv.url, TOKEN)
        original = client.heartbeat
        calls = {"n": 0}

        def flaky(job_id, lease, progress=None):
            calls["n"] += 1
            if progress is None and calls["n"] % 2 == 0:
                raise OSError("synthetic heartbeat blip")
            return original(job_id, lease, progress)

        client.heartbeat = flaky
        worker = make_worker(srv, tmp_path, four_pass=_slow_four_pass(0.3), heartbeat_interval=0.05)
        worker.client = client
        assert worker.run_once() == "result:200"
        assert _heartbeat_threads() == []
        assert calls["n"] >= 2
        assert len(srv.accepted) == 1
