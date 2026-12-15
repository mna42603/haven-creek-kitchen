"""Native document text: use an embedded PDF text layer before any OCR."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional

import numpy as np

ENGINE = "native-pdf"
MAX_PAGES = 50


def version() -> str:
    import pymupdf

    return pymupdf.VersionBind


@dataclass
class NativePage:
    index: int
    lines: list[tuple[list[float], str]] = field(default_factory=list)  # normalized box, text
    has_text: bool = False


def extract(pdf_bytes: bytes, min_chars: int = 8) -> list[NativePage]:
    """Return text lines with normalized boxes per page; has_text=False means scan-only."""
    import pymupdf

    out: list[NativePage] = []
    with pymupdf.open(stream=pdf_bytes, filetype="pdf") as doc:
        if doc.page_count > MAX_PAGES:
            raise ValueError("too_large")
        for i, page in enumerate(doc):
            pw, ph = page.rect.width, page.rect.height
            words = page.get_text("words")  # x0, y0, x1, y1, word, block, line, wordno
            groups: dict[tuple[int, int], list] = {}
            for w in words:
                groups.setdefault((w[5], w[6]), []).append(w)
            lines = []
            for key in sorted(groups, key=lambda k: (min(w[1] for w in groups[k]), k)):
                ws = sorted(groups[key], key=lambda w: w[7])
                x0, y0 = min(w[0] for w in ws), min(w[1] for w in ws)
                x1, y1 = max(w[2] for w in ws), max(w[3] for w in ws)
                text = " ".join(w[4] for w in ws)
                lines.append(([x0 / pw, y0 / ph, (x1 - x0) / pw, (y1 - y0) / ph], text))
            chars = sum(len(t) for _, t in lines)
            out.append(NativePage(index=i, lines=lines, has_text=chars >= min_chars))
    return out


def rasterize(pdf_bytes: bytes, index: int, dpi: int = 200, max_pixels: Optional[int] = None) -> np.ndarray:
    """Render one page. Above the pixel limit images use, render at a lower dpi instead (#44)."""
    import math

    import pymupdf

    from ..preprocess import MAX_PIXELS

    limit = MAX_PIXELS if max_pixels is None else max_pixels
    with pymupdf.open(stream=pdf_bytes, filetype="pdf") as doc:
        page = doc[index]
        # Check the page box before rendering so an oversized page cannot exhaust memory.
        scale = dpi / 72.0
        w_px = math.ceil(page.rect.width * scale)
        h_px = math.ceil(page.rect.height * scale)
        if w_px * h_px > limit:
            if page.rect.width * page.rect.height > limit:
                # Even 72 dpi would exceed the limit.
                from ..preprocess import InputRejected

                raise InputRejected("too_large")
            dpi = max(1, int(dpi * math.sqrt(limit / (w_px * h_px)) * 0.99))
        pix = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csRGB, alpha=False)
        if pix.width * pix.height > limit:
            from ..preprocess import InputRejected

            raise InputRejected("too_large")
        return np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3).copy()


def page_count(pdf_bytes: bytes) -> int:
    import pymupdf

    with pymupdf.open(stream=pdf_bytes, filetype="pdf") as doc:
        return doc.page_count
