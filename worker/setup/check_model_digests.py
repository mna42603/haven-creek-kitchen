"""Check locally cached model files against the digests recorded in model-digests.json (#44).

Usage (from the worker folder, with the venv python):
  python setup/check_model_digests.py paddle
  python setup/check_model_digests.py ollama --model qwen3-vl:2b-instruct

Exit 0 when every recorded file matches, 1 on a mismatch or a missing file, 2 when
the model has no recorded digest. Reads local files only; no network. Prints file
names and digest prefixes only.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def check_paddle(record: dict) -> int:
    root = Path(os.environ.get("PADDLE_PDX_CACHE_HOME") or Path.home() / ".paddlex") / "official_models"
    bad = 0
    for model, files in record.items():
        for name, digest in files.items():
            path = root / model / name
            if not path.is_file():
                print(f"paddle {model}/{name}: missing")
                bad += 1
            elif sha256_file(path) != digest:
                print(f"paddle {model}/{name}: digest mismatch")
                bad += 1
    print("paddle model digests: " + ("ok" if not bad else f"{bad} problem(s)"))
    return 1 if bad else 0


def check_ollama(record: dict, model: str) -> int:
    """Check the blobs the local manifest references against the recorded blob digests.

    The manifest file itself is parsed, not hashed: its bytes can differ between
    machines (reported on the Windows desktop) while the model ID and blobs match.
    """
    if model not in record:
        print(f"ollama {model}: no recorded digest; refusing to use an unpinned model")
        return 2
    expected = dict(record[model]["blobs"])
    name, _, tag = model.partition(":")
    tag = tag or "latest"
    root = Path(os.environ.get("OLLAMA_MODELS") or Path.home() / ".ollama" / "models")
    manifest = root / "manifests" / "registry.ollama.ai" / "library" / name / tag
    if not manifest.is_file():
        print(f"ollama {model}: manifest missing")
        return 1
    try:
        data = json.loads(manifest.read_text(encoding="utf-8-sig"))
        listed = [data["config"]] + list(data.get("layers", []))
        found = {}
        for item in listed:
            algo, _, dg = str(item["digest"]).partition(":")
            if algo != "sha256" or len(dg) != 64 or any(c not in "0123456789abcdef" for c in dg):
                raise ValueError("unexpected digest format")
            found[str(item["mediaType"])] = dg
    except (ValueError, KeyError, TypeError, UnicodeError):
        print(f"ollama {model}: manifest unreadable")
        return 1
    if found != expected:
        print(f"ollama {model}: manifest lists different blobs than recorded")
        return 1
    bad = 0
    for media, dg in sorted(expected.items()):
        blob = root / "blobs" / f"sha256-{dg}"
        if not blob.is_file():
            print(f"ollama {model}: blob missing ({media})")
            bad += 1
        elif sha256_file(blob) != dg:
            print(f"ollama {model}: blob digest mismatch ({media})")
            bad += 1
    if bad:
        return 1
    print(f"ollama {model} blob digests: ok")
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("what", choices=["paddle", "ollama"])
    ap.add_argument("--model", default="qwen3-vl:2b-instruct")
    ap.add_argument("--digests", default=str(HERE / "model-digests.json"))
    args = ap.parse_args(argv)
    record = json.loads(Path(args.digests).read_text(encoding="utf-8"))
    if args.what == "paddle":
        return check_paddle(record["paddle"])
    return check_ollama(record["ollama"], args.model)


if __name__ == "__main__":
    sys.exit(main())
