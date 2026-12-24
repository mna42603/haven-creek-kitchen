"""OpenCV preprocessing with reversible transforms.

Every derived image keeps a 3x3 matrix mapping its pixels back to the original
source pixels, so evidence boxes always point into the immutable original.
"""
from __future__ import annotations

import io
from dataclasses import dataclass

import cv2
import numpy as np
from PIL import Image, ImageOps

MAX_PIXELS = 40_000_000
MAX_BYTES = 12 * 1024 * 1024


class InputRejected(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def decode_image(data: bytes, max_pixels: int = MAX_PIXELS) -> np.ndarray:
    """Decode to an RGB array after checking byte and pixel limits."""
    if len(data) > MAX_BYTES:
        raise InputRejected("too_large")
    try:
        with Image.open(io.BytesIO(data)) as im:
            w, h = im.size
            if w * h > max_pixels:
                raise InputRejected("too_large")
            # Phone photos often store pixels sideways with an EXIF orientation tag.
            # Browsers show the oriented image, and crops are normalized to what the
            # user saw, so orient the pixels the same way before anything else (#92).
            im = ImageOps.exif_transpose(im)
            im = im.convert("RGB")
            return np.array(im)
    except InputRejected:
        raise
    except Exception as exc:  # decode errors are reported, never retried as text
        raise InputRejected("decode_failed") from exc


@dataclass
class Transform:
    """Maps working-image pixels to original-image pixels."""

    matrix: np.ndarray  # 3x3
    orig_w: int
    orig_h: int

    def then(self, work_to_prev: np.ndarray) -> "Transform":
        """Compose: new working image -> previous working image -> original."""
        return Transform(self.matrix @ work_to_prev, self.orig_w, self.orig_h)

    def to_original_box(self, x: float, y: float, w: float, h: float) -> list[float]:
        pts = np.array([[x, y, 1], [x + w, y, 1], [x, y + h, 1], [x + w, y + h, 1]], dtype=float).T
        mapped = self.matrix @ pts
        xs, ys = mapped[0], mapped[1]
        x0, x1 = max(xs.min(), 0), min(xs.max(), self.orig_w)
        y0, y1 = max(ys.min(), 0), min(ys.max(), self.orig_h)
        return [x0 / self.orig_w, y0 / self.orig_h, max(x1 - x0, 0) / self.orig_w, max(y1 - y0, 0) / self.orig_h]


def identity(w: int, h: int) -> Transform:
    return Transform(np.eye(3), w, h)


def _affine3(m2x3: np.ndarray) -> np.ndarray:
    return np.vstack([m2x3, [0, 0, 1]])


def apply_page_transform(rgb: np.ndarray, rotation: int = 0, crop=(0, 0, 1, 1)) -> tuple[np.ndarray, Transform]:
    """Apply the manifest's crop (normalized original coords) then a clockwise rotation."""
    h, w = rgb.shape[:2]
    t = identity(w, h)
    cx, cy, cw, ch = crop
    x0, y0 = int(round(cx * w)), int(round(cy * h))
    x1, y1 = int(round((cx + cw) * w)), int(round((cy + ch) * h))
    x0, y0, x1, y1 = max(0, x0), max(0, y0), min(w, x1), min(h, y1)
    if x1 - x0 < 8 or y1 - y0 < 8:
        raise InputRejected("bad_crop")
    img = rgb[y0:y1, x0:x1]
    t = t.then(np.array([[1, 0, x0], [0, 1, y0], [0, 0, 1]], dtype=float))
    rotation = int(rotation) % 360
    if rotation not in (0, 90, 180, 270):
        raise InputRejected("bad_rotation")
    ih, iw = img.shape[:2]
    if rotation == 90:
        img = cv2.rotate(img, cv2.ROTATE_90_CLOCKWISE)
        back = np.array([[0, 1, 0], [-1, 0, ih - 1], [0, 0, 1]], dtype=float)
    elif rotation == 180:
        img = cv2.rotate(img, cv2.ROTATE_180)
        back = np.array([[-1, 0, iw - 1], [0, -1, ih - 1], [0, 0, 1]], dtype=float)
    elif rotation == 270:
        img = cv2.rotate(img, cv2.ROTATE_90_COUNTERCLOCKWISE)
        back = np.array([[0, -1, iw - 1], [1, 0, 0], [0, 0, 1]], dtype=float)
    else:
        back = np.eye(3)
    return np.ascontiguousarray(img), t.then(back)


def to_gray(rgb: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)


def background(gray: np.ndarray) -> np.ndarray:
    k = max(15, (min(gray.shape[:2]) // 40) | 1)
    dil = cv2.dilate(gray, np.ones((7, 7), np.uint8))
    return cv2.medianBlur(dil, k if k % 2 else k + 1)


def remove_shadow(gray: np.ndarray) -> np.ndarray:
    """Divide out the estimated paper background (shadows, uneven light)."""
    bg = background(gray).astype(np.float32)
    norm = gray.astype(np.float32) / np.maximum(bg, 1.0) * 255.0
    return np.clip(norm, 0, 255).astype(np.uint8)


def binarize(gray: np.ndarray) -> np.ndarray:
    """Return ink=255 on black background."""
    _, otsu = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    return otsu


def estimate_skew(ink: np.ndarray, max_deg: float = 10.0, step: float = 0.25) -> float:
    """Projection-profile skew search. Positive = text rotated counter-clockwise."""
    h, w = ink.shape[:2]
    scale = 800.0 / max(h, w)
    small = cv2.resize(ink, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA) if scale < 1 else ink
    sh, sw = small.shape[:2]
    best, best_score = 0.0, -1.0
    for angle in np.arange(-max_deg, max_deg + step / 2, step):
        m = cv2.getRotationMatrix2D((sw / 2, sh / 2), float(angle), 1.0)
        rot = cv2.warpAffine(small, m, (sw, sh), flags=cv2.INTER_NEAREST, borderValue=0)
        rows = rot.sum(axis=1, dtype=np.float64)
        score = float(np.var(rows))
        if score > best_score:
            best, best_score = float(angle), score
    return -best


def deskew(img: np.ndarray, angle: float, t: Transform, border=255) -> tuple[np.ndarray, Transform]:
    if abs(angle) < 0.2:
        return img, t
    h, w = img.shape[:2]
    m = cv2.getRotationMatrix2D((w / 2, h / 2), -angle, 1.0)
    out = cv2.warpAffine(img, m, (w, h), flags=cv2.INTER_LINEAR, borderValue=border)
    inv = np.linalg.inv(_affine3(m))
    return out, t.then(inv)


@dataclass
class Quality:
    blur: float
    shadow: float
    skew: float

    def flags(self) -> list[str]:
        out = []
        if self.shadow > 0.12:
            out.append("shadow")
        if self.blur < 40:
            out.append("blur")
        return out


def measure_quality(gray: np.ndarray, skew: float) -> Quality:
    bg = background(gray).astype(np.float32)
    shadow = float(np.std(bg) / max(np.mean(bg), 1.0))
    blur = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    return Quality(blur=round(blur, 1), shadow=round(shadow, 3), skew=round(skew, 2))


def segment_lines(ink: np.ndarray, min_h: int = 8) -> list[tuple[int, int, int, int]]:
    """Group ink into text-line boxes (x, y, w, h) in working pixels, top to bottom."""
    h, w = ink.shape[:2]
    clean = cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
    kx = max(25, w // 30)
    joined = cv2.dilate(clean, cv2.getStructuringElement(cv2.MORPH_RECT, (kx, 3)))
    n, labels, stats, _ = cv2.connectedComponentsWithStats(joined, 8)
    boxes = []
    for i in range(1, n):
        x, y, bw, bh, area = stats[i]
        if bh < min_h or bw < 20 or area < 150:
            continue
        if bh > h * 0.5:
            continue
        touches_side = x <= 1 or x + bw >= w - 1
        if touches_side and bw < 3 * bh:
            continue  # page edge or shadow boundary, not text
        boxes.append([int(x), int(y), int(bw), int(bh)])
    # merge boxes on the same line (vertical overlap > 50%)
    boxes.sort(key=lambda b: (b[1], b[0]))
    merged: list[list[int]] = []
    for b in boxes:
        for m in merged:
            top, bot = max(m[1], b[1]), min(m[1] + m[3], b[1] + b[3])
            if bot - top > 0.5 * min(m[3], b[3]):
                x0, y0 = min(m[0], b[0]), min(m[1], b[1])
                x1, y1 = max(m[0] + m[2], b[0] + b[2]), max(m[1] + m[3], b[1] + b[3])
                m[:] = [x0, y0, x1 - x0, y1 - y0]
                break
        else:
            merged.append(list(b))
    pad = 4
    out = []
    for x, y, bw, bh in sorted(merged, key=lambda b: b[1]):
        x0, y0 = max(0, x - pad), max(0, y - pad)
        out.append((x0, y0, min(w, x + bw + pad) - x0, min(h, y + bh + pad) - y0))
    return out


def detect_strike(ink_line: np.ndarray) -> bool:
    """A long horizontal stroke through the middle band of a line = strike-through."""
    h, w = ink_line.shape[:2]
    cols = np.where(ink_line.max(axis=0) > 0)[0]
    if len(cols) < 20 or h < 10:
        return False
    text_w = cols[-1] - cols[0]
    k = max(20, int(text_w * 0.45))
    horiz = cv2.morphologyEx(ink_line, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (k, 1)))
    rows = np.where(horiz.max(axis=1) > 0)[0]
    if len(rows) == 0:
        return False
    mid = float(rows.mean()) / h
    return bool(0.3 <= mid <= 0.75)


def large_background(gray: np.ndarray) -> np.ndarray:
    """Paper estimate that follows shadows but ignores blots smaller than ~1/6 page."""
    h, w = gray.shape[:2]
    small = cv2.resize(gray, (max(1, w // 4), max(1, h // 4)), interpolation=cv2.INTER_AREA)
    small = cv2.dilate(small, np.ones((3, 3), np.uint8))
    k = max(21, (min(small.shape[:2]) // 5) | 1)
    bg = cv2.medianBlur(small, k)
    return cv2.resize(bg, (w, h), interpolation=cv2.INTER_LINEAR)


def detect_smudges(gray: np.ndarray, line_h: float) -> list[tuple[int, int, int, int]]:
    """Solid, soft-edged mid-tone blobs about one text line tall: likely an
    illegible mark (a stain or smear over a figure). Heuristic only; it makes
    the worker abstain, it never produces a reading. Boxes in image pixels.
    """
    bg = large_background(gray).astype(np.float32)
    flat = np.clip(gray.astype(np.float32) / np.maximum(bg, 1.0) * 255.0, 0, 255).astype(np.uint8)
    mid = cv2.inRange(flat, 60, 222)
    k = max(5, int(line_h * 0.18)) | 1
    mid = cv2.morphologyEx(mid, cv2.MORPH_OPEN, np.ones((k, k), np.uint8))
    mid = cv2.morphologyEx(mid, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    n, labels, stats, _ = cv2.connectedComponentsWithStats(mid, 8)
    h, w = gray.shape[:2]
    out = []
    for i in range(1, n):
        x, y, bw, bh, area = stats[i]
        if bh < 0.6 * line_h or bh > 4 * line_h or bw < 0.5 * line_h or bw > 8 * line_h:
            continue
        if x <= 1 or y <= 1 or x + bw >= w - 1 or y + bh >= h - 1:
            continue
        if area / float(bw * bh) < 0.5:
            continue
        out.append((int(x), int(y), int(bw), int(bh)))
    return out


OCR_LONG_EDGE = 2000


def downscale_for_ocr(img: np.ndarray, t: Transform, long_edge: int = OCR_LONG_EDGE) -> tuple[np.ndarray, Transform]:
    """Shrink a large page so its long edge is at most long_edge, and record the scale (#92).

    Smaller images are left unchanged. The returned transform still maps working
    pixels back to the original, so evidence boxes stay in original coordinates.
    """
    h, w = img.shape[:2]
    if long_edge <= 0 or max(h, w) <= long_edge:
        return img, t
    scale = long_edge / float(max(h, w))
    nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
    small = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_AREA)
    back = np.array([[w / nw, 0, 0], [0, h / nh, 0], [0, 0, 1]], dtype=float)
    return np.ascontiguousarray(small), t.then(back)
