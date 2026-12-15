"""Record the production worker's POST for replay by the Node-only family suite."""
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "worker"))
from tests.test_worker_contract import make_worker, server

with TemporaryDirectory() as state, server() as mock:
    worker = make_worker(mock, Path(state))
    if worker.run_once() != "result:200" or len(mock.accepted) != 1:
        raise RuntimeError("Could not capture a worker result")
    body = mock.accepted[0]
    # The server under test supplies a fresh lease. Never persist a lease here.
    del body["lease"]
    if not any(e["reason"] is None and not e["uncertain"] for e in body["evidence"]):
        raise RuntimeError("Expected a confident reading")
    Path(__file__).with_name("worker-result.json").write_text(
        json.dumps(body, indent=2) + "\n", encoding="utf-8"
    )
