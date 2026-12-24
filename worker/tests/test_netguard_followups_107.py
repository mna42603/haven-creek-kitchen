"""Regression tests for #107 (netguard P3 follow-ups N1-N4 from the #103 review).

All names and addresses are synthetic. TLS uses a throwaway certificate made per test run.
The pinned-address tests bind local listeners on 127.0.0.2 and 127.0.0.3, which are
loopback addresses on Linux and Windows.
"""
import socket
import ssl
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from hck_worker.client import JobClient, RedirectRefused, ServerAddressRefused, is_local_address

from .mock_server import TOKEN
from .test_netguard_followups_79 import NAMED, needs_openssl, trust_test_cert


def multi_resolver(monkeypatch, mapping):
    """Resolve synthetic names to several addresses; record later lookups of those names."""
    real = socket.getaddrinfo
    lookups = []

    def fake(host, port, *a, **kw):
        if host in mapping:
            lookups.append(host)
            return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (ip, port or 0))
                    for ip in mapping[host]]
        return real(host, port, *a, **kw)

    monkeypatch.setattr(socket, "getaddrinfo", fake)
    return lookups


@pytest.fixture
def cert(tmp_path):
    c, k = tmp_path / "cert.pem", tmp_path / "key.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
                    "-nodes", "-keyout", str(k), "-out", str(c), "-days", "2",
                    "-subj", "/CN=" + NAMED, "-addext", "subjectAltName=DNS:" + NAMED],
                   check=True, capture_output=True)
    return str(c), str(k)


class Listener:
    """HTTP(S) listener on a given loopback address. Records request paths and Host headers."""

    def __init__(self, host, port=0, cert=None, status=204, location=None):
        self.seen = []
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _answer(self):
                n = int(self.headers.get("Content-Length", 0))
                if n:
                    self.rfile.read(n)
                outer.seen.append((self.command, self.path, self.headers.get("Host"),
                                   self.headers.get("Authorization")))
                self.send_response(status)
                if location:
                    self.send_header("Location", location)
                self.send_header("Content-Length", "0")
                self.end_headers()

            do_POST = do_GET = do_CONNECT = _answer

        self.httpd = ThreadingHTTPServer((host, port), H)
        if cert:
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.load_cert_chain(*cert)
            self.httpd.socket = ctx.wrap_socket(self.httpd.socket, server_side=True)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class Closer:
    """Plain TCP listener that accepts and closes at once, so a TLS handshake fails."""

    def __init__(self, host, port):
        self.sock = socket.socket()
        self.sock.bind((host, port))
        self.sock.listen()
        self.accepted = 0
        threading.Thread(target=self._run, daemon=True).start()

    def _run(self):
        while True:
            try:
                c, _ = self.sock.accept()
            except OSError:
                return
            self.accepted += 1
            c.close()

    def close(self):
        self.sock.close()


def record_connects(monkeypatch):
    real = socket.create_connection
    seen = []

    def recording(address, *a, **kw):
        seen.append(address[0])
        return real(address, *a, **kw)

    monkeypatch.setattr(socket, "create_connection", recording)
    return seen


# ---------------------------------------------------------------- N1
def test_fragment_in_server_url_is_refused(monkeypatch):
    multi_resolver(monkeypatch, {NAMED: ["10.0.0.5"]})
    with pytest.raises(ValueError, match="fragment"):
        JobClient("https://" + NAMED + ":8443/kitchen#top", TOKEN)
    with pytest.raises(ValueError, match="fragment"):
        JobClient("https://" + NAMED + ":8443#", TOKEN)


@pytest.mark.parametrize("url", ["https://worker-server.test:84\t43", "https://worker-server.test:8443/kit\nchen",
                                 "https://worker-server.test\r:8443", "https://worker-server.test:8443/a b",
                                 "https://worker-server.test:8443/\x00", " https://worker-server.test:8443"])
def test_whitespace_or_control_characters_in_server_url_are_refused(monkeypatch, url):
    multi_resolver(monkeypatch, {NAMED: ["10.0.0.5"]})
    with pytest.raises(ValueError, match="control characters"):
        JobClient(url, TOKEN)


def test_empty_query_is_refused(monkeypatch):
    multi_resolver(monkeypatch, {NAMED: ["10.0.0.5"]})
    with pytest.raises(ValueError, match="query"):
        JobClient("https://" + NAMED + ":8443/kitchen?", TOKEN)


def test_pinned_urls_are_built_from_parsed_parts(monkeypatch):
    multi_resolver(monkeypatch, {NAMED: ["10.0.0.5", "fd00::5"]})
    client = JobClient("https://" + NAMED + ":8443/kitchen/", TOKEN)
    assert client._targets("/internal/jobs/lease") == [
        "https://10.0.0.5:8443/kitchen/internal/jobs/lease",
        "https://[fd00::5]:8443/kitchen/internal/jobs/lease",
    ]
    client = JobClient("https://" + NAMED, TOKEN)
    assert client._targets("/internal/jobs/lease") == [
        "https://10.0.0.5/internal/jobs/lease", "https://[fd00::5]/internal/jobs/lease"]


def test_config_drops_surrounding_whitespace(monkeypatch, capsys):
    from hck_worker import __main__ as worker_main
    multi_resolver(monkeypatch, {NAMED: ["0.0.0.0"]})
    monkeypatch.delenv("HCK_ALLOW_PUBLIC_SERVER", raising=False)
    monkeypatch.setenv("HCK_SERVER_URL", "https://" + NAMED + ":8443\n")
    monkeypatch.setenv("HCK_WORKER_TOKEN", TOKEN)
    monkeypatch.setattr(worker_main, "build_engines", lambda: ([], []))
    code = worker_main.main(["once"])
    err = capsys.readouterr().err
    assert code != 0
    # Got as far as the address check, so the trailing newline was dropped, not refused.
    assert "public address" in err
    assert err.strip().count("\n") == 0


# ---------------------------------------------------------------- N2 / N4
@needs_openssl
def test_failed_first_pinned_address_moves_to_the_next(monkeypatch, cert):
    trust_test_cert(monkeypatch, cert[0])
    good = Listener("127.0.0.3", cert=cert)
    try:
        lookups = multi_resolver(monkeypatch, {NAMED: ["127.0.0.2", "127.0.0.3"]})
        client = JobClient(f"https://{NAMED}:{good.port}/kitchen", TOKEN, timeout=5)
        lookups.clear()
        connects = record_connects(monkeypatch)
        assert client.lease("w1", ["p"]) is None
        assert connects == ["127.0.0.2", "127.0.0.3"]  # nothing listens on 127.0.0.2
        assert lookups == []
        assert [s[:3] for s in good.seen] == [("POST", "/kitchen/internal/jobs/lease", f"{NAMED}:{good.port}")]
    finally:
        good.close()


@needs_openssl
def test_tls_failure_on_first_pinned_address_moves_to_the_next(monkeypatch, cert):
    """N4: a TLS failure (not only a refused connection) moves on, still only to pinned IPs."""
    trust_test_cert(monkeypatch, cert[0])
    good = Listener("127.0.0.3", cert=cert)
    bad = Closer("127.0.0.2", good.port)
    try:
        multi_resolver(monkeypatch, {NAMED: ["127.0.0.2", "127.0.0.3"]})
        client = JobClient(f"https://{NAMED}:{good.port}", TOKEN, timeout=5)
        connects = record_connects(monkeypatch)
        assert client.lease("w1", ["p"]) is None
        assert connects == ["127.0.0.2", "127.0.0.3"]
        assert bad.accepted == 1
        assert len(good.seen) == 1
    finally:
        bad.close()
        good.close()


def test_never_falls_back_to_the_hostname_when_every_pinned_address_fails(monkeypatch):
    port = _free_port("127.0.0.2")
    lookups = multi_resolver(monkeypatch, {NAMED: ["127.0.0.2", "127.0.0.3"]})
    client = JobClient(f"https://{NAMED}:{port}", TOKEN, timeout=5)
    lookups.clear()
    connects = record_connects(monkeypatch)
    with pytest.raises(OSError):
        client.lease("w1", ["p"])
    assert connects == ["127.0.0.2", "127.0.0.3"]
    assert NAMED not in connects
    assert lookups == [], "the worker resolved the hostname again after the pinned addresses failed"


def _free_port(host):
    s = socket.socket()
    s.bind((host, 0))
    port = s.getsockname()[1]
    s.close()
    return port


@needs_openssl
@pytest.mark.parametrize("code", [301, 302, 303, 307, 308])
def test_redirect_on_pinned_https_path_is_refused(monkeypatch, cert, code):
    trust_test_cert(monkeypatch, cert[0])
    other = Listener("127.0.0.3", cert=cert)
    first = Listener("127.0.0.2", cert=cert, status=code,
                     location=f"https://{NAMED}:{other.port}/elsewhere")
    try:
        multi_resolver(monkeypatch, {NAMED: ["127.0.0.2"]})
        client = JobClient(f"https://{NAMED}:{first.port}", TOKEN, timeout=5)
        connects = record_connects(monkeypatch)
        with pytest.raises(RedirectRefused):
            client.lease("w1", ["p"])
        assert len(first.seen) == 1
        assert other.seen == []
        assert connects == ["127.0.0.2"], "a redirect must not move on to another address"
    finally:
        first.close()
        other.close()


@needs_openssl
def test_proxy_variables_are_ignored_on_pinned_https_path(monkeypatch, cert):
    trust_test_cert(monkeypatch, cert[0])
    server = Listener("127.0.0.2", cert=cert)
    proxy = Listener("127.0.0.3")
    try:
        for name in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
            monkeypatch.setenv(name, f"http://127.0.0.3:{proxy.port}")
        for name in ("NO_PROXY", "no_proxy"):
            monkeypatch.delenv(name, raising=False)
        multi_resolver(monkeypatch, {NAMED: ["127.0.0.2"]})
        client = JobClient(f"https://{NAMED}:{server.port}", TOKEN, timeout=5)
        connects = record_connects(monkeypatch)
        assert client.lease("w1", ["p"]) is None
        assert proxy.seen == []
        assert connects == ["127.0.0.2"]
        assert len(server.seen) == 1
    finally:
        server.close()
        proxy.close()


# ---------------------------------------------------------------- N3
@pytest.mark.parametrize("ip", ["64:ff9b:1::808:808", "64:ff9b:1:ffff::1", "240.0.0.1", "250.1.2.3",
                                "255.255.255.255", "::ffff:240.0.0.1", "::ffff:250.1.2.3",
                                "::ffff:255.255.255.255", "::ffff:0.0.0.0"])
def test_nat64_local_use_and_reserved_240_are_not_local(ip):
    assert not is_local_address(ip)


@pytest.mark.parametrize("ip", ["64:ff9b:1::808:808", "240.0.0.1", "::ffff:240.0.0.1"])
def test_startup_refuses_nat64_local_use_and_240_without_opt_in(monkeypatch, ip):
    monkeypatch.delenv("HCK_ALLOW_PUBLIC_SERVER", raising=False)
    if ":" in ip:
        _v6(monkeypatch, ip)
    else:
        multi_resolver(monkeypatch, {NAMED: [ip]})
    with pytest.raises(ServerAddressRefused):
        JobClient("https://" + NAMED, TOKEN)


def test_nat64_and_240_are_allowed_with_opt_in(monkeypatch):
    monkeypatch.setenv("HCK_ALLOW_PUBLIC_SERVER", "1")
    multi_resolver(monkeypatch, {NAMED: ["240.0.0.1"]})
    assert JobClient("https://" + NAMED, TOKEN).pinned_ips == frozenset({"240.0.0.1"})


def _v6(monkeypatch, ip):
    def fake(host, port, *a, **kw):
        return [(socket.AF_INET6, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (ip, port or 0, 0, 0))]
    monkeypatch.setattr(socket, "getaddrinfo", fake)


@pytest.mark.parametrize("ip", ["10.0.0.5", "172.16.0.9", "fd00::1", "fe80::1", "127.0.0.1", "192.0.2.10",
                                "::ffff:10.0.0.5", "::ffff:127.0.0.1", "::ffff:169.254.1.1"])
def test_ordinary_local_addresses_are_unchanged(ip):
    assert is_local_address(ip)
