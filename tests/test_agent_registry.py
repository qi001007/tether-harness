from __future__ import annotations

import sys
from types import SimpleNamespace

import pytest

from tether.node import antigravity
from tether.node.agent_registry import AgentRegistry
from tether.node.fs_service import FsError, FsService


def test_catalog_lists_builtins_and_manual_agents(tmp_path) -> None:
    registry = AgentRegistry(tmp_path)
    catalog = registry.catalog(force=True)
    ids = {item["id"] for item in catalog["agents"]}
    assert {"codex", "opencode", "qoder", "claude", "dsh"} <= ids
    assert catalog["path"].endswith("agents.json")

    saved = registry.save({
        "name": "Python Worker", "command": sys.executable, "args": ["--version"],
        "kind": "cli", "icon": "python", "color": "#0f766e",
    })
    record = next(item for item in saved["agents"] if item["id"] == "python-worker")
    assert record["source"] == "manual"
    assert record["available"] is True
    assert record["transports"] == ["terminal"]
    assert record["version"].lower().startswith("python")

    removed = registry.remove("python-worker")
    assert "python-worker" not in {item["id"] for item in removed["agents"]}


def test_manual_entry_overrides_a_builtin(tmp_path) -> None:
    registry = AgentRegistry(tmp_path)
    saved = registry.save({
        "id": "codex", "name": "Codex (custom)", "command": sys.executable,
        "args": ["--version"], "kind": "app-server", "enabled": True,
    })
    record = next(item for item in saved["agents"] if item["id"] == "codex")
    assert record["name"] == "Codex (custom)"
    assert record["source"] == "overridden"
    assert record["transports"][0] == "app-server"


def test_invalid_agents_are_rejected(tmp_path) -> None:
    registry = AgentRegistry(tmp_path)
    for payload in ({}, {"name": "x"}, {"name": "x", "command": "y", "kind": "nope"}):
        try:
            registry.save(payload)
        except ValueError:
            continue
        raise AssertionError("invalid agent should be rejected")


def test_antigravity_distinguishes_ide_legacy_acp_and_native_cli(tmp_path, monkeypatch) -> None:
    local = tmp_path / "AppData"
    ide = local / "Programs" / "Antigravity" / "Antigravity.exe"
    cli = local / "agy" / "bin" / "agy.exe"
    legacy = tmp_path / "agy_acp_server.exe"
    monkeypatch.setenv("LOCALAPPDATA", str(local))
    monkeypatch.setenv("PATH", str(tmp_path / "empty"))
    monkeypatch.delenv("TETHER_CODEG_ANTIGRAVITY_CLI", raising=False)
    monkeypatch.setattr(antigravity.platform, "system", lambda: "Windows")
    monkeypatch.setattr(AgentRegistry, "_version", lambda _self, _path: "1.5.21")
    ide.parent.mkdir(parents=True)
    ide.touch(mode=0o700)
    registry = AgentRegistry(tmp_path / "node")

    record = registry.get("antigravity")
    assert record["available"] is False
    assert record["antigravity"]["ide_path"] == str(ide)
    assert record["antigravity"]["install_dir"] == str(cli.parent)

    legacy.touch(mode=0o700)
    monkeypatch.setattr("tether.node.agent_registry.resolve_agent_executable",
                        lambda name: str(legacy) if name == "agy_acp_server" else "")
    record = registry.get("antigravity")
    assert record["transports"] == ["acp"]
    assert not record["antigravity"]["cli_path"]

    cli.parent.mkdir(parents=True)
    cli.touch(mode=0o700)
    record = registry.get("antigravity")
    assert record["command"] == str(cli)
    assert record["args"] == ["acp"]
    assert record["terminal_args"] == []
    assert registry.install("antigravity")["action"] == "reuse"

    custom = tmp_path / "existing" / "agy.exe"
    custom.parent.mkdir()
    custom.touch(mode=0o700)
    registry.bind_antigravity_cli(custom)
    assert AgentRegistry(registry.path.parent).get("antigravity")["command"] == str(custom)
    with pytest.raises(ValueError, match="Antigravity CLI"):
        registry.bind_antigravity_cli(ide)


def test_project_terminal_uses_antigravity_cli_without_the_acp_argument(tmp_path) -> None:
    cli = tmp_path / "agy.exe"
    record = {"command": str(cli), "available": True, "enabled": True,
              "args": ["acp"], "terminal_args": [], "antigravity": {"cli_path": str(cli)}}
    fs = FsService.__new__(FsService)
    fs.agents = SimpleNamespace(get=lambda agent: record if agent == "antigravity" else None)
    starts = []
    fs.terminal = SimpleNamespace(dispatch=lambda action, args: starts.append((action, args)))
    fs._op_terminal_start({"agent": "antigravity", "cwd": str(tmp_path)})
    assert starts == [("start", {"agent": "antigravity", "cwd": str(tmp_path),
                                 "command": [str(cli)], "shell": "agent"})]
    record["antigravity"]["cli_path"] = ""
    with pytest.raises(FsError, match="needs Antigravity CLI"):
        fs._op_terminal_start({"agent": "antigravity", "cwd": str(tmp_path)})
    assert len(starts) == 1
