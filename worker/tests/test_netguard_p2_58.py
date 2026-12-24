"""Regression tests for #58 P2 (N4-N11) and the optional #64 logging follow-ups."""
import logging
import socket
import urllib.error

import pytest

import hck_worker.client as client_module
from hck_worker.client import JobClient, RedirectRefused, ResolveError, ServerAddressRefused
from hck_worker.netguard import NetworkBlocked, loopback_only, normalize_ip
from hck_worker.worker import DEFAULT_FAILURE_WARN_AFTER, Worker, error_label, failure_warn_after

from .mock_server import TOKEN, MockJobServer
from .test_server_pinning_redirects import NAMED, Recorder, fake_resolver, redirecting_server, stop

PUBLIC = "8.8.8.8"  # a global address; never contacted, resolution is faked


def v6_resolver(monkeypatch, name, ip, scope):
    real = socket.getaddrinfo

    def fake(host, port, *a, **kw):
        if host == name:
            return [(socket.AF_INET6, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (ip, port or 0, 0, scope))]
        return real(host, port, *a, **kw)

    monkeypatch.setattr(socket, "getaddrinfo", fake)


def outcome(target, **guard):
    with loopback_only(**guard):
        s = socket.socket(socket.AF_INET6 if ":" in target[0] else socket.AF_INET)
        s.settimeout(0.3)
        try:
            s.connect(target)
            return "allowed"
        except NetworkBlocked:
            return "blocked"
        except OSError:
            return "allowed"
        finally:
            s.close()


# ---------------------------------------------------------------- N4
def test_public_startup_address_is_refused_unless_opted_in(monkeypatch):
    monkeypatch.delenv("HCK_ALLOW_PUBLIC_SERVER", raising=False)
    fake_resolver(monkeypatch, {NAMED: PUBLIC})
    with pytest.raises(ServerAddressRefused):
        JobClient("https://" + NAMED, TOKEN)
    monkeypatch.setenv("HCK_ALLOW_PUBLIC_SERVER", "1")
    assert JobClient("https://" + NAMED, TOKEN).pinned_ips == frozenset({PUBLIC})


@pytest.mark.parametrize("ip", ["192.0.2.10", "10.0.0.5", "127.0.0.1"])
def test_private_and_documentation_startup_addresses_are_pinned(monkeypatch, ip):
    monkeypatch.delenv("HCK_ALLOW_PUBLIC_SERVER", raising=False)
    fake_resolver(monkeypatch, {NAMED: ip})
    assert JobClient("https://" + NAMED, TOKEN).pinned_ips == frozenset({ip})


def test_pinned_set_is_logged_once_without_token(monkeypatch, caplog):
    fake_resolver(monkeypatch, {NAMED: "192.0.2.10"})
    with caplog.at_level(logging.INFO, logger="hck_worker"):
        JobClient("https://" + NAMED + ":8443", TOKEN)
    lines = [r.getMessage() for r in caplog.records if "pinned server addresses" in r.getMessage()]
    assert lines == ["pinned server addresses for port 8443: 192.0.2.10"]
    assert TOKEN not in caplog.text


# ---------------------------------------------------------------- N5
@pytest.mark.parametrize("error", [socket.timeout("timed out"), TimeoutError("timed out"),
                                   UnicodeError("label too long"), OSError("resolver down")])
def test_resolution_failures_raise_resolve_error(monkeypatch, error):
    def failing(*a, **kw):
        raise error

    monkeypatch.setattr(socket, "getaddrinfo", failing)
    with pytest.raises(ResolveError):
        JobClient("https://" + NAMED, TOKEN)


# ---------------------------------------------------------------- N6
def test_link_local_scope_is_kept_when_comparing():
    assert normalize_ip("fe80::1%1") != normalize_ip("fe80::1%2")
    assert normalize_ip("fe80::1", 1) != normalize_ip("fe80::1", 2)
    assert normalize_ip("fe80::1%eth0") == normalize_ip("fe80::1%eth0")
    assert normalize_ip("fe80::1", 0) == "fe80::1"
    assert normalize_ip("2001:db8::1%1") == "2001:db8::1"  # zones only matter for link-local
    assert normalize_ip("::ffff:127.0.0.1") == "127.0.0.1"


def test_pinned_link_local_address_on_another_interface_is_blocked(monkeypatch):
    v6_resolver(monkeypatch, NAMED, "fe80::1", 1)
    client = JobClient("https://" + NAMED, TOKEN)
    assert client.pinned_endpoints == frozenset({("fe80::1%1", 443)})
    assert outcome(("fe80::1", 443, 0, 1), extra_endpoints=client.pinned_endpoints) == "allowed"
    assert outcome(("fe80::1", 443, 0, 2), extra_endpoints=client.pinned_endpoints) == "blocked"


# ---------------------------------------------------------------- N7
def test_network_blocked_logs_a_distinct_restart_message(tmp_path, caplog):
    class Blocked:
        def lease(self, *a):
            raise NetworkBlocked("blocked outbound connection")

    w = Worker(Blocked(), tmp_path)
    calls = []

    def sleep(_):
        calls.append(1)
        if len(calls) == 2:
            raise KeyboardInterrupt

    with caplog.at_level(logging.WARNING, logger="hck_worker"), pytest.raises(KeyboardInterrupt):
        w.run_forever(sleep=sleep)
    assert "restart the worker" in caplog.text and "NetworkBlocked" in caplog.text


# ---------------------------------------------------------------- N8
@pytest.mark.parametrize("code", [300, 304, 305])
def test_other_redirect_codes_are_refused_without_reaching_second_listener(code):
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


@pytest.mark.parametrize("code", [301, 302, 307])
def test_heartbeat_redirect_is_refused(code):
    second = Recorder()
    httpd, url = redirecting_server(second.url + "/steal", code)
    try:
        with pytest.raises(RedirectRefused):
            JobClient(url, TOKEN).heartbeat("j1", "lease-1")
        assert second.hits == []
    finally:
        stop(httpd)
        second.close()


def test_proxy_environment_variables_are_ignored(monkeypatch):
    proxy = Recorder()
    try:
        for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
            monkeypatch.setenv(name, proxy.url)
        monkeypatch.delenv("NO_PROXY", raising=False)
        monkeypatch.delenv("no_proxy", raising=False)
        httpd, url = redirecting_server(proxy.url + "/steal", 302)
        try:
            with MockJobServer({}, []) as srv:
                JobClient(srv.url, TOKEN).lease("t", ["v1"])
            with pytest.raises(RedirectRefused):
                JobClient(url, TOKEN).lease("t", ["v1"])
        finally:
            stop(httpd)
        assert proxy.hits == []
    finally:
        proxy.close()


def test_token_and_location_absent_from_errors_and_logs(caplog, tmp_path):
    location = "http://127.0.0.1:9/secret-location-marker"
    httpd, url = redirecting_server(location, 302)
    try:
        client = JobClient(url, TOKEN)
        with caplog.at_level(logging.DEBUG), pytest.raises(RedirectRefused) as e:
            client.lease("t", ["v1"])
        text = str(e.value) + repr(e.value) + repr(client)
        w = Worker(client, tmp_path)
        with caplog.at_level(logging.DEBUG):
            w.run_forever(sleep=lambda s: pytest.fail("no retry"))
    finally:
        stop(httpd)
    for secret in (TOKEN, "secret-location-marker"):
        assert secret not in text
        assert secret not in caplog.text


# ---------------------------------------------------------------- N9
@pytest.mark.parametrize("port", [443, 8443])
def test_client_passes_its_port_aware_pins_to_the_guard(monkeypatch, port):
    fake_resolver(monkeypatch, {NAMED: "192.0.2.10"})
    client = JobClient(f"https://{NAMED}:{port}", TOKEN, timeout=0.3)
    seen = []
    real = client_module.loopback_only

    def spy(*args, **kwargs):
        seen.append((args, kwargs))
        return real(*args, **kwargs)

    monkeypatch.setattr(client_module, "loopback_only", spy)
    try:
        client.lease("t", ["v1"])
    except OSError:
        pass  # TEST-NET is not routed; only the guard arguments matter
    assert seen == [((), {"extra_endpoints": client.pinned_endpoints})]
    assert client.pinned_endpoints == frozenset({("192.0.2.10", port)})


# ---------------------------------------------------------------- N10
def test_extra_hosts_argument_is_rejected():
    with pytest.raises(TypeError):
        with loopback_only(extra_hosts=("localhost",)):
            pass
    with loopback_only():
        pass


# ---------------------------------------------------------------- N11
def test_guard_refuses_listed_synthetic_name_even_if_pinned_as_endpoint():
    """Meaningful N1 case: without the IP-literal check, a name listed as a pinned endpoint would pass."""
    assert outcome((NAMED, 9), extra_endpoints=frozenset({(NAMED, 9)})) == "blocked"
    assert outcome((NAMED, 9), extra_ips=frozenset({NAMED})) == "blocked"


# ---------------------------------------------------------------- #64 follow-ups
def test_url_error_reason_class_is_logged():
    err = urllib.error.URLError(ConnectionResetError(104, "reset"))
    assert error_label(err) == "URLError/ConnectionResetError"
    assert error_label(urllib.error.URLError("plain text reason")) == "URLError"
    assert error_label(ConnectionAbortedError()) == "ConnectionAbortedError"


def test_failure_warn_after_default_and_configuration():
    assert DEFAULT_FAILURE_WARN_AFTER == 5
    assert failure_warn_after({}) == 5
    assert failure_warn_after({"HCK_FAILURE_WARN_AFTER": "3"}) == 3
    for bad in ("0", "-2", "abc", " "):
        assert failure_warn_after({"HCK_FAILURE_WARN_AFTER": bad}) == 5


def _run_failures(tmp_path, errors, warn_after):
    class Flaky:
        def __init__(self):
            self.items = list(errors)

        def lease(self, *a):
            item = self.items.pop(0)
            if isinstance(item, BaseException):
                raise item
            return None

    w = Worker(Flaky(), tmp_path, warn_after=warn_after)
    count = {"n": 0}

    def stop_at_end():
        count["n"] += 1
        return count["n"] > len(errors)

    w.run_forever(should_stop=stop_at_end, sleep=lambda s: None)
    return w


def test_warning_after_n_consecutive_failures(tmp_path, caplog):
    reset = urllib.error.URLError(ConnectionResetError())
    with caplog.at_level(logging.WARNING, logger="hck_worker"):
        _run_failures(tmp_path, [reset] * 6, 3)
    messages = [r.getMessage() for r in caplog.records]
    assert sum("server unavailable (URLError/ConnectionResetError)" in m for m in messages) == 6
    strong = [m for m in messages if "consecutive failures" in m]
    assert strong == [
        "server still unavailable after 3 consecutive failures; check that the server is running, its address, and the worker token",
        "server still unavailable after 6 consecutive failures; check that the server is running, its address, and the worker token",
    ]
    assert TOKEN not in caplog.text


def test_success_resets_the_consecutive_failure_count(tmp_path, caplog):
    err = ConnectionRefusedError()
    with caplog.at_level(logging.WARNING, logger="hck_worker"):
        w = _run_failures(tmp_path, [err, err, None, err, err], 3)
    assert not [r for r in caplog.records if "consecutive failures" in r.getMessage()]
    assert w.consecutive_failures == 2
