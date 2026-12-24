"""python -m hck_worker {run,once,selftest}

Configuration comes from the environment (see worker/README.md):
  HCK_SERVER_URL   https URL of the private family service (no secrets in it)
  HCK_WORKER_TOKEN dedicated worker bearer token (never commit or log it)
  HCK_ENGINES      comma list: paddle,ollama (default: paddle)
  HCK_OLLAMA_PORT  Ollama port on 127.0.0.1, default 11434
  HCK_OLLAMA_URL   optional loopback URL; overrides HCK_OLLAMA_PORT
  HCK_OLLAMA_MODEL / HCK_VISION_MODEL default qwen3-vl:4b-instruct
  HCK_CROSSCHECK_MODEL default qwen2.5vl:7b
  HCK_STATE_DIR    journal folder (default %LOCALAPPDATA%/HavenCreekWorker/worker-state on Windows,
                   ~/.local/state/HavenCreekWorker/worker-state elsewhere)
  HCK_CLOUD_VISION_ENABLED  set to 1 to allow optional cloud vision fallback (default off)
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import sys
from pathlib import Path


def default_state_dir(environ=None, platform: str = sys.platform) -> str:
    """Journal folder when HCK_STATE_DIR is unset: under the user's local app data, not the current folder (#44)."""
    env = os.environ if environ is None else environ
    if env.get("HCK_STATE_DIR"):
        return env["HCK_STATE_DIR"]
    if platform == "win32" and env.get("LOCALAPPDATA"):
        return str(Path(env["LOCALAPPDATA"]) / "HavenCreekWorker" / "worker-state")
    base = env.get("XDG_STATE_HOME") or str(Path(env.get("HOME") or Path.home()) / ".local" / "state")
    return str(Path(base) / "HavenCreekWorker" / "worker-state")


def build_engines():
    names = [n.strip() for n in os.environ.get("HCK_ENGINES", "paddle").split(",") if n.strip()]
    page, region = [], []
    for n in names:
        if n == "paddle":
            from .engines.paddle import PaddleEngine

            page.append(PaddleEngine())
        elif n == "ollama":
            from .engines.ollama_vision import OllamaVisionEngine, vision_model_from_env, vision_model_status

            model = vision_model_from_env()
            status = vision_model_status(model)
            if status == "ready":
                region.append(OllamaVisionEngine(model))
            else:
                # Fall back to the other engines instead of failing the job (#92).
                why = ("Ollama is not running on this PC" if status == "not_running"
                       else f"the vision model {model} is not installed in Ollama")
                print(f"Private reader skipped: {why}. Reading with the text reader only.", file=sys.stderr, flush=True)
        else:
            raise SystemExit(f"unknown engine {n!r}")
    return page, region


def build_four_pass():
    """Enable the four-pass reader when the local vision model is installed."""
    names = [n.strip() for n in os.environ.get("HCK_ENGINES", "paddle").split(",") if n.strip()]
    pipeline = (os.environ.get("HCK_PIPELINE") or "").strip().lower()
    if "ollama" not in names and pipeline != "four-pass":
        return None
    from .engines.ollama_vision import OllamaChat, vision_model_from_env, vision_model_status
    from .four_pass import FourPassReader

    model = vision_model_from_env()
    status = vision_model_status(model)
    if status != "ready":
        return None
    return FourPassReader(OllamaChat(), vision_model=model)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="hck_worker")
    ap.add_argument("command", choices=["run", "once", "selftest"])
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if args.command == "selftest":
        from .netguard import NetworkBlocked, loopback_only
        import socket

        report = {}
        try:
            with loopback_only():
                socket.create_connection(("192.0.2.1", 443), timeout=2)
            report["netguard"] = "FAILED (external connect allowed)"
        except NetworkBlocked:
            report["netguard"] = "ok (external connect blocked)"
        except OSError as exc:
            report["netguard"] = f"unexpected {type(exc).__name__}"
        page, region = build_engines()
        report["engines"] = [f"{e.name}/{e.version}" for e in page + region]
        for e in region:
            if hasattr(e, "describe"):
                report["ollama"] = e.describe()
        print(json.dumps(report, indent=2))
        return 0
    from .client import JobClient
    from .worker import Worker

    # Surrounding whitespace (a trailing newline from an env file) is dropped; spaces or
    # control characters inside the URL are refused by JobClient (#107 N1).
    url = (os.environ.get("HCK_SERVER_URL") or "").strip()
    token = os.environ.get("HCK_WORKER_TOKEN", "")
    if not url:
        raise SystemExit("set HCK_SERVER_URL")
    page, region = build_engines()
    from .client import ResolveError, ServerAddressRefused

    try:
        client = JobClient(url, token)
    except (ResolveError, ServerAddressRefused, ValueError) as exc:
        # One clear line instead of a traceback when the server cannot be used (#79 F5).
        print(f"Cannot start the worker: {exc}", file=sys.stderr)
        return 2
    w = Worker(client, default_state_dir(), page, region, four_pass=build_four_pass())
    if args.command == "once":
        print(w.run_once())
    else:
        w.run_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main())
