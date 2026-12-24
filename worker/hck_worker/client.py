"""Authenticated outbound client for the #21 job interface (proposed contract).

POST /internal/jobs/lease            -> 204 | lease JSON
GET  /internal/jobs/{id}/sources/{s} -> original bytes (bearer + X-Lease)
POST /internal/jobs/{id}/result      -> 200 accepted/replayed | 409 stale/expired/conflict
POST /internal/jobs/{id}/heartbeat   -> optional; 404 means not supported
POST /internal/jobs/{id}/progress    -> optional stage report; 404 falls back to heartbeat

The worker only makes outbound requests. The bearer token comes from the
environment and is never logged, journaled or included in errors.
"""
from __future__ import annotations

import http.client
import ipaddress
import json
import logging
import os
import socket
import threading
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Optional
from urllib.parse import quote, urlsplit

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


_NOT_LOCAL_NETWORKS = (ipaddress.ip_network("64:ff9b:1::/48"), ipaddress.ip_network("240.0.0.0/4"))
_RFC6598_NETWORK = ipaddress.ip_network("100.64.0.0/10")


def is_local_address(ip: str) -> bool:
    """Loopback, private (RFC 1918, ULA), link-local, or RFC 6598 shared address space.

    RFC 6598 100.64.0.0/10 is treated as local, including the IPv4-mapped IPv6 form.
    Documentation ranges count as private.

    Unspecified addresses (0.0.0.0, ::) and IPv6 transition addresses that embed an
    IPv4 address (6to4 2002::/16, Teredo 2001::/32) are not local, even though
    ipaddress reports them as private (#79 F4). The same goes for the NAT64 local-use
    range 64:ff9b:1::/48, which can embed a public IPv4 address, and the reserved
    240.0.0.0/4 range (including 255.255.255.255), which is not a usable local network (#107 N3).
    IPv4-mapped IPv6 is classified as the embedded IPv4 address, so ::ffff:240.0.0.1
    and ::ffff:0.0.0.0 cannot skip those exclusions.
    A server at one of these addresses needs HCK_ALLOW_PUBLIC_SERVER=1.
    """
    addr = ipaddress.ip_address(ip.split("%", 1)[0])
    # Classify the embedded IPv4 address. ipaddress reports ::ffff:240.0.0.1 as
    # private, which would otherwise count a reserved 240/4 destination as local.
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    if addr.is_unspecified:
        return False
    if isinstance(addr, ipaddress.IPv6Address) and (addr.sixtofour is not None or addr.teredo is not None):
        return False
    if any(addr in net for net in _NOT_LOCAL_NETWORKS):
        return False
    if isinstance(addr, ipaddress.IPv4Address) and addr in _RFC6598_NETWORK:
        return True
    return addr.is_loopback or addr.is_private or addr.is_link_local


def _bracket(ip: str) -> str:
    """Host text for a URL: IPv6 literals are bracketed and a scope "%%" is written "%25"."""
    return "[" + ip.replace("%", "%25") + "]" if ":" in ip else ip


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    """Connect to the pinned IP but send SNI and verify the certificate for the configured name (#79 F1)."""

    def __init__(self, host, *args, tls_server_name: str = "", **kwargs):
        super().__init__(host, *args, **kwargs)
        self._tls_server_name = tls_server_name or host

    def connect(self):
        http.client.HTTPConnection.connect(self)
        server_hostname = self._tls_server_name
        if self._tunnel_host:
            self._tunnel()
            server_hostname = self._tunnel_host
        self.sock = self._context.wrap_socket(self.sock, server_hostname=server_hostname)


class _PinnedHTTPSHandler(urllib.request.HTTPSHandler):
    def __init__(self, tls_server_name: str):
        super().__init__()
        self._tls_server_name = tls_server_name

    def https_open(self, req):
        def factory(host, **kwargs):
            return _PinnedHTTPSConnection(host, tls_server_name=self._tls_server_name,
                                          context=self._context, **kwargs)
        return self.do_open(factory, req)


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
        # Fragments, whitespace and control characters are refused, not normalized: urlsplit
        # silently drops tabs and newlines, and a "#fragment" would replace the job path (#107 N1).
        if any(c.isspace() or ord(c) < 0x20 or ord(c) == 0x7F for c in base_url):
            raise ValueError("no spaces, tabs, newlines or control characters in the server URL")
        p = urlsplit(base_url)
        if "#" in base_url:
            raise ValueError("no fragment (#) in the server URL")
        # RFC 6874 writes a link-local zone as %25 in a URL, e.g. [fe80::1%25eth0] (#79 F3).
        url_host = p.hostname.replace("%25", "%") if p.hostname else p.hostname
        if not url_host:
            raise ValueError("server URL needs a host")
        if p.scheme != "https" and not (p.scheme == "http" and is_loopback_host(url_host)):
            raise ValueError("server URL must be https (plain http only for loopback mocks)")
        if p.username or p.password or p.query or "?" in base_url:
            raise ValueError("no credentials or query strings in the server URL")
        if not token:
            raise ValueError("worker token missing (set HCK_WORKER_TOKEN)")
        self.base = base_url.rstrip("/")
        self._base_path = p.path.rstrip("/")
        self.host = url_host
        self.scheme = p.scheme
        self.port = p.port or (443 if p.scheme == "https" else 80)
        # Pin the server's addresses once at startup (#41). Loopback hosts stay
        # covered by the loopback rule; named hosts are allowed only at these IPs.
        self.pinned_ips = frozenset() if is_loopback_host(self.host) else resolve_host(self.host.rstrip("."), self.port)
        # Named (and IP-literal non-loopback) servers are contacted at a pinned IP directly,
        # so a request never resolves DNS again and cannot hang outside the socket timeout (#79 F1).
        self._pinned_targets = sorted(self.pinned_ips)
        self._host_header = None
        handlers = []
        if self._pinned_targets:
            self._host_header = self._authority(self.host)
            handlers.append(_PinnedHTTPSHandler(self.host.strip("[]")))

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
        self._opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirects(), *handlers)
        # Heartbeat thread and the job thread share this client (#157).
        self._request_lock = threading.Lock()

    def __repr__(self) -> str:
        return f"JobClient({self.base!r}, token=<redacted>)"

    def _authority(self, host: str) -> str:
        default = 443 if self.scheme == "https" else 80
        text = _bracket(host)
        return text if self.port == default else f"{text}:{self.port}"

    def _targets(self, path: str) -> list:
        """URLs to try: the configured URL, or one URL per pinned IP with the name kept in Host."""
        if not self._pinned_targets:
            return [self.base + path]
        # Built from parsed parts (scheme, pinned IP, port, base path), never by slicing the URL text (#107 N1).
        return [self.scheme + "://" + self._authority(ip) + self._base_path + path for ip in self._pinned_targets]

    def _request(self, method: str, path: str, body: Optional[dict] = None, headers: Optional[dict] = None, limit: Optional[int] = None) -> Response:
        with self._request_lock:
            targets = self._targets(path)
            for i, url in enumerate(targets):
                try:
                    return self._request_url(method, url, body, headers, limit)
                except (urllib.error.URLError, OSError) as exc:
                    # Any failure without an HTTP answer moves to the next pinned address:
                    # a refused or failed connection, a TLS or certificate failure, a timeout,
                    # or a network-guard block. Every attempt still goes only to a pinned IP,
                    # never to the hostname. An HTTP answer (including a refused redirect or a
                    # rejected token) is returned or raised at once (#107 N4).
                    if isinstance(exc, urllib.error.HTTPError) or i == len(targets) - 1:
                        raise
            raise AssertionError("unreachable")

    def _request_url(self, method: str, url: str, body: Optional[dict], headers: Optional[dict], limit: Optional[int]) -> Response:
        data = json.dumps(body, separators=(",", ":")).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method)
        if self._host_header:
            req.add_header("Host", self._host_header)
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

    def heartbeat(self, job_id: str, lease: str, progress: Optional[dict] = None) -> Optional[int]:
        """Return the new expiry (ms) or None if the server does not support heartbeats.

        Optional progress fields (stage, page, totalPages) are ignored by older servers.
        A dedicated /progress route is tried first when progress is given; 404 falls
        back to heartbeat so mixed-version pilots keep working.
        """
        body = {"lease": lease}
        if progress:
            for key in ("stage", "page", "totalPages"):
                if key in progress and progress[key] is not None:
                    body[key] = progress[key]
        path = "progress" if progress else "heartbeat"
        r = self._request("POST", f"/internal/jobs/{quote(job_id, safe='')}/{path}", body)
        if progress and r.status in (404, 405):
            r = self._request("POST", f"/internal/jobs/{quote(job_id, safe='')}/heartbeat", body)
        if r.status == 200:
            return (r.json() or {}).get("expires")
        if r.status in (404, 405):
            return None
        raise ClientError(r.status, "lease lost")
