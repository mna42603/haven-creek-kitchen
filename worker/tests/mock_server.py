"""Loopback mock of the PROPOSED #21 job interface (not the real server).

Mirrors Codex's v1 examples in #21 plus the worker-side proposals (heartbeat,
resultId). Used only by tests; synthetic data only.
"""
from __future__ import annotations

import hashlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = "test-token-not-a-secret"


class MockJobServer:
    def __init__(self, sources: dict[str, bytes], pages: list[dict], lease_ms: int = 300_000, heartbeat: bool = True, progress: bool = True):
        self.now_ms = 1_800_000_000_000
        self.sources = sources
        self.pages = [dict(p, sha256=hashlib.sha256(sources[p["sourceId"]]).hexdigest()) for p in pages]
        self.lease_ms = lease_ms
        self.heartbeat_enabled = heartbeat
        self.progress_enabled = progress
        self.attempt = 0
        self.lease = None
        self.expires = 0
        self.accepted = []  # accepted result bodies
        self.progress = []  # heartbeat/progress bodies
        self.log = []  # (method, path, status)
        self.auth_headers = []
        self.done = False
        self._lock = threading.Lock()
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), self._handler())
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *exc):
        self.httpd.shutdown()
        self.httpd.server_close()

    def advance(self, ms: int) -> None:
        self.now_ms += ms

    def clock(self) -> float:
        return self.now_ms / 1000.0

    def _handler(self):
        server = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, status, obj=None, raw=None, ctype="application/json"):
                body = raw if raw is not None else (json.dumps(obj).encode() if obj is not None else b"")
                # Record before any response bytes go out. A client that stops at the
                # status line and headers (HTTPError on 401) can return before the body
                # is written, so logging afterwards raced with assertions (#54).
                server.log.append((self.command, self.path, status))
                self.send_response(status)
                if body:
                    self.send_header("Content-Type", ctype)
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(body)))
                try:
                    self.end_headers()
                    self.wfile.write(body)
                except (ConnectionError, TimeoutError):
                    # The client can close or reset the connection once it has the
                    # status and headers (HTTPError on 401), before the body is
                    # written: BrokenPipeError / ConnectionResetError on POSIX,
                    # WinError 10053/10054 on Windows. The request is already
                    # recorded above, so just drop the unsent response (#54).
                    self.close_connection = True

            def _drain_request_body(self):
                # Read the whole request body before any response is sent, on every
                # path including auth failures. Closing with unread request data makes
                # Windows reset the connection, and the client then sees
                # ConnectionAbortedError (WinError 10053) instead of the 401 (#54).
                try:
                    n = int(self.headers.get("Content-Length", 0) or 0)
                except ValueError:
                    n = 0
                chunks = []
                while n > 0:
                    chunk = self.rfile.read(min(n, 65536))
                    if not chunk:
                        break
                    chunks.append(chunk)
                    n -= len(chunk)
                self._request_body = b"".join(chunks)

            def _auth(self):
                h = self.headers.get("Authorization", "")
                server.auth_headers.append(h)
                if h != f"Bearer {TOKEN}":
                    self._send(401, {"error": "unauthorized"})
                    return False
                return True

            def _body(self):
                return json.loads(self._request_body or b"{}")

            def do_POST(self):
                self._drain_request_body()
                if not self._auth():
                    return
                with server._lock:
                    parts = self.path.strip("/").split("/")
                    if self.path == "/internal/jobs/lease":
                        self._body()
                        live = server.lease and server.now_ms < server.expires
                        if server.done or live:
                            return self._send(204)
                        server.attempt += 1
                        server.lease = f"lease-{server.attempt}"
                        server.expires = server.now_ms + server.lease_ms
                        return self._send(200, {"id": "j1", "pipeline": "v1", "version": 2, "lease": server.lease,
                                                "expires": server.expires, "ttlMs": server.lease_ms,
                                                "attempt": server.attempt, "pages": server.pages})
                    if len(parts) == 4 and parts[3] in ("heartbeat", "progress"):
                        if parts[3] == "progress" and not server.progress_enabled:
                            return self._send(404)
                        if parts[3] == "heartbeat" and not server.heartbeat_enabled:
                            return self._send(404)
                        b = self._body()
                        if b.get("lease") != server.lease or server.now_ms >= server.expires:
                            return self._send(409, {"error": "lease lost"})
                        server.expires = server.now_ms + server.lease_ms
                        server.progress.append({k: b[k] for k in b if k != "lease"})
                        return self._send(200, {"expires": server.expires})
                    if len(parts) == 4 and parts[3] == "result":
                        b = self._body()
                        for prev in server.accepted:
                            if prev.get("resultId") == b.get("resultId"):
                                return self._send(200 if prev == b else 409, {"replay": True})
                        if server.done:
                            return self._send(409, {"error": "already completed"})
                        if b.get("lease") != server.lease or server.now_ms >= server.expires:
                            return self._send(409, {"error": "stale or expired lease"})
                        if b.get("version") != 2 or b.get("hashes") != [p["sha256"] for p in server.pages]:
                            return self._send(409, {"error": "version or hash mismatch"})
                        server.accepted.append(b)
                        server.done = True
                        return self._send(200, {"ok": True})
                self._send(404)

            def do_GET(self):
                self._drain_request_body()
                if not self._auth():
                    return
                parts = self.path.strip("/").split("/")
                if len(parts) == 5 and parts[3] == "sources":
                    if self.headers.get("X-Lease") != server.lease or server.now_ms >= server.expires:
                        return self._send(409, {"error": "lease"})
                    data = server.sources.get(parts[4])
                    if data is None:
                        return self._send(404)
                    return self._send(200, raw=data, ctype="application/octet-stream")
                self._send(404)

        return H
