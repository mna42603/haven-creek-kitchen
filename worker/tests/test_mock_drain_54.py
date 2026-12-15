"""Deterministic regression tests for the Windows WinError 10053 abort on a 401 (#54).

If a server answers and closes while the request body is still unread, Windows resets
the connection, and the client's status read fails with ConnectionAbortedError instead
of returning 401. A large body makes the same reset happen on Linux and macOS too.
"""
import socket
import struct
import threading

import pytest

from hck_worker.client import AuthError, JobClient

from .mock_server import MockJobServer

BIG = "w" + "x" * 2_000_000  # request body too large to fit in socket buffers


class RawServer:
    """Answers 401 and closes. drain=False closes with the request body unread."""

    def __init__(self, drain: bool, rst: bool):
        self.drain, self.rst = drain, rst
        self.read = None
        self.sock = socket.socket()
        # Small receive buffer so a large request body cannot be fully queued unread.
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(1)
        self.url = "http://127.0.0.1:%d" % self.sock.getsockname()[1]
        self.thread = threading.Thread(target=self._serve, daemon=True)
        self.thread.start()

    def _serve(self):
        conn, _ = self.sock.accept()
        conn.settimeout(10)
        buf = b""
        try:
            while b"\r\n\r\n" not in buf:
                chunk = conn.recv(65536)
                if not chunk:
                    break
                buf += chunk
            head, _, rest = buf.partition(b"\r\n\r\n")
            n = 0
            for line in head.split(b"\r\n"):
                if line.lower().startswith(b"content-length:"):
                    n = int(line.split(b":", 1)[1])
            got = len(rest)
            if self.drain:
                while got < n:
                    chunk = conn.recv(min(65536, n - got))
                    if not chunk:
                        break
                    got += len(chunk)
            self.read = (n, got)
            if self.drain or got >= n:
                conn.sendall(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            # drain=False with the body still unread: send no response and reset below.
            # Sending the 401 first is a race: the client reports AuthError if it reads
            # the 401 before the reset arrives. On windows-latest CI that race went the
            # other way and the undrained test saw AuthError (#78). Resetting while the
            # body is unread and before any response is the same abort, without the race.
        except OSError:
            pass
        finally:
            unread = not self.drain and self.read is not None and self.read[1] < self.read[0]
            if self.rst or unread:
                conn.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
            conn.close()

    def close(self):
        self.thread.join(10)
        self.sock.close()


def _lease_outcome(url, worker_id):
    try:
        JobClient(url, "wrong").lease(worker_id, ["v1"])
        return "success"
    except AuthError:
        return "AuthError"
    except OSError as exc:  # includes urllib URLError and ConnectionAbortedError
        return "transport:" + type(exc).__name__


@pytest.mark.parametrize("rst", [False, True])
def test_undrained_request_body_aborts_the_client_read_and_is_not_auth(rst):
    """The Windows condition, reproduced anywhere: 401 sent, body not drained, connection closed."""
    srv = RawServer(drain=False, rst=rst)
    try:
        outcome = _lease_outcome(srv.url, BIG)
    finally:
        srv.close()
    assert outcome.startswith("transport:"), outcome  # never success, never mistaken for a result
    assert srv.read[1] < srv.read[0]


def test_drained_request_body_lets_the_client_see_the_401():
    """Graceful close after draining: the 401 reaches the client.

    Not combined with SO_LINGER 0: an RST close can discard a response the client has
    not read yet, even when the request body was drained (seen on Windows CI), so a
    forced RST does not say anything about draining.
    """
    srv = RawServer(drain=True, rst=False)
    try:
        outcome = _lease_outcome(srv.url, BIG)
    finally:
        srv.close()
    assert outcome == "AuthError"
    assert srv.read == (srv.read[0], srv.read[0])


def test_forced_rst_after_drain_is_never_success():
    """Whatever a forced RST does to the response, it must not look like a successful lease."""
    srv = RawServer(drain=True, rst=True)
    try:
        outcome = _lease_outcome(srv.url, BIG)
    finally:
        srv.close()
    assert outcome != "success", outcome


def test_mock_drains_large_body_before_401_on_bad_token():
    """Fails on the mock before the fix (the client read is reset), passes after it."""
    outcomes = []
    for _ in range(5):
        with MockJobServer({}, []) as srv:
            # Small receive buffer, as above, so an undrained large body forces the reset.
            srv.httpd.socket.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
            outcomes.append(_lease_outcome(srv.url, BIG))
            assert len(srv.log) == 1 and srv.log[0][2] == 401
    assert outcomes == ["AuthError"] * 5


def test_mock_drains_body_on_authenticated_paths_too():
    with MockJobServer({}, []) as srv:
        from .mock_server import TOKEN

        assert JobClient(srv.url, TOKEN).lease("t", ["v1"])["id"] == "j1"
        assert [e[2] for e in srv.log] == [200]
