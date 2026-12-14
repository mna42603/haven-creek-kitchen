"""Regression tests for #54: the mock server log must not race with the client or lose entries on abort."""
import socket
import struct
import threading

import pytest

from .mock_server import MockJobServer

REQUEST = (b"POST /internal/jobs/lease HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer wrong\r\n"
           b"Content-Length: 2\r\n\r\n{}")


@pytest.fixture
def handler_errors(monkeypatch):
    """Exceptions the mock server's handler threads fail with (socketserver.handle_error)."""
    errors = []
    original = MockJobServer.__init__

    def init(self, *a, **kw):
        original(self, *a, **kw)
        handle_error = self.httpd.handle_error

        def record(request, client_address):
            import sys
            errors.append(sys.exc_info()[0].__name__)
            handle_error(request, client_address)

        self.httpd.handle_error = record

    monkeypatch.setattr(MockJobServer, "__init__", init)
    return errors


def _send_and_drop(srv, reset: bool):
    s = socket.create_connection(("127.0.0.1", srv.httpd.server_address[1]))
    s.sendall(REQUEST)
    if reset:  # RST instead of FIN, the closest POSIX analogue of an aborted connection
        s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
    s.close()


@pytest.mark.parametrize("reset", [False, True])
def test_request_is_logged_when_client_disconnects_before_reading(reset, handler_errors):
    with MockJobServer({}, []) as srv:
        done = threading.Event()
        original = srv.httpd.RequestHandlerClass.handle_one_request

        def handle_one_request(self):
            try:
                original(self)
            finally:
                done.set()

        srv.httpd.RequestHandlerClass.handle_one_request = handle_one_request
        _send_and_drop(srv, reset)
        assert done.wait(10), "mock handler did not finish"
        assert len(srv.log) == 1
        assert srv.log[0][2] == 401
    assert handler_errors == []


def test_log_entry_exists_before_any_response_bytes(monkeypatch):
    """The entry is recorded before the status line is sent, so a client that returns early still sees it."""
    with MockJobServer({}, []) as srv:
        seen = []
        handler = srv.httpd.RequestHandlerClass
        original = handler.send_response

        def send_response(self, *a, **kw):
            seen.append(len(srv.log))
            return original(self, *a, **kw)

        monkeypatch.setattr(handler, "send_response", send_response)
        s = socket.create_connection(("127.0.0.1", srv.httpd.server_address[1]))
        s.sendall(REQUEST)
        s.recv(65536)
        s.close()
        assert seen == [1]
