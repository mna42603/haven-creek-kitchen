"""Deterministic test engines (no models, no network)."""
from __future__ import annotations

import numpy as np

from .base import RawRead


class ScriptedPageEngine:
    """Returns pre-set readings in working coordinates."""

    name = "mock-page"
    version = "1"

    def __init__(self, reads: list[RawRead]):
        self.reads = reads

    def read_page(self, rgb: np.ndarray) -> list[RawRead]:
        return list(self.reads)


class ScriptedRegionEngine:
    """Returns readings in call order (one per region)."""

    name = "mock-region"
    version = "1"

    def __init__(self, texts: list):
        self.texts = list(texts)
        self.calls = 0

    def read_region(self, rgb: np.ndarray) -> RawRead:
        item = self.texts[self.calls % len(self.texts)] if self.texts else None
        self.calls += 1
        if isinstance(item, tuple):
            text, illegible = item
        else:
            text, illegible = item, item is None
        return RawRead((0, 0, rgb.shape[1], rgb.shape[0]), text, 0.9 if text else None, illegible)
