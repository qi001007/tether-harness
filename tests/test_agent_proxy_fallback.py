import asyncio
import inspect
from types import SimpleNamespace

import pytest

from tether.node import agent


class FakeWebSocket:
    def __init__(self, messages):
        self.messages = iter(messages)

    async def recv(self):
        try:
            return next(self.messages)
        except StopIteration:
            raise OSError("socket dropped")


class FakeConnection:
    def __init__(self, websocket=None, error=None):
        self.websocket = websocket
        self.error = error

    async def __aenter__(self):
        if self.error:
            raise self.error
        return self.websocket

    async def __aexit__(self, *_args):
        return False


def make_node(monkeypatch, detected):
    monkeypatch.delenv("TETHER_PROXY_MODE", raising=False)
    monkeypatch.delenv("TETHER_USE_SYSTEM_PROXY", raising=False)
    node = object.__new__(agent.Node)
    node.url = "wss://hub.example/ws/node"
    node.device = "test-node"
    node.token = "token"
    node.user_token = ""
    node.device_token = ""
    node._proxy_mode = "auto"
    node._proxy_override = None
    node._system_proxy_detected = lambda: detected
    node.connected = False
    node.ws = None
    node.store = SimpleNamespace(pending=lambda: [])
    node.fs_tasks = node.dsh_tasks = node.surface_tasks = set()
    node.native_surface = SimpleNamespace(dispose=lambda: asyncio.sleep(0))
    node.capabilities = lambda: {}
    node._send = lambda _message: asyncio.sleep(0)
    node._state_messages = lambda: []
    node._persist_device_token = lambda _token: None
    node._heartbeat = lambda: asyncio.sleep(3600)
    node._watch_loop_lag = lambda: asyncio.sleep(3600)
    node._handle = lambda _message: asyncio.sleep(0)
    return node


def install_connect(monkeypatch, outcomes):
    calls = []

    def connect(_url, **options):
        calls.append(options.get("proxy", "missing"))
        return outcomes.pop(0)

    connect.__signature__ = inspect.Signature([
        inspect.Parameter("uri", inspect.Parameter.POSITIONAL_OR_KEYWORD),
        inspect.Parameter("proxy", inspect.Parameter.KEYWORD_ONLY, default=None),
    ])
    monkeypatch.setattr(agent.websockets, "connect", connect)
    return calls


@pytest.mark.parametrize(("detected", "expected"), [(True, True), (False, None)])
def test_auto_starts_using_system_proxy_detection(monkeypatch, detected, expected):
    async def scenario():
        node = make_node(monkeypatch, detected)
        calls = install_connect(monkeypatch, [FakeConnection(error=TimeoutError("connect timed out"))])
        with pytest.raises(TimeoutError):
            await node._session()
        assert calls == [expected]

    asyncio.run(scenario())


def test_pre_registration_failure_flips_proxy_preference(monkeypatch):
    async def scenario():
        node = make_node(monkeypatch, True)
        calls = install_connect(monkeypatch, [
            FakeConnection(error=TimeoutError("proxy timed out")),
            FakeConnection(error=TimeoutError("direct timed out")),
        ])
        with pytest.raises(TimeoutError):
            await node._session()
        assert node._proxy_override is False
        with pytest.raises(TimeoutError):
            await node._session()
        assert calls == [True, None]
        assert node._proxy_override is True

    asyncio.run(scenario())


def test_registered_mode_is_sticky_after_established_disconnect(monkeypatch):
    async def scenario():
        node = make_node(monkeypatch, True)
        registered = FakeWebSocket(['{"type":"registered"}'])
        calls = install_connect(monkeypatch, [FakeConnection(registered),
                                               FakeConnection(error=TimeoutError("reconnect failed"))])
        with pytest.raises(OSError, match="socket dropped"):
            await node._session()
        assert node.connected is True
        assert node._proxy_override is True
        with pytest.raises(TimeoutError):
            await node._session()
        assert calls == [True, True]
        assert node._proxy_override is True

    asyncio.run(scenario())
