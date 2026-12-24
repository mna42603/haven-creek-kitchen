import ipaddress
import json
import socket
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
FIXTURES = ROOT / "fixtures"

from tests.skip_policy import SkipPolicy  # noqa: E402


def pytest_configure(config):
    if not config.pluginmanager.has_plugin("hck-skip-policy"):
        config.pluginmanager.register(SkipPolicy(), "hck-skip-policy")


@pytest.fixture(scope="session")
def truth():
    return json.loads((FIXTURES / "truth.json").read_text())


def fixture_bytes(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


@pytest.fixture(autouse=True)
def no_real_dns(monkeypatch):
    """Refuse DNS lookups for names in every worker test, so results match CI runners without DNS (#55 B1).

    IP literals and localhost still resolve locally. A test that needs a synthetic
    name patches socket.getaddrinfo itself, which replaces this guard.
    """
    real = socket.getaddrinfo

    def guarded(host, *args, **kwargs):
        if host is not None:
            name = host.decode() if isinstance(host, bytes) else str(host)
            bare = name.strip("[]").split("%", 1)[0]
            try:
                ipaddress.ip_address(bare)
            except ValueError:
                if name.rstrip(".").lower() != "localhost":
                    raise socket.gaierror(socket.EAI_NONAME, "real DNS lookups are disabled in worker tests")
        return real(host, *args, **kwargs)

    monkeypatch.setattr(socket, "getaddrinfo", guarded)
