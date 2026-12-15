"""Large phone photos are downscaled before OCR; EXIF orientation is applied (#92 PR C)."""
import io
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from hck_worker import pipeline
from hck_worker import preprocess as pp
from hck_worker.engines.base import RawRead
from hck_worker.preprocess import decode_image, downscale_for_ocr, identity

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"


def _jpeg(img: Image.Image, orientation=None) -> bytes:
    buf = io.BytesIO()
    if orientation is None:
        img.save(buf, format="JPEG", quality=92)
    else:
        exif = Image.Exif()
        exif[274] = orientation
        img.save(buf, format="JPEG", quality=92, exif=exif.tobytes())
    return buf.getvalue()


def test_small_image_is_unchanged():
    img = np.zeros((880, 1240, 3), np.uint8)
    out, t = downscale_for_ocr(img, identity(1240, 880))
    assert out is img
    assert t.to_original_box(0, 0, 1240, 880) == [0, 0, 1, 1]


def test_large_image_is_shrunk_to_long_edge_and_boxes_map_back():
    img = np.zeros((4032, 3024, 3), np.uint8)
    out, t = downscale_for_ocr(img, identity(3024, 4032))
    assert max(out.shape[:2]) == pp.OCR_LONG_EDGE
    assert out.shape[1] == round(3024 * pp.OCR_LONG_EDGE / 4032)
    # A box covering the whole working image maps to the whole original.
    box = t.to_original_box(0, 0, out.shape[1], out.shape[0])
    assert box == pytest.approx([0, 0, 1, 1], abs=1e-6)
    # A box in the middle maps to the same normalized place.
    h, w = out.shape[:2]
    box = t.to_original_box(w * 0.25, h * 0.5, w * 0.5, h * 0.25)
    assert box == pytest.approx([0.25, 0.5, 0.5, 0.25], abs=2e-3)


def test_exif_orientation_is_applied_on_decode():
    src = Image.open(FIXTURES / "clean_print.jpg").convert("RGB")  # 1240x880, landscape
    plain = decode_image(_jpeg(src))
    # Orientation 6: stored pixels are rotated 90 CCW; display rotates 90 CW.
    stored = src.transpose(Image.ROTATE_90)
    oriented = decode_image(_jpeg(stored, orientation=6))
    assert plain.shape == oriented.shape == (880, 1240, 3)
    assert np.abs(plain.astype(int) - oriented.astype(int)).mean() < 3


class RecordingPage:
    name, version = "rec", "1"

    def __init__(self):
        self.shapes = []

    def read_page(self, rgb):
        self.shapes.append(rgb.shape[:2])
        return []


def test_pipeline_downscales_large_pages_before_ocr_but_measures_quality_before():
    src = Image.open(FIXTURES / "shadowed_page.jpg").convert("RGB")
    small = np.array(src)
    big = np.array(src.resize((src.width * 3, src.height * 3), Image.LANCZOS))
    a, b = RecordingPage(), RecordingPage()
    ra = pipeline.process_image(small, "p1", page_engines=[a])
    rb = pipeline.process_image(big, "p1", page_engines=[b])
    assert max(b.shapes[0]) <= pp.OCR_LONG_EDGE
    assert max(a.shapes[0]) == max(small.shape[:2])
    assert rb.quality["shadow"] == pytest.approx(pipeline.process_image(big, "p1").quality["shadow"])
    assert "shadow" in rb.reasons


def test_quality_flags_use_captured_resolution():
    src = Image.open(FIXTURES / "clean_print.jpg").convert("RGB")
    big = np.array(src.resize((src.width * 3, src.height * 3), Image.LANCZOS))
    full_quality = pp.measure_quality(pp.to_gray(big), 0.0)
    res = pipeline.process_image(big, "p1")
    assert res.quality["blur"] == full_quality.blur
    assert res.quality["shadow"] == full_quality.shadow


def test_keep_alive_default_and_config():
    from hck_worker.engines.ollama_vision import build_request, keep_alive_from_env

    assert keep_alive_from_env({}) == "30m"
    assert keep_alive_from_env({"HCK_OLLAMA_KEEP_ALIVE": "45"}) == "45m"
    assert keep_alive_from_env({"HCK_OLLAMA_KEEP_ALIVE": "2h"}) == "2h"
    assert keep_alive_from_env({"HCK_OLLAMA_KEEP_ALIVE": "-1"}) == "-1"
    assert keep_alive_from_env({"HCK_OLLAMA_KEEP_ALIVE": "forever"}) == "30m"
    assert build_request("qwen3-vl:2b-instruct", b"png")["keep_alive"] == keep_alive_from_env()
    assert build_request("qwen3-vl:2b-instruct", b"png", "15m")["keep_alive"] == "15m"


def test_keep_alive_is_sent_in_the_chat_request(monkeypatch):
    from hck_worker.engines.ollama_vision import OllamaVisionEngine

    sent = []

    class Resp(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def opener(req, timeout=None):
        sent.append(json.loads(req.data))
        return Resp(json.dumps({"message": {"content": '{"text": "1 cup", "illegible": false}'}}).encode())

    monkeypatch.setenv("HCK_OLLAMA_KEEP_ALIVE", "20m")
    eng = OllamaVisionEngine(endpoint="http://127.0.0.1:11434", opener=opener)
    eng.read_region(np.full((20, 60, 3), 255, np.uint8))
    assert sent[0]["keep_alive"] == "20m"
    assert "tools" not in sent[0]


import json
