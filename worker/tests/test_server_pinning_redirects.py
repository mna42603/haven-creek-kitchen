"""Regression tests for #41 (pin resolved server addresses) and #42 (never follow redirects)."""
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from hck_worker.client import JobClient, RedirectRefused, ResolveError
from hck_worker.engines.mock import ScriptedRegionEngine
from hck_worker.netguard import NetworkBlocked, loopback_only
from hck_worker.worker import Worker

from .conftest import fixture_bytes
from .mock_server import TOKEN, MockJobServer

PAGES = [{"id": "p1", "sourceId": "s1", "index": 0, "side": "front", "rotation": 0, "crop": [0, 0, 1, 1]}]
NAMED = "worker-server.test"  # synthetic name, resolved only by the patched resolver below


def fake_resolver(monkeypatch, mapping):
    """Resolve synthetic names to test addresses; everything else uses the real resolver."""
    real = socket.getaddrinfo

    def fake(host, port, *a, **kw):
        if host in mapping:
            return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (mapping[host], port or 0))]
        return real(host, port, *a, **kw)

    monkeypatch.setattr(socket, "getaddrinfo", fake)


class Recorder:
    """Second local listener that records every request and any Authorization header."""

    def __init__(self):
        self.hits = []
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _handle(self):
                outer.hits.append((self.command, self.path, self.headers.get("Authorization")))
                self.send_response(200)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"ok")

            do_GET = do_POST = _handle

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = "http://127.0.0.1:%d" % self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def redirecting_server(location, code=302):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _handle(self):
            n = int(self.headers.get("Content-Length", 0))
            if n:
                self.rfile.read(n)
            self.send_response(code)
            self.send_header("Location", location)
            self.send_header("Content-Length", "0")
            self.end_headers()

        do_GET = do_POST = _handle

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, "http://127.0.0.1:%d" % httpd.server_address[1]


def stop(httpd):
    httpd.shutdown()
    httpd.server_close()


# ---------------------------------------------------------------- #41
def test_named_server_host_is_resolved_and_pinned_at_startup(monkeypatch):
    fake_resolver(monkeypatch, {NAMED: "127.0.0.1"})
    client = JobClient("https://" + NAMED, TOKEN)
    assert client.pinned_ips == frozenset({"127.0.0.1"})


def _guard_outcome(host, port, **guard):
    """'blocked' if netguard refuses, 'allowed' if the guard let connect() proceed (any OS error after)."""
    with loopback_only(**guard):
        try:
            c = socket.create_connection((host, port), timeout=0.5)
            c.close()
            return "allowed"
        except NetworkBlocked:
            return "blocked"
        except OSError:
            return "allowed"


def test_named_host_connection_allowed_only_at_pinned_address(monkeypatch):
    """TEST-NET-1 addresses (192.0.2.0/24) are non-loopback and never routed."""
    mapping = {NAMED: "192.0.2.10"}
    fake_resolver(monkeypatch, mapping)
    pinned = JobClient("https://" + NAMED, TOKEN).pinned_ips
    assert pinned == frozenset({"192.0.2.10"})
    # without the pinned address the named host's connection is blocked (the #41 bug)
    assert _guard_outcome(NAMED, 443, extra_hosts=(NAMED,)) == "blocked"
    # with the pinned address the guard lets it through
    assert _guard_outcome(NAMED, 443, extra_hosts=(NAMED,), extra_ips=pinned) == "allowed"
    # an address the name did not resolve to at startup is still refused
    assert _guard_outcome("192.0.2.11", 443, extra_hosts=(NAMED,), extra_ips=pinned) == "blocked"
    # DNS changes after startup: the name now points elsewhere and is refused
    mapping[NAMED] = "192.0.2.11"
    assert _guard_outcome(NAMED, 443, extra_hosts=(NAMED,), extra_ips=pinned) == "blocked"


def test_pinned_addresses_do_not_open_other_hosts():
    with loopback_only(extra_ips=frozenset({"127.0.0.2"})):
        s = socket.socket()
        try:
            with pytest.raises(NetworkBlocked):
                s.connect(("192.0.2.10", 443))
        finally:
            s.close()


def test_unresolvable_named_server_fails_at_startup(monkeypatch):
    def fail(*a, **kw):
        raise socket.gaierror(-2, "Name or service not known")

    monkeypatch.setattr(socket, "getaddrinfo", fail)
    with pytest.raises(ResolveError):
        JobClient("https://" + NAMED, TOKEN)


def test_loopback_mock_server_still_works_without_pinning():
    with MockJobServer({"s1": fixture_bytes("clean_print.jpg")}, PAGES) as srv:
        client = JobClient(srv.url, TOKEN)
        assert client.pinned_ips == frozenset()
        assert client.lease("t", ["v1"])["id"] == "j1"


# ---------------------------------------------------------------- #42
@pytest.mark.parametrize("code", [301, 302, 303, 307, 308])
def test_source_redirect_never_reaches_second_listener_or_sends_token(code):
    second = Recorder()
    httpd, url = redirecting_server(second.url + "/steal", code)
    try:
        with pytest.raises(RedirectRefused) as e:
            JobClient(url, TOKEN).fetch_source("j1", "s1", "lease-1")
        assert e.value.status == code
        assert second.hits == []
    finally:
        stop(httpd)
        second.close()


def test_lease_and_result_redirects_are_refused():
    second = Recorder()
    httpd, url = redirecting_server(second.url + "/steal", 307)
    try:
        client = JobClient(url, TOKEN)
        with pytest.raises(RedirectRefused):
            client.lease("t", ["v1"])
        with pytest.raises(RedirectRefused):
            client.post_result("j1", {"lease": "x"})
        assert second.hits == []
    finally:
        stop(httpd)
        second.close()


def test_redirect_during_job_reports_non_retryable_error(tmp_path, monkeypatch):
    with MockJobServer({"s1": fixture_bytes("clean_print.jpg")}, PAGES) as srv:
        client = JobClient(srv.url, TOKEN)

        def redirect(*a, **kw):
            raise RedirectRefused(302)

        monkeypatch.setattr(client, "fetch_source", redirect)
        w = Worker(client, tmp_path, region_engines=[ScriptedRegionEngine(["x"])], clock=srv.clock)
        job = srv_lease = client.lease("t", ["v1"])
        assert w.process(job) == 200
        body = srv.accepted[0]
        assert body["error"] is True and body["code"] == "redirect_refused" and body["retryable"] is False
        assert "evidence" not in body and srv_lease["id"] == "j1"


def test_redirect_on_lease_stops_polling(tmp_path):
    httpd, url = redirecting_server("http://127.0.0.1:9/steal", 302)
    try:
        w = Worker(JobClient(url, TOKEN), tmp_path)
        w.run_forever(sleep=lambda s: pytest.fail("must not retry after a refused redirect"))
    finally:
        stop(httpd)
