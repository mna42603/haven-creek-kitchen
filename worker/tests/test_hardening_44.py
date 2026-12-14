"""Regression tests for #44: page-id path escape, PDF render cap, pinned setup, privacy, journal default."""
import json
import re
from pathlib import Path

import pytest

from hck_worker.__main__ import default_state_dir
from hck_worker.preprocess import InputRejected
from hck_worker.storage import DerivedStore, OriginalStore, valid_page_id

WORKER = Path(__file__).resolve().parents[1]


# ------------------------------------------------------------ page ids
@pytest.mark.parametrize("bad", ["C:x", "c:evil", "..", ".", "../x", "a/b", "a\\b", ".hidden", "p 1", "", "p\n", "a" * 65, None, 5])
def test_page_ids_outside_allowlist_are_rejected(bad):
    assert not valid_page_id(bad)


@pytest.mark.parametrize("good", ["p1", "page-2", "A_b-9", "a" * 64])
def test_page_ids_in_allowlist_are_accepted(good):
    assert valid_page_id(good)


@pytest.mark.parametrize("bad", ["C:x", "../escape.png", "a/b.png", "a\\b.png", ".hidden", "p1.png:stream", "p1..png", ""])
def test_derived_store_rejects_unsafe_names(tmp_path, bad):
    originals = OriginalStore(tmp_path / "originals")
    derived = DerivedStore(tmp_path / "derived", originals)
    with pytest.raises(ValueError):
        derived.put(bad, b"x")
    assert list((tmp_path / "derived").iterdir()) == []
    assert not (tmp_path / "escape.png").exists()


def test_derived_store_still_writes_normal_crop_names(tmp_path):
    originals = OriginalStore(tmp_path / "originals")
    derived = DerivedStore(tmp_path / "derived", originals)
    assert derived.put("p1-r0.png", b"crop").read_bytes() == b"crop"


def test_job_with_drive_relative_page_id_is_reported_not_written(tmp_path):
    from hck_worker.client import JobClient
    from hck_worker.engines.mock import ScriptedRegionEngine
    from hck_worker.worker import Worker

    from .conftest import fixture_bytes
    from .mock_server import TOKEN, MockJobServer

    pages = [{"id": "C:x", "sourceId": "s1", "index": 0, "side": "front", "rotation": 0, "crop": [0, 0, 1, 1]}]
    with MockJobServer({"s1": fixture_bytes("clean_print.jpg")}, pages) as srv:
        w = Worker(JobClient(srv.url, TOKEN), tmp_path, region_engines=[ScriptedRegionEngine(["x"])], clock=srv.clock)
        assert w.run_once() == "result:200"
        body = srv.accepted[0]
        assert body["error"] is True and body["code"] == "bad_page_id" and body["retryable"] is False
        assert "evidence" not in body


# ------------------------------------------------------------ PDF render cap
def _blank_pdf(width_pt, height_pt):
    pymupdf = pytest.importorskip("pymupdf")
    doc = pymupdf.open()
    doc.new_page(width=width_pt, height=height_pt)
    return doc.tobytes()


def test_normal_pdf_page_renders_at_requested_dpi():
    from hck_worker.engines import native_pdf

    rgb = native_pdf.rasterize(_blank_pdf(300, 200), 0, dpi=72)
    assert rgb.shape == (200, 300, 3)


def test_large_pdf_page_is_downscaled_under_limit_before_render():
    from hck_worker.engines import native_pdf

    # Letter page: about 0.48 MP at 72 dpi, about 3.7 MP at 200 dpi. Small limit keeps the test cheap.
    data = _blank_pdf(612, 792)
    limit = 1_000_000
    rgb = native_pdf.rasterize(data, 0, dpi=200, max_pixels=limit)
    assert rgb.shape[0] * rgb.shape[1] <= limit
    assert rgb.shape[0] * rgb.shape[1] > limit * 0.8  # downscaled, not shrunk to nothing


def test_pdf_page_too_large_even_at_72_dpi_is_refused():
    from hck_worker.engines import native_pdf

    data = _blank_pdf(5000, 5000)
    with pytest.raises(InputRejected) as e:
        native_pdf.rasterize(data, 0, dpi=200, max_pixels=1_000_000)
    assert e.value.code == "too_large"


def test_pdf_limit_defaults_to_image_limit():
    from hck_worker.engines import native_pdf
    from hck_worker.preprocess import MAX_PIXELS

    assert MAX_PIXELS == 40_000_000
    # 14400 pt square at 200 dpi is 1.6 gigapixels; refused before any render.
    with pytest.raises(InputRejected):
        native_pdf.rasterize(_blank_pdf(14400, 14400), 0)


# ------------------------------------------------------------ pinned setup
def _pins(path):
    pins = {}
    for line in path.read_text().splitlines():
        m = re.match(r"^([A-Za-z0-9._-]+)==(\S+)", line)
        if m:
            pins[m.group(1).lower()] = m.group(2).rstrip("\\").strip()
    return pins


@pytest.mark.parametrize("lock,src", [("requirements-dev.lock", "requirements-dev.txt"), ("requirements-ocr.lock", "requirements-ocr.txt")])
def test_lock_files_pin_every_package_with_hashes(lock, src):
    text = (WORKER / lock).read_text()
    pins = _pins(WORKER / lock)
    assert pins
    blocks = re.split(r"^(?=[A-Za-z0-9])", text, flags=re.M)
    for block in blocks:
        if re.match(r"^[A-Za-z0-9]", block):
            assert "--hash=sha256:" in block, block.splitlines()[0]
    for line in (WORKER / src).read_text().splitlines():
        m = re.match(r"^([A-Za-z0-9._-]+)==", line)
        if m:
            assert m.group(1).lower() in pins


def test_setup_script_uses_pinned_pip_and_hash_locked_requirements():
    s = (WORKER / "setup" / "setup-windows.ps1").read_text()
    assert "--upgrade pip" not in s
    assert re.search(r"\$PipVersion = '\d+\.\d+(\.\d+)?'", s)
    assert s.count("-m pip install --disable-pip-version-check -q --require-hashes") == 2
    assert "requirements-dev.lock" in s and "requirements-ocr.lock" in s
    assert "check_model_digests.py" in s


def test_recorded_model_digests_are_sha256():
    rec = json.loads((WORKER / "setup" / "model-digests.json").read_text())
    digests = [d for files in rec["paddle"].values() for d in files.values()]
    digests += [d for m in rec["ollama"].values() for d in m["blobs"].values()]
    assert digests and all(re.fullmatch(r"[0-9a-f]{64}", d) for d in digests)
    assert "qwen3-vl:2b-instruct" in rec["ollama"]


def test_model_digest_check_detects_mismatch_and_missing(tmp_path, monkeypatch):
    import importlib.util

    spec = importlib.util.spec_from_file_location("check_model_digests", WORKER / "setup" / "check_model_digests.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    cache = tmp_path / "paddlex"
    model = cache / "official_models" / "m1"
    model.mkdir(parents=True)
    (model / "inference.yml").write_bytes(b"weights")
    import hashlib

    good = hashlib.sha256(b"weights").hexdigest()
    digests = tmp_path / "d.json"
    digests.write_text(json.dumps({"paddle": {"m1": {"inference.yml": good}}, "ollama": {}}))
    monkeypatch.setenv("PADDLE_PDX_CACHE_HOME", str(cache))
    assert mod.main(["paddle", "--digests", str(digests)]) == 0
    (model / "inference.yml").write_bytes(b"tampered")
    assert mod.main(["paddle", "--digests", str(digests)]) == 1
    (model / "inference.yml").unlink()
    assert mod.main(["paddle", "--digests", str(digests)]) == 1

    models = tmp_path / "ollama"
    man = models / "manifests" / "registry.ollama.ai" / "library" / "qwen3-vl" / "2b-instruct"
    man.parent.mkdir(parents=True)
    blobs = models / "blobs"
    blobs.mkdir()
    cfg, weights = b'{"config": 1}', b"model weights"
    cfg_d, w_d = hashlib.sha256(cfg).hexdigest(), hashlib.sha256(weights).hexdigest()
    (blobs / f"sha256-{cfg_d}").write_bytes(cfg)
    (blobs / f"sha256-{w_d}").write_bytes(weights)

    def manifest(extra=b""):
        body = json.dumps({"schemaVersion": 2,
                           "config": {"mediaType": "config", "digest": f"sha256:{cfg_d}"},
                           "layers": [{"mediaType": "model", "digest": f"sha256:{w_d}"}]})
        return body.encode() + extra

    man.write_bytes(manifest())
    digests.write_text(json.dumps({"paddle": {}, "ollama": {"qwen3-vl:2b-instruct": {
        "blobs": {"config": cfg_d, "model": w_d}}}}))
    monkeypatch.setenv("OLLAMA_MODELS", str(models))
    assert mod.main(["ollama", "--digests", str(digests)]) == 0
    # Same manifest content, different file bytes (as reported on the Windows desktop): still ok.
    man.write_bytes(manifest(b"\r\n"))
    assert mod.main(["ollama", "--digests", str(digests)]) == 0
    # Tampered blob.
    (blobs / f"sha256-{w_d}").write_bytes(b"tampered weights")
    assert mod.main(["ollama", "--digests", str(digests)]) == 1
    (blobs / f"sha256-{w_d}").write_bytes(weights)
    # Missing blob.
    (blobs / f"sha256-{w_d}").unlink()
    assert mod.main(["ollama", "--digests", str(digests)]) == 1
    (blobs / f"sha256-{w_d}").write_bytes(weights)
    # Manifest that lists a different blob.
    other = hashlib.sha256(b"other").hexdigest()
    man.write_text(json.dumps({"config": {"mediaType": "config", "digest": f"sha256:{cfg_d}"},
                               "layers": [{"mediaType": "model", "digest": f"sha256:{other}"}]}))
    assert mod.main(["ollama", "--digests", str(digests)]) == 1
    man.write_bytes(b"not json")
    assert mod.main(["ollama", "--digests", str(digests)]) == 1
    assert mod.main(["ollama", "--model", "unknown:tag", "--digests", str(digests)]) == 2


# ------------------------------------------------------------ privacy
def test_setup_and_eval_do_not_record_computer_name():
    s = (WORKER / "setup" / "setup-windows.ps1").read_text()
    assert "COMPUTERNAME" not in s
    assert "never post" in s.lower()
    ev = (WORKER / "eval" / "run_eval.py").read_text()
    assert "platform.node()" not in ev


# ------------------------------------------------------------ journal default
def test_journal_defaults_to_local_app_data_on_windows():
    env = {"LOCALAPPDATA": str(Path("/synthetic/LocalAppData"))}
    assert default_state_dir(env, "win32") == str(Path("/synthetic/LocalAppData") / "HavenCreekWorker" / "worker-state")


def test_journal_default_elsewhere_is_not_current_folder(tmp_path):
    got = default_state_dir({"HOME": str(tmp_path)}, "linux")
    assert got == str(tmp_path / ".local" / "state" / "HavenCreekWorker" / "worker-state")
    assert default_state_dir({"HCK_STATE_DIR": "custom", "HOME": str(tmp_path)}, "linux") == "custom"
