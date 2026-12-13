import base64
import os
import subprocess
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from tether.node.terminal import TerminalService


def _command(text: str) -> str:
    return ("Write-Output '" + text + "'\n") if os.name == "nt" else ("echo " + text + "\n")


def test_terminal_runs_a_command_and_returns_output(tmp_path) -> None:
    terminal = TerminalService(tmp_path)
    session = terminal.start({})
    try:
        terminal.write({"session_id": session["session_id"],
                        "data": base64.b64encode(_command("tether-terminal").encode()).decode()})
        output = b""
        since = 0
        deadline = time.time() + 15
        while time.time() < deadline:
            result = terminal.poll({"session_id": session["session_id"], "since": since})
            since = result["next"]
            output += base64.b64decode(result["data"])
            if b"tether-terminal" in output:
                break
            time.sleep(0.1)
        assert b"tether-terminal" in output
    finally:
        terminal.stop({"session_id": session["session_id"]})


def test_terminal_fs_ops_delegate_to_the_shell(tmp_path) -> None:
    from tether.node.fs_service import FsError, FsService

    fs = FsService(device="TEST", workspace=tmp_path, data_dir=tmp_path / "state",
                   workspaces_root=tmp_path / "workspaces", dsh_home=tmp_path / "dsh")
    fs.terminal = TerminalService(tmp_path)
    session = fs.dispatch("terminal_start", {})
    try:
        assert session["session_id"]
    finally:
        fs.dispatch("terminal_stop", {"session_id": session["session_id"]})

    fs.terminal = None
    with pytest.raises(FsError):
        fs.dispatch("terminal_start", {})


def test_terminal_rejects_unknown_sessions_and_actions(tmp_path) -> None:
    terminal = TerminalService(tmp_path)
    with pytest.raises(ValueError):
        terminal.write({"session_id": "missing", "data": ""})
    with pytest.raises(ValueError):
        terminal.poll({"session_id": "missing"})
    with pytest.raises(ValueError):
        terminal.dispatch("restart", {})


def test_terminal_lists_shells_and_starts_in_requested_cwd(tmp_path) -> None:
    terminal = TerminalService(tmp_path)
    catalog = terminal.dispatch("shells", {})
    ids = [item["id"] for item in catalog["shells"]]
    assert catalog["default"] in ids
    assert any(item["available"] for item in catalog["shells"])
    herdr = next((item for item in catalog["shells"] if item["id"] == "herdr"), None)
    assert catalog["herdr_codeg_panes"] == int(bool(herdr and herdr["available"]))
    assert catalog["herdr_native_agent_start"] == 1
    assert catalog["runtime_agent_start"] is True
    assert all(item["project_sessions"] == (item["id"] == "herdr") for item in catalog["shells"])
    nested = tmp_path / "nested"
    nested.mkdir()
    session = terminal.start({"cwd": str(nested)})
    try:
        assert session["cwd"].endswith("nested")
        assert session["shell"] == catalog["default"]
    finally:
        terminal.stop({"session_id": session["session_id"]})


def test_runtime_agent_cli_aliases_cover_home_terminal_actions() -> None:
    from tether.node.terminal import RUNTIME_AGENT_CLI_ALIASES

    assert set(RUNTIME_AGENT_CLI_ALIASES) == {
        "codex", "qoder", "gemini", "claude_code", "open_code", "open_claw",
        "code_buddy", "kimi_code", "minimax_code", "command_code", "cursor",
    }


@pytest.mark.parametrize("agent_type,command", [
    ("codex", "codex"), ("claude_code", "claude"), ("gemini", "gemini"),
    ("open_code", "opencode"), ("cursor", "cursor-agent"), ("kimi_code", "kimi"),
    ("qoder", "qodercli"),
])
def test_runtime_agent_environment_discovers_installed_cli_without_using_registry_state(
        tmp_path, monkeypatch, agent_type, command) -> None:
    from tether.node.terminal import runtime_agent_environment

    monkeypatch.setenv("TETHER_AGENT_HOME", str(tmp_path / "agent-home"))
    installed = tmp_path / "vendor-cli" / (command + ".CMD")
    installed.parent.mkdir()
    installed.touch(mode=0o700)
    env = runtime_agent_environment(
        agent_type, {"OPENAI_MODEL": "selected"}, {"PATH": "node-task-path"},
        [{"id": "unrelated", "command": str(installed), "enabled": False, "available": False}],
    )

    assert env is not None
    assert env["OPENAI_MODEL"] == "selected"
    assert str(installed.parent) in env["PATH"].split(os.pathsep)
    assert "node-task-path" in env["PATH"].split(os.pathsep)


def test_runtime_agent_environment_fails_when_cli_cannot_be_resolved(tmp_path, monkeypatch) -> None:
    from tether.node.terminal import runtime_agent_environment

    monkeypatch.setenv("TETHER_AGENT_HOME", str(tmp_path / "agent-home"))
    env = runtime_agent_environment("codex", {"OPENAI_MODEL": "selected"},
                                    {"PATH": str(tmp_path)}, [])

    assert env is None


def test_runtime_agent_environment_keeps_codeg_and_node_paths_when_cli_is_resolvable(tmp_path) -> None:
    from tether.node.terminal import runtime_agent_environment

    codeg_path = tmp_path / "codeg-bin"
    node_path = tmp_path / "node-bin"
    codeg_path.mkdir()
    node_path.mkdir()
    cli = codeg_path / ("codex.CMD" if os.name == "nt" else "codex")
    cli.touch()
    if os.name != "nt":
        cli.chmod(0o755)
    env = runtime_agent_environment("codex", {"PATH": str(codeg_path)}, {"PATH": str(node_path)})

    assert env is not None
    assert str(codeg_path) in env["PATH"].split(os.pathsep)
    assert str(node_path) in env["PATH"].split(os.pathsep)


def test_cursor_gui_is_never_used_as_the_interactive_cli(tmp_path, monkeypatch):
    from tether.node.terminal import runtime_agent_command_path, runtime_agent_environment

    monkeypatch.setenv("TETHER_AGENT_HOME", str(tmp_path / "agent-home"))
    gui = tmp_path / ("cursor.exe" if os.name == "nt" else "cursor")
    gui.touch(mode=0o700)
    env = {"PATH": str(tmp_path)}
    catalog = [{"command": str(gui)}]
    assert runtime_agent_environment("cursor", {}, env, catalog) is None
    assert runtime_agent_command_path("cursor", env, catalog) == ""


def test_registry_entry_must_be_an_executable_to_launch(tmp_path, monkeypatch):
    from tether.node.terminal import runtime_agent_command_path

    monkeypatch.setenv("TETHER_AGENT_HOME", str(tmp_path / "agent-home"))
    candidate = tmp_path / ("codex.txt" if os.name == "nt" else "codex")
    candidate.touch(mode=0o600)
    assert runtime_agent_command_path("codex", {"PATH": str(tmp_path)},
                                      [{"command": str(candidate)}]) == ""


@pytest.mark.skipif(os.name != "nt", reason="Windows environment names are case-insensitive")
def test_runtime_agent_environment_merges_windows_path_spellings(tmp_path, monkeypatch):
    from tether.node.terminal import runtime_agent_environment

    monkeypatch.setenv("TETHER_AGENT_HOME", str(tmp_path / "agent-home"))
    (tmp_path / "codex.CMD").touch()
    env = runtime_agent_environment(
        "codex", {"Path": str(tmp_path), "PATH": str(tmp_path / "configured")},
        {"Path": str(tmp_path).upper(), "PATH": str(tmp_path / "node")},
    )
    assert "Path" not in env
    assert env["PATH"].split(os.pathsep)[:3] == [
        str(tmp_path), str(tmp_path / "configured"), str(tmp_path / "node"),
    ]


@pytest.fixture
def launch_acl(monkeypatch):
    from tether.node import mesh_runtime

    # The test runner's Windows sandbox denies ACL changes, even in pytest's temporary directory.
    calls = []
    monkeypatch.setattr(mesh_runtime, "secure_private_directory", lambda path: calls.append(path))
    return calls


@pytest.mark.parametrize("windows", [True, False])
def test_native_launcher_source_and_failure_cleanup(tmp_path, launch_acl, windows):
    value = "secret 'quotes' \u5BC6\u94A5\n$literal"
    launch = {"cwd": "/project 'name'", "command": "/bin/agent 'name'",
              "env": {"TEST_SECRET": value, "CODEG_TOKEN": "never-serialized"}}
    with pytest.raises(ValueError, match="pane failed"):
        with TerminalService._herdr_launcher(str(tmp_path), launch, windows=windows) as command:
            suffix = ".ps1" if windows else ".sh"
            script, = (tmp_path / "launches").glob("*" + suffix)
            if windows:
                script.with_suffix(".claimed").write_bytes(b"")
            else:
                script.with_suffix(".claimed").mkdir()
            payload = script.read_bytes()
            assert script.name in command
            assert "never-serialized" not in payload.decode("utf-8-sig")
            assert value not in command
            if windows:
                assert command.startswith("powershell.exe -NoProfile -ExecutionPolicy Bypass -File ")
                assert payload.startswith(b"\xef\xbb\xbf")
                assert base64.b64encode(value.encode("utf-8")) in payload
                assert b"[IO.File]::Open(" in payload
                assert b"[IO.FileMode]::CreateNew" in payload
                assert b"Remove-Item -LiteralPath $PSCommandPath" in payload
                assert b"Remove-Item Env:CODEG_TOKEN" in payload
                assert b"Set-Location -LiteralPath '/project ''name'''" in payload
            else:
                assert command.startswith("/bin/sh ")
                assert payload.startswith(b"{\nmkdir -- ")
                assert b'rm -f -- "$0"' in payload
                assert b"unset CODEG_TOKEN" in payload
                assert b"export TEST_SECRET='secret '\"'\"'quotes'\"'\"'" in payload
                if os.name != "nt":
                    assert script.stat().st_mode & 0o777 == 0o600
                    assert script.parent.stat().st_mode & 0o777 == 0o700
            raise ValueError("pane failed")
    assert list((tmp_path / "launches").iterdir()) == []
    assert launch_acl == ([tmp_path / "launches"] if windows else [])


@pytest.mark.parametrize("env", [{"KEY=OTHER": "x"}, {"KEY\0": "x"}, {"KEY": "x\0y"}])
def test_native_launcher_rejects_invalid_environment(tmp_path, env):
    with pytest.raises(ValueError, match="Invalid Herdr launch environment"):
        with TerminalService._herdr_launcher(str(tmp_path), {"env": env}, windows=os.name == "nt"):
            pytest.fail("invalid launch was staged")
    assert not (tmp_path / "launches").exists()


def test_native_launcher_runs_once_with_exact_environment(tmp_path, launch_acl):
    windows = os.name == "nt"
    launch_home = tmp_path / "launch's [dir]"
    launch_home.mkdir()
    project = tmp_path / "project's [room]"
    project.mkdir()
    value = "secret 'quotes' \u5BC6\u94A5\n$literal"
    cli = project / ("native cli.ps1" if windows else "native cli")
    if windows:
        cli.write_text(
            "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($env:TEST_SECRET))\n"
            "if (Test-Path Env:CODEG_TOKEN) { exit 99 }\n"
            "if ($env:TEMP -ne 'inherited-temp') { exit 98 }\n"
            "if (@($env:Path -split ';' | Where-Object { $_ -eq 'C:\\fixture' }).Count -ne 1) { exit 97 }\n"
            "if ((Get-Location).Path -ne $PSScriptRoot) { exit 96 }\n"
            "exit 23\n", encoding="utf-8",
        )
    else:
        cli.write_text(
            "#!/bin/sh\n"
            "printenv CODEG_TOKEN >/dev/null && exit 99\n"
            'test "$PWD" = "$(dirname "$0")" || exit 96\n'
            'printf %s "$TEST_SECRET" | base64\n'
            "exit 23\n", encoding="utf-8",
        )
        cli.chmod(0o700)
    parent_env = {**os.environ, "CODEG_TOKEN": "inherited-codeg-token"}
    overrides = {"TEST_SECRET": value}
    if windows:
        parent_env.update({"TEMP": "inherited-temp", "PATH": "C:\\fixture;" + os.environ["PATH"]})
        overrides.update({"temp": "override-temp", "Path": "C:\\Fixture", "PATH": "C:\\FIXTURE"})
    launch = {"cwd": str(project), "command": str(cli), "env": overrides}
    with TerminalService._herdr_launcher(str(launch_home), launch, windows=windows) as command:
        script, = (launch_home / "launches").glob("*.ps1" if windows else "*.sh")
        # Simulate two shells that loaded the same launcher before either unlinked it.
        duplicate = script.with_name("duplicate" + script.suffix)
        duplicate.write_bytes(script.read_bytes())
        duplicate_command = command.replace(script.name, duplicate.name)
        shell = (["powershell.exe", "-NoProfile", "-NonInteractive", "-Command"] if windows
                 else ["/bin/sh", "-c"])
        if windows:
            command += "; exit $LASTEXITCODE"
            duplicate_command += "; exit $LASTEXITCODE"
        options = {"stdout": subprocess.PIPE, "stderr": subprocess.PIPE, "env": parent_env,
                   "creationflags": subprocess.CREATE_NO_WINDOW if windows else 0}
        with subprocess.Popen(shell + [command], **options) as first, \
                subprocess.Popen(shell + [duplicate_command], **options) as second:
            results = [(process.communicate(timeout=15), process.returncode) for process in (first, second)]
        assert sorted(code for _, code in results) == [1, 23], results
        winner = next(output for output, code in results if code == 23)
        assert base64.b64decode(winner[0]) == value.encode("utf-8")
        assert len(list(script.parent.glob("*" + script.suffix))) == 1
        assert (script.with_suffix(".claimed").is_file() if windows else script.with_suffix(".claimed").is_dir())


def test_herdr_work_mode_preserves_literal_cli_arguments(tmp_path, launch_acl):
    import sys

    from tether.node import _tomli as tomllib
    from tether.node.terminal import herdr_work_mode_command

    instructions = "项目规则：\n- 先验收 \"结果\" $(literal) & echo %PATH%; \\ 🧪"
    _, key, setting = herdr_work_mode_command("codex", sys.executable, {}, instructions)
    assert key == "-c"
    assert tomllib.loads(setting)["developer_instructions"].startswith(instructions + "\n\n")

    launch = {
        "cwd": str(tmp_path),
        "command": sys.executable,
        "env": {},
        "argv": [sys.executable, "-c", "import sys; sys.stdout.buffer.write(sys.argv[1].encode())", instructions],
    }
    windows = os.name == "nt"
    with TerminalService._herdr_launcher(str(tmp_path), launch, windows=windows) as command:
        assert instructions not in command
        shell = (["powershell.exe", "-NoProfile", "-NonInteractive", "-Command"] if windows else ["/bin/sh", "-c"])
        output = subprocess.run(
            shell + [command], capture_output=True, check=True, timeout=15,
            creationflags=subprocess.CREATE_NO_WINDOW if windows else 0,
        )
        assert output.stdout.decode("utf-8") == instructions


@pytest.fixture
def managed_herdr(tmp_path, monkeypatch, launch_acl):
    from tether.node import terminal as terminal_module

    terminal = TerminalService(tmp_path, env={})
    calls = []

    def cli(workspace, cwd, *args, **kwargs):
        calls.append(args)
        if args[:2] == ("workspace", "create"):
            return {"root_pane": {"pane_id": "root"}}
        if args[:2] == ("pane", "list"):
            return {"panes": [{"pane_id": "root", "focused": True}]}
        if args[:2] == ("pane", "split"):
            return {"pane": {"pane_id": "split"}}
        return {}

    monkeypatch.setattr(terminal_module, "_herdr_binary", lambda: "herdr")
    monkeypatch.setattr(terminal_module, "herdr_capabilities",
                        lambda: {"herdr_empty_workspace": 1, "herdr_pending_panes": 0})
    monkeypatch.setattr(terminal_module.subprocess, "Popen", lambda *a, **k:
                        SimpleNamespace(poll=lambda: None, wait=lambda timeout: 0))
    monkeypatch.setattr(terminal, "_herdr_cli", cli)
    monkeypatch.setattr(terminal, "_check_pending_pane", lambda *_: None)
    monkeypatch.setattr(terminal, "_start_pty", lambda *_:
                        terminal_module._Session("workspace-session", str(tmp_path), "herdr-codeg"))
    monkeypatch.setattr(terminal, "_register_session",
                        lambda session: terminal.sessions.update({session.id: session}))
    yield terminal, calls
    for session in list(terminal.sessions.values()):
        terminal.stop({"session_id": session.id})


def test_managed_herdr_uses_verified_root_split_and_pending_panes(tmp_path, managed_herdr):
    terminal, calls = managed_herdr

    def prepare():
        assert len(list(tmp_path.glob("herdr-codeg-*"))) == 1
        return {"cwd": str(tmp_path), "command": str(tmp_path / "codex"),
                "env": {"TEST_SECRET": "test-secret"}}

    root = terminal.start_herdr({"herdr_codeg": 1}, tmp_path, prepare, tmp_path)
    child = {"herdr_codeg": 1, "herdr_session_id": root["session_id"]}
    split = terminal.start_herdr(child, tmp_path, prepare, tmp_path)
    pending = terminal.start_herdr({**child, "pending_pane_id": "waiting"}, tmp_path, prepare, tmp_path)

    assert [reply["pane_id"] for reply in (root, split, pending)] == ["root", "split", "waiting"]
    assert all("test-secret" not in str(reply) for reply in (root, split, pending))
    run_args = [args for args in calls if args[:2] == ("pane", "run")]
    assert [args[2] for args in run_args] == ["root", "split", "waiting"]
    workspace = terminal.sessions[root["session_id"]].herdr
    scripts = list((Path(workspace.directory.name) / "launches").glob("*.ps1" if os.name == "nt" else "*.sh"))
    assert len(scripts) == 3
    assert all(any(script.name in args[3] for script in scripts) and "test-secret" not in args[3]
               for args in run_args)


@pytest.mark.parametrize("target", ["server", "root", "split", "pending"])
def test_managed_herdr_failure_cleans_up_only_the_unconsumed_launch(
        tmp_path, managed_herdr, monkeypatch, target):
    from tether.node import terminal as terminal_module

    terminal, _ = managed_herdr
    args = {"herdr_codeg": 1}
    pattern = "*.ps1" if os.name == "nt" else "*.sh"
    if target in {"split", "pending"}:
        root = terminal.start_herdr(args, tmp_path, None, tmp_path)
        args["herdr_session_id"] = root["session_id"]
        if target == "pending":
            args["pending_pane_id"] = "waiting"
    if target == "server":
        def fail(*a, **k):
            assert len(list(tmp_path.glob(f"herdr-codeg-*/launches/{pattern}"))) == 1
            raise OSError("server failed")
        monkeypatch.setattr(terminal_module.subprocess, "Popen", fail)
    else:
        def fail(workspace, *a, **k):
            script, = Path(workspace.directory.name).glob(f"launches/{pattern}")
            if os.name == "nt":
                script.with_suffix(".claimed").write_bytes(b"")
            else:
                script.with_suffix(".claimed").mkdir()
            raise ValueError("pane failed")
        monkeypatch.setattr(terminal, "_run_herdr_pane", fail)
    with pytest.raises(ValueError, match="workspace could not start|pane failed"):
        terminal.start_herdr(args, tmp_path,
                             lambda: {"cwd": str(tmp_path), "command": str(tmp_path / "codex"), "env": {}},
                             tmp_path)
    if "herdr_session_id" in args:
        workspace = terminal.sessions[args["herdr_session_id"]].herdr
        assert list((Path(workspace.directory.name) / "launches").iterdir()) == []
        assert not workspace.starting
    else:
        assert list(tmp_path.glob("herdr-codeg-*")) == []


def test_herdr_project_session_metadata_exists_on_posix(tmp_path) -> None:
    from tether.node.terminal import _herdr_project_launch

    command, env = _herdr_project_launch("herdr", ["herdr"], tmp_path, None, windows=False)

    assert command == ["herdr", "--session", env["TETHER_HERDR_SESSION"]]
    assert env["TETHER_HERDR_SESSION"].startswith("tether-project-")


def test_herdr_agent_rejects_missing_project_cwd_before_terminal_fallback(tmp_path) -> None:
    terminal = TerminalService(tmp_path, shells={"herdr": ("Herdr", ["herdr"], "herdr")})

    with pytest.raises(ValueError, match="Herdr project directory is unavailable"):
        terminal.start({"shell": "herdr", "herdr_project": True,
                        "herdr_agent_type": "codex", "_herdr_agent_env": {},
                        "cwd": str(tmp_path / "missing")})


@pytest.mark.parametrize("needs_catalog", [True, False])
def test_fs_herdr_prepares_native_launch_and_keeps_environment_internal(tmp_path, needs_catalog):
    from tether.node.agents_runtime import HerdrAgentCliUnavailable
    from tether.node.fs_service import FsError, FsService

    node_env = {"PATH": str(tmp_path)}
    records = [{"command": str(tmp_path / "codex")}]
    calls = []

    def prepare(agent_type, cwd, env, catalog_records=None, *, work_mode=None):
        assert (agent_type, cwd, env) == ("codex", tmp_path.resolve(), node_env)
        calls.append((catalog_records, work_mode))
        if catalog_records is None and needs_catalog:
            raise HerdrAgentCliUnavailable("missing from PATH")
        return {"cwd": str(cwd), "command": records[0]["command"], "env": {"TEST_SECRET": "private"}}

    def start_herdr(args, cwd, launch, data_dir):
        assert args["herdr_codeg"] == 1
        assert cwd == data_dir.resolve()
        assert launch()["env"] == {"TEST_SECRET": "private"}
        return {"session_id": "native-herdr"}

    def catalog():
        assert needs_catalog
        return {"agents": records}

    fs = FsService.__new__(FsService)
    fs.data_dir = tmp_path
    fs.agents_runtime = SimpleNamespace(prepare_herdr_launch=prepare)
    fs.terminal = SimpleNamespace(env=node_env, start_herdr=start_herdr)
    fs.agents = SimpleNamespace(catalog=catalog)
    args = {"herdr_codeg": 1, "herdr_agent_type": "codex", "cwd": str(tmp_path)}

    assert fs._op_terminal_start(args) == {"session_id": "native-herdr"}
    with pytest.raises(FsError, match="invalid Herdr agent start request"):
        fs._op_terminal_start({**args, "env": {"TEST_SECRET": "spoofed"}})
    instructions = "Only the workers chosen for this project."
    assert fs._op_terminal_start({**args, "herdr_work_mode": instructions}) == {"session_id": "native-herdr"}
    with pytest.raises(FsError, match="invalid Herdr work mode"):
        fs._op_terminal_start({**args, "herdr_work_mode": instructions, "herdr_session_id": "parent"})
    catalogs = [None, records] if needs_catalog else [None]
    assert calls == [(catalog_records, rule) for rule in (None, instructions) for catalog_records in catalogs]


def test_fs_runtime_agent_cli_uses_codeg_record_and_registry_only_for_path(tmp_path, monkeypatch) -> None:
    from tether.node.fs_service import FsError, FsService

    class Runtime:
        calls = 0

        def agent_record(self, agent_type):
            self.calls += 1
            assert agent_type == "codex"
            return {"agent_type": agent_type, "env": {"CODEX_PROFILE": "shared-account"}}

    class Terminal:
        args = None
        env = {"PATH": "node-task-path"}

        def dispatch(self, action, args):
            assert action == "start"
            self.args = args
            return {"session_id": "session-cli", "shell": "agent"}

    class Agents:
        def catalog(self):
            return {"agents": [{"id": "local-record", "command": str(cli_path),
                                "enabled": False, "available": False}]}

    monkeypatch.setenv("TETHER_AGENT_HOME", str(tmp_path / "agent-home"))
    cli_path = tmp_path / "codex.CMD"
    cli_path.touch(mode=0o700)
    runtime = Runtime()
    terminal = Terminal()
    fs = FsService.__new__(FsService)
    fs.agents_runtime = runtime
    fs.terminal = terminal
    fs.agents = Agents()
    request = {"runtime_agent_type": "codex", "cwd": str(tmp_path)}

    result = fs._op_terminal_start(request)

    assert result == {"session_id": "session-cli", "shell": "agent"}
    assert runtime.calls == 1
    assert terminal.args["shell"] == "agent"
    assert terminal.args["command"] == [str(cli_path)]
    assert terminal.args["_runtime_agent_env"]["CODEX_PROFILE"] == "shared-account"
    assert str(tmp_path) in terminal.args["_runtime_agent_env"]["PATH"].split(os.pathsep)
    assert "_runtime_agent_env" not in result
    with pytest.raises(FsError, match="invalid runtime agent start request"):
        fs._op_terminal_start({**request, "command": ["cmd.exe"]})
    with pytest.raises(FsError, match="invalid runtime agent start request"):
        fs._op_terminal_start({**request, "env": {"TOKEN": "must-not-pass"}})
    assert runtime.calls == 1


def test_antigravity_cli_login_respects_vendor_browser_capabilities(tmp_path, monkeypatch) -> None:
    from types import SimpleNamespace
    from tether.node import antigravity
    from tether.node.fs_service import FsError, FsService

    executable = str(tmp_path / "agy.exe")
    record = {"command": executable, "available": True, "antigravity": {"cli_path": executable},
              "terminal_args": [], "cwd": str(tmp_path / "unselected-project")}
    fs = FsService.__new__(FsService)
    fs.agents = SimpleNamespace(get=lambda _: record)
    fs.terminal = SimpleNamespace(dispatch=lambda action, args: args)
    request = {"agent": "antigravity", "agent_login": "google"}

    help_text = "Usage of agy"
    methods = []
    def run(argv, **kwargs):
        if argv[1] == "acp":
            import json
            probe = json.loads(kwargs["input"])
            assert probe["params"]["clientCapabilities"]["auth"]["terminal"]
            return SimpleNamespace(stdout=json.dumps({"id": 1, "result": {"authMethods": methods}}))
        assert argv == [executable, "login", "--help"]
        return SimpleNamespace(returncode=0, stdout="", stderr=help_text)

    monkeypatch.setattr(antigravity.subprocess, "run", run)
    with pytest.raises(FsError, match="未提供终端验证码登录"):
        fs._op_terminal_start(request)
    methods.append({"type": "terminal", "id": "terminal-login", "args": ["--login"]})
    result = fs._op_terminal_start(request)
    assert result["command"] == [executable, "acp", "--login"]
    assert result["browser_mode"] == "manual"
    result = fs._op_terminal_start({**request, "agent_login": "google-local"})
    assert result["command"] == [executable, "acp", "--login"]
    assert result["browser_mode"] == "local_cli"
    assert "cwd" not in result
    help_text = "  --no-browser  Print a browser authorization link"
    result = fs._op_terminal_start(request)
    assert result["command"] == [executable, "login", "--no-browser"]
    assert result["browser_mode"] == "manual"
    assert fs._op_terminal_start({"agent": "antigravity"})["command"] == [executable]
    for replacement in ({"agent": "codex"}, {"command": ["unexpected"]}, {"cwd": str(tmp_path)}):
        with pytest.raises(FsError, match="invalid Antigravity CLI login request"):
            fs._op_terminal_start({**request, **replacement})


def test_fs_runtime_agent_cli_skips_registry_catalog_when_path_resolves(tmp_path, monkeypatch) -> None:
    from tether.node.fs_service import FsService
    from tether.node import terminal as terminal_module

    cli_path = tmp_path / "codex"
    cli_path.touch(mode=0o700)

    class Runtime:
        calls = 0

        def agent_record(self, agent_type):
            self.calls += 1
            assert agent_type == "codex"
            return {"agent_type": agent_type, "env": {"CODEX_PROFILE": "shared-account"}}

    class Terminal:
        env = {"PATH": "node-path"}
        args = None

        def dispatch(self, action, args):
            assert action == "start"
            self.args = args
            return {"session_id": "session-path", "shell": "agent"}

    class Agents:
        def catalog(self):
            raise AssertionError("Node registry catalog must not run for PATH-resolved CLIs")

    monkeypatch.setattr(
        terminal_module.shutil, "which",
        lambda alias, path=None: str(cli_path) if alias == "codex" else None,
    )
    runtime = Runtime()
    terminal = Terminal()
    fs = FsService.__new__(FsService)
    fs.agents_runtime = runtime
    fs.terminal = terminal
    fs.agents = Agents()

    result = fs._op_terminal_start({"runtime_agent_type": "codex", "cwd": str(tmp_path)})

    assert result["session_id"] == "session-path"
    assert runtime.calls == 1
    assert terminal.args["command"] == [str(cli_path)]
    assert terminal.args["_runtime_agent_env"]["CODEX_PROFILE"] == "shared-account"
    assert "node-path" in terminal.args["_runtime_agent_env"]["PATH"]


def test_runtime_agent_cli_requires_real_project_cwd_and_uses_agent_pty(tmp_path) -> None:
    import sys

    terminal = TerminalService(tmp_path)
    with pytest.raises(ValueError, match="Agent project directory is unavailable"):
        terminal.start({"runtime_agent_type": "codex", "shell": "agent",
                        "command": [sys.executable], "_runtime_agent_env": {},
                        "cwd": str(tmp_path / "missing")})
    session = terminal.start({"runtime_agent_type": "codex", "shell": "agent",
                              "command": [sys.executable, "-c", "import os; print(os.environ['CODEX_PROFILE'])"],
                              "_runtime_agent_env": {"CODEX_PROFILE": "shared-account"},
                              "cwd": str(tmp_path)})
    try:
        output = b""
        since = 0
        deadline = time.time() + 10
        while time.time() < deadline:
            result = terminal.poll({"session_id": session["session_id"], "since": since})
            since = result["next"]
            output += base64.b64decode(result["data"])
            if b"shared-account" in output:
                break
            time.sleep(0.1)
        assert b"shared-account" in output
        assert session["shell"] == "agent"
        assert session["cwd"] == str(tmp_path)
    finally:
        terminal.stop({"session_id": session["session_id"]})


def test_runtime_agent_windows_cmd_shim_remains_in_agent_pty() -> None:
    from tether.node.terminal import _windows_pty_command

    assert _windows_pty_command("agent", ["codex.cmd", "--help"]) == [
        "cmd.exe", "/d", "/s", "/c", 'codex.cmd --help'
    ]


def test_terminal_falls_back_for_bad_cwd_and_rejects_bad_shell(tmp_path) -> None:
    terminal = TerminalService(tmp_path)
    with pytest.raises(ValueError, match="Herdr project directory is unavailable"):
        terminal.start({"shell": "herdr", "herdr_project": True, "cwd": str(tmp_path / "missing")})
    session = terminal.start({"cwd": str(tmp_path / "missing")})
    try:
        assert Path(session["cwd"]).resolve() == tmp_path.resolve()
    finally:
        terminal.stop({"session_id": session["session_id"]})
    with pytest.raises(ValueError):
        terminal.start({"shell": "tether-no-such-shell"})


def test_terminal_reports_pty_and_resizes(tmp_path) -> None:
    if os.name == "nt":
        pytest.importorskip("winpty")
    terminal = TerminalService(tmp_path)
    session = terminal.start({})
    try:
        assert session["pty"] is True
        result = terminal.resize({"session_id": session["session_id"], "cols": 92, "rows": 26})
        assert result["cols"] == 92
        assert result["rows"] == 26
        with pytest.raises(ValueError):
            terminal.resize({"session_id": session["session_id"], "cols": 0, "rows": 0})
    finally:
        terminal.stop({"session_id": session["session_id"]})
