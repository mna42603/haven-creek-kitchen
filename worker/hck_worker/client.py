"""Authenticated outbound client for the #21 job interface (proposed contract).

POST /internal/jobs/lease            -> 204 | lease JSON
GET  /internal/jobs/{id}/sources/{s} -> original bytes (bearer + X-Lease)
POST /internal/jobs/{id}/result      -> 200 accepted/replayed | 409 stale/expired/conflict
POST /internal/jobs/{id}/heartbeat   -> optional; 404 means not supported

The worker only makes outbound requests. The bearer token comes from the
environment and is never logged, journaled or included in errors.
"""
from __future__ import annotations

import ipaddress
import json
import logging
import os
import socket
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Optional
from urllib.parse import quote, urlparse

from .netguard import is_loopback_host, loopback_only, normalize_ip


class ClientError(Exception):
    def __init__(self, status: int, message: str = ""):
        super().__init__(f"HTTP {status} {message}".strip())
        self.status = status


class AuthError(ClientError):
    pass


class RedirectRefused(ClientError):
    """The server answered with a redirect. Never followed; non-retryable."""

    def __init__(self, status: int):
        super().__init__(status, "redirect refused")


class ResolveError(OSError):
    """The configured server host could not be resolved at startup."""


class ServerAddressRefused(ValueError):
    """The configured server resolved to an address outside loopback, private and link-local ranges."""


log = logging.getLogger("hck_worker")


def allow_public_server(environ=None) -> bool:
    env = os.environ if environ is None else environ
    return env.get("HCK_ALLOW_PUBLIC_SERVER", "").strip() == "1"


def is_local_address(ip: str) -> bool:
    """Loopback, private (RFC 1918, ULA) or link-local. Documentation ranges count as private."""
    addr = ipaddress.ip_address(ip.split("%", 1)[0])
    return addr.is_loopback or addr.is_private or addr.is_link_local


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    """Refuse every redirect so the bearer token is never forwarded elsewhere."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(req.full_url, code, "redirect refused", headers, fp)


def resolve_host(host: str, port: int) -> frozenset:
    """Resolve a host once and return its canonical IP addresses."""
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError) as exc:  # gaierror, timeouts, IDNA errors (#58 N5)
        raise ResolveError(f"cannot resolve the configured server host ({exc.__class__.__name__})") from None
    ips = frozenset(
        normalize_ip(info[4][0], info[4][3] if len(info[4]) > 3 else None) for info in infos)
    if not ips:
        raise ResolveError("configured server host resolved to no addresses")
    return ips


@dataclass
class Response:
    status: int
    body: bytes
    headers: dict

    def json(self):
        return json.loads(self.body) if self.body else None


class JobClient:
    def __init__(self, base_url: str, token: str, timeout: float = 60.0, max_source_bytes: int = 12 * 1024 * 1024, max_result_bytes: int = 3 * 1024 * 1024):
        p = urlparse(base_url)
        if not p.hostname:
            raise ValueError("server URL needs a host")
        if p.scheme != "https" and not (p.scheme == "http" and is_loopback_host(p.hostname)):
            raise ValueError("server URL must be https (plain http only for loopback mocks)")
        if p.username or p.password or p.query:
            raise ValueError("no credentials or query strings in the server URL")
        if not token:
            raise ValueError("worker token missing (set HCK_WORKER_TOKEN)")
        self.base = base_url.rstrip("/")
        self.host = p.hostname
        self.port = p.port or (443 if p.scheme == "https" else 80)
        # Pin the server's addresses once at startup (#41). Loopback hosts stay
        # covered by the loopback rule; named hosts are allowed only at these IPs.
        self.pinned_ips = frozenset() if is_loopback_host(self.host) else resolve_host(self.host.rstrip("."), self.port)
        # Pinned (ip, port) pairs: only the configured server port is allowed (#58 N3).
        self.pinned_endpoints = frozenset((ip, self.port) for ip in self.pinned_ips)
        if self.pinned_ips:
            # Startup DNS answers are pinned as given. Refuse public addresses unless
            # the operator opts in, so a wrong or poisoned answer is not trusted (#58 N4).
            outside = sorted(ip for ip in self.pinned_ips if not is_local_address(ip))
            if outside and not allow_public_server():
                raise ServerAddressRefused(
                    "configured server resolved to a public address; set HCK_ALLOW_PUBLIC_SERVER=1 to allow it")
            log.info("pinned server addresses for port %s: %s", self.port, ", ".join(sorted(self.pinned_ips)))
        self._token = token
        self.timeout = timeout
        self.max_source_bytes = max_source_bytes
        self.max_result_bytes = max_result_bytes
        # No proxies: the worker talks directly to the configured server only.
        self._opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirects())

    def __repr__(self) -> str:
        return f"JobClient({self.base!r}, token=<redacted>)"

    def _request(self, method: str, path: str, body: Optional[dict] = None, headers: Optional[dict] = None, limit: Optional[int] = None) -> Response:
        data = json.dumps(body, separators=(",", ":")).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method)
        req.add_header("Authorization", f"Bearer {self._token}")
        req.add_header("User-Agent", "hck-worker")
        if data is not None:
            req.add_header("Content-Type", "application/json")
        for k, v in (headers or {}).items():
            req.add_header(k, v)
        with loopback_only(extra_endpoints=self.pinned_endpoints):
            try:
                with self._opener.open(req, timeout=self.timeout) as r:
                    payload = r.read((limit + 1) if limit else -1)
                    if limit and len(payload) > limit:
                        raise ClientError(413, "source exceeds limit")
                    return Response(r.status, payload, dict(r.headers))
            except urllib.error.HTTPError as e:
                if 300 <= e.code < 400:
                    e.close()
                    raise RedirectRefused(e.code) from None
                if e.code in (401, 403):
                    e.close()
                    raise AuthError(e.code, "worker token rejected") from None
                return Response(e.code, e.read(4096), dict(e.headers or {}))

    def lease(self, worker_id: str, pipelines: list[str]) -> Optional[dict]:
        r = self._request("POST", "/internal/jobs/lease", {"worker": worker_id, "pipelines": pipelines, "maxBytes": self.max_source_bytes})
        if r.status == 204:
            return None
        if r.status != 200:
            raise ClientError(r.status, "lease failed")
        return r.json()

    def fetch_source(self, job_id: str, source_id: str, lease: str) -> bytes:
        r = self._request("GET", f"/internal/jobs/{quote(job_id, safe='')}/sources/{quote(source_id, safe='')}", headers={"X-Lease": lease}, limit=self.max_source_bytes)
        if r.status != 200:
            raise ClientError(r.status, "source fetch failed")
        return r.body

    def post_result(self, job_id: str, body: dict) -> Response:
        if len(json.dumps(body, separators=(",", ":")).encode()) > self.max_result_bytes:
            # Server limit is 3 MiB; an oversized suggestion set goes to manual entry instead.
            return Response(413, b'{"error":"result too large"}', {})
        return self._request("POST", f"/internal/jobs/{quote(job_id, safe='')}/result", body)

    def heartbeat(self, job_id: str, lease: str) -> Optional[int]:
        """Return the new expiry (ms) or None if the server does not support heartbeats."""
        r = self._request("POST", f"/internal/jobs/{quote(job_id, safe='')}/heartbeat", {"lease": lease})
        if r.status == 200:
            return (r.json() or {}).get("expires")
        if r.status in (404, 405):
            return None
        raise ClientError(r.status, "lease lost")
