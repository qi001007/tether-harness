from __future__ import annotations

import hashlib
import io
import json
import os
import socket
import tarfile
import threading
import time
from pathlib import Path

import pytest

from tether.node.agents_runtime import AgentsRuntime


class _Response:
    status = 200

    def __init__(self, body: bytes = b'{"status":"ok","version":"test"}') -> None:
        self.body = body

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self, _size: int = -1) -> bytes:
        return self.body


def test_terminal_preferences_read_the_existing_codeg_values(tmp_path: Path, monkeypatch) -> None:
    runtime = AgentsRuntime(tmp_path, tmp_path)
    monkeypatch.setattr(runtime, "_adopt", lambda: None)
    monkeypatch.setattr(runtime, "_is_running", lambda: True)
    runtime.port = 4200
    runtime.token = "test"
    calls = []

    def api(command, args, port, token, timeout):
        calls.append((command, args, port))
        return {"default_shell": "/custom/shell", "colorize_command_output": False}

    monkeypatch.setattr(runtime, "_api_post", api)
    assert runtime.terminal_preferences() == {"default_shell": "/custom/shell", "colorize_command_output": False}
    assert calls == [("get_system_terminal_settings", {}, 4200)]


def test_herdr_empty_workspace_enrolls_root_pane(tmp_path: Path) -> None:
    from tether.node.fs_service import FsService
    from tether.node.terminal import TerminalService, herdr_capabilities

    if herdr_capabilities()["herdr_empty_workspace"] != 1:
        pytest.skip("requires a real Herdr binary with pane events")
    if os.name == "nt":
        pytest.importorskip("winpty")

    cwd = tmp_path / "project"
    cwd.mkdir()
    service = object.__new__(FsService)
    service.data_dir = tmp_path
    shell = "powershell.exe" if os.name == "nt" else "/bin/sh"
    service.terminal = TerminalService(cwd, shells={"test": ("Shell", [shell], shell)})
    receipt = service._op_terminal_start({"herdr_codeg": 1, "cwd": str(cwd)})
    session_id, root_pane = receipt["session_id"], receipt["pane_id"]
    try:
        assert receipt["pty"] is True
        deadline = time.monotonic() + 8
        while True:
            frame = service.terminal.poll({"session_id": session_id})
            assert not frame["closed"]
            if frame["pending_panes"]:
                break
            assert time.monotonic() < deadline, "Herdr did not report its root pane"
            time.sleep(0.1)
        assert [pane["pane_id"] for pane in frame["pending_panes"]] == [root_pane]
    finally:
        service.terminal.stop({"session_id": session_id})


def test_authenticated_ready_sends_bearer_to_codeg_health(monkeypatch) -> None:
    from tether.node import agents_runtime

    captured = {}

    class Opener:
        def open(self, request, timeout):
            captured["url"] = request.full_url
            captured["authorization"] = request.get_header("Authorization")
            captured["method"] = request.get_method()
            captured["timeout"] = timeout
            return _Response()

    def build_no_proxy_opener(handler):
        captured["proxy_disabled"] = handler.proxies == {}
        return Opener()

    monkeypatch.setattr(agents_runtime, "build_opener", build_no_proxy_opener)
    runtime = object.__new__(AgentsRuntime)
    assert runtime._authenticated_ready(4200, "test-token") is True
    assert captured == {
        "url": "http://127.0.0.1:4200/api/health",
        "authorization": "Bearer test-token",
        "method": "POST",
        "timeout": 0.8,
        "proxy_disabled": True,
    }


def test_authenticated_health_bypasses_bad_proxy_but_catalog_remains_authenticated(monkeypatch) -> None:
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    calls = {"health": 0, "catalog": 0, "proxy": 0}

    class LocalCodeg(BaseHTTPRequestHandler):
        def do_POST(self):
            if self.path == "/api/health" and self.headers.get("Authorization") == "Bearer test-token":
                calls["health"] += 1
                payload = b'{"status":"ok"}'
            elif self.path == "/api/acp_list_agents" and self.headers.get("Authorization") == "Bearer test-token":
                calls["catalog"] += 1
                payload = b"[]"
            else:
                self.send_error(401)
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *_args):
            pass

    class BadProxy(BaseHTTPRequestHandler):
        def do_POST(self):
            calls["proxy"] += 1
            payload = b"proxy unavailable"
            self.send_response(502)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *_args):
            pass

    codeg = ThreadingHTTPServer(("127.0.0.1", 0), LocalCodeg)
    proxy = ThreadingHTTPServer(("127.0.0.1", 0), BadProxy)
    servers = [codeg, proxy]
    threads = [threading.Thread(target=server.serve_forever, daemon=True) for server in servers]
    for thread in threads:
        thread.start()
    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:%d" % proxy.server_address[1])
    monkeypatch.setenv("NO_PROXY", "")
    monkeypatch.delenv("http_proxy", raising=False)
    monkeypatch.delenv("no_proxy", raising=False)
    try:
        runtime = object.__new__(AgentsRuntime)
        assert runtime._authenticated_ready(codeg.server_address[1], "test-token") is True
        assert runtime._api_post("acp_list_agents", {}, codeg.server_address[1], "test-token", 3.0) == []
        assert calls == {"health": 1, "catalog": 1, "proxy": 0}
    finally:
        for server in servers:
            server.shutdown()
            server.server_close()
        for thread in threads:
            thread.join(timeout=2)


def test_codex_structured_uses_target_cli_and_preserves_explicit_override(tmp_path, monkeypatch) -> None:
    from tether.node import codex_accounts

    runtime = AgentsRuntime(tmp_path, tmp_path)
    name = "codex.exe" if os.name == "nt" else "codex"
    installed = tmp_path / name
    installed.touch(mode=0o700)
    selected = tmp_path / "manually selected" / name
    selected.parent.mkdir()
    selected.touch(mode=0o700)
    monkeypatch.setenv("PATH", str(tmp_path))
    monkeypatch.delenv("CODEX_PATH", raising=False)
    monkeypatch.delenv("TETHER_CODEX_COMMAND", raising=False)
    desktop_binaries = []
    monkeypatch.setattr(codex_accounts, "_desktop_codex_binaries", lambda: desktop_binaries)

    env = {"PATH": str(tmp_path)}
    runtime._configure_codex_cli(env)
    assert Path(env["CODEX_PATH"]) == installed

    desktop = tmp_path / "desktop" / name
    desktop.parent.mkdir()
    desktop.touch(mode=0o700)
    desktop_binaries.append(desktop)
    probes = []

    def version(args, **kwargs):
        path, option = args
        assert option == "--version"
        probes.append(path)
        stdout = "codex-cli 0.177.4" if path == desktop else "codex-cli 0.173.0"
        return codex_accounts.subprocess.CompletedProcess(args, 0, stdout)

    monkeypatch.setattr(codex_accounts.subprocess, "run", version)
    env.pop("CODEX_PATH")
    runtime._configure_codex_cli(env)
    assert env["CODEX_PATH"] == str(desktop)
    assert codex_accounts.resolve_codex_command() == [str(desktop)]
    assert probes == [installed, desktop]

    (tmp_path / "agents.json").write_text(json.dumps({"agents": {"codex": {
        "cli_path": str(selected),
    }}}), encoding="utf-8")
    env.pop("CODEX_PATH")
    runtime._configure_codex_cli(env)
    assert env["CODEX_PATH"] == str(selected)
    assert "CODEX_PATH" not in os.environ

    env["CODEX_PATH"] = str(installed)
    runtime._configure_codex_cli(env)
    assert env["CODEX_PATH"] == str(installed)
    assert probes == [installed, desktop]


def test_codex_cli_refresh_only_replaces_the_managed_path(tmp_path, monkeypatch):
    runtime = AgentsRuntime(tmp_path, tmp_path)
    runtime.port = 4200
    runtime.token = "stub"
    monkeypatch.setattr(runtime, "_adopt", lambda: None)
    monkeypatch.setattr(runtime, "_is_running", lambda: True)
    record = {"enabled": True, "available": True, "env": {"CUSTOM": "preserved"}, "model_provider_id": 7}
    monkeypatch.setattr(runtime, "_catalog_agent_record", lambda kind: record)
    calls = []

    def post(name, args, *rest):
        assert name == "acp_update_agent_env"
        calls.append(args)
        record["env"] = args["env"]

    monkeypatch.setattr(runtime, "_api_post", post)
    runtime._codex_at_start = "initial"
    assert not runtime.sync_codex_cli("initial")
    assert runtime.sync_codex_cli("updated")
    assert calls[0] == {"agentType": "codex", "enabled": True, "modelProviderId": 7,
                        "env": {"CUSTOM": "preserved", "CODEX_PATH": "updated"}}
    assert not runtime.sync_codex_cli("updated")
    runtime._codex_at_start = "updated"
    assert not runtime.sync_codex_cli("updated")
    assert runtime.sync_codex_cli("updated-again")
    record["env"]["CODEX_PATH"] = "chosen-by-user"
    assert not runtime.sync_codex_cli("other")
    assert len(calls) == 2


def test_qoder_cli_override_applies_to_codeg_child_only(tmp_path, monkeypatch) -> None:
    runtime = AgentsRuntime(tmp_path, tmp_path)
    cli_dir = tmp_path / "installed agents"
    cli_dir.mkdir()
    command = cli_dir / ("qoderclicn.cmd" if os.name == "nt" else "qoderclicn")
    command.write_text("test fixture", encoding="utf-8")
    command.chmod(0o700)
    monkeypatch.delenv("TETHER_CODEG_QODER_CLI", raising=False)
    env = {"PATH": str(cli_dir), "QODER_MODEL": "existing-choice"}
    runtime._configure_qoder_cli(env)
    assert env["PATH"] == str(cli_dir)
    assert not (runtime.data_dir / "qoder-launch").exists()

    env["TETHER_CODEG_QODER_CLI"] = command.name
    runtime._configure_qoder_cli(env)
    shim_dir = runtime.data_dir / "qoder-launch"
    shim = shim_dir / ("qoder.cmd" if os.name == "nt" else "qoder")
    assert "TETHER_CODEG_QODER_CLI" in shim.read_text(encoding="utf-8")
    assert env["PATH"].split(os.pathsep) == [str(shim_dir), str(cli_dir)]
    assert env["TETHER_CODEG_QODER_CLI"] == str(command.resolve())
    assert env["QODER_MODEL"] == "existing-choice"
    assert "TETHER_CODEG_QODER_CLI" not in os.environ


def test_refresh_codeg_proxy_drops_unreachable_loopback_when_system_proxy_disabled(monkeypatch) -> None:
    import types

    import urllib.request

    from tether.node import agents_runtime

    monkeypatch.setattr(agents_runtime, "os", types.SimpleNamespace(name="nt"))
    monkeypatch.setattr(urllib.request, "getproxies_registry", lambda: {}, raising=False)

    def unreachable(*_args, **_kwargs):
        raise OSError("connection refused")

    monkeypatch.setattr(agents_runtime, "socket", types.SimpleNamespace(create_connection=unreachable))

    env = {"TETHER_USE_SYSTEM_PROXY": "1", "HTTPS_PROXY": "http://127.0.0.1:7890"}

    agents_runtime._refresh_codeg_https_proxy(env)

    assert "HTTPS_PROXY" not in env


def test_refresh_codeg_proxy_keeps_reachable_and_renews_replaced_loopback(monkeypatch) -> None:
    import contextlib
    import types

    import urllib.request

    from tether.node import agents_runtime

    monkeypatch.setattr(agents_runtime, "os", types.SimpleNamespace(name="nt"))
    monkeypatch.setattr(
        agents_runtime, "socket",
        types.SimpleNamespace(create_connection=lambda *_args, **_kwargs: contextlib.nullcontext()),
    )
    monkeypatch.setattr(urllib.request, "getproxies_registry", lambda: {}, raising=False)

    reachable = {"TETHER_USE_SYSTEM_PROXY": "1", "HTTPS_PROXY": "http://127.0.0.1:7890"}
    agents_runtime._refresh_codeg_https_proxy(reachable)
    assert reachable["HTTPS_PROXY"] == "http://127.0.0.1:7890"

    def unreachable(*_args, **_kwargs):
        raise OSError("connection refused")

    monkeypatch.setattr(agents_runtime, "socket", types.SimpleNamespace(create_connection=unreachable))
    monkeypatch.setattr(urllib.request, "getproxies_registry", lambda: {"https": "http://127.0.0.1:8888"}, raising=False)

    stale = {"TETHER_USE_SYSTEM_PROXY": "1", "HTTPS_PROXY": "http://127.0.0.1:7890"}
    agents_runtime._refresh_codeg_https_proxy(stale)
    assert stale["HTTPS_PROXY"] == "http://127.0.0.1:8888"


def test_authenticated_ready_rejects_non_ok_body(monkeypatch) -> None:
    from tether.node import agents_runtime

    class Opener:
        @staticmethod
        def open(*_args, **_kwargs):
            return _Response(b'{"status":"error"}')

    monkeypatch.setattr(agents_runtime, "build_opener", lambda *_args: Opener())
    runtime = object.__new__(AgentsRuntime)
    assert runtime._authenticated_ready(4200, "test-token") is False


def test_herdr_agent_uses_authenticated_runtime_catalog_and_keeps_env_internal() -> None:
    from threading import RLock

    runtime = object.__new__(AgentsRuntime)
    runtime.lock = RLock()
    runtime.port = 4201
    runtime.token = "private-test-token"
    runtime._adopt = lambda: None
    runtime._is_running = lambda: True
    captured = {}

    def api_post(command, args, port, token, timeout):
        captured.update({"command": command, "args": args, "port": port, "token": token, "timeout": timeout})
        return [{"agent_type": "codex", "enabled": True, "available": True,
                 "env": {"CODEX_HOME": "D:/Tether/user/.codex"}}]

    runtime._api_post = api_post
    result = runtime.herdr_agent("codex")

    assert result == {"agent_type": "codex", "env": {"CODEX_HOME": "D:/Tether/user/.codex"}}
    assert captured == {"command": "acp_list_agents", "args": {}, "port": 4201,
                        "token": "private-test-token", "timeout": 3.0}


def test_herdr_agent_rejects_disabled_or_malformed_runtime_record() -> None:
    from threading import RLock

    runtime = object.__new__(AgentsRuntime)
    runtime.lock = RLock()
    runtime.port = 4201
    runtime.token = "private-test-token"
    runtime._adopt = lambda: None
    runtime._is_running = lambda: True
    runtime._api_post = lambda *_args: [{"agent_type": "codex", "enabled": False,
                                       "available": True, "env": {}}]

    with pytest.raises(ValueError, match="disabled or unavailable"):
        runtime.herdr_agent("codex")


@pytest.fixture
def herdr_runtime(tmp_path, monkeypatch):
    runtime = AgentsRuntime(tmp_path, tmp_path)
    runtime.port, runtime.token = 4201, "fixture-auth-token"
    monkeypatch.setattr(runtime, "_adopt", lambda: None)
    monkeypatch.setattr(runtime, "_is_running", lambda: True)
    monkeypatch.setenv("TETHER_AGENT_HOME", str(tmp_path / "agent-home"))
    return runtime


@pytest.mark.parametrize(("agent_type", "alias"), [
    ("codex", "codex"), ("claude_code", "claude"), ("gemini", "gemini"),
    ("kimi_code", "kimi"), ("open_code", "opencode"), ("cursor", "cursor-agent"),
    ("qoder", "qodercli"),
])
def test_herdr_native_launch_requires_and_resolves_an_interactive_cli(
        herdr_runtime, tmp_path, monkeypatch, agent_type, alias):
    record = {"agent_type": agent_type, "env": {"CODEG_TOKEN": "omit-me"},
              "enabled": True, "available": True}
    if agent_type == "open_code":
        record["model_provider_id"] = 5  # OpenCode uses its own configuration.
    calls = []

    def api_post(command, args, port, token, timeout):
        assert (args, port, token) == ({}, 4201, "fixture-auth-token")
        calls.append(command)
        if command == "acp_list_agents":
            return [record]
        assert command == "get_system_proxy_settings"
        raise OSError("offline")

    monkeypatch.setattr(herdr_runtime, "_api_post", api_post)
    with pytest.raises(ValueError, match="CLI is not installed"):
        herdr_runtime.prepare_herdr_launch(agent_type, tmp_path, {"PATH": str(tmp_path)})

    home = tmp_path / "agent-home"
    bin_dir = home / "node_modules" / ".bin"
    bin_dir.mkdir(parents=True)
    cli = bin_dir / (alias + (".CMD" if os.name == "nt" else ""))
    cli.touch(mode=0o700)
    launch = herdr_runtime.prepare_herdr_launch(agent_type, tmp_path, {"PATH": str(tmp_path)})
    assert launch["command"] == str(cli)
    assert launch["cwd"] == str(tmp_path)
    assert "CODEG_TOKEN" not in launch["env"]
    assert all(str(path) in launch["env"]["PATH"].split(os.pathsep) for path in
               (tmp_path, home, home / "bin", bin_dir))
    assert calls == ["acp_list_agents", "acp_list_agents", "get_system_proxy_settings"]


@pytest.mark.parametrize("selected_pid", [55, 56])
def test_herdr_work_mode_only_uses_codeg_cli_for_its_own_runtime(
        herdr_runtime, tmp_path, monkeypatch, selected_pid):
    import subprocess
    from tether.node import _tomli as tomllib
    from tether.node import terminal

    suffix = ".exe" if os.name == "nt" else ""
    cli = tmp_path / ("codeg-cli" + suffix)
    cli.touch(mode=0o700)
    codex = tmp_path / ("codex" + suffix)
    codex.touch(mode=0o700)
    herdr_runtime.external_pid = 55
    monkeypatch.setattr(herdr_runtime, "_binary", lambda: str(tmp_path / ("codeg-server" + suffix)))
    record = {
        "agent_type": "codex", "enabled": True, "available": True,
        "env": {"CODEG_TOKEN": "auth", "TETHER_CODEG_CLI": "elsewhere"},
    }
    monkeypatch.setattr(herdr_runtime, "_api_post",
                        lambda route, *_args: [record] if route == "acp_list_agents" else {})

    def probe(args, **kwargs):
        assert args == [str(cli), "--data-dir", str(herdr_runtime.data_dir),
                        "--runtime", "server", "status", "--json"]
        return subprocess.CompletedProcess(args, 0, stdout=json.dumps({"candidates": [{
            "chosen": True, "pid": selected_pid, "state": "ready", "runtime": "server",
            "capabilities": ["run", "run_lookup"],
        }]}).encode())

    monkeypatch.setattr(subprocess, "run", probe)
    monkeypatch.setattr(terminal, "_codex_developer_instructions", lambda *args: "Original developer policy")
    rule = "Project workers: qoder"
    launch = herdr_runtime.prepare_herdr_launch("codex", tmp_path, {"PATH": str(tmp_path)}, work_mode=rule)
    instructions = tomllib.loads(launch["argv"][-1])["developer_instructions"]
    assert instructions.startswith("Original developer policy\n\n" + rule + "\n\n")
    assert "CODEG_TOKEN" not in launch["env"]
    if selected_pid == herdr_runtime.external_pid:
        assert launch["env"]["TETHER_CODEG_CLI"] == str(cli)
        assert launch["env"]["TETHER_CODEG_DATA_DIR"] == str(herdr_runtime.data_dir)
        assert launch["env"]["TETHER_CODEG_WORKSPACE"] == str(tmp_path)
        assert "--permissions wait" in instructions
    else:
        assert "TETHER_CODEG_CLI" not in launch["env"]
        assert "no authorized CodeG CLI runtime" in instructions


def test_herdr_qoder_uses_explicit_codeg_binary_with_parallel_installations(
        herdr_runtime, tmp_path, monkeypatch):
    suffix = ".exe" if os.name == "nt" else ""
    (tmp_path / ("qodercli" + suffix)).touch(mode=0o700)
    qodercn = tmp_path / ("qoderclicn" + suffix)
    qodercn.touch(mode=0o700)
    record = {"agent_type": "qoder", "enabled": True, "available": True, "env": {}}
    monkeypatch.setattr(herdr_runtime, "_api_post",
                        lambda route, *_args: [record] if route == "acp_list_agents" else {})

    rule = "Project workers: codex"
    launch = herdr_runtime.prepare_herdr_launch(
        "qoder", tmp_path, {"PATH": str(tmp_path), "TETHER_CODEG_QODER_CLI": str(qodercn)}, work_mode=rule,
    )
    assert launch["command"] == str(qodercn.resolve())
    assert launch["argv"][:2] == [str(qodercn.resolve()), "--append-system-prompt"]
    assert launch["argv"][2].startswith(rule + "\n\n")


@pytest.mark.parametrize("agent_type", ["deepseek", "qwen_code", "open_claw", "Codex", ""])
def test_herdr_native_launch_rejects_other_agent_types(herdr_runtime, tmp_path, agent_type):
    with pytest.raises(ValueError, match="does not support an interactive Herdr launch"):
        herdr_runtime.prepare_herdr_launch(agent_type, tmp_path, {})


def test_herdr_native_launch_requires_running_codeg(herdr_runtime, tmp_path, monkeypatch):
    monkeypatch.setattr(herdr_runtime, "_is_running", lambda: False)
    with pytest.raises(ValueError, match="Open CodeG on the target node before starting Herdr."):
        herdr_runtime.prepare_herdr_launch("codex", tmp_path, {})


@pytest.mark.parametrize("field", ["enabled", "available", "duplicate"])
def test_herdr_native_launch_requires_a_unique_enabled_available_record(
        herdr_runtime, tmp_path, monkeypatch, field):
    record = {"agent_type": "codex", "enabled": True, "available": True, "env": {}}
    if field != "duplicate":
        record[field] = 1
    monkeypatch.setattr(herdr_runtime, "_api_post",
                        lambda *_: [record, record] if field == "duplicate" else [record])
    with pytest.raises(ValueError, match="uniquely registered|disabled or unavailable"):
        herdr_runtime.prepare_herdr_launch("codex", tmp_path, {})


@pytest.mark.parametrize("bound", [True, False])
def test_herdr_native_launch_reads_provider_picker_and_proxy_settings(
        herdr_runtime, tmp_path, monkeypatch, bound):
    cli = tmp_path / ("claude.CMD" if os.name == "nt" else "claude")
    cli.touch(mode=0o700)
    calls = []
    replies = {
        "acp_list_agents": [{
            "agent_type": "claude_code", "enabled": True, "available": True,
            "model_provider_id": 17 if bound else None, "claude_model_picker": ["fallback", " fallback "],
            "env": {"ANTHROPIC_BASE_URL": "https://saved.example", "ANTHROPIC_AUTH_TOKEN": "saved",
                    "ANTHROPIC_MODEL": "previous", "ANTHROPIC_DEFAULT_OPUS_MODEL": "outdated",
                    "HTTP_PROXY": "http://explicit.example", "CODEG_LAUNCH_CLAUDE_MODEL_PICKER": "ignored"},
        }],
        "list_model_providers": [
            {"id": 6, "api_url": "https://other.example", "api_key": "other", "model": None},
            {"id": 17, "api_url": "https://provider.example", "api_key": "provider-key",
             "model": '{"main":"chosen","sonnet":"other-model","pickerModels":[" extra ", "extra"]}'},
        ],
        "get_system_proxy_settings": {"enabled": True, "proxy_url": "http://system.example",
                                      "no_proxy": "127.0.0.1,internal.example"},
    }

    def api_post(command, *_):
        calls.append(command)
        return replies[command]

    monkeypatch.setattr(herdr_runtime, "_api_post", api_post)
    env = herdr_runtime.prepare_herdr_launch("claude_code", tmp_path, {"PATH": str(tmp_path)})["env"]
    assert calls == (["acp_list_agents", "list_model_providers", "get_system_proxy_settings"] if bound
                     else ["acp_list_agents", "get_system_proxy_settings"])
    assert env["ANTHROPIC_BASE_URL"] == ("https://provider.example" if bound else "https://saved.example")
    assert env["ANTHROPIC_AUTH_TOKEN"] == ("provider-key" if bound else "saved")
    assert env["ANTHROPIC_MODEL"] == ("chosen" if bound else "previous")
    if bound:
        assert env["ANTHROPIC_DEFAULT_SONNET_MODEL"] == "other-model"
        assert "ANTHROPIC_DEFAULT_OPUS_MODEL" not in env
    assert json.loads(env["CODEG_LAUNCH_CLAUDE_MODEL_PICKER"]) == (["extra"] if bound else ["fallback"])
    assert env["HTTP_PROXY"] == "http://explicit.example"
    assert env["HTTPS_PROXY"] == env["ALL_PROXY"] == "http://system.example"
    assert env["NO_PROXY"] == "localhost,127.0.0.1,::1,[::1],internal.example"


@pytest.mark.parametrize("providers", [
    {"providers": "private-response"},
    [{"id": 17, "api_url": "private-response", "api_key_masked": "hidden", "model": None}],
    [{"id": 9, "api_url": "private-response", "api_key": "hidden", "model": None}],
])
def test_herdr_native_launch_fails_closed_on_unresolved_provider(
        herdr_runtime, tmp_path, monkeypatch, providers):
    cli = tmp_path / ("codex.CMD" if os.name == "nt" else "codex")
    cli.touch(mode=0o700)
    replies = {
        "acp_list_agents": [{"agent_type": "codex", "enabled": True, "available": True,
                             "model_provider_id": 17, "env": {}}],
        "list_model_providers": providers,
    }
    monkeypatch.setattr(herdr_runtime, "_api_post", lambda command, *_: replies[command])
    with pytest.raises(ValueError, match="bound model provider") as exc:
        herdr_runtime.prepare_herdr_launch("codex", tmp_path, {"PATH": str(tmp_path)})
    assert "private-response" not in str(exc.value)


def test_herdr_native_launch_uses_codex_provider_default_and_ignores_unreadable_proxy(
        herdr_runtime, tmp_path, monkeypatch):
    cli = tmp_path / ("codex.CMD" if os.name == "nt" else "codex")
    cli.touch(mode=0o700)
    replies = {
        "acp_list_agents": [{"agent_type": "codex", "enabled": True, "available": True,
                             "model_provider_id": 17, "env": {"OPENAI_MODEL": "old-default"}}],
        "list_model_providers": [{"id": 17, "api_url": "https://codex.example/v1", "api_key": "test-key",
                                  "model": '{"default":"chosen","customs":[{"slug":"first"}]}'}],
        "get_system_proxy_settings": ["unexpected"],
    }
    monkeypatch.setattr(herdr_runtime, "_api_post", lambda command, *_: replies[command])
    env = herdr_runtime.prepare_herdr_launch("codex", tmp_path, {"PATH": str(tmp_path)})["env"]
    assert env["OPENAI_BASE_URL"] == "https://codex.example/v1"
    assert env["OPENAI_API_KEY"] == "test-key"
    assert env["OPENAI_MODEL"] == "chosen"
    assert "ALL_PROXY" not in env


def test_agent_record_uses_authenticated_catalog_instead_of_short_health_probe(tmp_path: Path) -> None:
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from threading import RLock
    import time

    calls = []

    class Process:
        @staticmethod
        def poll():
            return None

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            calls.append((self.path, self.headers.get("Authorization")))
            if self.path == "/api/health":
                time.sleep(1.0)
                payload = b'{"status":"ok"}'
                status = 200
            elif self.path == "/api/acp_list_agents" and self.headers.get("Authorization") == "Bearer valid-token":
                payload = json.dumps([{"agent_type": "codex", "enabled": True,
                                       "available": True, "env": {}}]).encode()
                status = 200
            else:
                payload = b'{"error":"unauthorized"}'
                status = 401
            self.send_response(status)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *_args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        runtime = object.__new__(AgentsRuntime)
        runtime.lock = RLock()
        runtime.process = Process()
        runtime.external_pid = 0
        runtime.port = server.server_address[1]
        runtime.token = "valid-token"

        assert runtime.agent_record("codex") == {"agent_type": "codex", "env": {}}
        assert calls == [("/api/acp_list_agents", "Bearer valid-token")]

        runtime.token = "wrong-token"
        with pytest.raises(ValueError, match="agent catalog is unavailable"):
            runtime.agent_record("codex")
        assert calls[-1] == ("/api/acp_list_agents", "Bearer wrong-token")
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_service_catalog_uses_runtime_authenticated_status_once(tmp_path: Path) -> None:
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    import time
    from tether.node.service_access import ServiceAccess

    calls = []

    class Process:
        @staticmethod
        def poll():
            return None

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            calls.append(self.path)
            if self.path != "/api/health" or self.headers.get("Authorization") != "Bearer valid-token":
                self.send_error(401)
                return
            if len(calls) > 1:
                time.sleep(1.0)
            payload = b'{"status":"ok"}'
            self.send_response(200)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *_args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        runtime_root = tmp_path / "runtime"
        (runtime_root / "web").mkdir(parents=True)
        (runtime_root / "web" / "index.html").write_text("ok", encoding="utf-8")
        binary = runtime_root / ("codeg-server.exe" if os.name == "nt" else "codeg-server")
        binary.write_bytes(b"test")
        runtime = object.__new__(AgentsRuntime)
        runtime.data_dir = tmp_path / "data" / "agents-runtime"
        runtime.workspace = tmp_path
        runtime.root = runtime_root
        runtime.process = Process()
        runtime.external_pid = 0
        runtime.port = server.server_address[1]
        runtime.token = "valid-token"
        runtime.lock = threading.RLock()

        access = object.__new__(ServiceAccess)
        access.agents_runtime = runtime
        assert access._codeg_status() == {
            "ready": True, "port": runtime.port,
            "headers": {"Authorization": "Bearer valid-token"}}
        assert calls == ["/api/health"]
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def _make_runtime_archive(path: Path, members: dict[str, bytes]) -> None:
    with tarfile.open(path, "w:gz") as archive:
        for name, contents in members.items():
            info = tarfile.TarInfo(name)
            info.size = len(contents)
            archive.addfile(info, io.BytesIO(contents))


def test_linux_runtime_installer_verifies_archive_and_extracts_only_server(tmp_path: Path, monkeypatch) -> None:
    from tether.node import agents_runtime

    payload = b"fake-linux-codeg-server"
    archive = tmp_path / "runtime.tar.gz"
    _make_runtime_archive(archive, {
        "codeg-server-linux-x64/codeg-server": payload,
        "codeg-server-linux-x64/codeg-mcp": b"fake-mcp",
        "codeg-server-linux-x64/codeg-computer-helper": b"fake-helper",
        "codeg-server-linux-x64/codeg-cli": b"not installed",
        "codeg-server-linux-x64/web/index.html": b"upstream web is ignored",
    })
    monkeypatch.setattr(agents_runtime.platform, "system", lambda: "Linux")
    monkeypatch.setattr(agents_runtime.platform, "machine", lambda: "x86_64")
    monkeypatch.setattr(agents_runtime, "LINUX_SERVER_ARCHIVE_SIZE", archive.stat().st_size)
    monkeypatch.setattr(agents_runtime, "LINUX_SERVER_SHA256", hashlib.sha256(archive.read_bytes()).hexdigest())
    monkeypatch.setattr(agents_runtime, "LINUX_RUNTIME_MEMBERS", {
        "codeg-server-linux-x64/codeg-server": ("codeg-server", len(payload)),
        "codeg-server-linux-x64/codeg-mcp": ("codeg-mcp", len(b"fake-mcp")),
        "codeg-server-linux-x64/codeg-computer-helper": ("codeg-computer-helper", len(b"fake-helper")),
    })
    runtime = object.__new__(AgentsRuntime)
    runtime.data_dir = tmp_path / "node-data"

    installed = Path(runtime._install_linux_binary(archive))
    assert archive.exists()
    assert installed.read_bytes() == payload
    if os.name != "nt":
        assert installed.stat().st_mode & 0o111
    assert (installed.parent / "codeg-mcp").read_bytes() == b"fake-mcp"
    assert (installed.parent / "codeg-computer-helper").read_bytes() == b"fake-helper"
    assert not (installed.parent / "codeg-cli").exists()
    assert not (installed.parent / "web").exists()


def test_linux_runtime_installer_rejects_bad_sha_without_installing(tmp_path: Path, monkeypatch) -> None:
    from tether.node import agents_runtime

    archive = tmp_path / "runtime.tar.gz"
    _make_runtime_archive(archive, {
        "codeg-server-linux-x64/codeg-server": b"server",
        "codeg-server-linux-x64/codeg-mcp": b"mcp",
        "codeg-server-linux-x64/codeg-computer-helper": b"helper",
    })
    monkeypatch.setattr(agents_runtime.platform, "system", lambda: "Linux")
    monkeypatch.setattr(agents_runtime.platform, "machine", lambda: "x86_64")
    monkeypatch.setattr(agents_runtime, "LINUX_SERVER_ARCHIVE_SIZE", archive.stat().st_size)
    monkeypatch.setattr(agents_runtime, "LINUX_SERVER_SHA256", "0" * 64)
    monkeypatch.setattr(agents_runtime, "LINUX_RUNTIME_MEMBERS", {
        "codeg-server-linux-x64/codeg-server": ("codeg-server", 6),
        "codeg-server-linux-x64/codeg-mcp": ("codeg-mcp", 3),
        "codeg-server-linux-x64/codeg-computer-helper": ("codeg-computer-helper", 6),
    })
    runtime = object.__new__(AgentsRuntime)
    runtime.data_dir = tmp_path / "node-data"

    with pytest.raises(ValueError, match="SHA-256"):
        runtime._install_linux_binary(archive)
    assert archive.exists()
    assert not (runtime.data_dir.parent / "agents-runtime-linux" / "bin" / "codeg-server").exists()


def test_new_runtime_bootstrap_enables_delegation_without_overwriting_other_settings(tmp_path: Path, monkeypatch) -> None:
    import urllib.request

    captured = []

    def open_request(request, timeout):
        body = request.data or b"{}"
        captured.append((request.full_url.rsplit("/", 1)[-1], request.get_header("Authorization"), body))
        if len(captured) == 1:
            return _Response(b'{"enabled":false,"depth_limit":3,"other":"kept"}')
        return _Response(b'{"enabled":true,"depth_limit":3,"other":"kept"}')

    monkeypatch.setattr(urllib.request, "urlopen", open_request)
    runtime = object.__new__(AgentsRuntime)
    runtime.data_dir = tmp_path / "agents-runtime"
    runtime.port = 4201
    runtime.token = "secret-token"
    runtime._bootstrap_new_runtime_delegation(True)

    assert [call[0] for call in captured] == ["get_delegation_settings", "set_delegation_settings"]
    assert all(call[1] == "Bearer secret-token" for call in captured)
    assert json.loads(captured[1][2]) == {"settings": {"enabled": True, "depth_limit": 3, "other": "kept"}}
    assert (runtime.data_dir / "delegation-bootstrap.json").exists()


def test_existing_runtime_bootstrap_preserves_delegation_opt_out(tmp_path: Path, monkeypatch) -> None:
    import urllib.request

    captured = []

    def open_request(request, timeout):
        captured.append(request.full_url)
        return _Response(b'{"enabled":false,"depth_limit":1}')

    monkeypatch.setattr(urllib.request, "urlopen", open_request)
    runtime = object.__new__(AgentsRuntime)
    runtime.data_dir = tmp_path / "agents-runtime"
    runtime.port = 4201
    runtime.token = "secret-token"
    runtime._bootstrap_new_runtime_delegation(False)

    assert captured == ["http://127.0.0.1:4201/api/get_delegation_settings"]
    assert (runtime.data_dir / "delegation-bootstrap.json").exists()


def test_linux_install_start_is_single_flight_and_failure_stays_visible(tmp_path: Path, monkeypatch) -> None:
    from tether.node import agents_runtime

    entered = threading.Event()
    release = threading.Event()
    calls = []
    runtime = object.__new__(AgentsRuntime)
    runtime.data_dir = tmp_path / "agents-runtime"
    runtime.workspace = tmp_path
    runtime.root = tmp_path / "bundle"
    runtime.process = None
    runtime.external_pid = 0
    runtime.port = 0
    runtime.token = ""
    runtime.lock = threading.RLock()
    runtime.install_thread = None
    runtime.installing = False
    runtime.install_error = ""
    monkeypatch.setattr(runtime, "_adopt", lambda: None)
    monkeypatch.setattr(runtime, "_is_running", lambda: False)
    monkeypatch.setattr(runtime, "_binary", lambda: "")
    monkeypatch.setattr(runtime, "_web_dir", lambda: "static")

    def install_binary():
        calls.append(1)
        entered.set()
        release.wait(2)
        raise ValueError("test download failure")

    monkeypatch.setattr(runtime, "_install_linux_binary", install_binary)
    monkeypatch.setattr(agents_runtime.platform, "system", lambda: "Linux")

    first = runtime.start()
    assert entered.wait(1)
    second = runtime.start()
    assert first["installing"] is True
    assert second["installing"] is True
    assert calls == [1]
    release.set()
    runtime.install_thread.join(2)
    assert runtime.status()["install_error"] == "test download failure"


def test_failed_first_delegation_bootstrap_retries_with_saved_new_state(tmp_path: Path, monkeypatch) -> None:
    import urllib.request

    calls = []

    def open_request(request, timeout):
        calls.append(request.full_url.rsplit("/", 1)[-1])
        if len(calls) == 1:
            raise OSError("temporary request failure")
        return _Response(b'{"enabled":false,"depth_limit":1}')

    monkeypatch.setattr(urllib.request, "urlopen", open_request)
    runtime = object.__new__(AgentsRuntime)
    runtime.data_dir = tmp_path / "agents-runtime"
    runtime.port = 4201
    runtime.token = "secret-token"
    runtime._bootstrap_new_runtime_delegation(True)
    assert (runtime.data_dir / "delegation-bootstrap-pending.json").exists()

    runtime._bootstrap_new_runtime_delegation(False)

    assert calls == ["get_delegation_settings", "get_delegation_settings", "set_delegation_settings"]
    assert (runtime.data_dir / "delegation-bootstrap.json").exists()
    assert not (runtime.data_dir / "delegation-bootstrap-pending.json").exists()


def test_runtime_uses_an_alternate_port_when_the_default_is_occupied(tmp_path: Path, monkeypatch) -> None:
    from tether.node import agents_runtime

    occupied = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    occupied.bind(("127.0.0.1", 0))
    port = occupied.getsockname()[1]
    monkeypatch.setattr(agents_runtime, "BASE_PORT", port)
    monkeypatch.setattr(agents_runtime, "PORT_SPAN", 4)
    runtime = object.__new__(AgentsRuntime)

    try:
        assert runtime._free_port() != port
    finally:
        occupied.close()


def test_runtime_registers_the_actual_port_and_preserves_other_apps(tmp_path: Path) -> None:
    from tether.node.apps import AppCatalog

    runtime = object.__new__(AgentsRuntime)
    runtime.data_dir = tmp_path / "data" / "agents-runtime"
    runtime._write_apps({"apps": [{"name": "Other", "port": 8800}, {"name": "Agents", "port": 4200}]})

    runtime._register(4201)
    entries = AppCatalog(runtime.data_dir.parent).entries()
    assert [(item["name"], item["target_port"]) for item in entries] == [("Other", 8800), ("Agents", 4201)]


def test_runtime_status_republishes_missing_route_without_dropping_other_apps(tmp_path: Path, monkeypatch) -> None:
    from tether.node.apps import AppCatalog

    class Process:
        @staticmethod
        def poll():
            return None

    runtime = object.__new__(AgentsRuntime)
    runtime.data_dir = tmp_path / "data" / "agents-runtime"
    runtime.workspace = tmp_path
    runtime.root = tmp_path / "bundle"
    runtime.process = Process()
    runtime.external_pid = 0
    runtime.port = 4203
    runtime.token = "valid-token"
    runtime.lock = threading.RLock()
    runtime._write_apps({"apps": [{"name": "DSH Web", "port": 3080, "listen_port": 37301,
                                   "url": "http://10.144.0.1:37301", "path": "/?token=redacted"}]})
    monkeypatch.setattr(runtime, "_adopt", lambda: None)
    monkeypatch.setattr(runtime, "_is_running", lambda: True)
    monkeypatch.setattr(runtime, "_authenticated_ready", lambda _port, _token: True)

    result = runtime.status()

    entries = AppCatalog(runtime.data_dir.parent).entries()
    assert result["running"] is True
    assert [(item["name"], item["target_port"]) for item in entries] == [
        ("DSH Web", 3080), ("Agents", 4203)]


def test_adopted_codeg_keeps_ownership_across_a_temporary_connection_failure(tmp_path: Path, monkeypatch):
    runtime = AgentsRuntime(tmp_path / "data", tmp_path)
    runtime.external_pid, runtime.port, runtime.token = 1200, 4200, "fixture"
    runtime._write_state()
    monkeypatch.setattr(runtime, "_pid_matches", lambda pid: pid == 1200)
    monkeypatch.setattr(runtime, "_port_open", lambda port: False)
    monkeypatch.setattr(runtime, "_authenticated_ready", lambda port, token: False)
    assert not runtime.status(connection_only=True)["running"]
    with pytest.raises(ValueError, match="authenticated readiness"):
        runtime.start(connection_only=True)
    assert runtime._read_state()["pid"] == 1200
    monkeypatch.setattr(runtime, "_authenticated_ready", lambda port, token: True)
    monkeypatch.setattr(runtime, "_ensure_wakeup_watcher", lambda: None)
    assert runtime.status(connection_only=True)["port"] == 4200


def test_stale_runtime_auth_hides_route_without_clearing_live_process(tmp_path: Path, monkeypatch) -> None:
    from tether.node import agents_runtime
    from tether.node.apps import AppCatalog

    class Process:
        @staticmethod
        def poll():
            return None

    runtime = object.__new__(AgentsRuntime)
    runtime.data_dir = tmp_path / "data" / "agents-runtime"
    runtime.workspace = tmp_path
    runtime.root = tmp_path / "bundle"
    runtime.process = Process()
    runtime.external_pid = 0
    runtime.port = 4200
    runtime.token = "stale-token"
    runtime.lock = threading.RLock()
    runtime._register(4200)
    state = runtime.data_dir / "runtime.json"
    state.parent.mkdir(parents=True, exist_ok=True)
    state.write_text('{"pid":123,"port":4200,"token":"stale-token"}', encoding="utf-8")
    monkeypatch.setattr(runtime, "_authenticated_ready", lambda _port, _token: False)

    result = runtime.status()

    assert result["running"] is False
    assert runtime.process is not None
    assert runtime.port == 4200
    assert state.exists()
    assert AppCatalog(runtime.data_dir.parent).entries() == []


def test_herdr_project_scope_is_stable_per_cwd_and_opt_in(tmp_path: Path) -> None:
    from tether.node.terminal import _herdr_project_launch

    first = tmp_path / "project-one"
    second = tmp_path / "project-two"
    first.mkdir()
    second.mkdir()
    command = ["/usr/bin/herdr", "--session", "tether"]

    scoped, env = _herdr_project_launch("herdr", command, first, None, windows=False)
    again, _ = _herdr_project_launch("herdr", command, first, None, windows=False)
    other, _ = _herdr_project_launch("herdr", command, second, None, windows=False)
    unchanged, _ = _herdr_project_launch("bash", command, first, None, windows=False)

    assert scoped == again
    assert scoped[1] == "--session" and scoped[2].startswith("tether-project-")
    assert scoped != other
    assert unchanged == command
    assert env["TETHER_HERDR_SESSION"] == scoped[2]


def test_herdr_project_scope_uses_windows_wrapper_environment(tmp_path: Path) -> None:
    from tether.node.terminal import _herdr_project_launch

    command = ["cmd.exe", "/d", "/s", "/c", "herdr.cmd"]
    scoped, env = _herdr_project_launch("herdr", command, tmp_path, {"KEEP": "yes"}, windows=True)
    assert scoped == command
    assert env and env["KEEP"] == "yes"
    assert env["TETHER_HERDR_SESSION"].startswith("tether-project-")


@pytest.mark.parametrize(
    ("connection_status", "snapshot", "expected_busy", "expected_reason"),
    [
        ("connected", {"status": "connected", "pending_permission": None,
                        "active_delegations": [], "async_tasks": [],
                        "background_outstanding": 0}, False, ""),
        ("prompting", None, True, "agent_turn_active"),
        ("connected", {"status": "connected", "pending_permission": None,
                        "active_delegations": [{"parent_tool_use_id": "tool-1",
                                                "child_connection_id": "child-1",
                                                "child_conversation_id": 2,
                                                "agent_type": "codex"}]},
         True, "agent_delegation_active"),
        ("connected", {"status": "connected", "pending_permission": None,
                        "active_delegations": [], "async_tasks": [{"state": "paused"}],
                        "background_outstanding": 0}, True, "agent_background_task_active"),
        ("connected", {"status": "connected", "pending_permission": None,
                        "active_delegations": [], "async_tasks": [{"state": "completed"}],
                        "background_outstanding": 0}, False, ""),
        ("connected", {"status": "connected", "pending_permission": None,
                        "active_delegations": [], "async_tasks": [],
                        "background_outstanding": 1}, True, "agent_background_task_active"),
        ("connected", {"status": "connected", "pending_permission": {"request_id": "p1"}},
         True, "agent_interaction_pending"),
        ("connected", {"status": "connected", "pending_permission": None,
                        "active_delegations": {}}, True, "activity_unknown"),
        ("connected", {"status": "connected", "pending_permission": None},
         False, ""),
        ("connected", {"status": "connected", "pending_permission": None,
                        "active_delegations": []}, False, ""),
        ("connected", {"status": "connected", "pending_permission": None,
                        "active_delegations": [], "async_tasks": {},
                        "background_outstanding": 0}, True, "activity_unknown"),
    ],
)
def test_agents_activity_reads_authenticated_codeg_snapshots(
        tmp_path: Path, monkeypatch, connection_status, snapshot, expected_busy, expected_reason) -> None:
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    from tether.node import agents_runtime

    calls = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            calls.append((self.path, self.headers.get("Authorization"), json.loads(body),
                          self.headers.get("X-Requested-With")))
            if self.path == "/api/acp_list_connections":
                payload = [{"id": "session-1", "agent_type": "codex",
                            "status": connection_status}]
            elif self.path == "/api/acp_get_session_snapshot" and snapshot is not None:
                payload = snapshot
            else:
                self.send_error(404)
                return
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def log_message(self, *_args):
            return

    class Process:
        @staticmethod
        def poll():
            return None

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    runtime = object.__new__(AgentsRuntime)
    runtime.data_dir = tmp_path / "node-data" / "agents-runtime"
    runtime.process = Process()
    runtime.external_pid = 0
    runtime.port = server.server_port
    runtime.token = "local-test-token"
    runtime.lock = threading.RLock()
    monkeypatch.setattr(runtime, "_read_state", lambda: {})
    monkeypatch.setattr(runtime, "_adopt", lambda: None)
    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:1")
    monkeypatch.setenv("NO_PROXY", "")
    monkeypatch.setattr(agents_runtime, "ACTIVITY_TIMEOUT", 0.5)

    try:
        result = runtime.activity()
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)

    assert result == {"ok": True, "busy": expected_busy, "reason": expected_reason}
    assert calls[0] == ("/api/acp_list_connections", "Bearer local-test-token", {},
                        "XMLHttpRequest")
    if connection_status == "prompting":
        assert len(calls) == 1
    else:
        assert calls[1] == ("/api/acp_get_session_snapshot", "Bearer local-test-token",
                            {"connectionId": "session-1"}, "XMLHttpRequest")


def test_agents_activity_reports_unknown_when_alive_runtime_api_is_unavailable(tmp_path: Path,
                                                                                 monkeypatch) -> None:
    class Process:
        @staticmethod
        def poll():
            return None

    runtime = object.__new__(AgentsRuntime)
    runtime.data_dir = tmp_path / "node-data" / "agents-runtime"
    runtime.process = Process()
    runtime.external_pid = 0
    runtime.port = 1
    runtime.token = "local-test-token"
    runtime.lock = threading.RLock()
    monkeypatch.setattr(runtime, "_read_state", lambda: {})
    monkeypatch.setattr(runtime, "_adopt", lambda: None)

    assert runtime.activity() == {"ok": True, "busy": True, "reason": "activity_unknown"}
