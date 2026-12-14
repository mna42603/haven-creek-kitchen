"""python -m hck_worker {run,once,selftest}

Configuration comes from the environment (see worker/README.md):
  HCK_SERVER_URL   https URL of the private family service (no secrets in it)
  HCK_WORKER_TOKEN dedicated worker bearer token (never commit or log it)
  HCK_ENGINES      comma list: paddle,ollama (default: paddle)
  HCK_OLLAMA_PORT  Ollama port on 127.0.0.1, default 11434
  HCK_OLLAMA_URL   optional loopback URL; overrides HCK_OLLAMA_PORT
  HCK_OLLAMA_MODEL default qwen3-vl:2b-instruct
  HCK_STATE_DIR    journal folder (default ./worker-state)
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import sys


def build_engines():
    names = [n.strip() for n in os.environ.get("HCK_ENGINES", "paddle").split(",") if n.strip()]
    page, region = [], []
    for n in names:
        if n == "paddle":
            from .engines.paddle import PaddleEngine

            page.append(PaddleEngine())
        elif n == "ollama":
            from .engines.ollama_vision import OllamaVisionEngine

            region.append(OllamaVisionEngine(os.environ.get("HCK_OLLAMA_MODEL", "qwen3-vl:2b-instruct")))
        else:
            raise SystemExit(f"unknown engine {n!r}")
    return page, region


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

    url = os.environ.get("HCK_SERVER_URL")
    token = os.environ.get("HCK_WORKER_TOKEN", "")
    if not url:
        raise SystemExit("set HCK_SERVER_URL")
    page, region = build_engines()
    w = Worker(JobClient(url, token), os.environ.get("HCK_STATE_DIR", "worker-state"), page, region)
    if args.command == "once":
        print(w.run_once())
    else:
        w.run_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main())
