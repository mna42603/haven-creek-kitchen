import pytest

pymupdf = pytest.importorskip("pymupdf")

from hck_worker.engines import native_pdf  # noqa: E402
from hck_worker.pipeline import process_native_pdf_page  # noqa: E402

from .conftest import fixture_bytes  # noqa: E402


def test_embedded_text_is_used_before_ocr(truth):
    pages = native_pdf.extract(fixture_bytes("clean_print.pdf"))
    assert len(pages) == 1 and pages[0].has_text
    res = process_native_pdf_page(pages[0], "p1")
    assert [e.raw for e in res.evidence] == [t["text"] for t in truth["clean_print"]["lines"]]
    assert all(e.engine.startswith("native-pdf/") for e in res.evidence)


def test_scan_only_pdf_falls_back_to_raster():
    doc = pymupdf.open()
    page = doc.new_page(width=300, height=200)
    page.draw_rect(pymupdf.Rect(20, 20, 120, 60), color=(0, 0, 0))
    data = doc.tobytes()
    pages = native_pdf.extract(data)
    assert not pages[0].has_text
    rgb = native_pdf.rasterize(data, 0, dpi=72)
    assert rgb.shape == (200, 300, 3)
