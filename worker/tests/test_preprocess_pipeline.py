import numpy as np
import pytest
from PIL import Image

from hck_worker import preprocess as pp
from hck_worker.engines.base import RawRead
from hck_worker.engines.mock import ScriptedPageEngine, ScriptedRegionEngine
from hck_worker.fusion import Candidate, fuse, looks_noisy, quantities
from hck_worker.pipeline import process_image

from .conftest import FIXTURES


def load(name):
    return np.array(Image.open(FIXTURES / f"{name}.jpg").convert("RGB"))


def iou(a, b):
    ax0, ay0, ax1, ay1 = a[0], a[1], a[0] + a[2], a[1] + a[3]
    bx0, by0, bx1, by1 = b[0], b[1], b[0] + b[2], b[1] + b[3]
    iw, ih = max(0, min(ax1, bx1) - max(ax0, bx0)), max(0, min(ay1, by1) - max(ay0, by0))
    inter = iw * ih
    return inter / (a[2] * a[3] + b[2] * b[3] - inter)


def test_page_transform_maps_back_to_original():
    rgb = np.zeros((100, 200, 3), np.uint8)
    for rot in (0, 90, 180, 270):
        work, t = pp.apply_page_transform(rgb, rot, (0.5, 0.0, 0.5, 1.0))
        h, w = work.shape[:2]
        box = t.to_original_box(0, 0, w, h)
        assert box == pytest.approx([0.5, 0.0, 0.5, 1.0], abs=0.011)
    with pytest.raises(pp.InputRejected):
        pp.apply_page_transform(rgb, 45)


def test_decode_limits():
    with pytest.raises(pp.InputRejected) as e:
        pp.decode_image(b"not an image")
    assert e.value.code == "decode_failed"
    with pytest.raises(pp.InputRejected) as e:
        pp.decode_image((FIXTURES / "clean_print.jpg").read_bytes(), max_pixels=1000)
    assert e.value.code == "too_large"


def test_deskew_and_shadow_detection_on_shadowed_page():
    gray = pp.to_gray(load("shadowed_page"))
    flat = pp.remove_shadow(gray)
    skew = pp.estimate_skew(pp.binarize(flat))
    assert skew == pytest.approx(4.0, abs=0.5)
    q = pp.measure_quality(gray, skew)
    assert "shadow" in q.flags()
    assert pp.measure_quality(pp.to_gray(load("clean_print")), 0).flags() == []


@pytest.mark.parametrize("name", ["clean_print", "block_handwriting", "cursive", "mixed_corrections", "shadowed_page", "unreadable_fraction", "injection_note"])
def test_lines_found_in_original_coordinates(name, truth):
    res = process_image(load(name), "p1")
    lines = [e for e in res.evidence if e.kind == "line"]
    expected = truth[name]["lines"]
    assert len(lines) == len(expected)
    for e, t in zip(lines, expected):
        cx, cy = t["box"][0] + t["box"][2] / 2, t["box"][1] + t["box"][3] / 2
        assert e.box[0] <= cx <= e.box[0] + e.box[2] and e.box[1] <= cy <= e.box[1] + e.box[3], (name, t["text"])
        assert iou(e.box, t["box"]) > 0.4, (name, t["text"], e.box, t["box"])
    # no engines => every line is an explicit abstention, never a guess
    assert all(e.abstain and e.raw is None for e in lines)


def test_strike_through_detected_only_on_struck_line(truth):
    res = process_image(load("mixed_corrections"), "p1")
    lines = [e for e in res.evidence if e.kind == "line"]
    assert [e.struck for e in lines] == [t["struck"] for t in truth["mixed_corrections"]["lines"]]


@pytest.mark.parametrize("name", ["mixed_corrections", "unreadable_fraction", "shadowed_page"])
def test_evidence_is_json_serializable(name):
    import json

    res = process_image(load(name), "p1")
    json.dumps([e.to_dict() for e in res.evidence])  # regression: numpy bools broke result posting


def test_unreadable_fraction_abstains(truth):
    res = process_image(load("unreadable_fraction"), "p1")
    marks = [e for e in res.evidence if e.kind == "mark"]
    assert len(marks) == 1
    assert marks[0].abstain and marks[0].raw is None and marks[0].reason == "illegible_mark"
    assert iou(marks[0].box, truth["unreadable_fraction"]["lines"][2]["illegible_box"]) > 0.6
    for other in ["clean_print", "shadowed_page", "cursive", "block_handwriting", "mixed_corrections"]:
        assert not [e for e in process_image(load(other), "p").evidence if e.kind == "mark"], other


def test_reading_next_to_illegible_mark_is_flagged_not_trusted():
    rgb = load("unreadable_fraction")
    # an engine that confidently "reads" a quantity under the stain must still be flagged
    region = ScriptedRegionEngine(["Vanilla Pudding", "2 cups milk", "1/2 cup sugar", "3 tbsp cornstarch", "1 tsp vanilla"])
    res = process_image(rgb, "p1", region_engines=[region])
    line = [e for e in res.evidence if e.kind == "line"][2]
    assert line.uncertain and line.reason == "illegible_mark"


def test_engine_reads_attach_to_lines(truth):
    rgb = load("clean_print")
    h, w = rgb.shape[:2]
    reads = [RawRead((t["box"][0] * w, t["box"][1] * h, t["box"][2] * w, t["box"][3] * h), t["text"], 0.99) for t in truth["clean_print"]["lines"]]
    res = process_image(rgb, "p1", page_engines=[ScriptedPageEngine(reads)])
    lines = [e for e in res.evidence if e.kind == "line"]
    assert [e.raw for e in lines] == [t["text"] for t in truth["clean_print"]["lines"]]
    assert res.status == "ok" and all(not e.uncertain for e in lines)


def test_fusion_rules():
    ok = fuse([Candidate("a/1", "3/4 cup milk", 0.98, False), Candidate("b/1", "3/4 cup milk", None, False)])
    assert not ok.uncertain and ok.raw == "3/4 cup milk"
    dis = fuse([Candidate("a/1", "3/4 cup milk", 0.98, False), Candidate("b/1", "1/4 cup milk", None, False)])
    assert dis.uncertain and dis.reason == "engines_disagree" and dis.alternatives == ["1/4 cup milk"]
    assert fuse([Candidate("a/1", None, None, True)]).abstain
    noisy = fuse([Candidate("a/1", "#~@ |||{}", 0.9, False)])
    assert noisy.abstain and noisy.reason == "noisy_text"
    low = fuse([Candidate("a/1", "2 eggs", 0.5, False)])
    assert low.uncertain and low.reason == "low_confidence"
    q = fuse([Candidate("a/1", "[?] cup sugar", None, True), Candidate("b/1", "cup sugar", 0.99, False)])
    assert q.uncertain
    assert quantities("1 1/2 cups and ½ tsp") == ["1 1/2", "1/2"]
    assert looks_noisy("xkcd qwrtzpl mnbvc") and not looks_noisy("Bake at 350 F")
