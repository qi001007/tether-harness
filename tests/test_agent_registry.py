from __future__ import annotations

import os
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
    builtins = {row["id"]: row for row in catalog["agents"]}
    assert all(row["login_mode"] for row in builtins.values())
    assert all(bool(row["installation"]["cli_names"]) == (row["id"] != "dsh") for row in builtins.values())
    assert builtins["antigravity"]["installation"]["cli_names"] == ["agy.exe" if os.name == "nt" else "agy"]
    assert builtins["copilot"]["login_hint"] == "copilot_cli"
    assert builtins["zcode"]["login_hint"] == "zcode_vendor"

    saved = registry.save({
        "name": "Python Worker", "command": sys.executable, "args": ["--version"],
        "kind": "cli", "icon": "python", "color": "#0f766e",
    })
    record = next(item for item in saved["agents"] if item["id"] == "python-worker")
    assert record["source"] == "manual"
    assert record["available"] is True
    assert record["transports"] == ["terminal"]
    assert record["version"] == ""
    tested = registry.test("python-worker")
    assert tested["ok"] is True and tested["output"].lower().startswith("python")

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
    ide = local / "Programs" / "Antigravity IDE" / "Antigravity IDE.exe"
    cli = local / "agy" / "bin" / "agy.exe"
    legacy = tmp_path / "agy_acp_server.exe"
    monkeypatch.setenv("LOCALAPPDATA", str(local))
    monkeypatch.setenv("PATH", str(tmp_path / "empty"))
    monkeypatch.delenv("TETHER_CODEG_ANTIGRAVITY_CLI", raising=False)
    monkeypatch.setattr(antigravity, "platform", "win32")
    ide.parent.mkdir(parents=True)
    ide.touch(mode=0o700)
    registry = AgentRegistry(tmp_path / "node")

    record = registry.get("antigravity")
    assert record["available"] is False
    assert record["antigravity"]["ide_path"] == str(ide)
    assert record["antigravity"]["install_dir"] == str(cli.parent)

    legacy.touch(mode=0o700)
    monkeypatch.setattr("tether.node.agent_registry.resolve_agent_executable",
                        lambda name, **_: str(legacy) if name == "agy_acp_server" else "")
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
    custom.unlink()
    registry.catalog(force=True)
    broken = registry.get("antigravity")
    assert not broken["available"] and broken["installation"]["selected_path"] == str(custom)
    registry.clear_cli_binding("antigravity")
    assert registry.get("antigravity")["command"] == str(cli)
    with pytest.raises(ValueError, match="Google Antigravity executable agy"):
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


@pytest.mark.skipif(os.name != "nt", reason="requires Windows to create real shell links")
def test_windows_agent_shortcuts_are_local_and_never_executed(tmp_path, monkeypatch) -> None:
    import json
    from pathlib import Path
    import shutil
    import subprocess

    from tether.node import agent_registry, agent_shortcuts

    desktop = tmp_path / "Desktop"
    common = tmp_path / "Public Desktop"
    programs = tmp_path / "Programs"
    vendor = programs / "Google"
    custom = tmp_path / "Nonstandard Agent Install"
    for folder in (desktop, common, vendor, custom):
        folder.mkdir(parents=True)
    sysroot = Path(os.environ["SystemRoot"])
    interpreter = sysroot / "System32" / "where.exe"
    cli = custom / "agy.exe"
    ide = custom / "Antigravity.exe"
    copilot = custom / "copilot.exe"
    codex = custom / "codex.exe"
    shell = sysroot / "System32" / "cmd.exe"
    for executable in (cli, ide, copilot, codex):
        shutil.copyfile(interpreter, executable)
    link_files = {
        desktop / "Google Antigravity.lnk": (ide, ""),
        vendor / "Antigravity CLI.lnk": (cli, ""),
        common / "Github Copilot CLI.lnk": (copilot, "--version"),
        desktop / "Copilot.lnk": (copilot, ""),
        common / "Codex CLI.lnk": (shell, ""),
        desktop / "Codex.lnk": (codex, ""),
    }
    command = r'''
$ErrorActionPreference = 'Stop'
$reader = New-Object -ComObject WScript.Shell
foreach ($item in (ConvertFrom-Json ([Console]::In.ReadToEnd()))) {
    $link = $reader.CreateShortcut($item.path)
    $link.TargetPath = $item.target
    $link.Arguments = $item.args
    $link.Save()
}
'''
    powershell = sysroot / "System32/WindowsPowerShell/v1.0/powershell.exe"
    subprocess.run(
        [str(powershell), "-NoProfile", "-NonInteractive", "-Command", command],
        input=json.dumps([{"path": str(p), "target": str(target), "args": args}
                          for p, (target, args) in link_files.items()]),
        text=True, encoding="utf-8", check=True, timeout=10,
        creationflags=subprocess.CREATE_NO_WINDOW, capture_output=True,
    )
    assert all(path.is_file() for path in link_files)

    def forbid_process(*_args, **_kwargs):
        pytest.fail("shortcut discovery or path binding attempted to start a process")

    monkeypatch.setattr(subprocess, "Popen", forbid_process)
    monkeypatch.setenv("PATH", "")
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "Unused Local"))
    monkeypatch.delenv("TETHER_CODEG_ANTIGRAVITY_CLI", raising=False)
    monkeypatch.setattr(agent_registry, "resolve_agent_executable", lambda _name, **_: "")
    monkeypatch.setattr(agent_registry, "detect_ide", lambda _id: "")
    monkeypatch.setattr(agent_shortcuts, "_shortcut_folders",
                        lambda: ((desktop, False), (common, False), (programs, True)))
    registry = AgentRegistry(tmp_path / "node")
    records = {row["id"]: row for row in registry.catalog(force=True)["agents"]}
    assert records["antigravity"]["installation"]["cli_path"] == str(cli)
    assert records["antigravity"]["installation"]["ide_path"] == str(ide)
    assert records["codex"]["installation"]["ide_path"] == str(codex)
    assert records["codex"]["installation"]["cli_path"] == ""
    assert records["copilot"]["installation"]["cli_path"] == ""
    assert agent_shortcuts._fixed_local_file(Path(r"\\example.invalid\public\copilot.exe")) is None
    assert agent_shortcuts._fixed_local_file(Path("https://example.invalid/copilot.exe")) is None
    assert records["antigravity"]["version"] == ""

    # A user can still explicitly select an already installed native executable.
    registry.bind_cli("copilot", copilot)
    record = registry.get("copilot")
    assert record["installation"]["cli_path"] == str(copilot)
    assert record["installation"]["selected"] is True


def test_known_install_and_binding_do_not_run_detected_programs(tmp_path, monkeypatch) -> None:
    from tether.node import agent_registry

    monkeypatch.setenv("PATH", "")
    monkeypatch.setenv("TETHER_AGENT_HOME", str(tmp_path / "agent-home"))
    normal = tmp_path / "normal-install" / "bin"
    normal.mkdir(parents=True)
    extension = ".exe" if os.name == "nt" else ""
    installed = normal / ("copilot" + extension)
    installed.touch(mode=0o700)
    monkeypatch.setattr(agent_registry, "install_bin_dirs", lambda: (normal,))
    monkeypatch.setattr(agent_registry, "resolve_executable", lambda _: "")

    def fail_if_run(*_args, **_kwargs):
        pytest.fail("locating or binding a file must not run a program")

    monkeypatch.setattr(agent_registry.subprocess, "run", fail_if_run)
    registry = AgentRegistry(tmp_path / "node")
    detected = registry.get("copilot")
    assert detected["available"] is True
    assert detected["installation"]["cli_path"] == str(installed)
    assert detected["kind"] == "cli" and detected["transports"] == ["terminal"]
    assert detected["version"] == ""

    override = tmp_path / ("copilot" + extension)
    override.touch(mode=0o700)
    registry.save({"id": "copilot", "command": str(installed), "name": "My Copilot",
                   "env": {"TEST_EXISTING_SETTING": "keep"}, "enabled": False})
    registry.bind_cli("copilot", override)
    bound = AgentRegistry(registry.path.parent).get("copilot")
    assert bound["installation"]["cli_path"] == str(override)
    assert bound["installation"]["selected"] is True
    assert bound["env"] == {"TEST_EXISTING_SETTING": "keep"} and bound["enabled"] is False
    assert bound["name"] == "My Copilot"
    with pytest.raises(ValueError, match="executable"):
        registry.bind_cli("codex", installed)
    override.unlink()
    registry.catalog(force=True)
    broken = registry.get("copilot")
    assert broken["available"] is False and broken["command"] == ""
    assert broken["installation"]["selected_path"] == str(override)
    assert broken["installation"]["cli_path"] == ""
    from tether.node.fs_service import FsService, FsError
    from types import SimpleNamespace
    service = SimpleNamespace(agents=registry)
    with pytest.raises(FsError):
        FsService._op_agents_cli_path(service, {"id": "copilot", "reset": "yes"})
    FsService._op_agents_cli_path(service, {"id": "copilot", "reset": True})
    restored = registry.get("copilot")
    assert restored["installation"]["selected_path"] == ""
    assert restored["command"] == str(installed)
    assert restored["env"] == bound["env"] and restored["enabled"] == bound["enabled"]


def test_detected_ide_and_standalone_adapter_do_not_become_terminal_commands(tmp_path, monkeypatch) -> None:
    from tether.node import agent_registry

    extension = ".exe" if os.name == "nt" else ""
    ide = tmp_path / ("codex" + extension)
    adapter = tmp_path / ("codex-acp" + extension)
    ide.touch(mode=0o700)
    adapter.touch(mode=0o700)
    monkeypatch.setattr(agent_registry, "detect_ide", lambda agent: str(ide) if agent == "codex" else "")
    monkeypatch.setattr(agent_registry, "desktop_codex_binaries", lambda: [])
    monkeypatch.setattr(agent_registry, "resolve_agent_executable",
                        lambda name, **_: {"codex": str(ide), "codex-acp": str(adapter)}.get(name, ""))
    registry = AgentRegistry(tmp_path / "node")
    record = registry.get("codex")
    installation = record["installation"]
    assert not installation["cli_path"] and not installation["on_path"]
    assert installation["ide_path"] == str(ide) and installation["adapter_path"] == str(adapter)
    assert installation["configurable"] and not installation["selected"]
    assert record["available"] is False and record["command"] == ""
    for wrong_file in (ide, adapter):
        with pytest.raises(ValueError, match="executable"):
            registry.bind_cli("codex", wrong_file)

    native_cli = tmp_path / "app-resources" / ("codex" + extension)
    native_cli.parent.mkdir()
    native_cli.touch(mode=0o700)
    monkeypatch.setattr(agent_registry, "desktop_codex_binaries", lambda: [native_cli])
    registry.catalog(force=True)
    assert registry.get("codex")["installation"]["cli_path"] == str(native_cli)


def test_an_ide_earlier_on_path_does_not_hide_the_cli(tmp_path, monkeypatch):
    from tether.node import agent_registry

    extension = ".exe" if os.name == "nt" else ""
    ide, cli = (tmp_path / folder / ("zcode" + extension) for folder in ("ide", "cli"))
    for program in (ide, cli):
        program.parent.mkdir()
        program.touch(mode=0o700)
    monkeypatch.setenv("PATH", os.pathsep.join((str(ide.parent), str(cli.parent))))
    monkeypatch.setattr(agent_registry, "resolve_executable", lambda _name: str(ide))
    assert agent_registry.resolve_agent_executable("zcode", exclude=str(ide), directories=()) == str(cli)
