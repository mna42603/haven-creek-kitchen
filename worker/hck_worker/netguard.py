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
    if host in ("localhost",):
        return True
    try:
        return ipaddress.ip_address(host.strip("[]")).is_loopback
    except ValueError:
        return False


def _addr_host(address) -> str | None:
    if isinstance(address, tuple) and address:
        return str(address[0])
    return None  # AF_UNIX paths are local


@contextlib.contextmanager
def loopback_only(extra_hosts: tuple[str, ...] = ()):
    allowed = set(extra_hosts)
    with _lock:
        original_connect = socket.socket.connect
        original_connect_ex = socket.socket.connect_ex

        def check(address):
            host = _addr_host(address)
            if host is None:
                return
            if is_loopback_host(host) or host in allowed:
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
