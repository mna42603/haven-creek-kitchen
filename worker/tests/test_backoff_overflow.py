"""Backoff stays finite after long idle streaks and never overflows."""
from __future__ import annotations

import math
import random

from hck_worker.worker import (
    ERROR_BACKOFF_CAP_S,
    IDLE_POLL_BASE_S,
    IDLE_POLL_CAP_S,
    IDLE_POLL_MAX_SLEEP_S,
    Backoff,
    Worker,
)

ONLINE_MS = 90_000  # family/captures/progress.js; do not raise this here.
JITTER_MAX = 1.2


def _assert_finite_positive(delay: float) -> None:
    assert isinstance(delay, float)
    assert math.isfinite(delay)
    assert delay > 0.0


def test_backoff_survives_ten_thousand_consecutive_idle_polls():
    idle = Backoff(base=IDLE_POLL_BASE_S, cap=IDLE_POLL_CAP_S, rng=random.Random(0))
    delays = [idle.next() for _ in range(10_000)]
    assert len(delays) == 10_000
    for delay in delays:
        _assert_finite_positive(delay)
        assert delay <= IDLE_POLL_CAP_S * JITTER_MAX
        assert delay <= IDLE_POLL_MAX_SLEEP_S
        assert delay < ONLINE_MS / 1000
    # After the short ramp, every later idle sleep stays at the jittered cap.
    assert max(delays[2:]) <= IDLE_POLL_MAX_SLEEP_S
    assert idle.n == 10_000


def test_backoff_survives_million_scale_attempt_counter():
    idle = Backoff(base=IDLE_POLL_BASE_S, cap=IDLE_POLL_CAP_S, rng=random.Random(1))
    idle.n = 1_000_000
    delay = idle.next()
    _assert_finite_positive(delay)
    assert delay <= IDLE_POLL_MAX_SLEEP_S
    assert delay < ONLINE_MS / 1000
    assert idle.n == 1_000_001

    err = Backoff(base=15.0, cap=ERROR_BACKOFF_CAP_S, rng=random.Random(2))
    err.n = 10_000
    delay = err.next()
    _assert_finite_positive(delay)
    assert delay <= ERROR_BACKOFF_CAP_S * JITTER_MAX


def test_backoff_reset_returns_to_base_delay_after_cap():
    idle = Backoff(base=IDLE_POLL_BASE_S, cap=IDLE_POLL_CAP_S, rng=random.Random(3))
    for _ in range(50):
        idle.next()
    idle.n = 10_000
    capped = idle.next()
    assert capped <= IDLE_POLL_MAX_SLEEP_S
    idle.reset()
    assert idle.n == 0
    restarted = idle.next()
    _assert_finite_positive(restarted)
    assert restarted <= IDLE_POLL_BASE_S * JITTER_MAX
    assert restarted >= IDLE_POLL_BASE_S * 0.8


def test_backoff_edge_limits_stay_finite_and_positive():
    cases = (
        {"base": 0.0, "cap": 30.0},
        {"base": -15.0, "cap": 30.0},
        {"base": 15.0, "cap": 0.0},
        {"base": 15.0, "cap": -30.0},
        {"base": 50.0, "cap": 20.0},
        {"base": 15.0, "cap": 15.0},
    )
    for kwargs in cases:
        backoff = Backoff(rng=random.Random(4), **kwargs)
        delays = [backoff.next() for _ in range(8)]
        backoff.n = 10_000
        delays.append(backoff.next())
        backoff.reset()
        delays.append(backoff.next())
        for delay in delays:
            _assert_finite_positive(delay)


def test_worker_idle_backoff_stays_under_online_window_after_long_idle(tmp_path):
    class Idle:
        def lease(self, *a):
            return None

    worker = Worker(Idle(), tmp_path)
    worker.idle_backoff.n = 10_000
    sleeps = []

    def sleep(seconds):
        sleeps.append(seconds)
        if len(sleeps) >= 5:
            raise KeyboardInterrupt

    try:
        worker.run_forever(sleep=sleep)
    except KeyboardInterrupt:
        pass
    assert len(sleeps) == 5
    for delay in sleeps:
        _assert_finite_positive(delay)
        assert delay <= IDLE_POLL_MAX_SLEEP_S
        assert delay < ONLINE_MS / 1000
