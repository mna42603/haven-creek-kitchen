"""PaddleOCR adapter (print and some handwriting). Runs fully offline once models are cached."""
from __future__ import annotations

import os

import numpy as np

from .base import RawRead


class PaddleEngine:
    name = "paddleocr"

    def __init__(self, lang: str = "en", enable_mkldnn: bool = False):
        # Never phone home for model-source checks during recognition.
        os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")
        import paddleocr  # noqa: WPS433 (optional dependency)

        self.version = getattr(paddleocr, "__version__", "unknown")
        self._ocr = paddleocr.PaddleOCR(
            lang=lang,
            use_doc_orientation_classify=False,
            use_doc_unwarping=False,
            use_textline_orientation=False,
            # paddlepaddle 3.3 + oneDNN fails on PP-OCRv6 on the box (NotImplementedError
            # ConvertPirAttribute2RuntimeAttribute); plain CPU kernels work.
            enable_mkldnn=enable_mkldnn,
        )

    def read_page(self, rgb: np.ndarray) -> list[RawRead]:
        bgr = np.ascontiguousarray(rgb[:, :, ::-1])
        out: list[RawRead] = []
        for res in self._ocr.predict(bgr):
            data = res.json.get("res", res.json) if hasattr(res, "json") else res
            texts = data.get("rec_texts", [])
            scores = data.get("rec_scores", [])
            polys = data.get("rec_polys", data.get("dt_polys", []))
            for text, score, poly in zip(texts, scores, polys):
                pts = np.asarray(poly, dtype=float).reshape(-1, 2)
                x0, y0 = pts.min(axis=0)
                x1, y1 = pts.max(axis=0)
                out.append(RawRead((float(x0), float(y0), float(x1 - x0), float(y1 - y0)), str(text), float(score)))
        return out
