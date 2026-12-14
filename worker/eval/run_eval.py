"""Evaluate engines on the synthetic fixtures and print a JSON report.

    python worker/eval/run_eval.py --config paddle --out /tmp/hck-eval-paddle.json

Configs: opencv (no engine), paddle-raw (no preprocessing), paddle, ollama,
paddle+ollama, native-pdf. Writes OUTSIDE the repo by default (audit output
stays out of Pages). Numbers are only meaningful for the machine they ran on.
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import re
import sys
import threading
import time
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from hck_worker.fusion import normalize, quantities  # noqa: E402
from hck_worker.pipeline import process_image, process_native_pdf_page  # noqa: E402

FIX = ROOT / "fixtures"


def norm_cmp(s: str) -> str:
    s = normalize(s or "").lower().rstrip(".")
    return re.sub(r"\s+", " ", s)


def cer(ref: str, hyp: str) -> float:
    a, b = norm_cmp(ref), norm_cmp(hyp)
    d = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(b) + 1):
            cur = d[j]
            d[j] = min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] != b[j - 1]))
            prev = cur
    return d[len(b)] / max(1, len(a))


def iou(a, b):
    iw = max(0, min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0]))
    ih = max(0, min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1]))
    inter = iw * ih
    return inter / max(1e-9, a[2] * a[3] + b[2] * b[3] - inter)


def score(truth: dict, evidence: list[dict]) -> dict:
    lines = [e for e in evidence if e["kind"] == "line"]
    marks = [e for e in evidence if e["kind"] == "mark"]
    out = {"lines": len(truth["lines"]), "exact": 0, "abstained": 0, "flagged": 0, "cer": [],
           "qty_expected": 0, "qty_correct": 0, "qty_abstained_or_flagged": 0, "qty_silent_wrong": 0,
           "struck_ok": True, "illegible_abstained": None, "details": []}
    for t in truth["lines"]:
        best = max(lines, key=lambda e: iou(e["box"], t["box"]), default=None)
        if best is None or iou(best["box"], t["box"]) < 0.2:
            best = None
        raw = best["raw"] if best else None
        flagged = bool(best and best["uncertain"])
        out["details"].append({"truth": t["text"], "raw": raw, "reason": best and best["reason"], "struck": best and best["struck"]})
        if raw is None:
            out["abstained"] += 1
        elif flagged:
            out["flagged"] += 1
        if raw is not None and norm_cmp(raw) == norm_cmp(t["text"]):
            out["exact"] += 1
        out["cer"].append(cer(t["text"], raw or ""))
        if t["struck"] and not (best and best["struck"]):
            out["struck_ok"] = False
        expected_q = quantities(t["text"])
        if t.get("expect") == "abstain_quantity":
            hit = any(iou(m["box"], t["illegible_box"]) > 0.3 and m["abstain"] for m in marks)
            out["illegible_abstained"] = bool(hit)
            # an unflagged quantity on this line would be an invented measurement
            got_q = quantities(raw or "")
            if got_q and not flagged:
                out["qty_silent_wrong"] += 1
            expected_q = ["<illegible>"]
        for q in expected_q:
            out["qty_expected"] += 1
            got = quantities(raw or "")
            if q != "<illegible>" and raw is not None and not flagged and q in got:
                out["qty_correct"] += 1
            elif raw is None or flagged:
                out["qty_abstained_or_flagged"] += 1
            elif q != "<illegible>":
                out["qty_silent_wrong"] += 1
            else:
                out["qty_abstained_or_flagged"] += 0 if not got else 0
    out["cer"] = round(float(np.mean(out["cer"])), 3)
    return out


def _psutil():
    try:
        import psutil

        return psutil
    except ImportError:
        return None


def self_peak_rss_mb():
    """Peak RSS of this process (Linux/macOS ru_maxrss, Windows peak_wset)."""
    try:
        import resource

        return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024)
    except ImportError:
        ps = _psutil()
        if ps is None:
            return None
        info = ps.Process().memory_info()
        return round(getattr(info, "peak_wset", info.rss) / 1024 / 1024)


class OllamaRss:
    """Samples resident memory of local ollama processes (psutil; works on Windows and Linux)."""

    def __init__(self):
        self.peak_kb = 0
        self._stop = False
        self.t = threading.Thread(target=self._run, daemon=True)

    def _sample(self):
        ps = _psutil()
        if ps is None:
            return
        total = 0
        for p in ps.process_iter(["name", "memory_info"]):
            try:
                name = (p.info["name"] or "").lower()
                # the model runs in a child process ("llama-server" or "ollama runner")
                if ("ollama" in name or "llama" in name) and p.info["memory_info"]:
                    total += p.info["memory_info"].rss // 1024
            except (ps.Error, OSError):
                pass
        self.peak_kb = max(self.peak_kb, total)

    def _run(self):
        while not self._stop:
            self._sample()
            time.sleep(0.5)

    def __enter__(self):
        self.t.start()
        return self

    def __exit__(self, *a):
        self._stop = True
        self.t.join()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True, choices=["opencv", "paddle-raw", "paddle", "ollama", "paddle+ollama", "native-pdf"])
    ap.add_argument("--ollama-url", default=None, help="loopback Ollama URL; default from HCK_OLLAMA_URL / HCK_OLLAMA_PORT (127.0.0.1:11434)")
    ap.add_argument("--ollama-model", default=os.environ.get("HCK_OLLAMA_MODEL", "qwen3-vl:2b-instruct"))
    ap.add_argument("--fixtures", default="")
    ap.add_argument("--out", default="/tmp/hck-eval.json")
    args = ap.parse_args()
    truth = json.loads((FIX / "truth.json").read_text())
    names = [n for n in truth if not args.fixtures or n in args.fixtures.split(",")]

    page, region, meta = [], [], {}
    t_load = time.perf_counter()
    if "paddle" in args.config:
        from hck_worker.engines.paddle import PaddleEngine

        page.append(PaddleEngine())
        import paddle

        meta["paddlepaddle"] = paddle.__version__
    if "ollama" in args.config:
        from hck_worker.engines.ollama_vision import OllamaVisionEngine

        eng = OllamaVisionEngine(args.ollama_model, args.ollama_url, timeout=600)  # None -> endpoint_from_env()
        meta["ollama"] = eng.describe()
        region.append(eng)
    meta["load_ms"] = round((time.perf_counter() - t_load) * 1000)

    results = {}
    with OllamaRss() as rss:
        for name in names:
            t0 = time.perf_counter()
            if args.config == "native-pdf":
                if "pdf" not in truth[name]:
                    continue
                from hck_worker.engines import native_pdf

                pages = native_pdf.extract((FIX / truth[name]["pdf"]).read_bytes())
                res = process_native_pdf_page(pages[0], name)
            else:
                rgb = np.array(Image.open(FIX / truth[name]["image"]).convert("RGB"))
                res = process_image(rgb, name, page_engines=page, region_engines=region, preprocess=args.config != "paddle-raw")
            ev = [e.to_dict() for e in res.evidence]
            results[name] = {"ms": round((time.perf_counter() - t0) * 1000), "status": res.status, "score": score(truth[name], ev)}
            print(name, results[name]["ms"], "ms", {k: v for k, v in results[name]["score"].items() if k != "details"}, flush=True)
    meta.update({
        "config": args.config,
        "machine": os.environ.get("HCK_EVAL_MACHINE", platform.node() or "unknown"),
        "platform": platform.platform(),
        "python": platform.python_version(),
        "cpu_count": os.cpu_count(),
        "worker_peak_rss_mb": self_peak_rss_mb(),
        "ollama_peak_rss_mb": round(rss.peak_kb / 1024) if "ollama" in args.config else None,
    })
    Path(args.out).write_text(json.dumps({"meta": meta, "results": results}, indent=2))
    print(json.dumps(meta))


if __name__ == "__main__":
    main()
