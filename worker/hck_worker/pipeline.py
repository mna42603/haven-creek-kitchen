"""Page pipeline: preprocess -> regions -> engines -> fused evidence."""
from __future__ import annotations

import io
import logging
import time
from dataclasses import dataclass, field
from typing import Optional, Sequence

import cv2
import numpy as np
from PIL import Image

from . import preprocess as pp
from .engines.base import label
from .evidence import Evidence
from .fusion import Candidate, fuse
from .storage import DerivedStore

log = logging.getLogger(__name__)


@dataclass
class PageResult:
    pageId: str
    status: str  # ok | noisy | retake
    reasons: list[str]
    evidence: list[Evidence]
    quality: Optional[dict] = None
    timings_ms: dict = field(default_factory=dict)
    failed_engines: list = field(default_factory=list)

    def summary(self) -> dict:
        out = {"pageId": self.pageId, "status": self.status}
        if self.reasons:
            out["reason"] = ",".join(self.reasons)
        return out


def _assign(reads, regions):
    """Attach page-engine reads to line regions by vertical centre; unmatched reads become regions."""
    buckets = [[] for _ in regions]
    extra = []
    for r in reads:
        x, y, w, h = r.box
        cy = y + h / 2
        hit = None
        for i, (rx, ry, rw, rh) in enumerate(regions):
            if ry <= cy <= ry + rh and x < rx + rw and x + w > rx:
                hit = i
                break
        (buckets[hit] if hit is not None else extra).append(r)
    return buckets, extra


def _attach_smudges(regions, smudges, width):
    """Grow each line to cover smudges on its band; a lone smudge becomes its own region."""
    regions = [list(r) for r in regions]
    mapping: dict[int, list] = {}
    for sm in smudges:
        sx, sy, sw, sh = sm
        cy = sy + sh / 2
        hit = None
        for i, (x, y, w, h) in enumerate(regions):
            if y - h * 0.3 <= cy <= y + h * 1.3:
                hit = i
                break
        if hit is None:
            regions.append([sx, sy, sw, sh])
            hit = len(regions) - 1
        else:
            x, y, w, h = regions[hit]
            x0, y0 = min(x, sx), min(y, sy)
            x1, y1 = max(x + w, sx + sw), max(y + h, sy + sh)
            regions[hit] = [x0, y0, x1 - x0, y1 - y0]
        mapping.setdefault(hit, []).append(sm)
    return [tuple(r) for r in regions], mapping


def _merge_reads(reads):
    if not reads:
        return None, None
    reads = sorted(reads, key=lambda r: r.box[0])
    texts = [r.text for r in reads if r.text]
    confs = [r.confidence for r in reads if r.confidence is not None]
    return (" ".join(texts) if texts else None), (min(confs) if confs else None)


def _png(rgb: np.ndarray) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(rgb).save(buf, format="PNG")
    return buf.getvalue()


def process_image(
    rgb: np.ndarray,
    page_id: str,
    rotation: int = 0,
    crop=(0, 0, 1, 1),
    page_engines: Sequence = (),
    region_engines: Sequence = (),
    derived: Optional[DerivedStore] = None,
    preprocess: bool = True,
    on_progress=None,
) -> PageResult:
    timings = {}
    t0 = time.perf_counter()
    work, t = pp.apply_page_transform(rgb, rotation, crop)
    gray = pp.to_gray(work)
    flat = pp.remove_shadow(gray) if preprocess else gray
    ink = pp.binarize(flat)
    skew = pp.estimate_skew(ink) if preprocess else 0.0
    quality = pp.measure_quality(gray, skew)  # at the captured resolution, before any downscale
    if max(work.shape[:2]) > pp.OCR_LONG_EDGE:
        # Large phone photos: shrink before shadow removal, segmentation and OCR (#92).
        work, t = pp.downscale_for_ocr(work, t)
        gray = pp.to_gray(work)
        flat = pp.remove_shadow(gray) if preprocess else gray
        ink = pp.binarize(flat)
        skew = pp.estimate_skew(ink) if preprocess else 0.0
    flat_d, t2 = pp.deskew(flat, skew, t) if preprocess else (flat, t)
    ink_d = pp.binarize(flat_d)
    regions = pp.segment_lines(ink_d)
    smudges = []
    if preprocess and regions:
        gray_d, _ = pp.deskew(gray, skew, t)
        line_h = float(np.median([r[3] for r in regions]))
        smudges = pp.detect_smudges(gray_d, line_h)
        regions, smudge_map = _attach_smudges(regions, smudges, ink_d.shape[1])
    else:
        smudge_map = {}
    engine_rgb = cv2.cvtColor(flat_d, cv2.COLOR_GRAY2RGB) if preprocess else work
    timings["preprocess"] = round((time.perf_counter() - t0) * 1000, 1)

    per_engine_reads = []
    for eng in page_engines:
        t1 = time.perf_counter()
        reads = eng.read_page(engine_rgb)
        timings[label(eng)] = round((time.perf_counter() - t1) * 1000, 1)
        buckets, extra = _assign(reads, regions)
        for r in extra:  # text the segmenter missed still gets a region
            regions.append(tuple(int(v) for v in r.box))
            buckets.append([r])
            for other in per_engine_reads:
                other[1].append([])
        per_engine_reads.append((eng, buckets))

    candidates: list[list[Candidate]] = [[] for _ in regions]
    for eng, buckets in per_engine_reads:
        for i in range(len(regions)):
            text, conf = _merge_reads(buckets[i] if i < len(buckets) else [])
            candidates[i].append(Candidate(label(eng), text, conf, False))

    failed_engines: list = []
    for eng in region_engines:
        t1 = time.perf_counter()
        failed = False
        for i, (x, y, w, h) in enumerate(regions):
            if failed:
                # The engine stopped answering on this page: no reading, not a failed job (#92).
                candidates[i].append(Candidate(label(eng), None, None, False))
                continue
            crop_img = engine_rgb[y : y + h, x : x + w]
            try:
                r = eng.read_region(np.ascontiguousarray(crop_img))
            except Exception as exc:  # e.g. Ollama stopped or the model failed to load
                failed = True
                log.warning("region engine %s failed (%s); its remaining lines get no reading",
                            label(eng), type(exc).__name__)
                candidates[i].append(Candidate(label(eng), None, None, False))
                continue
            candidates[i].append(Candidate(label(eng), r.text, r.confidence, r.illegible))
            if on_progress is not None:
                on_progress()  # lets the worker extend its lease during a long read (#92)
        timings[label(eng)] = round((time.perf_counter() - t1) * 1000, 1)
        if failed:
            failed_engines.append(getattr(eng, "name", label(eng)))

    evidence: list[Evidence] = []
    abstained = 0
    for i, (x, y, w, h) in enumerate(regions):
        line_ink = ink_d[y : y + h, x : x + w]
        struck = pp.detect_strike(line_ink)
        smudges = smudge_map.get(i, [])
        crop_ref = f"{page_id}-r{i}"
        if derived is not None:
            derived.put(f"{crop_ref}.png", _png(np.ascontiguousarray(engine_rgb[y : y + h, x : x + w])))
        for j, (sx, sy, sw, sh) in enumerate(smudges):
            evidence.append(Evidence(
                pageId=page_id, box=t2.to_original_box(sx, sy, sw, sh), raw=None, engine="opencv-mark/1",
                abstain=True, reason="illegible_mark", kind="mark", cropRef=f"{crop_ref}-m{j}"))
        v = fuse(candidates[i], struck=struck, illegible_mark=bool(smudges))
        abstained += v.abstain
        evidence.append(Evidence(
            pageId=page_id, box=t2.to_original_box(x, y, w, h), raw=v.raw, engine=v.engine,
            alternatives=v.alternatives, uncertain=v.uncertain, reason=v.reason, confidence=v.confidence,
            kind="line", struck=struck, abstain=v.abstain, cropRef=crop_ref))

    reasons = quality.flags()
    status = "noisy" if reasons else "ok"
    if regions and abstained / len(regions) > 0.5:
        status = "retake"
        reasons = reasons + ["unreadable"]
    if not regions:
        status, reasons = "retake", reasons + ["no_text_found"]
    timings["total"] = round((time.perf_counter() - t0) * 1000, 1)
    return PageResult(page_id, status, reasons, evidence, quality.__dict__, timings, failed_engines)


def verify_quantities(evidence: Sequence) -> int:
    """Count ingredient-like lines so the verifying stage does real work.

    Does not change evidence or guess missing amounts. Uncertain quantities stay
    flagged by fusion; this pass only inspects the readings already produced.
    """
    checked = 0
    for item in evidence:
        raw = item.get("raw") if isinstance(item, dict) else getattr(item, "raw", None)
        if not isinstance(raw, str) or not raw.strip():
            continue
        checked += 1
        from .fusion import quantities
        quantities(raw)
    return checked


def process_native_pdf_page(native_page, page_id: str) -> PageResult:
    """Embedded text layer: verbatim lines, still subject to the noise guard."""
    from .engines.native_pdf import ENGINE, version

    eng = f"{ENGINE}/{version()}"
    evidence = []
    for i, (box, text) in enumerate(native_page.lines):
        v = fuse([Candidate(eng, text, None, False)])
        evidence.append(Evidence(pageId=page_id, box=box, raw=v.raw, engine=eng, uncertain=v.uncertain,
                                 reason=v.reason, abstain=v.abstain, kind="line", cropRef=f"{page_id}-n{i}"))
    return PageResult(page_id, "ok", [], evidence)
