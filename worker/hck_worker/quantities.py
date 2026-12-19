"""Quantity, unit and fraction helpers for the four-pass handwriting pipeline."""
from __future__ import annotations

import re
from typing import Optional

UNICODE_FRACTIONS = {
    "½": "1/2", "¼": "1/4", "¾": "3/4", "⅓": "1/3", "⅔": "2/3",
    "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8", "⁄": "/",
}
BARE_FRACTION = re.compile(r"^(?:1/2|1/3|2/3|1/4|3/4|1/8|3/8|5/8|7/8)$")
PLAIN_QTY = re.compile(r"^(?:\d+\s+)?(?:\d+/\d+|\d+(?:\.\d+)?)$")
MANGLE_NUMBERS = {"12", "13", "14", "18", "23", "34", "112", "113", "114", "118", "213", "314"}
MANGLE_UNITS = {"tsp", "tbsp", "cup", "c", "t", "tb", "tbs"}
DITTO_UNITS = {'"', "''", "”", "“", "″"}
MEASURE_UNITS = {"cup", "tsp", "tbsp", "oz", "lb"}

_UNIT_WORDS = {
    "cup": "cup", "cups": "cup", "c": "cup", "c.": "cup",
    "tsp": "tsp", "teaspoon": "tsp", "teaspoons": "tsp", "t.": "tsp",
    "tbsp": "tbsp", "tablespoon": "tbsp", "tablespoons": "tbsp",
    "tbs": "tbsp", "tb": "tbsp", "tb.": "tbsp",
    "oz": "oz", "ounce": "oz", "ounces": "oz",
    "lb": "lb", "lbs": "lb", "#": "lb", "pound": "lb", "pounds": "lb",
}


def normalize_fractions(text: Optional[str]) -> str:
    value = "" if text is None else str(text)
    for src, dst in UNICODE_FRACTIONS.items():
        value = value.replace(src, dst)
    value = re.sub(r"\s*/\s*", "/", value)
    return re.sub(r"\s+", " ", value).strip()


def canonical_quantity(text: Optional[str]) -> str:
    return normalize_fractions(text)


def parse_quantity(text: Optional[str]) -> Optional[float]:
    value = canonical_quantity(text)
    if not value:
        return None
    mixed = re.fullmatch(r"(\d+)\s+(\d+)/(\d+)", value)
    if mixed and int(mixed.group(3)):
        return int(mixed.group(1)) + int(mixed.group(2)) / int(mixed.group(3))
    frac = re.fullmatch(r"(\d+)/(\d+)", value)
    if frac and int(frac.group(2)):
        return int(frac.group(1)) / int(frac.group(2))
    if re.fullmatch(r"\d+(?:\.\d+)?", value):
        return float(value)
    return None


def quantities_agree(left: Optional[str], right: Optional[str], tol: float = 0.02) -> bool:
    a, b = parse_quantity(left), parse_quantity(right)
    if a is None or b is None:
        return canonical_quantity(left) == canonical_quantity(right) and bool(canonical_quantity(left))
    return abs(a - b) <= tol


def normalize_unit(unit: Optional[str]) -> Optional[str]:
    if unit is None:
        return None
    raw = str(unit).strip()
    if not raw:
        return None
    if raw in DITTO_UNITS:
        return raw
    if raw == "T":
        return "tbsp"
    if raw == "t":
        return "tsp"
    key = raw.lower().rstrip(".")
    if raw.lower() in ("c.",):
        return "cup"
    return _UNIT_WORDS.get(raw.lower(), _UNIT_WORDS.get(key, raw.lower()))


def is_ditto_unit(unit: Optional[str]) -> bool:
    return bool(unit) and str(unit).strip() in DITTO_UNITS


def is_plain_quantity(text: Optional[str]) -> bool:
    value = canonical_quantity(text)
    return bool(value) and bool(PLAIN_QTY.fullmatch(value))


def is_bare_fraction(text: Optional[str]) -> bool:
    return bool(BARE_FRACTION.fullmatch(canonical_quantity(text)))


def split_glued_quantity(quantity: Optional[str], unit: Optional[str]) -> tuple[Optional[str], Optional[str]]:
    qty = None if quantity is None else str(quantity).strip()
    unt = None if unit is None else str(unit).strip()
    if qty and not unt:
        match = re.fullmatch(
            r"(.+?)\s+(cups?|c\.?|tsp|teaspoons?|tbsp|tbs|tb|tablespoons?|oz|ounces?|lbs?|pounds?|#|[Tt])",
            qty,
            re.IGNORECASE,
        )
        if match:
            return match.group(1).strip(), match.group(2).strip()
    return (qty or None), (unt or None)


def looks_like_step(text: Optional[str]) -> bool:
    value = (text or "").strip()
    if re.match(r"^(?:\d+[\).\:]|step\s+\d+)\s+\S+", value, re.IGNORECASE):
        return True
    if re.match(r"^(?:mix|stir|bake|combine|preheat|pour|fold|whisk|cook)\b", value, re.IGNORECASE) and len(value.split()) >= 4:
        return True
    return False


def suspected_fraction_mangle(quantity: Optional[str], unit: Optional[str], raw: Optional[str] = None) -> bool:
    unit_key = (normalize_unit(unit) or (unit or "")).lower()
    raw_unit = (unit or "").strip().lower()
    qty = canonical_quantity(quantity)
    blob = " ".join(x for x in (qty, raw_unit, raw or "") if x)
    if qty in MANGLE_NUMBERS and (unit_key in MANGLE_UNITS or raw_unit in MANGLE_UNITS):
        return True
    return bool(re.search(
        r"\b(?:12|13|14|18|23|34|112|113|114|118|213|314)\s*(?:tsp|tbsp|tbs|tb|cup|c|t)\b",
        blob,
        re.IGNORECASE,
    ))


def tokens(text: Optional[str]) -> set[str]:
    return set(re.findall(r"[a-z0-9]+", (text or "").lower()))


def token_overlap(left: Optional[str], right: Optional[str]) -> float:
    a, b = tokens(left), tokens(right)
    if not a or not b:
        return 0.0
    return len(a & b) / min(len(a), len(b))


def item_duplicated(ingredients: list[dict], item: Optional[str]) -> bool:
    needle = (item or "").strip().lower()
    if not needle:
        return False
    hits = 0
    for ing in ingredients:
        name = str(ing.get("item") or "").strip().lower()
        if name == needle or token_overlap(name, needle) >= 0.8:
            hits += 1
    return hits > 1


def leading_whole_restore(pass2_qty: Optional[str], pass3_qty: Optional[str]) -> Optional[str]:
    q = canonical_quantity(pass2_qty)
    other = canonical_quantity(pass3_qty)
    if not q or not other:
        return None
    match = re.search(r"(\d+) " + re.escape(q) + r"$", other)
    if match:
        return f"{match.group(1)} {q}"
    return None
