"""Tolerant JSON recovery for local vision replies.

The model is asked for JSON, but replies can include markdown fences, leading
or trailing prose, or a truncated object. This module never executes content.
It returns a dict or None, plus a status of ok / repaired / failed.
"""
from __future__ import annotations

import json
import re
from typing import Any, Optional

_THINK = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_FENCE = re.compile(r"```(?:json)?\s*(.*?)```", re.DOTALL | re.IGNORECASE)
_OBJECT = re.compile(r"\{[^{}]*\}")


def strip_think(text: str) -> str:
    return _THINK.sub("", text or "").strip()


def strip_fences(text: str) -> str:
    text = strip_think(text)
    fenced = _FENCE.search(text)
    if fenced:
        return fenced.group(1).strip()
    return text.strip()


def extract_outer_object(text: str) -> Optional[str]:
    start = text.find("{")
    if start < 0:
        return None
    depth = 0
    in_str = False
    escape = False
    for i, ch in enumerate(text[start:], start):
        if in_str:
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
    return text[start:]


def _close_truncated(text: str) -> str:
    """Close an open string and any unmatched brackets or braces."""
    in_str = False
    escape = False
    stack: list[str] = []
    for ch in text:
        if in_str:
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch in "{[":
            stack.append("}" if ch == "{" else "]")
        elif ch in "}]" and stack and stack[-1] == ch:
            stack.pop()
    out = text
    if in_str:
        out += '"'
    out = re.sub(r",\s*$", "", out)
    while stack:
        out += stack.pop()
    return out


def recover_objects(text: str) -> list[dict]:
    found = []
    for match in _OBJECT.finditer(text or ""):
        blob = match.group(0)
        if '"item"' not in blob and '"quantity"' not in blob and '"raw"' not in blob:
            continue
        try:
            data = json.loads(blob)
        except (TypeError, ValueError, RecursionError):
            continue
        if isinstance(data, dict):
            found.append(data)
    return found


def loads_object(text: str) -> tuple[Optional[dict], str]:
    """Parse a JSON object from a model reply.

    Returns (object_or_none, status) where status is ok, repaired, or failed.
    """
    raw = text if isinstance(text, str) else ""
    cleaned = ""
    try:
        cleaned = strip_fences(raw)
        candidate = extract_outer_object(cleaned) or cleaned
        try:
            data = json.loads(candidate)
            if isinstance(data, dict):
                status = "ok" if cleaned == raw.strip() or cleaned == candidate else "repaired"
                if candidate != cleaned and cleaned.find("{") > 0:
                    status = "repaired"
                if raw.strip() != candidate and (raw.strip().startswith("```") or raw.strip()[:1] != "{"):
                    status = "repaired"
                return data, "ok" if status == "ok" and candidate == cleaned == raw.strip() else (
                    "ok" if raw.strip() == candidate else "repaired"
                )
        except (TypeError, ValueError, RecursionError):
            pass

        repaired = _close_truncated(candidate or cleaned)
        try:
            data = json.loads(repaired)
            if isinstance(data, dict):
                return data, "repaired"
        except (TypeError, ValueError, RecursionError):
            pass
    except RecursionError:
        return None, "failed"

    recovered = recover_objects(cleaned)
    if recovered:
        title = None
        title_match = re.search(r'"title"\s*:\s*"((?:\\.|[^"\\])*)"', cleaned)
        if title_match:
            title = title_match.group(1)
        ingredients = [obj for obj in recovered if "item" in obj or "raw" in obj or "quantity" in obj]
        steps = []
        steps_match = re.search(r'"steps"\s*:\s*\[(.*)', cleaned, re.DOTALL)
        if steps_match:
            steps = re.findall(r'"((?:\\.|[^"\\])*)"', steps_match.group(1))
        return {
            "title": title,
            "yield": None,
            "oven_temp_f": None,
            "ingredients": ingredients,
            "steps": steps,
            "uncertain_spans": [],
            "abstained": True,
        }, "repaired"
    return None, "failed"


def extract_line_objects(text: str) -> tuple[list[dict], str]:
    """Pass-3 helper: parse {lines:[...]} or fall back to scanning objects."""
    data, status = loads_object(text)
    if isinstance(data, dict) and isinstance(data.get("lines"), list):
        lines = [row for row in data["lines"] if isinstance(row, dict)]
        return lines, status
    scanned = recover_objects(strip_fences(text if isinstance(text, str) else ""))
    if scanned:
        return scanned, "repaired" if status != "ok" else status
    if isinstance(data, dict):
        # A single quantity object without a lines wrapper.
        if any(k in data for k in ("item", "quantity", "unit")):
            return [data], "repaired"
    return [], "failed" if status == "failed" else status
