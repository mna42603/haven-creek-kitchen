"""In-process network guard: recognition may only talk to loopback.

While the guard is active every outbound socket connect() to a non-loopback
address raises NetworkBlocked. The job client uses its own allow-list for the
configured server; recognition engines run with loopback only (Ollama).
"""
from __future__ import annotations

import contextlib
import ipaddress
import socket
import threading

_lock = threading.RLock()


class NetworkBlocked(ConnectionError):
    pass


def is_loopback_host(host: str) -> bool:
    host = host.rstrip(".")  # "localhost." is the same name as "localhost" (#58 N2)
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host.strip("[]")).is_loopback
    except ValueError:
        return False


def normalize_ip(host: str, scope_id: int | None = None) -> str:
    """Canonical IP text so pinned addresses compare equal (::ffff:127.0.0.1 == 127.0.0.1).

    Link-local IPv6 addresses keep their scope (zone) id, so fe80::1%1 and fe80::1%2
    are different addresses (#58 N6). The scope comes from a "%zone" suffix or from
    the sockaddr scope_id. Other addresses ignore any zone.
    """
    bare = host.strip("[]")
    addr, _, zone = bare.partition("%")
    try:
        ip = ipaddress.ip_address(addr)
    except ValueError:
        return host
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    text = str(ip)
    if isinstance(ip, ipaddress.IPv6Address) and ip.is_link_local:
        # The numeric scope_id from the sockaddr is authoritative; a textual zone is
        # only used when there is none, mapped to its index when the name is known (#79 F2).
        if scope_id:
            scope = str(scope_id)
        elif zone.isdigit() or not zone:
            scope = zone
        else:
            try:
                scope = str(socket.if_nametoindex(zone))
            except (OSError, ValueError):
                scope = zone
        if scope:
            text += "%" + scope
    return text


def _addr_scope(address) -> int | None:
    if isinstance(address, tuple) and len(address) >= 4 and isinstance(address[3], int):
        return address[3]
    return None


def _is_ip_literal(host: str) -> bool:
    try:
        ipaddress.ip_address(host.strip("[]").split("%", 1)[0])
        return True
    except ValueError:
        return False


def _addr_port(address) -> int | None:
    if isinstance(address, tuple) and len(address) >= 2 and isinstance(address[1], int):
        return address[1]
    return None


def _addr_host(address) -> str | None:
    if isinstance(address, tuple) and address:
        return str(address[0])
    return None  # AF_UNIX paths are local


@contextlib.contextmanager
def loopback_only(extra_ips: frozenset | set = frozenset(),
                  extra_endpoints: frozenset | set | None = None, **unsupported):
    """Allow loopback, pinned IP addresses in extra_ips, and pinned (ip, port) pairs in extra_endpoints.

    Only IP addresses are ever allowed by name-independent checks: a connect() target
    that is not an IP literal (a host name) is refused, because the C layer would
    resolve it after this check and skip the pin (#58 N1). AF_UNIX paths are local.
    The old extra_hosts argument is no longer accepted: names in it were ignored, so
    passing it now raises TypeError instead of silently allowing nothing (#58 N10).
    When extra_endpoints is given, a pinned address is allowed only on those ports (#58 N3).
    """
    if unsupported:
        raise TypeError("loopback_only() got unsupported argument(s): " + ", ".join(sorted(unsupported)))
    allowed_ips = {normalize_ip(ip) for ip in extra_ips}
    allowed_endpoints = None if extra_endpoints is None else {
        (normalize_ip(ip), int(port)) for ip, port in extra_endpoints}
    with _lock:
        original_connect = socket.socket.connect
        original_connect_ex = socket.socket.connect_ex

        def check(address):
            host = _addr_host(address)
            if host is None:
                return
            if not _is_ip_literal(host):
                raise NetworkBlocked("blocked outbound connection to a non-IP address")
            if is_loopback_host(host):
                return
            ip = normalize_ip(host, _addr_scope(address))
            if allowed_endpoints is not None:
                if (ip, _addr_port(address)) in allowed_endpoints:
                    return
            elif ip in allowed_ips:
                return
            raise NetworkBlocked(f"blocked outbound connection to {host}")

        def guarded_connect(self, address):
            check(address)
            return original_connect(self, address)

        def guarded_connect_ex(self, address):
            check(address)
            return original_connect_ex(self, address)

        socket.socket.connect = guarded_connect
        socket.socket.connect_ex = guarded_connect_ex
        try:
            yield
        finally:
            socket.socket.connect = original_connect
            socket.socket.connect_ex = original_connect_ex
