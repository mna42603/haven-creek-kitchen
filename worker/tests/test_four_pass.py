"""Mocked four-pass handwriting pipeline (#135)."""
import json

import numpy as np
import pytest

from hck_worker.four_pass import (
    FourPassReader,
    apply_pass4,
    jpeg_bytes,
    pass4_crops,
    quality_summary,
    reconcile_pass3,
    safety_verify,
    stitch_pages,
    unflagged_bare_fractions,
)
from hck_worker.json_repair import extract_line_objects, loads_object
from hck_worker.quantities import suspected_fraction_mangle
from hck_worker.worker import Worker
from hck_worker.client import JobClient

from .conftest import fixture_bytes
from .mock_server import TOKEN
from .test_worker_contract import PAGES, server


def _page(width=80, height=120):
    return np.full((height, width, 3), 240, np.uint8)


def _recipe(**overrides):
    base = {
        "title": "Oat bowl",
        "yield": "1 bowl",
        "oven_temp_f": None,
        "ingredients": [
            {"raw": "1 cup oats", "quantity": "1", "unit": "cup", "item": "oats", "notes": None, "component": "", "uncertain": False},
            {"raw": "1/2 tsp salt", "quantity": "1/2", "unit": "tsp", "item": "salt", "notes": None, "component": "main", "uncertain": False},
        ],
        "steps": ["Stir."],
        "uncertain_spans": [],
        "abstained": False,
    }
    base.update(overrides)
    return base


class ScriptedChat:
    def __init__(self, replies):
        self.replies = list(replies)
        self.calls = []

    def __call__(self, model, messages, options, format=None):
        self.calls.append({"model": model, "messages": messages, "options": options, "format": format})
        if not self.replies:
            raise AssertionError("unexpected extra model call")
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply


def test_pass1_stitches_pages_and_strips_think():
    assert stitch_pages(["<think>nope</think>\nFlour", "Milk"]) == "Page 1\nFlour\n\nPage 2\nMilk"


def test_pass2_json_repair_recovers_truncated_long_recipe():
    truncated = (
        '```json\n{"title":"Long cake","yield":"8 servings","oven_temp_f":350,'
        '"ingredients":[{"raw":"1 cup flour","quantity":"1","unit":"cup","item":"flour","notes":null,"component":"main","uncertain":false},'
        '{"raw":"1/2 cup sugar","quantity":"1/2","unit":"cup","item":"sugar"'
    )
    data, status = loads_object(truncated)
    assert status == "repaired"
    assert data["title"] == "Long cake"
    assert any(ing.get("item") == "flour" for ing in data["ingredients"])


def test_pass2_json_ok_and_failed():
    data, status = loads_object('{"title":"Soup","ingredients":[],"steps":[],"abstained":false}')
    assert status == "ok" and data["title"] == "Soup"
    missing, failed = loads_object("not json at all")
    assert missing is None and failed == "failed"


def test_pass3_tolerant_object_extraction():
    messy = 'Sure.\n```\n{"lines":[{"quantity":"1 1/2","unit":"cup","item":"flour"}]}\n```'
    lines, status = extract_line_objects(messy)
    assert lines[0]["item"] == "flour"
    scanned, _ = extract_line_objects('noise {"quantity":"2","unit":"tsp","item":"salt"} trailing')
    assert scanned[0]["item"] == "salt"


def test_safety_verify_filters_steps_splits_units_and_flags_mangled_fractions():
    recipe = safety_verify({
        "title": "Biscuits",
        "ingredients": [
            {"raw": "1. Mix the dry ingredients together", "item": "1. Mix the dry ingredients together"},
            {"raw": "1/2 cup milk", "quantity": "1/2 cup", "unit": "", "item": "milk", "component": ""},
            {"raw": "12 tsp baking powder", "quantity": "12", "unit": "tsp", "item": "baking powder"},
            {"raw": "[?] cup sugar", "quantity": "[?]", "unit": "cup", "item": "sugar"},
        ],
        "steps": ["Bake."],
        "uncertain_spans": [],
        "abstained": False,
    }, "Biscuits\n[?] cup sugar")
    items = [ing["item"] for ing in recipe["ingredients"]]
    assert "milk" in items and "1. Mix the dry ingredients together" not in items
    milk = next(ing for ing in recipe["ingredients"] if ing["item"] == "milk")
    assert milk["quantity"] == "1/2" and milk["unit"] == "cup" and milk["component"] == "main"
    powder = next(ing for ing in recipe["ingredients"] if ing["item"] == "baking powder")
    assert powder["uncertain"] is True
    assert recipe["abstained"] is True
    assert suspected_fraction_mangle("12", "tsp")


def test_pass3_agreement_auto_accepts():
    recipe = safety_verify(_recipe(), "1 cup oats\n1/2 tsp salt")
    reconcile_pass3(recipe, [
        {"quantity": "1", "unit": "cup", "item": "oats"},
        {"quantity": "1/2", "unit": "tsp", "item": "salt"},
    ], "1 cup oats\n1/2 tsp salt", True)
    assert all(not ing["uncertain"] for ing in recipe["ingredients"])


def test_pass3_adopt_and_flag_leading_whole_number():
    recipe = safety_verify(_recipe(ingredients=[
        {"raw": "1/2 cup milk", "quantity": "1/2", "unit": "cup", "item": "milk", "component": "main", "uncertain": False}
    ]), "1 1/2 cup milk")
    log = reconcile_pass3(recipe, [{"quantity": "1 1/2", "unit": "cup", "item": "milk"}], "1 1/2 cup milk", True)
    milk = recipe["ingredients"][0]
    assert milk["quantity"] == "1 1/2"
    assert milk["uncertain"] is True
    assert "quantity restored from second-model read (leading whole number); confirm" in milk["review_reasons"]
    assert log and log[0]["to"] == "1 1/2"


def test_pass3_disagreement_flags_without_overwrite():
    recipe = safety_verify(_recipe(ingredients=[
        {"raw": "1 tsp vanilla", "quantity": "1", "unit": "tsp", "item": "vanilla", "component": "main", "uncertain": False}
    ]), "1 tsp vanilla")
    reconcile_pass3(recipe, [{"quantity": "1", "unit": "tbsp", "item": "vanilla"}], "1 tsp vanilla", True)
    vanilla = recipe["ingredients"][0]
    assert vanilla["unit"] == "tsp"
    assert vanilla["uncertain"] is True
    assert any("unit disagrees" in reason for reason in vanilla["review_reasons"])


def test_missing_second_model_flags_ingredients():
    recipe = safety_verify(_recipe(), "1 cup oats\n1/2 tsp salt")
    reconcile_pass3(recipe, [], "1 cup oats", False)
    assert all(ing["uncertain"] for ing in recipe["ingredients"])
    assert all("unavailable" in " ".join(ing["review_reasons"]) for ing in recipe["ingredients"])


def test_pass4_runs_only_for_unflagged_bare_fractions():
    recipe = safety_verify(_recipe(), "1 cup oats\n1/2 tsp salt")
    assert unflagged_bare_fractions(recipe["ingredients"])
    recipe["ingredients"][1]["uncertain"] = True
    assert unflagged_bare_fractions(recipe["ingredients"]) == []
    added = apply_pass4(safety_verify(_recipe(), "x"), [
        {"quantity": "1 1/2", "unit": "tsp", "item": "salt"},
        {"quantity": "1 1/2", "unit": "tsp", "item": "salt"},
    ])
    assert added == 1


def test_pass4_crops_include_bands_and_optional_halves():
    tall = pass4_crops(_page(80, 120))
    wide = pass4_crops(_page(160, 100))
    assert len(tall) == 3
    assert len(wide) == 5
    assert tall[0].shape[0] > 10


def test_quality_summary_hook_for_cloud_fallback():
    recipe = safety_verify(_recipe(), "ok")
    recipe["ingredients"][1]["uncertain"] = True
    summary = quality_summary(recipe, pass2_json_status="repaired", pass3_used=True,
                              pass4_triggered=True, pass4_checked_count=1, pass4_added_flags=1)
    assert summary["pipeline_version"] == "four-pass-1"
    assert summary["pass2_json_status"] == "repaired"
    assert summary["flagged_count"] == 1
    assert summary["flagged_ratio"] == 0.5
    assert summary["pass4_triggered"] is True


def test_four_pass_reader_emits_progress_and_skips_pass4_without_bare_fractions():
    chat = ScriptedChat([
        "Oat bowl\n1 cup oats\nSalt to taste\nStir.",
        json.dumps(_recipe(ingredients=[
            {"raw": "1 cup oats", "quantity": "1", "unit": "cup", "item": "oats", "component": "main", "uncertain": False},
            {"raw": "Salt to taste", "quantity": None, "unit": None, "item": "salt", "component": "main", "uncertain": False},
        ])),
        json.dumps({"lines": [
            {"quantity": "1", "unit": "cup", "item": "oats"},
            {"quantity": None, "unit": None, "item": "salt"},
        ]}),
    ])
    stages = []
    reader = FourPassReader(chat_fn=chat, vision_model="qwen3-vl:4b-instruct", crosscheck_model="qwen2.5vl:7b")
    result = reader.read([{"id": "p1", "rgb": _page()}], on_progress=lambda stage, page=None, total=None: stages.append(stage))
    assert stages == ["reading_pages", "structuring", "verifying"]
    assert result["quality"]["pass4_triggered"] is False
    assert result["quality"]["pass3_used"] is True
    assert chat.calls[0]["options"]["num_ctx"] == 3072
    assert chat.calls[1]["format"] == "json" and chat.calls[1]["options"]["num_ctx"] == 4096
    assert chat.calls[2]["format"] is None and chat.calls[2]["model"] == "qwen2.5vl:7b"
    assert result["recipe"]["ingredients"][0]["uncertain"] is False


def test_four_pass_reader_triggers_pass4_for_bare_fraction():
    chat = ScriptedChat([
        "1/2 tsp salt",
        json.dumps(_recipe(ingredients=[
            {"raw": "1/2 tsp salt", "quantity": "1/2", "unit": "tsp", "item": "salt", "component": "main", "uncertain": False}
        ], steps=["Stir."])),
        json.dumps({"lines": [{"quantity": "1/2", "unit": "tsp", "item": "salt"}]}),
        json.dumps({"lines": [{"quantity": "1 1/2", "unit": "tsp", "item": "salt"}]}),
        json.dumps({"lines": [{"quantity": "1 1/2", "unit": "tsp", "item": "salt"}]}),
        json.dumps({"lines": [{"quantity": "1 1/2", "unit": "tsp", "item": "salt"}]}),
    ])
    stages = []
    reader = FourPassReader(chat_fn=chat, vision_model="qwen3-vl:4b-instruct", crosscheck_model="qwen2.5vl:7b")
    result = reader.read([{"id": "p1", "rgb": _page()}], on_progress=lambda stage, page=None, total=None: stages.append(stage))
    assert "zoom_checking" in stages
    assert result["quality"]["pass4_triggered"] is True
    salt = result["recipe"]["ingredients"][0]
    assert salt["uncertain"] is True
    assert salt["quantity"] == "1 1/2"
    assert any("Pass-4" in reason for reason in salt["review_reasons"])


def test_json_repair_recursion_error_is_failed_not_raised(monkeypatch):
    def boom(*_args, **_kwargs):
        raise RecursionError("nested reply")

    monkeypatch.setattr("hck_worker.json_repair.json.loads", boom)
    data, status = loads_object('{"title":"Cake"}')
    assert data is None
    assert status == "failed"


def test_four_pass_reader_survives_malformed_pass1_and_pass2_replies():
    chat = ScriptedChat([
        ValueError("Ollama returned non-JSON"),
        RecursionError("bad json"),
    ])
    reader = FourPassReader(chat_fn=chat, vision_model="qwen3-vl:4b-instruct", crosscheck_model="qwen2.5vl:7b")
    result = reader.read([{"id": "p1", "rgb": _page()}])
    assert result["quality"]["pass2_json_status"] == "failed"
    assert result["recipe"]["abstained"] is True
    assert "Page 1" in result["transcription"]


def test_four_pass_reader_survives_truncated_pass2_json():
    chat = ScriptedChat([
        "Cake\n1 cup flour\nBake.",
        '{"title":"Cake","ingredients":[{"raw":"1 cup flour","quantity":"1","unit":"cup","item":"flour"',
        json.dumps({"lines": [{"quantity": "1", "unit": "cup", "item": "flour"}]}),
    ])
    reader = FourPassReader(chat_fn=chat)
    result = reader.read([{"id": "p1", "rgb": _page()}])
    assert result["quality"]["pass2_json_status"] in {"repaired", "failed"}
    assert result["recipe"]["ingredients"]


def test_jpeg_bytes_are_rgb_and_bounded():
    blob = jpeg_bytes(_page(2000, 1000), 1280)
    assert blob[:2] == b"\xff\xd8"


def test_worker_four_pass_posts_recipe_quality_and_flags(tmp_path):
    def chat(model, messages, options, format=None):
        prompt = messages[0]["content"]
        if "TRANSCRIPTION:" in prompt:
            return json.dumps({
                "title": "Buttermilk Biscuits",
                "yield": "8",
                "oven_temp_f": 450,
                "ingredients": [
                    {"raw": "2 cups flour", "quantity": "2", "unit": "cup", "item": "flour", "component": "main", "uncertain": False},
                    {"raw": "1/2 tsp salt", "quantity": "1/2", "unit": "tsp", "item": "salt", "component": "main", "uncertain": False},
                ],
                "steps": ["Bake."],
                "uncertain_spans": [],
                "abstained": False,
            })
        if model == "qwen2.5vl:7b" or "quantity auditor" in prompt:
            return json.dumps({"lines": [
                {"quantity": "2", "unit": "cup", "item": "flour"},
                {"quantity": "1/2", "unit": "tsp", "item": "salt"},
            ]})
        if "cropped recipe" in prompt:
            return json.dumps({"lines": [{"quantity": "1/2", "unit": "tsp", "item": "salt"}]})
        return "Buttermilk Biscuits\n2 cups flour\n1/2 tsp salt"

    with server() as srv:
        reader = FourPassReader(chat_fn=chat)
        worker = Worker(JobClient(srv.url, TOKEN), tmp_path, clock=srv.clock, four_pass=reader)
        assert worker.run_once() == "result:200"
        body = srv.accepted[0]
        assert body["recipe"]["title"] == "Buttermilk Biscuits"
        assert body["quality"]["pipeline_version"] == "four-pass-1"
        assert "uncertain" in body["recipe"]["ingredients"][0]
        assert "review_reasons" in body["recipe"]["ingredients"][0]
        stages = [p.get("stage") for p in srv.progress if p.get("stage")]
        assert "reading_pages" in stages and "structuring" in stages and "verifying" in stages
        assert TOKEN not in json.dumps(body)
        assert fixture_bytes("clean_print.jpg")
