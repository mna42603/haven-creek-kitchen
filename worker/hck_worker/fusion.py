"""Combine independent readings of one region into evidence or an abstention.

Rules (from docs/recipe-intake.md): return unknown rather than plausible
values, compare independent readings for digits/fractions/units/temperatures/
times, flag disagreements and noisy text, never treat confidence as approval.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Optional

_FRACTIONS = {"½": "1/2", "¼": "1/4", "¾": "3/4", "⅓": "1/3", "⅔": "2/3", "⅛": "1/8", "⁄": "/"}
_QTY = re.compile(r"\d+\s+\d+/\d+|\d+/\d+|\d+(?:\.\d+)?")
LOW_CONFIDENCE = 0.80


def normalize(text: str) -> str:
    for k, v in _FRACTIONS.items():
        text = text.replace(k, v)
    text = re.sub(r"\s*/\s*", "/", text)
    text = re.sub(r"[\u2018\u2019]", "'", text)
    return re.sub(r"\s+", " ", text).strip()


def quantities(text: str) -> list[str]:
    return [re.sub(r"\s+", " ", q) for q in _QTY.findall(normalize(text))]


def looks_noisy(text: str) -> bool:
    """Gibberish guard so noise never reaches the recipe form."""
    t = text.strip()
    if len(t) < 2:
        return len(t) == 0 or not t.isalnum()
    good = sum(c.isalnum() or c in " /.,-'()°:;&%" for c in t)
    if good / len(t) < 0.75:
        return True
    letters = [w for w in re.findall(r"[A-Za-z]+", t) if len(w) >= 5]
    vowelless = [w for w in letters if not re.search(r"[aeiouyAEIOUY]", w)]
    return bool(letters) and len(vowelless) / len(letters) > 0.5


@dataclass
class Candidate:
    engine: str
    text: Optional[str]
    confidence: Optional[float]
    illegible: bool


@dataclass
class Verdict:
    raw: Optional[str]
    engine: str
    alternatives: list[str]
    uncertain: bool
    reason: Optional[str]
    confidence: Optional[float]
    abstain: bool


def fuse(cands: list[Candidate], struck: bool = False, illegible_mark: bool = False) -> Verdict:
    """cands are in priority order (first = preferred engine for this region)."""
    engines = "+".join(c.engine for c in cands) or "none"
    usable = [c for c in cands if c.text and not looks_noisy(c.text)]
    if not cands or all(not c.text for c in cands):
        reason = "unreadable" if any(c.illegible for c in cands) else "no_engine_reading"
        return Verdict(None, engines, [], True, reason, None, True)
    if not usable:
        return Verdict(None, engines, [], True, "noisy_text", None, True)
    if all(c.illegible for c in usable) and not illegible_mark:
        return Verdict(None, engines, [], True, "unreadable", None, True)

    best = usable[0]
    raw = normalize(best.text)
    alts = []
    for c in usable[1:]:
        n = normalize(c.text)
        if n.lower() != raw.lower() and n not in alts:
            alts.append(n)
    reason = None
    q_sets = {tuple(quantities(c.text)) for c in usable}
    if illegible_mark:
        reason = "illegible_mark"
    elif len(q_sets) > 1:
        reason = "engines_disagree"
    elif any(c.illegible for c in usable):
        reason = "quantity_uncertain" if quantities(raw) else "unreadable"
    elif best.confidence is not None and best.confidence < LOW_CONFIDENCE:
        reason = "low_confidence"
    elif struck:
        reason = "struck_through"
    elif len(cands) > len(usable) and quantities(raw):
        reason = "quantity_uncertain"  # another engine saw noise where this one saw a number
    return Verdict(raw, best.engine, alts, reason is not None, reason, best.confidence, False)
