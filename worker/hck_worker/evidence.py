"""Evidence records returned to the job server.

Coordinates are [x, y, w, h] normalized to the ORIGINAL source pixels, before
the page's rotation/crop, so a reviewer crop is always cut from the immutable
original. An abstention carries raw=None and a reason; it never carries a guess.
"""
from __future__ import annotations

from dataclasses import dataclass, field, asdict
from typing import Optional
import math
import re

_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")
MAX_TEXT = 500

# Reasons the worker may give. Kept as a closed list so reviewers see stable labels.
REASONS = {
    "unreadable",
    "illegible_mark",
    "engines_disagree",
    "low_confidence",
    "noisy_text",
    "struck_through",
    "quantity_uncertain",
    "no_engine_reading",
    "shadow",
    "blur",
}


def clean_text(value: Optional[str]) -> Optional[str]:
    """Treat engine output strictly as data: strip control chars, cap length."""
    if value is None:
        return None
    value = _CONTROL.sub("", str(value)).strip()
    value = re.sub(r"\s+", " ", value)
    return value[:MAX_TEXT]


def clamp_box(box) -> list[float]:
    x, y, w, h = (float(v) for v in box)
    if any(math.isnan(v) or math.isinf(v) for v in (x, y, w, h)):
        raise ValueError("box contains non-finite values")
    x = min(max(x, 0.0), 1.0)
    y = min(max(y, 0.0), 1.0)
    w = min(max(w, 0.0), 1.0 - x)
    h = min(max(h, 0.0), 1.0 - y)
    return [round(x, 5), round(y, 5), round(w, 5), round(h, 5)]


@dataclass
class Reading:
    """One engine's reading of one region, in normalized original coordinates."""

    engine: str  # "name/version"
    text: Optional[str]
    box: list[float]
    confidence: Optional[float] = None
    illegible: bool = False  # engine itself reported unreadable content


@dataclass
class Evidence:
    pageId: str
    box: list[float]
    raw: Optional[str]
    engine: str
    alternatives: list[str] = field(default_factory=list)
    uncertain: bool = False
    reason: Optional[str] = None
    confidence: Optional[float] = None
    kind: str = "line"
    struck: bool = False
    abstain: bool = False
    cropRef: Optional[str] = None

    def __post_init__(self) -> None:
        self.box = clamp_box(self.box)
        # numpy scalars from OpenCV checks must not leak into the JSON result
        self.struck, self.abstain, self.uncertain = bool(self.struck), bool(self.abstain), bool(self.uncertain)
        self.raw = clean_text(self.raw)
        self.alternatives = [a for a in (clean_text(a) for a in self.alternatives) if a and a != self.raw][:5]
        if self.reason is not None and self.reason not in REASONS:
            raise ValueError(f"unknown reason {self.reason!r}")
        if self.abstain:
            # An abstention never carries a guessed value.
            self.raw = None
            self.uncertain = True
            if not self.reason:
                raise ValueError("abstention needs a reason")
        if self.raw is None and not self.abstain:
            raise ValueError("empty reading must be an abstention")
        if self.uncertain and not self.reason:
            raise ValueError("uncertain evidence needs a reason")
        if self.confidence is not None:
            self.confidence = round(min(max(float(self.confidence), 0.0), 1.0), 3)

    def to_dict(self) -> dict:
        return asdict(self)
