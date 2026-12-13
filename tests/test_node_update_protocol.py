from __future__ import annotations

import asyncio
import json
import os
import sys
import hashlib
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from tether.node import agent
from tether.node.agent import Node, NodeStore, restart_node_process


def test_frozen_windows_desktop_node_reads_installed_version(tmp_path):
    module_file = tmp_path / "_MEI" / "tether" / "node" / "agent.py"
    resources = tmp_path / "Tether" / "resources"
    executable = resources / "tether-runtime" / "tether-python.exe"
    version_file = resources / "tether-source" / "version.json"
    version_file.parent.mkdir(parents=True)
    version_file.write_text(json.dumps({"components": {"app": "0.5.11", "node": "0.5.11"}}), encoding="utf-8")

    root = agent._installation_root(str(module_file), str(executable), frozen=True)
    assert root == version_file.parent
    node = agent.UpdateManager(root, "node", state_dir=tmp_path / "updates")
    assert node.status()["current_version"] == "0.5.11"

    assert agent._installation_root(str(module_file), str(executable), frozen=False) == module_file.parents[2]
    assert agent._installation_root(str(module_file), str(executable.with_suffix("")), frozen=True) == module_file.parents[2]
    version_file.unlink()
    assert agent._installation_root(str(module_file), str(executable), frozen=True) == module_file.parents[2]


class FakeUpdateManager:
    def __init__(self) -> None:
        self.apply_calls = 0
        self.last_force = None
        self.prepare_started = threading.Event()
        self.prepare_release = threading.Event()

    def check(self, force: bool = False) -> dict:
        self.last_force = force
        return {"ok": True, "component": "node", "current_version": "0.2.1",
                "latest_version": "0.2.2", "update_available": True}

    def status(self) -> dict:
        return {"ok": True, "component": "node", "current_version": "0.2.1", "prepared": []}

    def prepare(self) -> dict:
        self.prepare_started.set()
        self.prepare_release.wait(3)
        return {"ok": True, "component": "node", "prepared_id": "a" * 32}

    def cancel(self) -> dict:
        self.cancel_calls = getattr(self, "cancel_calls", 0) + 1
        return {"ok": True, "component": "node", "cancelled": True, "error": ""}

    def prefetch(self, now: float | None = None) -> dict:
        self.prefetch_calls = getattr(self, "prefetch_calls", 0) + 1
        return {"ok": True, "component": "node", "version": "0.2.2", "size": 10,
                "served_by": "origin", "error": "", "error_code": ""}

    def apply(self, _prepared_id: str) -> dict:
        self.apply_calls += 1
        return {"ok": True, "component": "node", "version": "0.2.2",
                "restart_required": True}

    def commit(self, prepared_id: str) -> dict:
        return {"ok": True, "component": "node", "prepared_id": prepared_id, "status": "committed"}

    def rollback(self, prepared_id: str) -> dict:
        return {"ok": True, "component": "node", "prepared_id": prepared_id, "status": "rolled_back"}


def _node(tmp_path: Path, monkeypatch) -> Node:
    dsh_home = tmp_path / "dsh"
    dsh_home.mkdir()
    monkeypatch.setenv("TETHER_NATIVE_DSH_HOME", str(dsh_home))
    data_dir = tmp_path / "data"
    store = NodeStore(data_dir / "node.db")
    node = Node(url="ws://127.0.0.1:18890/ws/node", token="fake", device="test-node",
                workspace=tmp_path / "workspace", store=store, agent="fake", data_dir=data_dir)
    return node


def _bridge_node(data_dir: Path, url: str = "ws://127.0.0.1:18890/ws/node") -> Node:
    node = Node.__new__(Node)
    node._app_restart_target = ""
    node.url = url
    node.device = "test-node"
    node.data_dir = data_dir
    node.app_update_bridge_state_path = data_dir / "app-update-bridge.json"
    node.app_update_bridge_state = node._load_app_update_bridge_state()
    legacy_app_owner = os.environ.get("TETHER_NODE_UPDATE_OWNER", "").strip().lower() == "app_installer"
    node.app_update_owner = os.environ.get(
        "TETHER_APP_UPDATE_OWNER", "app_installer" if legacy_app_owner else "node_zip").strip().lower()
    if node.app_update_bridge_state:
        node.app_update_owner = node.app_update_bridge_state["owner"]
    node.app_update_verified_version = str((node.app_update_bridge_state or {}).get("verified_app_version") or "")
    node.app_update_bridge_url = os.environ.get("TETHER_APP_UPDATE_BRIDGE_URL", "")
    node.app_update_bridge_token = os.environ.get("TETHER_APP_UPDATE_BRIDGE_TOKEN", "")
    node.app_update_bridge_legacy = bool(
        node.app_update_owner == "app_installer" and node.app_update_bridge_url and node.app_update_bridge_token)
    node.update_managers = {"app": object(), "node": FakeUpdateManager()}
    node.update_applying = False
    node.node_version = "0.2.1"
    node.ws = object()
    return node


def test_capabilities_advertise_update_protocol_and_cached_version(tmp_path, monkeypatch):
    from tether.updates import MAX_UPDATE_PROTOCOL, MIN_UPDATE_PROTOCOL, UPDATE_PROTOCOL

    node = _node(tmp_path, monkeypatch)
    node.update_managers["node"] = FakeUpdateManager()
    node.node_version = "0.2.1"
    capabilities = node.capabilities()
    assert capabilities["node_version"] == "0.2.1"
    assert capabilities["update_protocol"] == UPDATE_PROTOCOL
    assert capabilities["min_update_protocol"] == MIN_UPDATE_PROTOCOL
    assert capabilities["max_update_protocol"] == MAX_UPDATE_PROTOCOL
    assert capabilities["app_version"] == node._managed_app_version()
    assert "app" in node.update_managers
    node.store.db.close()


def test_node_status_keeps_restart_pending_when_disk_version_differs_from_loaded_runtime(
        tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    result = {"ok": True, "component": "node", "current_version": "0.4.6",
              "restart_required": True}
    manager.check = lambda force=False: dict(result)
    manager.status = lambda: dict(result)
    node.update_managers["node"] = manager
    node.node_version = "0.4.5"
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    for action in ("check", "status"):
        asyncio.run(node._update_call({"type": "update_call", "req_id": action,
                                       "action": action, "component": "node"}))

    assert [message["runtime_version"] for message in sent] == ["0.4.5", "0.4.5"]
    assert all(message["restart_required"] is True for message in sent)
    node.store.db.close()


def test_node_status_clears_historical_restart_when_loaded_runtime_matches_disk(
        tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    manager.status = lambda: {"ok": True, "component": "node", "current_version": "0.4.6",
                              "restart_required": True}
    node.update_managers["node"] = manager
    node.node_version = "0.4.6"
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "caught-up",
                                   "action": "status", "component": "node"}))

    assert sent[0]["runtime_version"] == "0.4.6"
    assert sent[0]["restart_required"] is False
    node.store.db.close()


def test_node_status_keeps_restart_pending_for_unknown_runtime_version(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    manager.status = lambda: {"ok": True, "component": "node", "current_version": "0.4.6",
                              "restart_required": False}
    node.update_managers["node"] = manager
    node.node_version = "unknown"
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "unknown-runtime",
                                   "action": "status", "component": "node"}))

    assert sent[0]["runtime_version"] == "unknown"
    assert sent[0]["restart_required"] is True
    node.store.db.close()


def test_app_manager_uses_trusted_external_installation_root_and_shared_state(tmp_path, monkeypatch):
    import hashlib

    from tether.updates import app_installation_path

    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("TETHER_NODE_TOKEN", "node-credential")
    monkeypatch.delenv("TETHER_NODE_MANAGED", raising=False)
    node = _node(tmp_path, monkeypatch)
    root = tmp_path / "separate-app"
    app_dir = root / "apps" / "tether-app"
    app_dir.mkdir(parents=True)
    (app_dir / "main.js").write_text("", encoding="utf-8")
    (root / "version.json").write_text(json.dumps({
        "schema": 1, "components": {"app": "0.4.5", "node": "0.4.4", "plugin": "0.2.93"}
    }), encoding="utf-8")
    origin = "http://127.0.0.1:18890"
    record_path = app_installation_path("ws://127.0.0.1:18890/ws/node", "test-node")
    assert record_path is not None
    record_path.parent.mkdir(parents=True)
    record_path.write_text(json.dumps({
        "schema": 1, "controller_origin": origin, "device_id": "test-node", "root": str(root),
        "pid": 2_000_000_000, "process_started_at": 1.0, "started_version": "0.4.5",
        "credential_fingerprint": hashlib.sha256(
            f"{origin}\ntest-node\nfake".encode()).hexdigest(),
    }), encoding="utf-8")

    node._refresh_app_update_manager()
    manager = node.update_managers["app"]
    assert manager.root == root.resolve()
    assert manager.state_dir == app_dir / "data" / "updates" / "app"
    fields = node._app_heartbeat_fields()
    assert fields == {"app_version": "0.4.5", "app_installed": True,
                      "app_update_owner": "node_zip", "app_update_bridge_available": False}
    assert manager.app_binding_required is True
    node.store.db.close()


def test_unbound_standalone_node_does_not_advertise_an_app(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.delenv("TETHER_NODE_MANAGED", raising=False)
    node = _node(tmp_path, monkeypatch)
    assert node._app_heartbeat_fields() == {"app_version": "", "app_installed": False,
                                             "app_update_owner": "node_zip",
                                             "app_update_bridge_available": False}
    assert node.update_managers["app"].status()["error_code"] == "app_not_installed"
    node.store.db.close()


def test_legacy_managed_app_bridge_without_identity_still_reports_its_version(tmp_path, monkeypatch):
    monkeypatch.setenv("TETHER_NODE_UPDATE_OWNER", "app_installer")
    monkeypatch.setenv("TETHER_APP_UPDATE_BRIDGE_URL", "http://127.0.0.1:43123/v1/update")
    monkeypatch.setenv("TETHER_APP_UPDATE_BRIDGE_TOKEN", "a" * 64)
    node = _bridge_node(tmp_path / "data")
    monkeypatch.setattr(node, "_app_update_bridge_request_sync", lambda *_args, **_kwargs: {
        "ok": True, "current_version": "0.5.5"})
    assert node._app_heartbeat_fields() == {
        "app_version": "0.5.5", "app_installed": True, "app_update_owner": "electron_updater",
        "app_update_bridge_available": True, "app_update_bridge_registration": 1,
    }
    assert node.app_update_verified_version == "0.5.5"


def test_managed_node_keeps_same_root_app_update_binding(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("TETHER_NODE_MANAGED", "1")
    node = _node(tmp_path, monkeypatch)
    manager = node.update_managers["app"]
    assert manager.root == agent.ROOT.resolve()
    assert manager.app_binding_required is False
    node.store.db.close()


def test_external_app_bridge_registration_verifies_identity_and_persists_no_secret(tmp_path, monkeypatch):
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
            assert self.path == "/v1/update"
            assert self.headers.get("Authorization") == "Bearer " + "a" * 64
            assert body == {"action": "status"}
            payload = json.dumps({"ok": True, "current_version": "0.5.6",
                                 "device_id": "test-node",
                                 "controller_origin": "https://hub.example"}).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *_args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    replacement_server = None
    replacement_thread = None
    try:
        monkeypatch.setenv("TETHER_NODE_UPDATE_OWNER", "node")
        monkeypatch.setenv("TETHER_APP_UPDATE_OWNER", "node_zip")
        monkeypatch.delenv("TETHER_APP_UPDATE_BRIDGE_URL", raising=False)
        monkeypatch.delenv("TETHER_APP_UPDATE_BRIDGE_TOKEN", raising=False)
        node = _bridge_node(tmp_path / "data", "WSS://HUB.EXAMPLE:443/ws/node")
        assert node._app_controller_origin() == "https://hub.example"
        sent = []

        async def send(message):
            sent.append(message)

        monkeypatch.setattr(node, "_send", send)
        url = f"http://127.0.0.1:{server.server_port}/v1/update"
        asyncio.run(node._update_call({
            "type": "update_call", "req_id": "register-1", "action": "register_app_bridge",
            "component": "app", "bridge_url": url, "bridge_token": "a" * 64,
        }))

        assert sent[-1] == {"type": "update_result", "req_id": "register-1", "ok": True,
                            "app_update_owner": "app_installer", "app_version": "0.5.6",
                            "app_update_bridge_available": True}
        assert node.app_update_bridge_url == url
        assert node.app_update_bridge_token == "a" * 64
        assert os.environ["TETHER_NODE_UPDATE_OWNER"] == "node"
        state = json.loads(node.app_update_bridge_state_path.read_text(encoding="utf-8"))
        assert state == {"schema": 1, "device_id": "test-node",
                         "controller_origin": "https://hub.example", "owner": "app_installer",
                         "verified_app_version": "0.5.6"}
        assert "bridge_url" not in state and "bridge_token" not in state

        replacement_server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        replacement_thread = threading.Thread(target=replacement_server.serve_forever, daemon=True)
        replacement_thread.start()
        replacement_url = f"http://127.0.0.1:{replacement_server.server_port}/v1/update"
        asyncio.run(node._update_call({
            "type": "update_call", "req_id": "register-2", "action": "register_app_bridge",
            "component": "app", "bridge_url": replacement_url, "bridge_token": "a" * 64,
        }))
        assert sent[-1]["ok"] is True
        assert node.app_update_bridge_url == replacement_url
        asyncio.run(node._update_call({
            "type": "update_call", "req_id": "node-check", "action": "check", "component": "node",
        }))
        assert sent[-1]["ok"] is True
        assert sent[-1]["component"] == "node"

        restarted = _bridge_node(node.data_dir, node.url)
        assert restarted.app_update_owner == "app_installer"
        assert restarted.app_update_bridge_url == ""
        assert restarted.app_update_bridge_token == ""
        assert restarted._app_heartbeat_fields() == {
            "app_version": "0.5.6", "app_installed": True,
            "app_update_owner": "electron_updater", "app_update_bridge_available": False,
            "app_update_bridge_registration": 1,
        }
        assert os.environ["TETHER_NODE_UPDATE_OWNER"] == "node"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)
        if replacement_server is not None:
            replacement_server.shutdown()
            replacement_server.server_close()
        if replacement_thread is not None:
            replacement_thread.join(timeout=2)


def test_app_download_uses_hub_prepare_deadline_without_slowing_status(tmp_path, monkeypatch):
    import io
    import urllib.request

    node = _bridge_node(tmp_path / "data")
    node.app_update_owner = "app_installer"
    node.app_update_bridge_url = "http://127.0.0.1:18891/v1/update"
    node.app_update_bridge_token = os.urandom(32).hex()
    limits = {}

    def respond(self, request, *, timeout):
        limits[json.loads(request.data)["action"]] = timeout
        return io.BytesIO(b'{"ok":true}')

    monkeypatch.setattr(urllib.request.OpenerDirector, "open", respond)
    for action in ("prepare", "status"):
        node._app_update_bridge_request_sync(action)
    assert limits == {"prepare": 3600, "status": 5}


def test_app_bridge_rejects_invalid_or_mismatched_replacement_without_losing_binding(tmp_path, monkeypatch):
    node = _bridge_node(tmp_path / "data")
    node.app_update_owner = "app_installer"
    node.app_update_bridge_url = "http://127.0.0.1:18893/v1/update"
    node.app_update_bridge_token = "b" * 64
    prior = {"schema": 1, "device_id": node.device,
             "controller_origin": node._app_controller_origin(), "owner": "app_installer",
             "verified_app_version": "0.5.5"}
    node.data_dir.mkdir(parents=True, exist_ok=True)
    node.app_update_bridge_state_path.write_text(json.dumps(prior), encoding="utf-8")
    node.app_update_bridge_state = prior
    node.app_update_verified_version = "0.5.5"
    old_bytes = node.app_update_bridge_state_path.read_bytes()
    node.ws = object()
    sent = []

    async def send(message):
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({
        "type": "update_call", "req_id": "bad-url", "action": "register_app_bridge",
        "component": "app", "bridge_url": node.app_update_bridge_url + "?x=1",
        "bridge_token": "c" * 64,
    }))
    assert sent[-1]["ok"] is False
    assert node.app_update_bridge_url == "http://127.0.0.1:18893/v1/update"
    assert node.app_update_bridge_token == "b" * 64

    asyncio.run(node._update_call({
        "type": "update_call", "req_id": "bad-token", "action": "register_app_bridge",
        "component": "app", "bridge_url": "http://127.0.0.1:18894/v1/update",
        "bridge_token": "not-a-token",
    }))
    assert sent[-1]["ok"] is False
    assert node.app_update_bridge_token == "b" * 64

    monkeypatch.setattr(node, "_app_update_bridge_request_sync", lambda *_a, **_k: {
        "ok": True, "current_version": "0.5.6", "device_id": "wrong-device",
        "controller_origin": node._app_controller_origin(),
    })
    asyncio.run(node._update_call({
        "type": "update_call", "req_id": "bad-identity", "action": "register_app_bridge",
        "component": "app", "bridge_url": "http://127.0.0.1:18894/v1/update",
        "bridge_token": "d" * 64,
    }))
    assert sent[-1]["ok"] is False
    assert node.app_update_bridge_url == "http://127.0.0.1:18893/v1/update"
    assert node.app_update_bridge_token == "b" * 64
    assert node.app_update_bridge_state_path.read_bytes() == old_bytes

    monkeypatch.setattr(node, "_app_update_bridge_request_sync", lambda *_a, **_k: {
        "ok": True, "current_version": "0.5.6", "device_id": node.device,
        "controller_origin": "https://wrong-controller.invalid",
    })
    asyncio.run(node._update_call({
        "type": "update_call", "req_id": "bad-controller", "action": "register_app_bridge",
        "component": "app", "bridge_url": "http://127.0.0.1:18895/v1/update",
        "bridge_token": "e" * 64,
    }))
    assert sent[-1]["ok"] is False
    assert node.app_update_bridge_url == "http://127.0.0.1:18893/v1/update"
    assert node.app_update_bridge_token == "b" * 64
    assert node.app_update_bridge_state_path.read_bytes() == old_bytes


def test_check_forces_the_manifest_while_status_keeps_the_cache(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager
    asyncio.run(node._update_call({"type": "update_call", "req_id": "check-1",
                                   "component": "node", "action": "check"}))
    assert manager.last_force is True
    manager.last_force = None
    asyncio.run(node._update_call({"type": "update_call", "req_id": "status-1",
                                   "component": "node", "action": "status"}))
    assert manager.last_force is None
    node.store.db.close()


def test_control_websocket_bypasses_desktop_proxy(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    captured: dict = {}

    class FakeWebSocket:
        receives = 0

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return False

        async def send(self, _message: str) -> None:
            return None

        async def recv(self) -> str:
            self.receives += 1
            if self.receives == 1:
                return json.dumps({"type": "registered"})
            raise OSError("fixture disconnect")

    def connect(url: str, *, proxy=True, **options):
        options["proxy"] = proxy
        captured.update({"url": url, **options})
        return FakeWebSocket()

    monkeypatch.setattr(agent.websockets, "connect", connect)
    try:
        asyncio.run(node._session())
    except OSError as exc:
        assert str(exc) == "fixture disconnect"

    assert captured["proxy"] is None
    assert captured["ping_interval"] == 20
    assert captured["ping_timeout"] == 20
    node.store.db.close()


def test_update_result_does_not_cross_reconnected_websocket(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager
    old_ws = object()
    new_ws = object()
    node.ws = old_ws
    node.connected = True
    sent: list[dict] = []
    original_check = manager.check

    def blocking_check(_force: bool = False) -> dict:
        manager.prepare_started.set()
        manager.prepare_release.wait(3)
        return original_check(True)

    async def send(message: dict) -> None:
        sent.append(message)

    manager.check = blocking_check
    monkeypatch.setattr(node, "_send", send)

    async def scenario() -> None:
        await node._handle({"type": "update_call", "req_id": "stale-check",
                            "component": "node", "action": "check"})
        task = next(iter(node.update_tasks))
        assert await asyncio.to_thread(manager.prepare_started.wait, 2)
        node.ws = new_ws
        manager.prepare_release.set()
        await task

    asyncio.run(scenario())
    assert sent == []
    node.store.db.close()


def test_invalid_state_while_sending_result_is_transport_churn(
        tmp_path, monkeypatch, capsys):
    node = _node(tmp_path, monkeypatch)
    node.update_managers["node"] = FakeUpdateManager()
    node.ws = object()
    node.connected = True

    async def send(_message: dict) -> None:
        raise asyncio.InvalidStateError

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "closing-check",
                                   "component": "node", "action": "check"}, node.ws))

    assert "InvalidStateError" not in capsys.readouterr().out
    assert node.connected is False
    node.store.db.close()


def test_remote_app_apply_returns_restart_required(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    monkeypatch.delenv("TETHER_NODE_MANAGED", raising=False)
    app_root = (tmp_path / "bound-app").resolve()
    manager = FakeUpdateManager()
    manager.root = app_root
    manager.apply = lambda _prepared_id: {"ok": True, "component": "app", "version": "0.2.2",
                                          "restart_required": True}
    node.update_managers["app"] = manager
    node.dsh_sessions.list = lambda: []
    node.dsh_sessions._files = lambda: []
    sent: list[dict] = []
    scheduled_roots: list[Path] = []
    node.ws = object()
    original_ws = node.ws

    async def send(message: dict) -> None:
        sent.append(message)

    def schedule(root: Path) -> bool:
        scheduled_roots.append(root)
        return True

    monkeypatch.setattr(node, "_send", send)
    monkeypatch.setattr(agent, "schedule_app_restart", schedule)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "app-apply",
                                   "action": "apply", "component": "app",
                                   "prepared_id": "a" * 32}))

    assert sent[0]["ok"] is True
    assert sent[0]["component"] == "app"
    assert sent[0]["restart_required"] is True
    assert sent[0]["restart_scheduled"] is True
    assert scheduled_roots == [app_root]
    assert node.ws is original_ws
    assert node.restart_requested is False
    assert node.update_applying is False
    node.store.db.close()


def test_managed_same_root_app_apply_rejects_active_node_work_before_restart(
        tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    monkeypatch.setenv("TETHER_NODE_MANAGED", "1")
    manager = FakeUpdateManager()
    manager.root = agent.ROOT.resolve()
    node.update_managers["app"] = manager
    node.dsh_sessions.list = lambda: []
    node.dsh_sessions._files = lambda: []
    monkeypatch.setattr(node.croc, "status", lambda: {"state": "idle"})
    monkeypatch.setattr(node.fs.agents_runtime, "activity", lambda: {
        "ok": True, "busy": True, "reason": "agent_turn_active"})
    scheduled_roots: list[Path] = []
    monkeypatch.setattr(agent, "schedule_app_restart", lambda root: scheduled_roots.append(root))
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "managed-app-busy",
                                   "action": "apply", "component": "app",
                                   "prepared_id": "d" * 32}))

    assert sent[0]["error_code"] == "update_busy"
    assert sent[0]["busy_reason"] == "agent_turn_active"
    assert manager.apply_calls == 0
    assert scheduled_roots == []
    assert node.update_applying is False
    node.store.db.close()


def test_remote_app_restart_is_scheduled_only_after_result_send(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    manager.apply = lambda _prepared_id: {"ok": True, "component": "app", "version": "0.2.9",
                                          "restart_required": True}
    node.update_managers["app"] = manager
    node.dsh_sessions.list = lambda: []
    node.dsh_sessions._files = lambda: []
    order: list[str] = []

    async def send(_message: dict) -> None:
        order.append("response")

    def schedule(root: Path) -> bool:
        assert root == agent.ROOT
        order.append("restart")
        return True

    monkeypatch.setenv("TETHER_NODE_MANAGED", "1")
    monkeypatch.setattr(node, "_send", send)
    monkeypatch.setattr(agent, "schedule_app_restart", schedule)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "app-restart",
                                   "action": "apply", "component": "app",
                                   "prepared_id": "a" * 32}))

    assert order == ["restart", "response"]
    assert node.update_applying is True
    node.store.db.close()


def test_remote_app_restart_helper_failure_releases_update_gate(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    manager.apply = lambda _prepared_id: {"ok": True, "component": "app", "version": "0.2.9",
                                          "restart_required": True}
    node.update_managers["app"] = manager
    node.dsh_sessions.list = lambda: []
    node.dsh_sessions._files = lambda: []
    node.ws = object()
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setenv("TETHER_NODE_MANAGED", "1")
    monkeypatch.setattr(node, "_send", send)
    monkeypatch.setattr(agent, "schedule_app_restart", lambda _root: False)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "app-restart-fail",
                                   "action": "apply", "component": "app",
                                   "prepared_id": "a" * 32}))

    assert sent[0]["ok"] is False
    assert sent[0]["error_code"] == "restart_failed"
    assert sent[-1]["type"] == "update_ready"
    assert node.update_applying is False
    node.store.db.close()


def test_windows_app_restart_helper_spawns_a_windowless_python_helper(tmp_path, monkeypatch):
    app_root = tmp_path / "installed app"
    electron = (app_root / "apps" / "tether-app" / "node_modules" / "electron"
                / "dist" / "electron.exe")
    electron.parent.mkdir(parents=True)
    electron.write_bytes(b"MZ")
    launcher = app_root / "apps" / "tether-app" / "Tether-App.cmd"
    launcher.write_text("@echo off\n", encoding="utf-8")
    captured: list[tuple[list[str], dict]] = []

    def popen(args, **kwargs):
        captured.append((args, kwargs))
        return object()

    monkeypatch.setattr(agent.sys, "platform", "win32")
    monkeypatch.setattr(agent.subprocess, "Popen", popen)
    assert agent.schedule_app_restart(app_root) is True
    args, options = captured[0]
    assert args[:3] == [agent.sys.executable, "-m", "tether.node.app_restart"]
    assert args[args.index("--root") + 1] == str(app_root.resolve())
    lowered = [str(arg).lower() for arg in args]
    assert not any("explorer" in arg or arg.endswith(".cmd") or "powershell" in arg for arg in lowered)
    assert options["creationflags"] & agent.CREATE_NO_WINDOW
    assert options["creationflags"] & agent.DETACHED_PROCESS
    assert options["creationflags"] & agent.CREATE_NEW_PROCESS_GROUP


def test_app_restart_helper_fails_cleanly_when_electron_is_missing(tmp_path, monkeypatch):
    monkeypatch.setattr(agent.sys, "platform", "win32")
    assert agent.schedule_app_restart(tmp_path) is False


def test_app_restart_launches_electron_directly_without_a_shell(tmp_path, monkeypatch):
    from tether.node import app_restart

    root = tmp_path / "install"
    electron = app_restart.electron_executable(root)
    app_dir = root / "apps" / "tether-app"
    electron.parent.mkdir(parents=True)
    electron.write_bytes(b"MZ")
    captured: list[tuple[list[str], dict]] = []

    def popen(args, **kwargs):
        captured.append((args, kwargs))
        return object()

    monkeypatch.setattr(app_restart.sys, "platform", "win32")
    monkeypatch.setattr(app_restart.subprocess, "Popen", popen)
    monkeypatch.setattr(app_restart, "stop_app", lambda _electron, _log: None)
    code = app_restart.main(["--root", str(root), "--log", str(tmp_path / "restart.log"),
                             "--delay", "0"])

    assert code == 0
    args, options = captured[0]
    assert args == [str(electron), str(app_dir)]
    assert options["cwd"] == str(app_dir)
    assert not any("explorer" in str(arg).lower() or str(arg).lower().endswith(".cmd") for arg in args)
    assert "ELECTRON_RUN_AS_NODE" not in options["env"]


def test_update_calls_attach_while_an_apply_is_running(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager
    node.update_applying = True
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    for req_id, action in (("status-during", "status"), ("check-during", "check")):
        asyncio.run(node._update_call({"type": "update_call", "req_id": req_id,
                                       "action": action, "component": "node"}))
    asyncio.run(node._update_call({"type": "update_call", "req_id": "apply-during",
                                   "action": "apply", "component": "node",
                                   "prepared_id": "b" * 32}))

    assert [message["status"] for message in sent] == ["in_progress"] * 3
    assert all(message["ok"] is True and message["in_progress"] is True for message in sent)
    assert manager.apply_calls == 0
    assert node.update_applying is True
    node.store.db.close()


def test_external_node_resumes_when_the_expected_app_registers(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    node.app_update_owner = "app_installer"
    node.ws = object()
    sent = []
    current = "1.0.4"

    async def send(message):
        sent.append(message)

    def bridge(*args, **kwargs):
        return {"ok": True, "component": "app", "device_id": node.device,
                "controller_origin": node._app_controller_origin(),
                "current_version": current, "latest_version": "1.0.6"}

    monkeypatch.setattr(node, "_send", send)
    monkeypatch.setattr(node, "_app_update_bridge_request_sync", bridge)
    monkeypatch.setattr(node, "_update_busy_reason", lambda _: None)
    try:
        asyncio.run(node._update_call({"type": "update_call", "req_id": "install", "action": "apply",
                                       "component": "app", "prepared_id": "a" * 32}))
        register = {"type": "update_call", "req_id": "register", "action": "register_app_bridge",
                    "component": "app", "bridge_url": "http://127.0.0.1:18893/v1/update",
                    "bridge_token": "a" * 64}
        asyncio.run(node._update_call(register))
        assert node.update_applying and sent[-1]["ok"]
        current = "1.0.6"
        asyncio.run(node._update_call(register))
        assert not node.update_applying
        assert sent[-1]["type"] == "update_ready"
        asyncio.run(node._update_call(register))
        assert sum(message["type"] == "update_ready" for message in sent) == 1
    finally:
        node.store.db.close()


def test_stale_update_gate_is_cleared_by_the_next_update_call(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager
    node.update_applying = True
    node.update_applying_since = time.time() - agent.UPDATE_APPLY_STALE_SECONDS - 1
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "stale-status",
                                   "action": "status", "component": "node"}))

    assert node.update_applying is False
    assert sent and sent[0].get("status") != "in_progress"
    node.store.db.close()


def test_in_progress_apply_result_does_not_request_a_restart(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    manager.apply = lambda _prepared_id: {"ok": True, "component": "node",
                                          "status": "in_progress", "in_progress": True,
                                          "restart_required": False, "error": ""}
    node.update_managers["node"] = manager
    node.dsh_sessions.list = lambda: []
    node.dsh_sessions._files = lambda: []
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "node-attached",
                                   "action": "apply", "component": "node",
                                   "prepared_id": "b" * 32}))

    assert sent[0]["status"] == "in_progress"
    assert node.restart_requested is False
    assert node.update_applying is False
    assert sent[-1]["type"] == "update_ready"
    node.store.db.close()


def test_node_apply_rejects_active_agents_work_before_stop_or_apply(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    monkeypatch.delenv("TETHER_NODE_MANAGED", raising=False)
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager
    node.dsh_sessions.list = lambda: []
    node.dsh_sessions._files = lambda: []
    stop_calls: list[bool] = []
    monkeypatch.setattr(node.fs.agents_runtime, "activity", lambda: {
        "ok": True, "busy": True, "reason": "agent_delegation_active"})
    monkeypatch.setattr(node.fs.agents_runtime, "stop", lambda: stop_calls.append(True))
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "active-agents",
                                   "action": "apply", "component": "node",
                                   "prepared_id": "a" * 32}))

    assert sent[0]["error_code"] == "update_busy"
    assert sent[0]["error"] == "正在执行任务或文件传输，完成或取消后重试。"
    assert sent[0]["busy_reason"] == "agent_delegation_active"
    assert manager.apply_calls == 0
    assert stop_calls == []
    assert node.restart_requested is False
    node.store.db.close()


def test_node_apply_continues_when_agents_idle(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    monkeypatch.delenv("TETHER_NODE_MANAGED", raising=False)
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager
    node.dsh_sessions.list = lambda: []
    node.dsh_sessions._files = lambda: []
    stop_calls: list[bool] = []
    monkeypatch.setattr(node.fs.agents_runtime, "activity", lambda: {
        "ok": True, "busy": False, "reason": ""})
    monkeypatch.setattr(node.fs.agents_runtime, "stop", lambda: stop_calls.append(True))
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "idle-agents",
                                   "action": "apply", "component": "node",
                                   "prepared_id": "b" * 32}))

    assert sent[0]["ok"] is True
    assert manager.apply_calls == 1
    assert stop_calls == [True]
    assert node.restart_requested is True
    node.store.db.close()


def test_node_apply_rejects_running_croc_before_runtime_stop(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    monkeypatch.delenv("TETHER_NODE_MANAGED", raising=False)
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager
    node.dsh_sessions.list = lambda: []
    node.dsh_sessions._files = lambda: []
    stop_calls: list[bool] = []
    monkeypatch.setattr(node.croc, "status", lambda: {"state": "running"})
    monkeypatch.setattr(node.fs.agents_runtime, "activity", lambda: (_ for _ in ()).throw(
        AssertionError("runtime activity must be short-circuited by active Croc")))
    monkeypatch.setattr(node.fs.agents_runtime, "stop", lambda: stop_calls.append(True))
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "active-croc",
                                   "action": "apply", "component": "node",
                                   "prepared_id": "c" * 32}))

    assert sent[0]["error_code"] == "update_busy"
    assert sent[0]["error"] == "正在执行任务或文件传输，完成或取消后重试。"
    assert sent[0]["busy_reason"] == "croc_transfer_active"
    assert manager.apply_calls == 0
    assert stop_calls == []
    node.store.db.close()


def test_node_restart_is_deferred_when_the_app_update_is_prepared(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    monkeypatch.setenv("TETHER_NODE_MANAGED", "1")
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager

    class PreparedAppManager(FakeUpdateManager):
        def status(self) -> dict:
            return {"ok": True, "component": "app", "prepared": [{"to_version": "0.2.2"}]}

    node.update_managers["app"] = PreparedAppManager()
    node.update_managers["app"].root = agent.ROOT.resolve()
    node.dsh_sessions.list = lambda: []
    node.dsh_sessions._files = lambda: []
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "node-defer",
                                   "action": "apply", "component": "node",
                                   "prepared_id": "a" * 32}))

    result = sent[0]
    assert result["ok"] is True
    assert result["restart_required"] is True
    assert result["restart_deferred"] is True
    assert node.restart_requested is False
    assert node.update_applying is False
    assert sent[-1]["type"] == "update_ready"
    node.store.db.close()


def test_app_restart_does_not_hold_back_node_heartbeat():
    from types import SimpleNamespace

    node = object.__new__(Node)
    release = threading.Event()
    node._app_heartbeat_fields = lambda: (release.wait(6), {"app_version": "1.0.1"})[1]
    node.fs = SimpleNamespace(_sftp_relay_heartbeat_fields=lambda: {"sftp_relay_networks": []})

    async def exercise():
        sent = asyncio.Queue()
        node._send = sent.put
        heartbeat = asyncio.create_task(node._heartbeat())
        try:
            first = await asyncio.wait_for(sent.get(), 3)
            assert first["type"] == "heartbeat" and "app_version" not in first
            assert first["sftp_relay_networks"] == []
            release.set()
            assert (await asyncio.wait_for(sent.get(), 3))["app_version"] == "1.0.1"
        finally:
            release.set()
            heartbeat.cancel()
            await asyncio.gather(heartbeat, return_exceptions=True)

    asyncio.run(exercise())


def test_update_prepare_does_not_block_message_receiver_or_cancel_heartbeat(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)

    async def scenario() -> None:
        await node._handle({"type": "update_call", "req_id": "prepare-1",
                            "action": "prepare", "component": "node"})
        assert await asyncio.to_thread(manager.prepare_started.wait, 2)
        await node._handle({"type": "heartbeat", "ts": 1.0})
        assert node.connected is False
        await node._handle({"type": "update_call", "req_id": "check-during-prepare",
                            "action": "check", "component": "node"})
        await node._handle({"type": "update_call", "req_id": "status-during-prepare",
                            "action": "status", "component": "node"})
        for _ in range(100):
            if {message.get("req_id") for message in sent} >= {
                    "check-during-prepare", "status-during-prepare"}:
                break
            await asyncio.sleep(0.01)
        assert {message.get("req_id") for message in sent} >= {
            "check-during-prepare", "status-during-prepare"}
        assert not any(message.get("req_id") == "prepare-1" for message in sent)
        manager.prepare_release.set()
        for _ in range(100):
            if any(message.get("req_id") == "prepare-1" for message in sent):
                break
            await asyncio.sleep(0.01)

    asyncio.run(scenario())
    assert {message["req_id"] for message in sent} == {
        "check-during-prepare", "status-during-prepare", "prepare-1"}
    assert next(message for message in sent if message["req_id"] == "prepare-1")["prepared_id"] == "a" * 32
    node.store.db.close()


def test_apply_refuses_native_dsh_open_turn_from_isolated_log(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager
    session_dir = node.native_dsh_home / "sessions" / "--C-work--" / "session-1"
    session_dir.mkdir(parents=True)
    rows = [
        {"type": "session", "id": "session-1", "cwd": "C:\\work"},
        {"type": "turn/start", "time": 1000, "data": {"turn": 1}},
        {"type": "user/message", "time": 1001,
         "data": {"source": {"kind": "user"}, "content": [{"type": "text", "text": "fixture"}]}},
    ]
    (session_dir / "session.v4.jsonl").write_text(
        "\n".join(json.dumps(row) for row in rows) + "\n", encoding="utf-8")
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "apply-1",
                                   "action": "apply", "component": "node",
                                   "prepared_id": "a" * 32}))
    assert sent[0]["error_code"] == "update_busy"
    assert sent[0]["error"] == "正在执行任务或文件传输，完成或取消后重试。"
    assert sent[0]["busy_reason"] == "native_dsh_turn_active"
    assert manager.apply_calls == 0
    assert node.update_applying is False
    node.store.db.close()


def test_apply_refuses_active_tether_run(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager
    node.store.upsert_run("run-1", "session-1", "active fixture", "running")
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "apply-run",
                                   "action": "apply", "component": "node",
                                   "prepared_id": "a" * 32}))
    assert sent[0]["error_code"] == "update_busy"
    assert sent[0]["error"] == "正在执行任务或文件传输，完成或取消后重试。"
    assert sent[0]["busy_reason"] == "tether_task_active"
    assert manager.apply_calls == 0
    node.store.db.close()


def test_remote_plugin_apply_refuses_when_no_profile_has_the_plugin(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    node.update_managers["plugin"] = manager
    node.native_surface.active_profile = lambda: None
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "plugin-apply",
                                   "action": "apply", "component": "plugin",
                                   "prepared_id": "a" * 32}))

    assert sent[0]["error_code"] == "plugin_package_missing"
    assert manager.apply_calls == 0
    assert node.update_applying is False
    node.store.db.close()


def test_remote_plugin_apply_uses_live_host_profile(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    manager.apply = lambda _prepared_id: {"ok": True, "component": "plugin", "version": "0.2.2",
                                          "restart_required": False}
    node.update_managers["plugin"] = manager
    node.native_surface.active_profile = lambda: "work"
    node.dsh_sessions.list = lambda: []
    node.dsh_sessions._files = lambda: []
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "plugin-apply-work",
                                   "action": "apply", "component": "plugin",
                                   "prepared_id": "a" * 32}))

    assert manager.profile == "work"
    assert sent[0]["ok"] is True
    assert sent[0]["restart_required"] is False
    node.store.db.close()


def test_apply_success_requests_restart_even_if_result_send_fails(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager
    node.dsh_sessions.list = lambda: []
    node.dsh_sessions._files = lambda: []
    node.connected = True

    class FakeWebSocket:
        closed = False

        async def close(self, **_kwargs) -> None:
            self.closed = True

    ws = FakeWebSocket()
    node.ws = ws

    async def failing_send(_message: dict) -> None:
        raise OSError("test disconnect")

    monkeypatch.setattr(node, "_send", failing_send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "apply-2",
                                   "action": "apply", "component": "node",
                                   "prepared_id": "a" * 32}))
    assert node.restart_requested is True
    assert node.update_applying is True
    assert ws.closed is True
    assert manager.apply_calls == 1
    node.store.db.close()


def test_node_update_call_dispatches_commit_without_restart(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager
    sent = []

    async def capture(_ws, result):
        sent.append(result)

    monkeypatch.setattr(node, "_send_update_result", capture)

    async def exercise(action):
        await node._update_call({"type": "update_call", "req_id": action, "action": action,
                                 "component": "node", "prepared_id": "a" * 32})

    asyncio.run(exercise("commit"))

    assert [item["status"] for item in sent] == ["committed"]
    assert node.restart_requested is False
    node.store.db.close()


def test_node_rollback_restarts_after_sending_success_response(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager
    events = []

    class FakeWebSocket:
        closed = False

        async def send(self, payload):
            events.append(("response", node.restart_requested, json.loads(payload)))

        async def close(self, **_kwargs):
            self.closed = True
            events.append(("close", node.restart_requested))

    ws = FakeWebSocket()
    node.ws = ws
    asyncio.run(node._update_call({"type": "update_call", "req_id": "rollback-1",
                                   "action": "rollback", "component": "node",
                                   "prepared_id": "a" * 32}))

    assert events[0][0] == "response"
    assert events[0][1] is False
    assert events[0][2]["restart_required"] is True
    assert node.restart_requested is True
    assert node.update_applying is True
    assert ws.closed is True
    node.store.db.close()


def test_node_apply_closes_current_socket_after_request_socket_reconnects(
        tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager
    node.dsh_sessions.list = lambda: []
    node.dsh_sessions._files = lambda: []
    request_ws = object()

    class CurrentWebSocket:
        closed = False

        async def close(self, **_kwargs) -> None:
            self.closed = True

    current_ws = CurrentWebSocket()
    node.ws = current_ws
    asyncio.run(node._update_call({"type": "update_call", "req_id": "apply-after-reconnect",
                                   "action": "apply", "component": "node",
                                   "prepared_id": "a" * 32}, request_ws))

    assert current_ws.closed is True
    assert node.restart_requested is True
    assert manager.apply_calls == 1
    node.store.db.close()


def test_node_managed_restart_uses_supervisor_exit_code_75(monkeypatch):
    monkeypatch.setenv("TETHER_NODE_MANAGED", "1")
    try:
        restart_node_process()
    except SystemExit as error:
        assert error.code == 75
    else:
        raise AssertionError("managed node must yield restart to its supervisor")


def test_node_reconnect_loop_stops_after_successful_apply(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    calls = 0

    async def session() -> None:
        nonlocal calls
        calls += 1
        node.restart_requested = True

    node._session = session
    asyncio.run(node.run())
    assert calls == 1
    node.store.db.close()


def test_reconnect_backoff_caps_at_one_minute_and_resets_after_a_session(monkeypatch):
    from types import SimpleNamespace

    delays = []

    async def record_delay(seconds):
        delays.append(seconds)

    async def warm():
        pass

    async def session():
        if len(delays) < 12:
            raise TimeoutError("handshake timed out")
        if len(delays) == 12:
            node.connected = True
            raise ConnectionError("registered connection dropped")
        node.restart_requested = True

    node = SimpleNamespace(direct=None, connected=False, apps=SimpleNamespace(ensure=lambda: None),
                           _warm_updates=warm, _session=session, _wait_for_reconnect=Node._wait_for_reconnect,
                           _block_until=0, restart_requested=False)
    monkeypatch.setattr(agent.random, "uniform", lambda low, high: (low + high) / 2)
    monkeypatch.setattr(agent.asyncio, "sleep", record_delay)
    asyncio.run(Node.run(node))
    assert 0 < delays[0] <= 0.1
    assert delays[1] == 2 * delays[0]
    assert delays[10:12] == [54, 54]
    assert delays[-1] == delays[0]


def test_unmanaged_restart_preserves_original_python_command(monkeypatch):
    class ExecRequested(Exception):
        pass

    original = [sys.executable, "-m", "tether.node.agent", "--device", "target"]
    captured: list[tuple[str, list[str]]] = []

    def execv(executable: str, argv: list[str]) -> None:
        captured.append((executable, argv))
        raise ExecRequested

    monkeypatch.delenv("TETHER_NODE_MANAGED", raising=False)
    monkeypatch.setattr(sys, "orig_argv", original, raising=False)
    monkeypatch.setattr(os, "execv", execv)
    try:
        restart_node_process()
    except ExecRequested:
        pass
    assert captured == [(sys.executable, original)]


def test_cancel_is_reachable_while_prepare_holds_the_update_lock(tmp_path, monkeypatch):
    """A fleet-wide 取消 has to interrupt a running pull, not queue behind it."""
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager
    sent: list[dict] = []
    lock = threading.Lock()

    async def send(message: dict) -> None:
        with lock:
            sent.append(message)

    monkeypatch.setattr(node, "_send", send)

    def run_prepare() -> None:
        asyncio.run(node._update_call({"type": "update_call", "req_id": "prepare",
                                       "action": "prepare", "component": "node"}))

    worker = threading.Thread(target=run_prepare)
    worker.start()
    assert manager.prepare_started.wait(2)

    asyncio.run(node._update_call({"type": "update_call", "req_id": "cancel",
                                   "action": "cancel", "component": "node"}))

    assert manager.cancel_calls == 1
    assert any(message["req_id"] == "cancel" and message["cancelled"] for message in sent)
    manager.prepare_release.set()
    worker.join(5)
    node.store.db.close()


def test_prefetch_reports_which_bandwidth_layer_served_the_bytes(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    manager = FakeUpdateManager()
    node.update_managers["node"] = manager
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "warm",
                                   "action": "prefetch", "component": "node"}))

    assert manager.prefetch_calls == 1
    assert sent[0]["served_by"] == "origin"
    node.store.db.close()


def test_unknown_update_action_is_still_rejected(tmp_path, monkeypatch):
    node = _node(tmp_path, monkeypatch)
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    asyncio.run(node._update_call({"type": "update_call", "req_id": "x",
                                   "action": "self_destruct", "component": "node"}))

    assert sent[0]["error_code"] == "invalid_update_request"
    node.store.db.close()


class _ManifestFeed:
    """One loopback feed serving an unsigned manifest; check() never downloads."""

    def __init__(self, version: str, channel: str) -> None:
        self.files: dict[str, bytes] = {}
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                payload = owner.files.get(self.path)
                if payload is None:
                    self.send_error(404)
                    return
                self.send_response(200)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *_args) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        archive = f"node-archive-{version}".encode()
        entry = {"version": version, "url": f"{self.base}/node.zip",
                 "sha256": hashlib.sha256(archive).hexdigest(), "size": len(archive),
                 "protocol": 1, "min_updater": "0.2.1"}
        self.url = f"{self.base}/manifest.json"
        self.files["/manifest.json"] = json.dumps(
            {"schema": 1, "channel": channel,
             "components": {name: dict(entry) for name in ("app", "plugin", "node")}}).encode()
        self.files["/node.zip"] = archive

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)


def test_update_result_carries_the_source_rejections_to_the_hub(tmp_path, monkeypatch) -> None:
    """Hub 要能拼出「这台为何看不到新版」，前提是节点把字段真的放进信封，
    而不是只在 UpdateManager 的返回值里存在。"""
    monkeypatch.setenv("TETHER_UPDATE_CHANNEL", "stable")
    node = _node(tmp_path, monkeypatch)
    root = tmp_path / "runtime"
    root.mkdir()
    (root / "version.json").write_text(json.dumps({"schema": 1, "components": {
        "app": "0.4.11", "plugin": "0.4.11", "node": "0.4.11"}}), encoding="utf-8")
    hub, origin = _ManifestFeed("0.5.14", "preview"), _ManifestFeed("0.4.11", "stable")
    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    monkeypatch.setattr(node, "_send", send)
    node.update_managers = {"app": object(), "node": agent.UpdateManager(
        root, "node", manifest_url=hub.url, state_dir=tmp_path / "state",
        fallback_manifest_urls=[origin.url])}
    try:
        asyncio.run(node._update_call({"type": "update_call", "req_id": "why",
                                       "action": "check", "component": "node"}))
    finally:
        hub.close()
        origin.close()

    assert sent and sent[0]["ok"] is True, sent
    assert sent[0]["latest_version"] == "0.4.11", sent[0]
    assert sent[0]["policy_rejected_primary"] is True
    assert {"source": hub.url, "code": "channel_not_selected"} in sent[0]["source_rejections"]
    node.store.db.close()
