"""Regression tests for #58 P1: N1 (names refused by the guard), N2 (trailing-dot localhost), N3 (port pin)."""
import socket

import pytest

from hck_worker.client import JobClient
from hck_worker.netguard import NetworkBlocked, is_loopback_host, loopback_only
from hck_worker.netguard import _is_ip_literal

from .mock_server import TOKEN, MockJobServer

NAMED = "worker-server.test"


def _outcome(target, **guard):
    """Call socket.connect directly with target, so no resolver runs before the guard."""
    with loopback_only(**guard):
        s = socket.socket()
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


# ---------------------------------------------------------------- N1
@pytest.mark.parametrize("name", [NAMED, "localhost", "localhost."])
def test_guard_refuses_connect_by_name_even_if_listed(name):
    assert _outcome((name, 9), extra_hosts=(name,), extra_ips=frozenset({"127.0.0.1"})) == "blocked"


def test_guard_still_allows_ip_literals():
    assert _outcome(("127.0.0.1", 9)) == "allowed"
    assert _outcome(("192.0.2.10", 443), extra_ips=frozenset({"192.0.2.10"})) == "allowed"
    assert _is_ip_literal("::1") and not _is_ip_literal("localhost")


# ---------------------------------------------------------------- N2
@pytest.mark.parametrize("host", ["localhost.", "LOCALHOST.", "localhost.."])
def test_trailing_dot_localhost_is_loopback(host):
    assert is_loopback_host(host)


def test_trailing_dot_localhost_url_is_not_resolved_or_pinned(monkeypatch):
    def no_dns(*a, **kw):
        raise AssertionError("localhost. must not be sent to DNS")

    monkeypatch.setattr(socket, "getaddrinfo", no_dns)
    client = JobClient("http://localhost.:8080", TOKEN)
    assert client.pinned_ips == frozenset()


def test_trailing_dot_does_not_make_other_names_loopback():
    assert not is_loopback_host("localhost.worker-server.test")
    assert not is_loopback_host(NAMED + ".")


# ---------------------------------------------------------------- N3
def test_pinned_address_allowed_only_on_configured_port():
    endpoints = frozenset({("192.0.2.10", 443)})
    assert _outcome(("192.0.2.10", 443), extra_endpoints=endpoints) == "allowed"
    assert _outcome(("192.0.2.10", 8443), extra_endpoints=endpoints) == "blocked"
    assert _outcome(("192.0.2.11", 443), extra_endpoints=endpoints) == "blocked"


def test_client_pins_ip_and_port(monkeypatch):
    real = socket.getaddrinfo

    def fake(host, port, *a, **kw):
        if host == NAMED:
            return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("192.0.2.10", port or 0))]
        return real(host, port, *a, **kw)

    monkeypatch.setattr(socket, "getaddrinfo", fake)
    client = JobClient("https://" + NAMED + ":8443", TOKEN)
    assert client.pinned_endpoints == frozenset({("192.0.2.10", 8443)})
    assert _outcome(("192.0.2.10", 8443), extra_endpoints=client.pinned_endpoints) == "allowed"
    assert _outcome(("192.0.2.10", 443), extra_endpoints=client.pinned_endpoints) == "blocked"


def test_loopback_mock_server_still_works_on_its_port():
    with MockJobServer({}, []) as srv:
        JobClient(srv.url, TOKEN).lease("t", ["v1"])
