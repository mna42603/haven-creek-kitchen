"""RFC 6598 shared address space (100.64.0.0/10) is treated as local.

All names and addresses are synthetic. Resolution is faked; no real network is used.
"""
import socket

import pytest

from hck_worker.client import JobClient, ServerAddressRefused, is_local_address

from .mock_server import TOKEN
from .test_netguard_followups_79 import NAMED, fake_resolver


def v6_resolver(monkeypatch, ip):
    def fake(host, port, *a, **kw):
        return [(socket.AF_INET6, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (ip, port or 0, 0, 0))]

    monkeypatch.setattr(socket, "getaddrinfo", fake)


@pytest.mark.parametrize("ip, expected", [
    ("100.63.255.255", False),
    ("100.64.0.0", True),
    ("100.64.0.1", True),
    ("100.100.100.100", True),
    ("100.127.255.255", True),
    ("100.128.0.0", False),
])
def test_rfc6598_boundaries(ip, expected):
    assert is_local_address(ip) is expected


@pytest.mark.parametrize("ip", [
    "1.1.1.1",
    "8.8.8.8",
    "93.184.216.34",
    "2001:4860:4860::8888",
])
def test_real_public_addresses_are_not_local(ip):
    assert not is_local_address(ip)


@pytest.mark.parametrize("ip", [
    "0.0.0.0",
    "::",
    "2002:c000:0204::1",
    "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    "64:ff9b:1::808:808",
    "240.0.0.1",
    "255.255.255.255",
    "::ffff:240.0.0.1",
    "::ffff:0.0.0.0",
])
def test_existing_exclusions_stay_not_local(ip):
    assert not is_local_address(ip)


@pytest.mark.parametrize("ip, expected", [
    ("::ffff:100.63.255.255", False),
    ("::ffff:100.64.0.0", True),
    ("::ffff:100.64.0.1", True),
    ("::ffff:100.100.100.100", True),
    ("::ffff:100.127.255.255", True),
    ("::ffff:100.128.0.0", False),
    ("::ffff:8.8.8.8", False),
    ("::ffff:10.0.0.5", True),
])
def test_ipv4_mapped_rfc6598_matches_ipv4(ip, expected):
    assert is_local_address(ip) is expected


@pytest.mark.parametrize("ip", ["100.64.0.0", "100.64.0.1", "100.100.100.100", "100.127.255.255"])
def test_startup_accepts_rfc6598_without_public_opt_in(monkeypatch, ip):
    monkeypatch.delenv("HCK_ALLOW_PUBLIC_SERVER", raising=False)
    fake_resolver(monkeypatch, {NAMED: ip})
    assert JobClient("https://" + NAMED, TOKEN).pinned_ips == frozenset({ip})


@pytest.mark.parametrize("ip", ["100.63.255.255", "100.128.0.0", "1.1.1.1", "8.8.8.8", "93.184.216.34"])
def test_startup_refuses_outside_rfc6598_and_public_without_opt_in(monkeypatch, ip):
    monkeypatch.delenv("HCK_ALLOW_PUBLIC_SERVER", raising=False)
    fake_resolver(monkeypatch, {NAMED: ip})
    with pytest.raises(ServerAddressRefused):
        JobClient("https://" + NAMED, TOKEN)


def test_startup_refuses_public_ipv6_without_opt_in(monkeypatch):
    monkeypatch.delenv("HCK_ALLOW_PUBLIC_SERVER", raising=False)
    v6_resolver(monkeypatch, "2001:4860:4860::8888")
    with pytest.raises(ServerAddressRefused):
        JobClient("https://" + NAMED, TOKEN)


def test_startup_accepts_mapped_rfc6598_without_public_opt_in(monkeypatch):
    monkeypatch.delenv("HCK_ALLOW_PUBLIC_SERVER", raising=False)
    v6_resolver(monkeypatch, "::ffff:100.64.0.1")
    # resolve_host canonicalizes IPv4-mapped IPv6 to the embedded IPv4 address.
    assert JobClient("https://" + NAMED, TOKEN).pinned_ips == frozenset({"100.64.0.1"})
