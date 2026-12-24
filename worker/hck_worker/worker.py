"""Lease -> recognize -> report loop with a crash-safe local journal.

Recovery rules (acceptance: "shut down the desktop mid-job and recover without
duplicate results"):
* A result is journaled (atomically, with a stable resultId) BEFORE it is posted.
* On start, journaled results are re-posted byte-for-byte. The server treats an
  identical replay as 200 and anything stale as 409; either way the journal entry
  is removed, so a result is never delivered twice with different content.
* A crash before journaling leaves nothing behind: the lease expires on the
  server and the job is retried (attempt+1) with bounded backoff.
* Downloaded originals and derived crops live in a per-attempt temp folder that
  is deleted after every attempt.
"""
from __future__ import annotations

import json
import logging
import math
import os
import random
import threading
import time
import uuid
from pathlib import Path
from typing import Callable, Optional

import numpy as np

from . import PIPELINE_VERSION, WORKER_VERSION
import urllib.error

from .client import AuthError, ClientError, JobClient, RedirectRefused
from .netguard import NetworkBlocked
from .engines.base import label
from .preprocess import InputRejected, decode_image
from .pipeline import process_image, process_native_pdf_page, verify_quantities
from . import preprocess as pp
from .storage import (DerivedStore, IntegrityError, OriginalStore, attempt_workspace, sha256_bytes,
                       valid_page_id)

log = logging.getLogger("hck_worker")

DEFAULT_FAILURE_WARN_AFTER = 5
# family/captures/progress.js ONLINE_MS is 90_000. Idle polls must stay well below that
# so a healthy worker keeps worker_presence.last_seen fresh (#157).
IDLE_POLL_BASE_S = 15.0
IDLE_POLL_CAP_S = 30.0
ERROR_BACKOFF_BASE_S = 15.0
ERROR_BACKOFF_CAP_S = 300.0
DEFAULT_HEARTBEAT_INTERVAL_S = 30.0
HEARTBEAT_THREAD_NAME = "hck-lease-heartbeat"
# Backoff.next() applies 0.8–1.2 jitter, so a 30 s cap still sleeps at most 36 s.
IDLE_POLL_MAX_SLEEP_S = IDLE_POLL_CAP_S * 1.2


def failure_warn_after(environ=None) -> int:
    """Consecutive transport failures before a stronger warning. HCK_FAILURE_WARN_AFTER, default 5.

    Invalid values and values below 1 fall back to the default.
    """
    env = os.environ if environ is None else environ
    raw = env.get("HCK_FAILURE_WARN_AFTER", "").strip()
    try:
        value = int(raw)
    except ValueError:
        return DEFAULT_FAILURE_WARN_AFTER
    return value if value >= 1 else DEFAULT_FAILURE_WARN_AFTER


def error_label(exc: BaseException) -> str:
    """Exception class name, plus the wrapped reason class for URLError (#64 follow-up).

    Only class names are logged, never messages, URLs or headers.
    """
    name = type(exc).__name__
    reason = getattr(exc, "reason", None)
    if isinstance(exc, urllib.error.URLError) and isinstance(reason, BaseException):
        return f"{name}/{type(reason).__name__}"
    return name


RETRYABLE = {"timeout": True, "engine_unavailable": True, "hash_mismatch": True, "decode_failed": False, "too_large": False, "bad_crop": False, "bad_rotation": False, "unsupported_type": False,
            "bad_page_id": False}


class Journal:
    def __init__(self, root: Path):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)

    def _path(self, job_id: str) -> Path:
        safe = "".join(c if c.isalnum() or c in "-_" else "_" for c in job_id)[:80]
        return self.root / f"{safe}.json"

    def save(self, job_id: str, entry: dict) -> None:
        p = self._path(job_id)
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(entry))  # keep key order: replays must be byte-identical, including key order
        with open(tmp, "rb+") as fh:
            os.fsync(fh.fileno())
        os.replace(tmp, p)

    def pending(self) -> list[dict]:
        out = []
        for p in sorted(self.root.glob("*.json")):
            try:
                out.append(json.loads(p.read_text()))
            except ValueError:
                p.unlink()  # torn write from a crash: the lease will simply expire
        return out

    def done(self, job_id: str) -> None:
        p = self._path(job_id)
        if p.exists():
            p.unlink()


class Backoff:
    """Exponential backoff with 0.8–1.2 jitter.

    The unjittered delay is min(cap, base * 2**n). The exponent is capped before
    any float conversion so arbitrarily long idle or error streaks cannot raise
    OverflowError. Idle polling uses cap=IDLE_POLL_CAP_S, so jittered sleeps stay
    at most IDLE_POLL_MAX_SLEEP_S and under the 90 s online window.
    """

    _JITTER_MIN = 0.8
    _JITTER_SPAN = 0.4
    # 2**1024 overflows IEEE-754 float; stay at or below 2**1023.
    _MAX_EXPONENT = 1023
    _DEFAULT_BASE = 15.0
    _DEFAULT_CAP = 300.0

    def __init__(self, base: float = 15.0, cap: float = 300.0, rng: Optional[random.Random] = None):
        self.base, self.cap, self.n = base, cap, 0
        self.rng = rng or random.Random()

    @staticmethod
    def _positive_finite(value: object, fallback: float) -> float:
        try:
            number = float(value)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return fallback
        if not math.isfinite(number) or number <= 0.0:
            return fallback
        return number

    def _limits(self) -> tuple[float, float]:
        base = self._positive_finite(self.base, self._DEFAULT_BASE)
        cap = self._positive_finite(self.cap, max(base, self._DEFAULT_CAP))
        return base, cap

    def _attempt(self) -> int:
        try:
            n = int(self.n)
        except (TypeError, ValueError):
            return 0
        return n if n > 0 else 0

    def _unjittered_delay(self) -> float:
        base, cap = self._limits()
        if base >= cap:
            return cap
        n = self._attempt()
        if n <= 0:
            return min(cap, base)
        # Bound the exponent before 2**n / ldexp so large n cannot overflow.
        if n >= self._MAX_EXPONENT:
            return cap
        # If cap/base is already covered by this many doublings, stay at cap.
        ratio = cap / base
        if math.isfinite(ratio) and n >= math.ceil(math.log2(ratio)):
            return cap
        delay = base * math.ldexp(1.0, n)
        if not math.isfinite(delay) or delay >= cap:
            return cap
        return delay

    def next(self) -> float:
        delay = self._unjittered_delay()
        self.n = self._attempt() + 1
        jitter = self._JITTER_MIN + self._JITTER_SPAN * self.rng.random()
        result = delay * jitter
        if not math.isfinite(result) or result <= 0.0:
            _, cap = self._limits()
            result = cap * self._JITTER_MIN
        return result

    def reset(self) -> None:
        self.n = 0


class _LeaseHeartbeat:
    """Periodic lease-only keepalive while a job is in flight (#157).

    Sends POST heartbeat with the lease and no stage payload, so it refreshes
    worker_presence.last_seen and the lease without racing stage transitions.
    Transient errors are logged and ignored. stop() sets the event and joins.
    """

    def __init__(self, client, job: dict, interval: float, lock: threading.Lock):
        self.client = client
        self.job = job
        self.job_id = job["id"]
        self.lease = job.get("lease")
        self.interval = interval
        self.lock = lock
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None

    def start(self) -> None:
        if getattr(self.client, "heartbeat", None) is None or not self.lease:
            return
        self._thread = threading.Thread(target=self._run, name=HEARTBEAT_THREAD_NAME, daemon=True)
        self._thread.start()

    def _run(self) -> None:
        while not self._stop.wait(self.interval):
            self._beat_once()

    def _beat_once(self) -> None:
        beat = getattr(self.client, "heartbeat", None)
        if beat is None or self._stop.is_set():
            return
        try:
            try:
                expires = beat(self.job_id, self.lease)
            except TypeError:
                expires = beat(self.job_id, self.lease, None)
        except Exception as exc:
            log.info("job %s: lease heartbeat failed (%s)", self.job_id, type(exc).__name__)
            return
        if expires:
            with self.lock:
                self.job["expires"] = int(expires)

    def stop(self) -> None:
        self._stop.set()
        thread = self._thread
        if thread is not None:
            thread.join()
            self._thread = None


class Worker:
    def __init__(self, client: JobClient, state_dir: os.PathLike | str, page_engines=(), region_engines=(),
                 worker_id: str = "desktop-1", clock: Callable[[], float] = time.time, safety_ms: int = 30_000,
                 hooks: Optional[dict] = None, warn_after: Optional[int] = None, four_pass=None,
                 heartbeat_interval: float = DEFAULT_HEARTBEAT_INTERVAL_S):
        self.client = client
        self.state = Path(state_dir)
        self.journal = Journal(self.state / "journal")
        self.page_engines = list(page_engines)
        self.region_engines = list(region_engines)
        self.four_pass = four_pass
        self.worker_id = worker_id
        self.clock = clock
        self.safety_ms = safety_ms
        self.hooks = hooks or {}
        self.idle_backoff = Backoff(base=IDLE_POLL_BASE_S, cap=IDLE_POLL_CAP_S)
        self.error_backoff = Backoff(base=ERROR_BACKOFF_BASE_S, cap=ERROR_BACKOFF_CAP_S)
        # Kept for callers that still read worker.backoff; idle polling uses idle_backoff.
        self.backoff = self.idle_backoff
        self.warn_after = failure_warn_after() if warn_after is None else warn_after
        self.consecutive_failures = 0
        interval = float(heartbeat_interval)
        self.heartbeat_interval = interval if interval > 0 else DEFAULT_HEARTBEAT_INTERVAL_S
        self._lease_lock = threading.Lock()
        self._four_pass_result = None
        self._page_images = []
        self._reader_engine = "local"
        self._reader_model = None
        self._reader_tier = None
        self._reader_reason = None

    # -- recovery -----------------------------------------------------------
    def recover(self) -> list[tuple[str, int]]:
        outcomes = []
        for entry in self.journal.pending():
            r = self.client.post_result(entry["jobId"], entry["body"])
            if r.status in (200, 409, 413):
                self.journal.done(entry["jobId"])
            outcomes.append((entry["jobId"], r.status))
        return outcomes

    # -- one job ------------------------------------------------------------
    def _now_ms(self) -> int:
        return int(self.clock() * 1000)

    def _local_model_label(self) -> Optional[str]:
        extra = (self._four_pass_result or {}).get("engines") or []
        for item in extra:
            if isinstance(item, dict) and item.get("name") == "ollama" and item.get("version"):
                return str(item["version"])[:80]
        for engine in self.region_engines + self.page_engines:
            version = getattr(engine, "version", None) or getattr(engine, "name", None)
            if version:
                return str(version)[:80]
        return None

    def _maybe_cloud_fallback(self, job: dict, evidence: list, extra: dict) -> tuple[list, dict]:
        """Keep the local result unless cloud fallback is enabled and requested or auto-triggered."""
        from .cloud_vision import (CloudVisionAdapter, CloudVisionCapped, CloudVisionError, RECIPE_PROMPT,
                                   RECIPE_SCHEMA, escalation_decision, load_config)
        from .four_pass import evidence_from_result, jpeg_bytes, quality_summary, safety_verify
        from .json_repair import loads_object

        reader_mode = job.get("readerMode") if job.get("readerMode") == "cloud_fallback" else "local"
        recipe = extra.get("recipe") if isinstance(extra, dict) else None
        quality = extra.get("quality") if isinstance(extra, dict) else None
        transcription = extra.get("transcription") if isinstance(extra, dict) else ""
        decision = escalation_decision(reader_mode=reader_mode, recipe=recipe, quality=quality,
                                       transcription=transcription or "")
        if not decision:
            return evidence, extra
        config = load_config(state_dir=self.state)
        if config is None or not self._page_images:
            return evidence, extra
        adapter = CloudVisionAdapter(config)
        tier = decision["tier"]
        reason = decision["reason"]
        model = config.model_for(tier)
        try:
            if not adapter.caps.remaining(config.cost_for(tier)):
                log.info("job %s: cloud fallback capped; keeping the local reading", job["id"])
                return evidence, extra
            images = [jpeg_bytes(rgb, 1280) for rgb in self._page_images[:8]]
            reply = adapter.complete(RECIPE_PROMPT, images, schema=RECIPE_SCHEMA, tier=tier)
        except CloudVisionCapped:
            log.info("job %s: cloud fallback capped; keeping the local reading", job["id"])
            return evidence, extra
        except CloudVisionError as exc:
            log.warning("job %s: cloud fallback failed (%s); keeping the local reading", job["id"], exc.code)
            return evidence, extra
        except Exception as exc:
            log.warning("job %s: cloud fallback failed (%s); keeping the local reading", job["id"], type(exc).__name__)
            return evidence, extra
        try:
            parsed, status = loads_object(reply if isinstance(reply, str) else "")
        except RecursionError:
            parsed, status = None, "failed"
        if parsed is None:
            log.warning("job %s: cloud fallback reply was unreadable; keeping the local reading", job["id"])
            return evidence, extra
        cloud_recipe = safety_verify(parsed, reply)
        page_ids = [p.get("id") for p in job.get("pages") or [] if isinstance(p, dict)]
        cloud_quality = quality_summary(
            cloud_recipe, pass2_json_status=status, pass3_used=False, pass4_triggered=False,
            pass4_checked_count=0, pass4_added_flags=0,
        )
        cloud_extra = {
            "recipe": cloud_recipe,
            "quality": cloud_quality,
            "transcription": reply[:100000],
            "engines": [{"name": "cloud_fallback", "version": model}],
        }
        self._four_pass_result = {**(self._four_pass_result or {}), **cloud_extra}
        self._reader_engine = "cloud_fallback"
        self._reader_model = model
        self._reader_tier = tier
        self._reader_reason = reason
        log.info("job %s: cloud fallback produced a reading", job["id"])
        return evidence_from_result(page_ids, reply, cloud_recipe), cloud_extra

    def _engines(self) -> list[dict]:
        seen = {}
        failed = getattr(self, "_failed_engines", set())
        extra = (self._four_pass_result or {}).get("engines") or []
        for e in extra:
            if isinstance(e, dict) and e.get("name"):
                seen[e["name"]] = {"name": e["name"], "version": e.get("version") or e["name"]}
                if e.get("failed"):
                    seen[e["name"]]["failed"] = True
        for e in self.page_engines + self.region_engines:
            seen[e.name] = {"name": e.name, "version": e.version}
            if e.name in failed:
                # Stopped answering during this job, so it did not read every line (#94 P3).
                seen[e.name]["failed"] = True
        return list(seen.values())

    def _report(self, job: dict, stage: str, page: Optional[int] = None, total: Optional[int] = None, force: bool = True):
        """Send a stage transition and refresh the lease. Best effort; never logs recipe text."""
        beat = getattr(self.client, "heartbeat", None)
        if beat is None or not job.get("lease"):
            return
        payload = {"stage": stage}
        if page is not None:
            payload["page"] = int(page)
        if total is not None:
            payload["totalPages"] = int(total)
        job["_progress"] = payload
        try:
            expires = beat(job["id"], job["lease"], payload)
        except TypeError:
            try:
                expires = beat(job["id"], job["lease"])
            except (ClientError, OSError) as exc:
                log.info("job %s: lease heartbeat failed (%s)", job["id"], type(exc).__name__)
                return
        except (ClientError, OSError) as exc:
            log.info("job %s: lease heartbeat failed (%s)", job["id"], type(exc).__name__)
            return
        if expires:
            with self._lease_lock:
                job["expires"] = int(expires)
        job["_beat_at"] = time.monotonic()

    def _keep_lease(self, job: dict):
        """Extend the lease at most every 60 s while a page is read (#92). Best effort."""
        beat = getattr(self.client, "heartbeat", None)
        if beat is None or not job.get("lease"):
            return lambda: None
        if "_beat_at" not in job:
            job["_beat_at"] = time.monotonic()

        def progress():
            now = time.monotonic()
            if now - job.get("_beat_at", 0) < 60:
                return
            job["_beat_at"] = now
            payload = job.get("_progress")
            try:
                expires = beat(job["id"], job["lease"], payload) if payload else beat(job["id"], job["lease"])
            except TypeError:
                try:
                    expires = beat(job["id"], job["lease"])
                except (ClientError, OSError) as exc:
                    log.info("job %s: lease heartbeat failed (%s)", job["id"], type(exc).__name__)
                    return
            except (ClientError, OSError) as exc:
                log.info("job %s: lease heartbeat failed (%s)", job["id"], type(exc).__name__)
                return
            if expires:
                with self._lease_lock:
                    job["expires"] = int(expires)

        return progress

    def _decode_page(self, job: dict, page: dict, originals: OriginalStore, cache: dict) -> tuple:
        if not valid_page_id(page.get("id")):
            # Page ids become derived file names; reject anything outside [A-Za-z0-9_-] (#44).
            raise InputRejected("bad_page_id")
        sid = page["sourceId"]
        if sid not in cache:
            data = self.client.fetch_source(job["id"], sid, job["lease"])
            if sha256_bytes(data) != page["sha256"]:
                raise IntegrityError("hash_mismatch")
            if "size" in page and int(page["size"]) != len(data):
                raise IntegrityError("hash_mismatch")
            originals.put(data, page["sha256"])  # immutable, read-only copy
            cache[sid] = data
        data = originals.get(page["sha256"])
        native_text = None
        if data[:5] == b"%PDF-":
            from .engines import native_pdf

            native = native_pdf.extract(data)
            idx = int(page.get("index", 0))
            if idx >= len(native):
                raise InputRejected("bad_crop")
            rgb = native_pdf.rasterize(data, idx)
            if native[idx].has_text:
                native_text = "\n".join(text for _, text in native[idx].lines)
        else:
            rgb = decode_image(data)
        if rgb is not None:
            rgb, _ = pp.apply_page_transform(rgb, page.get("rotation", 0), page.get("crop", (0, 0, 1, 1)))
        return data, rgb, native_text

    def _recognize_four_pass(self, job: dict, workdir: Path) -> tuple[list, list]:
        originals = OriginalStore(workdir / "originals")
        cache: dict[str, bytes] = {}
        decoded = []
        total = len(job["pages"])
        pages = []
        self._page_images = []
        for index, page in enumerate(job["pages"], start=1):
            self._report(job, "reading_pages", index, total)
            _data, rgb, native_text = self._decode_page(job, page, originals, cache)
            decoded.append({"id": page["id"], "rgb": rgb, "text": native_text})
            if rgb is not None:
                self._page_images.append(rgb)
            pages.append({"pageId": page["id"], "status": "ok"})
            if "after_page" in self.hooks:
                self.hooks["after_page"](job, page)

        def progress(stage, page=None, total_pages=None):
            self._report(job, stage, page, total_pages)

        result = self.four_pass.read(decoded, on_progress=progress, keep_lease=self._keep_lease(job))
        self._four_pass_result = result
        return result["evidence"], pages

    def _recognize(self, job: dict, workdir: Path) -> tuple[list, list]:
        self._four_pass_result = None
        if self.four_pass is not None:
            return self._recognize_four_pass(job, workdir)
        originals = OriginalStore(workdir / "originals")
        derived = DerivedStore(workdir / "derived", originals)
        cache: dict[str, bytes] = {}
        evidence, pages = [], []
        self._failed_engines = set()
        self._page_images = []
        total = len(job["pages"])
        for index, page in enumerate(job["pages"], start=1):
            self._report(job, "reading_pages", index, total)
            if not valid_page_id(page.get("id")):
                # Page ids become derived file names; reject anything outside [A-Za-z0-9_-] (#44).
                raise InputRejected("bad_page_id")
            sid = page["sourceId"]
            if sid not in cache:
                data = self.client.fetch_source(job["id"], sid, job["lease"])
                if sha256_bytes(data) != page["sha256"]:
                    raise IntegrityError("hash_mismatch")
                if "size" in page and int(page["size"]) != len(data):
                    raise IntegrityError("hash_mismatch")
                originals.put(data, page["sha256"])  # immutable, read-only copy
                cache[sid] = data
            data = originals.get(page["sha256"])
            rgb = None
            if data[:5] == b"%PDF-":
                from .engines import native_pdf

                native = native_pdf.extract(data)
                idx = int(page.get("index", 0))
                if idx >= len(native):
                    raise InputRejected("bad_crop")
                if native[idx].has_text:
                    result = process_native_pdf_page(native[idx], page["id"])
                    rgb = native_pdf.rasterize(data, idx)
                else:
                    rgb = native_pdf.rasterize(data, idx)
                    result = process_image(rgb, page["id"], page.get("rotation", 0), page.get("crop", (0, 0, 1, 1)),
                                           self.page_engines, self.region_engines, derived,
                                       on_progress=self._keep_lease(job))
            else:
                rgb = decode_image(data)
                result = process_image(rgb, page["id"], page.get("rotation", 0), page.get("crop", (0, 0, 1, 1)),
                                       self.page_engines, self.region_engines, derived,
                                       on_progress=self._keep_lease(job))
            if rgb is not None:
                self._page_images.append(rgb)
            evidence.extend(e.to_dict() for e in result.evidence)
            pages.append(result.summary())
            self._failed_engines.update(result.failed_engines)
            if "after_page" in self.hooks:
                self.hooks["after_page"](job, page)
        self._report(job, "structuring", total, total)
        self._report(job, "verifying", total, total)
        verify_quantities(evidence)
        return evidence, pages

    def process(self, job: dict) -> Optional[int]:
        """Run one leased job. Returns the result HTTP status, or None if abandoned."""
        heartbeat = _LeaseHeartbeat(self.client, job, self.heartbeat_interval, self._lease_lock)
        heartbeat.start()
        try:
            return self._process_leased(job, heartbeat)
        finally:
            heartbeat.stop()

    def _process_leased(self, job: dict, heartbeat: _LeaseHeartbeat) -> Optional[int]:
        t0 = time.perf_counter()
        base = {"lease": job["lease"], "version": job["version"], "hashes": [p["sha256"] for p in job["pages"]],
                "resultId": str(uuid.uuid4()), "pipeline": PIPELINE_VERSION, "worker": f"hck-worker/{WORKER_VERSION}"}
        try:
            with attempt_workspace() as workdir:
                evidence, pages = self._recognize(job, workdir)
            body = {**base, "engines": self._engines(), "pages": pages, "evidence": evidence,
                    "timingMs": int((time.perf_counter() - t0) * 1000)}
            extra = self._four_pass_result or {}
            if extra.get("recipe") is not None:
                body["recipe"] = extra["recipe"]
            if extra.get("quality") is not None:
                body["quality"] = extra["quality"]
            if extra.get("transcription"):
                body["transcription"] = extra["transcription"]
            self._reader_engine = "local"
            self._reader_model = self._local_model_label()
            self._reader_tier = None
            self._reader_reason = None
            evidence, extra = self._maybe_cloud_fallback(job, evidence, extra)
            body["evidence"] = evidence
            if extra.get("recipe") is not None:
                body["recipe"] = extra["recipe"]
            if extra.get("quality") is not None:
                body["quality"] = extra["quality"]
            if extra.get("transcription"):
                body["transcription"] = extra["transcription"]
            body["readerEngine"] = self._reader_engine
            if self._reader_model:
                body["readerModel"] = self._reader_model
            if self._reader_engine == "cloud_fallback":
                if self._reader_tier:
                    body["readerTier"] = self._reader_tier
                if self._reader_reason:
                    body["readerReason"] = self._reader_reason
            body["engines"] = self._engines()
        except IntegrityError:
            body = {**base, "error": True, "code": "hash_mismatch", "retryable": True}
        except InputRejected as exc:
            body = {**base, "error": True, "code": exc.code, "retryable": RETRYABLE.get(exc.code, False)}
        except RedirectRefused as exc:
            log.warning("job %s: server redirect refused (HTTP %s); reporting a non-retryable error", job["id"], exc.status)
            body = {**base, "error": True, "code": "redirect_refused", "retryable": False}
        except (ClientError, OSError) as exc:
            if isinstance(exc, AuthError):
                raise
            log.warning("job %s: source unavailable (%s); letting the lease expire", job["id"], error_label(exc))
            return None
        except Exception as exc:
            log.warning("job %s: reader failed (%s); reporting a retryable error", job["id"], type(exc).__name__)
            body = {**base, "error": True, "code": "engine_unavailable", "retryable": True}
        with self._lease_lock:
            expires = int(job.get("expires", 0))
        if "ttlMs" in job and not expires:
            expires = self._now_ms() + int(job["ttlMs"])
        if expires and self._now_ms() > expires - self.safety_ms:
            log.info("job %s: lease too close to expiry; not posting", job["id"])
            return None
        self.journal.save(job["id"], {"jobId": job["id"], "body": body})
        if "after_journal" in self.hooks:
            self.hooks["after_journal"](job)  # tests simulate a power cut here
        # Stop keepalive before the final result/fail post so the two cannot race.
        heartbeat.stop()
        r = self.client.post_result(job["id"], body)
        if r.status in (200, 409, 413):
            self.journal.done(job["id"])
        if r.status == 413:
            log.warning("job %s: result rejected as too large; leaving it to manual entry", job["id"])
        return r.status

    def run_once(self) -> str:
        self.recover()
        job = self.client.lease(self.worker_id, [PIPELINE_VERSION])
        if job is None:
            return "idle"
        status = self.process(job)
        return f"result:{status}"

    def run_forever(self, should_stop: Callable[[], bool] = lambda: False, sleep: Callable[[float], None] = time.sleep) -> None:
        while not should_stop():
            try:
                outcome = self.run_once()
            except AuthError:
                log.error("worker token rejected; stopping (fix the token, then restart)")
                return
            except RedirectRefused as exc:
                log.error("server answered with a redirect (HTTP %s); redirects are never followed, stopping", exc.status)
                return
            except (ClientError, OSError) as exc:
                self.consecutive_failures += 1
                if isinstance(exc, NetworkBlocked):
                    # The pinned addresses are fixed at startup (#58 N7).
                    log.warning("server unavailable (NetworkBlocked): the connection was not to the pinned server "
                                "address; if the server address changed, restart the worker to pin it again")
                else:
                    log.warning("server unavailable (%s)", error_label(exc))
                if self.warn_after >= 1 and self.consecutive_failures % self.warn_after == 0:
                    log.warning("server still unavailable after %s consecutive failures; check that the server "
                                "is running, its address, and the worker token", self.consecutive_failures)
                sleep(self.error_backoff.next())
                continue
            self.consecutive_failures = 0
            self.error_backoff.reset()
            if outcome == "idle":
                sleep(self.idle_backoff.next())
            else:
                self.idle_backoff.reset()
