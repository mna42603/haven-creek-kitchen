from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Protocol

import numpy as np


@dataclass
class RawRead:
    """A reading in WORKING-image pixel coordinates (x, y, w, h)."""

    box: tuple[float, float, float, float]
    text: Optional[str]
    confidence: Optional[float] = None
    illegible: bool = False


class PageEngine(Protocol):
    """Detects and reads lines on a whole working image (e.g. PaddleOCR)."""

    name: str
    version: str

    def read_page(self, rgb: np.ndarray) -> list[RawRead]: ...


class RegionEngine(Protocol):
    """Reads one cropped region (e.g. a local vision model)."""

    name: str
    version: str

    def read_region(self, rgb: np.ndarray) -> RawRead: ...


def label(engine) -> str:
    return f"{engine.name}/{engine.version}"
