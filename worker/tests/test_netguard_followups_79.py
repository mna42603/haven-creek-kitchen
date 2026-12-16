"""Regression tests for #79 (netguard follow-ups F1-F5 from the #75 review).

All names and addresses are synthetic. TLS uses a throwaway certificate made per test run.
"""
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from hck_worker import __main__ as worker_main
from hck_worker.client import JobClient, ServerAddressRefused, is_local_address
from hck_worker.netguard import normalize_ip

from .mock_server import TOKEN

NAMED = "worker-server.test"  # synthetic name, resolved only by the patched resolver


def fake_resolver(monkeypatch, mapping):
    real = socket.getaddrinfo

    def fake(host, port, *a, **kw):
        if host in mapping:
            ip = mapping[host]
            fam = socket.AF_INET6 if ":" in ip else socket.AF_INET
            addr = (ip, port or 0, 0, 0) if fam == socket.AF_INET6 else (ip, port or 0)
            return [(fam, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", addr)]
        return real(host, port, *a, **kw)

    monkeypatch.setattr(socket, "getaddrinfo", fake)


class TLSRecorder:
    """Local HTTPS listener on 127.0.0.1 with a certificate for NAMED; records Host and SNI."""

    def __init__(self, cert, key):
        self.seen = []
        self.sni = []
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                n = int(self.headers.get("Content-Length", 0))
                if n:
                    self.rfile.read(n)
                outer.seen.append(self.headers.get("Host"))
                self.send_response(204)
                self.send_header("Content-Length", "0")
                self.end_headers()

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert, key)
        ctx.sni_callback = lambda sock, name, c: outer.sni.append(name)
        self.httpd.socket = ctx.wrap_socket(self.httpd.socket, server_side=True)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def trust_test_cert(monkeypatch, cert):
    real = ssl.create_default_context

    def trusting(*a, **kw):
        c = real(*a, **kw)
        c.load_verify_locations(cert)
        return c

    monkeypatch.setattr(ssl, "create_default_context", trusting)
    monkeypatch.setattr(ssl, "_create_default_https_context", trusting)


needs_openssl = pytest.mark.skipif(shutil.which("openssl") is None, reason="openssl not installed")


@pytest.fixture
def tls_server(tmp_path):
    cert, key = tmp_path / "cert.pem", tmp_path / "key.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
                    "-nodes", "-keyout", str(key), "-out", str(cert), "-days", "2",
                    "-subj", "/CN=" + NAMED, "-addext", "subjectAltName=DNS:" + NAMED],
                   check=True, capture_output=True)
    srv = TLSRecorder(str(cert), str(key))
    srv.cert = str(cert)
    yield srv
    srv.close()


# ---------------------------------------------------------------- F1
@needs_openssl
def test_named_server_request_does_not_resolve_dns_again(monkeypatch, tls_server):
    fake_resolver(monkeypatch, {NAMED: "127.0.0.1"})
    trust_test_cert(monkeypatch, tls_server.cert)
    client = JobClient(f"https://{NAMED}:{tls_server.port}", TOKEN, timeout=5)

    real = socket.getaddrinfo
    lookups = []

    def hanging(host, port, *a, **kw):
        if host == NAMED:
            lookups.append(host)
            time.sleep(10)  # resolver blackhole: far beyond the client timeout
        return real(host, port, *a, **kw)

    monkeypatch.setattr(socket, "getaddrinfo", hanging)
    start = time.monotonic()
    assert client.lease("w1", ["p"]) is None
    elapsed = time.monotonic() - start
    assert lookups == [], "request resolved the server name again"
    assert elapsed < 5
    assert tls_server.seen == [f"{NAMED}:{tls_server.port}"]
    assert tls_server.sni == [NAMED]


@needs_openssl
def test_pinned_ip_connection_still_verifies_the_certificate_name(monkeypatch, tls_server):
    """Connecting by IP must not skip hostname verification: a cert for another name is refused."""
    fake_resolver(monkeypatch, {"other-server.test": "127.0.0.1"})
    trust_test_cert(monkeypatch, tls_server.cert)
    client = JobClient(f"https://other-server.test:{tls_server.port}", TOKEN, timeout=5)
    with pytest.raises(OSError):
        client.lease("w1", ["p"])
    assert tls_server.seen == []


# ---------------------------------------------------------------- F2
def test_numeric_scope_id_wins_over_textual_zone():
    assert normalize_ip("fe80::1%2", 2) == normalize_ip("fe80::1", 2)
    assert normalize_ip("fe80::1%2", 3) != normalize_ip("fe80::1", 2)


def test_zone_name_maps_to_interface_index(monkeypatch):
    monkeypatch.setattr(socket, "if_nametoindex", lambda name: {"eth0": 2}[name])
    assert normalize_ip("fe80::1%eth0") == normalize_ip("fe80::1", 2)


def test_unknown_zone_name_is_kept(monkeypatch):
    def missing(name):
        raise OSError("no such interface")

    monkeypatch.setattr(socket, "if_nametoindex", missing)
    assert normalize_ip("fe80::1%nosuch0") == "fe80::1%nosuch0"


# ---------------------------------------------------------------- F3
def test_rfc6874_scoped_url_is_accepted(monkeypatch):
    fake_resolver(monkeypatch, {"fe80::1%eth0": "::1"})
    client = JobClient("https://[fe80::1%25eth0]:8443", TOKEN)
    assert client.host == "fe80::1%eth0"
    assert client.port == 8443


# ---------------------------------------------------------------- F4
@pytest.mark.parametrize("ip", ["0.0.0.0", "::", "2002:c000:0204::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2"])
def test_unspecified_and_transition_addresses_are_not_local(ip):
    assert not is_local_address(ip)


@pytest.mark.parametrize("ip", ["0.0.0.0", "2002:c000:0204::1"])
def test_startup_refuses_unspecified_and_6to4_without_opt_in(monkeypatch, ip):
    monkeypatch.delenv("HCK_ALLOW_PUBLIC_SERVER", raising=False)
    fake_resolver(monkeypatch, {NAMED: ip})
    with pytest.raises(ServerAddressRefused):
        JobClient("https://" + NAMED, TOKEN)


@pytest.mark.parametrize("ip", ["10.0.0.5", "192.0.2.10", "127.0.0.1", "fd00::1", "fe80::1"])
def test_real_local_addresses_stay_local(ip):
    assert is_local_address(ip)


# ---------------------------------------------------------------- F5
def run_main(monkeypatch, capsys, url):
    monkeypatch.setenv("HCK_SERVER_URL", url)
    monkeypatch.setenv("HCK_WORKER_TOKEN", TOKEN)
    monkeypatch.setattr(worker_main, "build_engines", lambda: ([], []))
    code = worker_main.main(["once"])
    return code, capsys.readouterr()


def test_unresolvable_server_exits_with_one_line(monkeypatch, capsys):
    def failing(*a, **kw):
        raise socket.gaierror("no such host")

    monkeypatch.setattr(socket, "getaddrinfo", failing)
    code, out = run_main(monkeypatch, capsys, "https://" + NAMED)
    assert code != 0
    assert "Traceback" not in out.err
    assert out.err.strip().count("\n") == 0
    assert "cannot resolve" in out.err


def test_refused_public_server_exits_with_one_line(monkeypatch, capsys):
    monkeypatch.delenv("HCK_ALLOW_PUBLIC_SERVER", raising=False)
    fake_resolver(monkeypatch, {NAMED: "0.0.0.0"})
    code, out = run_main(monkeypatch, capsys, "https://" + NAMED)
    assert code != 0
    assert "public address" in out.err
    assert out.err.strip().count("\n") == 0


def test_bad_server_url_exits_with_one_line(monkeypatch, capsys):
    code, out = run_main(monkeypatch, capsys, "http://" + NAMED)
    assert code != 0
    assert "https" in out.err
