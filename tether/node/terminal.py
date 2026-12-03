"""Owner-scoped remote shell sessions on a Tether node.

The Node picks a shell that exists on the target OS (PowerShell/cmd/Git Bash on
Windows; login shell/bash/zsh/sh on POSIX).  Each session keeps its own working
directory and returns byte increments so the UI can poll without a second
WebSocket.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import queue
import re
import secrets
import shlex
import shutil
import signal
import socket
import subprocess
import threading
import tempfile
import time
from contextlib import ExitStack, contextmanager, suppress
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable, Iterator


MAX_BUFFER = 512 * 1024
MAX_POLL = 128 * 1024
NO_WINDOW = 0x08000000
DEFAULT_COLS = 120
DEFAULT_ROWS = 30
# Herdr v0.9.5 theme parser, including the light variants in its diagnostics.
HERDR_THEMES = frozenset({
    "catppuccin", "catppuccin-latte", "terminal", "tokyo-night", "tokyo-night-day",
    "dracula", "nord", "gruvbox", "gruvbox-light", "one-dark", "one-light",
    "solarized", "solarized-light", "kanagawa", "kanagawa-lotus", "rose-pine",
    "rose-pine-dawn", "vesper",
})
RUNTIME_AGENT_CLI_ALIASES = {
    "codex": ("codex",), "claude_code": ("claude",), "gemini": ("gemini",),
    "open_code": ("opencode",), "cursor": ("cursor-agent",),
    "kimi_code": ("kimi",), "qoder": ("qodercli", "qoder", "qoder-cli", "qoderclicn"),
    "open_claw": ("openclaw",), "code_buddy": ("codebuddy",),
    "minimax_code": ("mcode",), "command_code": ("command-code",),
}
HERDR_WORK_MODE_AGENTS = ("codex", "qoder")
_HERDR_NODE_AGENT_ENTRIES = {
    "codex": ("@openai", "codex", "bin", "codex.js"),
    "qoderclicn": ("@qodercn-ai", "qoderclicn", "bundle", "qoderclicn.js"),
}
HERDR_CODEG_CLI_ENV = "TETHER_CODEG_CLI"
HERDR_CODEG_DATA_ENV = "TETHER_CODEG_DATA_DIR"
HERDR_CODEG_PROJECT_ENV = "TETHER_CODEG_WORKSPACE"
_ENV_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_WINDOWS_INHERITED_ENV = {"SYSTEMROOT", "COMSPEC", "TEMP", "USERPROFILE"}
_WINDOWS_AGENT_EXTENSIONS = {".exe", ".com", ".cmd", ".bat", ".ps1"}


def _path_join(*values: str) -> str:
    parts: list[str] = []
    seen: set[str] = set()
    for value in values:
        for raw in value.split(os.pathsep):
            item = raw.strip()
            if not item:
                continue
            key = os.path.normcase(os.path.normpath(item))
            if key not in seen:
                seen.add(key)
                parts.append(item)
    return os.pathsep.join(parts)


def _agent_command_path(records: list[dict[str, Any]], aliases: tuple[str, ...]) -> str:
    for alias in aliases:
        for record in records:
            command = record.get("command") if isinstance(record, dict) else None
            if not isinstance(command, str) or not command:
                continue
            candidate = Path(command)
            if candidate.stem.lower() != alias.lower() or not candidate.is_file():
                continue
            executable = (candidate.suffix.lower() in _WINDOWS_AGENT_EXTENSIONS
                          if os.name == "nt" else os.access(candidate, os.X_OK))
            if executable:
                return str(candidate.absolute())
    return ""


def runtime_agent_command_path(agent_type: str, env: dict[str, str],
                               records: list[dict[str, Any]]) -> str:
    path = env.get("PATH", "")
    aliases = RUNTIME_AGENT_CLI_ALIASES.get(agent_type, ())
    for alias in aliases:
        command = shutil.which(alias, path=path)
        if command:
            return str(Path(command).absolute())
    return _agent_command_path(records, aliases)


def herdr_work_mode_command(agent_type: str, command: str, env: dict[str, str],
                            instructions: str, *, cwd: Path | None = None) -> list[str]:
    cli = Path(command)
    if agent_type == "qoder" and cli.stem.lower() != "qoderclicn":
        raise ValueError("Work mode requires QoderCN for a Qoder Herdr pane.")
    if HERDR_CODEG_CLI_ENV in env:
        instructions += (
            "\n\nHerdr collaboration: use the official CodeG CLI executable at TETHER_CODEG_CLI "
            "with --data-dir TETHER_CODEG_DATA_DIR --runtime server. For every command use the actual "
            "environment values, quoted for the current shell. Use only this project's assigned workers. "
            "Start a worker with run --workspace TETHER_CODEG_WORKSPACE -a <agent-slug> "
            "--detach --no-stdin --permissions wait --prompt <brief>. For an assigned assistant, "
            "use --assistant <name-or-id> instead of -a <agent-slug>. "
            "Keep the returned run ID. Use result <run-id> --wait 30s to collect the answer "
            "and cancel <run-id> if the run needs to stop. Leave permission decisions to the user "
            "in CodeG. These are CodeG CLI runs; the structured ACP parent/child task cards are "
            "available only in a structured conversation."
        )
    else:
        instructions += (
            "\n\nHerdr collaboration: no authorized CodeG CLI runtime is available for this pane. "
            "Continue work you can complete independently. If delegation is needed, "
            "ask the user to continue in the structured CodeG conversation."
        )
    argv = [str(cli)]
    if os.name == "nt" and cli.suffix.lower() not in {".exe", ".com"}:
        # Run the selected npm shim's entry directly. cmd.exe would reparse
        # the mode text as shell syntax and imposes a shorter command limit.
        entry_parts = _HERDR_NODE_AGENT_ENTRIES.get(cli.stem.lower(), ())
        package_root = cli.parent.parent if cli.parent.name == ".bin" else cli.parent / "node_modules"
        entry = package_root.joinpath(*entry_parts)
        sibling_node = cli.parent / "node.exe"
        node = str(sibling_node) if sibling_node.is_file() else shutil.which("node", path=env.get("PATH", ""))
        if not entry_parts or not entry.is_file() or not node or Path(node).suffix.lower() != ".exe":
            raise ValueError("This Windows agent launcher does not support safe work-mode arguments.")
        argv = [node, str(entry)]
    if agent_type == "codex":
        if cwd is not None:
            existing = _codex_developer_instructions(argv, cwd, env)
            if existing:
                instructions = existing + "\n\n" + instructions
        literal = json.dumps(instructions, ensure_ascii=False).replace("\x7f", "\\u007f")
        argv.extend(("-c", "developer_instructions=" + literal))
    else:
        argv.extend(("--append-system-prompt", instructions))
    if os.name == "nt" and len(subprocess.list2cmdline(argv).encode("utf-16-le")) >= 65532:
        raise ValueError("The selected work mode is too long for a Windows terminal.")
    return argv


def _codex_developer_instructions(argv: list[str], cwd: Path, env: dict[str, str]) -> str:
    # Let Codex resolve its own trusted project and user configuration layers.
    responses: queue.Queue[str | None] = queue.Queue()
    deadline = time.monotonic() + 4.0
    try:
        with subprocess.Popen(
            [*argv, "app-server", "--listen", "stdio://"], cwd=cwd, env={**os.environ, **env},
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            encoding="utf-8", creationflags=NO_WINDOW if os.name == "nt" else 0,
        ) as process:
            def read_responses() -> None:
                try:
                    for line in process.stdout:
                        responses.put(line)
                except (OSError, ValueError):
                    pass
                finally:
                    responses.put(None)

            def receive(request_id: int) -> dict[str, Any]:
                while time.monotonic() < deadline:
                    line = responses.get(timeout=max(0, deadline - time.monotonic()))
                    if line is None:
                        break
                    response = json.loads(line)
                    if response.get("id") == request_id:
                        return response["result"]
                raise ValueError("Codex app-server did not return configuration")

            threading.Thread(target=read_responses, daemon=True).start()
            try:
                initialize = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
                              "params": {"clientInfo": {"name": "tether-herdr", "version": "1"}}}
                process.stdin.write(json.dumps(initialize) + "\n")
                process.stdin.flush()
                receive(1)
                request = {"jsonrpc": "2.0", "id": 2, "method": "config/read", "params": {"cwd": str(cwd)}}
                initialized = {"jsonrpc": "2.0", "method": "initialized"}
                process.stdin.write(json.dumps(initialized) + "\n" + json.dumps(request) + "\n")
                process.stdin.flush()
                existing = receive(2)["config"].get("developer_instructions")
            finally:
                if process.poll() is None:
                    process.terminate()
    except (OSError, ValueError, KeyError, TypeError, AttributeError, queue.Empty):
        raise ValueError("Codex work mode could not read the existing developer instructions.") from None
    if existing is not None and not isinstance(existing, str):
        raise ValueError("Codex work mode received invalid developer instructions.")
    return existing or ""


def _agent_environment(configured: dict[str, str], node_env: dict[str, str],
                       records: list[dict[str, Any]] | None,
                       aliases: tuple[str, ...]) -> dict[str, str] | None:
    if not aliases:
        return None
    from .agent_installation import cli_launch_environment
    from .agent_registry import agent_home

    if os.name == "nt":
        paths = [value for source in (configured, node_env)
                 for key, value in source.items() if key.upper() == "PATH"]
        configured = {key.upper(): value for key, value in configured.items() if key.upper() != "PATH"}
        node_env = {key.upper(): value for key, value in node_env.items()}
    else:
        paths = [configured.get("PATH", ""), node_env.get("PATH", "")]
    home = agent_home()
    env = {
        "APPDATA": node_env.get("APPDATA") or
            (str(Path.home() / "AppData" / "Roaming") if os.name == "nt" else ""),
        "XDG_CONFIG_HOME": node_env.get("XDG_CONFIG_HOME") or str(Path.home() / ".config"),
        "XDG_STATE_HOME": node_env.get("XDG_STATE_HOME") or str(Path.home() / ".local" / "state"),
    }
    env.update(configured)
    path = _path_join(*paths, str(home), str(home / "bin"), str(home / "node_modules" / ".bin"))
    env["PATH"] = path
    command = next((resolved for alias in aliases if (resolved := shutil.which(alias, path=path))), None)
    if not command:
        command = _agent_command_path(records or [], aliases)
        if not command:
            return None
        env["PATH"] = _path_join(path, str(Path(command).parent))
    if os.name != "nt" and "PATH" not in configured:
        env.update(cli_launch_environment(command, env, {}))
    return env


def runtime_agent_environment(agent_type: str, configured: dict[str, str],
                              node_env: dict[str, str],
                              records: list[dict[str, Any]] | None = None) -> dict[str, str] | None:
    return _agent_environment(configured, node_env, records,
                              RUNTIME_AGENT_CLI_ALIASES.get(agent_type, ()))


PS_INIT = (
    "chcp 65001 > $null; "
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8; "
    "[Console]::InputEncoding=[Text.Encoding]::UTF8; "
    "$OutputEncoding=[Text.Encoding]::UTF8"
)


def _current_user() -> str:
    try:
        import getpass
        return getpass.getuser()
    except Exception:
        return str(os.environ.get("USERNAME") or os.environ.get("USER") or "")


def _is_privileged() -> bool:
    if os.name == "nt":
        try:
            import ctypes
            return bool(ctypes.windll.shell32.IsUserAnAdmin())
        except Exception:
            return False
    try:
        return os.geteuid() == 0
    except AttributeError:
        return False


@dataclass
class _HerdrWorkspace:
    name: str
    env: dict[str, str]
    server: subprocess.Popen[bytes]
    directory: tempfile.TemporaryDirectory
    lock: threading.Lock = field(default_factory=threading.Lock)
    pending: dict[str, dict[str, str]] = field(default_factory=dict)
    handled: set[str] = field(default_factory=set)
    starting: set[str] = field(default_factory=set)
    events_ready: bool = False
    stop_events: threading.Event = field(default_factory=threading.Event)


@dataclass
class _Session:
    id: str
    cwd: str
    shell: str
    process: subprocess.Popen[bytes] | None = None
    pty: Any | None = None
    fd: int | None = None
    pty_mode: bool = False
    cols: int = DEFAULT_COLS
    rows: int = DEFAULT_ROWS
    buffer: bytearray = field(default_factory=bytearray)
    lock: threading.Lock = field(default_factory=threading.Lock)
    total: int = 0
    closed: bool = False
    reader: threading.Thread | None = None
    herdr: _HerdrWorkspace | None = None

    @property
    def pid(self) -> int | None:
        if self.pty is not None:
            return getattr(self.pty, "pid", None)
        return self.process.pid if self.process is not None else None


def _herdr_binary(*, make_executable: bool = True) -> str:
    import platform
    name = ""
    if os.name == "nt":
        name = "herdr.exe"
    else:
        machine = platform.machine().lower()
        if machine in ("arm64", "aarch64"):
            name = "herdr-macos-aarch64" if platform.system() == "Darwin" else "herdr-linux-aarch64"
        else:
            name = "herdr-macos-x86_64" if platform.system() == "Darwin" else "herdr-linux-x86_64"
    runtime_dir = os.environ.get("TETHER_HERDR_RUNTIME_DIR")
    bundled_root = Path(runtime_dir).resolve() if runtime_dir else Path(__file__).with_name("bin")
    bundled = bundled_root / name
    if bundled.is_file():
        if os.name != "nt" and make_executable:
            try:
                os.chmod(bundled, 0o755)
            except OSError:
                pass
        return str(bundled)
    if runtime_dir:
        return ""
    return shutil.which("herdr") or ""


@lru_cache(maxsize=4)
def _herdr_request_schema(binary: str, mtime_ns: int) -> dict[str, Any]:
    result = subprocess.run([binary, "api", "schema", "--json"], capture_output=True,
                            encoding="utf-8", timeout=3, check=True,
                            creationflags=NO_WINDOW if os.name == "nt" else 0)
    return json.loads(result.stdout)["schemas"]["request"]


def _herdr_supports_pane_events(schema: dict[str, Any]) -> bool:
    try:
        variants = schema["$defs"]["Subscription"]["oneOf"]
        events = {variant["properties"]["type"]["const"] for variant in variants}
        return {"pane.created", "pane.closed"} <= events
    except (KeyError, TypeError):
        return False


def herdr_capabilities() -> dict[str, Any]:
    binary = _herdr_binary(make_executable=False)
    try:
        schema = _herdr_request_schema(binary, Path(binary).stat().st_mtime_ns) if binary else {}
        theme_reload = any(
            request["properties"]["method"].get("const") == "server.reload_config"
            for request in schema.get("oneOf", ())
        )
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        schema, theme_reload = {}, False
    pending_panes = int(_herdr_supports_pane_events(schema))
    return {"herdr_installed": bool(binary),
            "herdr_pending_panes": pending_panes,
            "herdr_empty_workspace": pending_panes,
            "herdr_theme_reload": int(theme_reload),
            "herdr_native_agent_start": 1,
            "herdr_work_mode_agents": list(HERDR_WORK_MODE_AGENTS)}


def _herdr_theme_config(theme: Any) -> str:
    if not isinstance(theme, str) or theme not in HERDR_THEMES:
        raise ValueError("Invalid Herdr theme")
    return f'\n[theme]\nname = "{theme}"\n'


def _herdr_wrapper(herdr: str) -> str:
    wrapper = Path.home() / ".tether" / "herdr" / "herdr.cmd"
    try:
        wrapper.parent.mkdir(parents=True, exist_ok=True)
        local = wrapper.parent / "herdr.exe"
        if not local.is_file() or local.stat().st_size != Path(herdr).stat().st_size:
            import shutil as _shutil
            _shutil.copy2(herdr, local)
        # _session_env supplies the Unicode paths directly to the child process.
        lines = [
            "@echo off",
            'if not defined TETHER_HERDR_SESSION set "TETHER_HERDR_SESSION=tether"',
            '"%~dp0herdr.exe" --session "%TETHER_HERDR_SESSION%" %*',
            "",
        ]
        wrapper.write_text(chr(10).join(lines), encoding="ascii")
    except OSError:
        return herdr
    return str(wrapper)


def _herdr_project_launch(shell_id: str, command: list[str], cwd: Path,
                          extra_env: dict[str, str] | None, *, windows: bool) -> tuple[list[str], dict[str, str] | None]:
    if shell_id != "herdr":
        return command, extra_env
    digest = hashlib.sha256(os.fsencode(str(cwd.resolve()))).hexdigest()[:20]
    session = "tether-project-" + digest
    session_env = {**(extra_env or {}), "TETHER_HERDR_SESSION": session}
    if windows:
        return command, session_env
    return [command[0], "--session", session], session_env


def _windows_shells() -> dict[str, tuple[str, list[str], str]]:
    specs = {
        "powershell": ("Windows PowerShell",
                       ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"],
                       "powershell.exe"),
        "pwsh": ("PowerShell 7",
                 ["pwsh.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"], "pwsh.exe"),
        "cmd": ("命令提示符", ["cmd.exe", "/Q"], "cmd.exe"),
        "bash": ("Git Bash", ["bash.exe", "--noprofile", "--norc"], "bash.exe"),
    }
    herdr = _herdr_binary()
    if herdr:
        specs["herdr"] = ("Herdr 工作区", ["cmd.exe", "/d", "/s", "/c", _herdr_wrapper(herdr)], herdr)
    return specs


def _posix_shells() -> dict[str, tuple[str, list[str], str]]:
    specs = {
        "bash": ("bash", ["/bin/bash"], "/bin/bash"),
        "zsh": ("zsh", ["/bin/zsh"], "/bin/zsh"),
        "sh": ("sh", ["/bin/sh"], "/bin/sh"),
        "fish": ("fish", ["/usr/bin/fish"], "fish"),
    }
    herdr = _herdr_binary()
    if herdr:
        specs["herdr"] = ("Herdr 工作区", [herdr, "--session", "tether"], herdr)
    return specs


def _windows_pty_command(shell_id: str, command: list[str]) -> list[str]:
    exe = command[0]
    if shell_id == "agent":
        if exe.lower().endswith((".cmd", ".bat")):
            return ["cmd.exe", "/d", "/s", "/c", subprocess.list2cmdline(command)]
        return list(command)
    if shell_id in {"herdr", "herdr-codeg"}:
        return list(command)
    if shell_id in {"powershell", "pwsh"}:
        return [exe, "-NoLogo", "-NoExit", "-Command", PS_INIT]
    if shell_id == "cmd":
        return [exe, "/Q", "/K", "chcp 65001>NUL"]
    if shell_id == "bash":
        return [exe, "-i", "-l"]
    return [exe, "-i"]


def _posix_pty_command(command: list[str]) -> list[str]:
    exe = command[0]
    if exe.endswith(("bash", "zsh", "sh", "fish")):
        return [exe, "-l"]
    return list(command)


class _HerdrServerNotReady(ValueError):
    pass


class TerminalService:
    def __init__(self, cwd: Path | str, *, shell: list[str] | None = None,
                 env: dict[str, str] | None = None,
                 shells: dict[str, tuple[str, list[str], str]] | None = None) -> None:
        self.cwd = Path(cwd)
        self.env = dict(env or os.environ)
        self.specs = shells or (_windows_shells() if os.name == "nt" else _posix_shells())
        self.forced_shell = list(shell) if shell else None
        self.sessions: dict[str, _Session] = {}
        if "herdr" in self.specs:
            home = Path.home() / ".tether" / "herdr"
            try:
                home.mkdir(parents=True, exist_ok=True)
            except OSError:
                pass
            os.environ.setdefault("HERDR_HOME", str(home))

    def _available(self, spec: tuple[str, list[str], str]) -> bool:
        candidate = spec[2]
        if os.path.isabs(candidate):
            return Path(candidate).is_file()
        return bool(shutil.which(candidate))

    def shells(self) -> list[dict[str, Any]]:
        default = self.default_shell_id()
        return [{"id": shell_id, "name": spec[0], "default": shell_id == default,
                 "available": self._available(spec), "project_sessions": shell_id == "herdr"}
                for shell_id, spec in self.specs.items()]

    def default_shell_id(self) -> str:
        forced = str(self.env.get("TETHER_TERMINAL_SHELL") or "").strip()
        candidates = ([forced] if forced else []) + list(self.specs)
        if os.name != "nt":
            login = Path(self.env.get("SHELL") or "").name
            if login in self.specs:
                candidates.insert(0, login)
        for shell_id in candidates:
            spec = self.specs.get(shell_id)
            if spec and self._available(spec):
                return shell_id
        return next(iter(self.specs))

    def _resolve_shell(self, shell_id: str | None) -> tuple[str, list[str]]:
        if self.forced_shell:
            name = (shell_id or "custom")
            return name, list(self.forced_shell)
        chosen = (shell_id or self.default_shell_id()).strip()
        spec = self.specs.get(chosen)
        if spec is None:
            raise ValueError("unknown terminal shell")
        if not self._available(spec):
            raise ValueError("terminal shell is not installed on this node")
        return chosen, list(spec[1])

    def _append(self, session: _Session, data: bytes) -> None:
        if not data:
            return
        with session.lock:
            session.buffer.extend(data)
            session.total += len(data)
            if len(session.buffer) > MAX_BUFFER:
                del session.buffer[:len(session.buffer) - MAX_BUFFER]

    def _read_pty_win(self, session: _Session) -> None:
        pty = session.pty
        try:
            while True:
                try:
                    chunk = pty.read(blocking=True)
                except Exception:
                    break
                if chunk is None:
                    continue
                if isinstance(chunk, str):
                    if not chunk:
                        break
                    data = chunk.encode("utf-8", "replace")
                else:
                    data = bytes(chunk)
                if not data:
                    continue
                self._append(session, data)
        finally:
            session.closed = True

    def _read_pty_posix(self, session: _Session) -> None:
        fd = session.fd
        if fd is None:
            session.closed = True
            return
        try:
            while not session.closed:
                try:
                    data = os.read(fd, 65536)
                except OSError:
                    break
                if not data:
                    break
                self._append(session, data)
        finally:
            session.closed = True

    def _read_pipe(self, session: _Session) -> None:
        stream = session.process.stdout
        if stream is None:
            session.closed = True
            return
        try:
            while True:
                chunk = stream.read(4096)
                if not chunk:
                    break
                self._append(session, chunk)
        finally:
            session.closed = True

    def _session_env(self, shell_id: str, extra: dict[str, str] | None = None) -> dict[str, str]:
        env = dict(self.env)
        if extra:
            env.update({str(key): str(value) for key, value in extra.items()})
        if shell_id == "herdr":
            try:
                from .agent_registry import agent_home
                home = agent_home()
                parts = [str(home), str(home / "node_modules" / ".bin")]
                env["PATH"] = os.pathsep.join(parts + [env.get("PATH", "")])
            except Exception:
                pass
            home = Path.home() / ".tether" / "herdr"
            for name in ("config", "state", "appdata"):
                try:
                    (home / name).mkdir(parents=True, exist_ok=True)
                except OSError:
                    pass
            env.update({"HERDR_HOME": str(home), "XDG_CONFIG_HOME": str(home / "config"),
                        "XDG_STATE_HOME": str(home / "state")})
            if os.name == "nt":
                env["APPDATA"] = str(home / "appdata")
        return env

    def _start_pty(self, command: list[str], shell_id: str, cwd: Path,
                   cols: int, rows: int, extra_env: dict[str, str] | None = None) -> _Session | None:
        if os.name == "nt":
            try:
                from winpty import PTY
            except Exception:
                return None
            pty_command = _windows_pty_command(shell_id, command)
            try:
                pty = PTY(cols, rows)
                cmdline = subprocess.list2cmdline(pty_command[1:])
                child_env = None
                if shell_id == "herdr-codeg":
                    child_env = extra_env or self.env
                elif shell_id == "herdr" or extra_env:
                    child_env = self._session_env(shell_id, extra_env)
                block = None
                if child_env is not None:
                    block = "\0".join(f"{key}={value}" for key, value in
                                      sorted(child_env.items(), key=lambda item: item[0].upper())) + "\0\0"
                if not pty.spawn(pty_command[0], cmdline, cwd=str(cwd), env=block):
                    return None
            except Exception:
                return None
            return _Session(secrets.token_hex(12), str(cwd), shell_id,
                            pty=pty, pty_mode=True, cols=cols, rows=rows)

        try:
            import fcntl
            import pty as pty_module
            import struct
            import termios
        except Exception:
            return None
        try:
            master, slave = pty_module.openpty()
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
            env = self._session_env(shell_id, extra_env)
            env.setdefault("TERM", "xterm-256color")
            env.setdefault("COLORTERM", "truecolor")
            pty_command = _posix_pty_command(command)
            process = subprocess.Popen(pty_command, cwd=str(cwd), env=env,
                                       stdin=slave, stdout=slave, stderr=slave,
                                       start_new_session=True, close_fds=True)
            os.close(slave)
        except Exception:
            return None
        return _Session(secrets.token_hex(12), str(cwd), shell_id,
                        process=process, fd=master, pty_mode=True,
                        cols=cols, rows=rows)

    def _herdr_cli(self, workspace: _HerdrWorkspace, cwd: Path, *arguments: str,
                   allow_empty: bool = False) -> dict[str, Any]:
        try:
            result = subprocess.run(
                [_herdr_binary(), "--session", workspace.name, *arguments],
                cwd=cwd, env=workspace.env, stdin=subprocess.DEVNULL, capture_output=True,
                encoding="utf-8", errors="replace", timeout=3,
                creationflags=NO_WINDOW if os.name == "nt" else 0,
            )
            if allow_empty and result.returncode == 0 and not (result.stdout or result.stderr).strip():
                return {}
            payload = json.loads(result.stdout or result.stderr)
        except (OSError, ValueError, subprocess.TimeoutExpired):
            raise ValueError("Herdr could not control this workspace") from None
        if not isinstance(payload, dict):
            raise ValueError("Invalid Herdr workspace response")
        if (payload.get("error") or {}).get("code") == "server_not_running":
            raise _HerdrServerNotReady()
        data = payload.get("result")
        if result.returncode or not isinstance(data, dict):
            raise ValueError("Herdr could not " + " ".join(arguments[:2]))
        return data

    def _stop_herdr(self, workspace: _HerdrWorkspace, cwd: Path) -> None:
        workspace.stop_events.set()
        if workspace.server.poll() is None:
            try:
                self._herdr_cli(workspace, cwd, "server", "stop", allow_empty=True)
                workspace.server.wait(timeout=3)
            except (ValueError, subprocess.TimeoutExpired):
                self._kill(workspace.server, workspace.server.pid)
        workspace.directory.cleanup()

    def _reload_herdr_config(self, workspace: _HerdrWorkspace, cwd: Path) -> None:
        result = self._herdr_cli(workspace, cwd, "server", "reload-config")
        if result.get("type") != "config_reload" or result.get("status") != "applied":
            diagnostics = result.get("diagnostics")
            detail = diagnostics[0] if isinstance(diagnostics, list) and diagnostics else ""
            raise ValueError(f"Herdr rejected the theme: {detail}" if detail else "Herdr rejected the theme")

    def theme(self, args: dict[str, Any]) -> dict[str, Any]:
        session = self._find(args)
        theme = args.get("herdr_theme")
        section = _herdr_theme_config(theme)
        workspace = session.herdr
        if workspace is None or session.closed:
            raise ValueError("Herdr project workspace is unavailable")
        if not herdr_capabilities()["herdr_theme_reload"]:
            raise ValueError("This Node's Herdr does not support theme reload")
        cwd = Path(session.cwd)
        config = Path(workspace.env["HERDR_CONFIG_PATH"])
        with workspace.lock:
            previous = config.read_text(encoding="utf-8")
            # Tether owns this file. The optional theme is always its final section.
            updated = previous.partition("\n[theme]\n")[0] + section
            temporary = config.with_suffix(".theme-tmp")
            temporary.write_text(updated, encoding="utf-8")
            temporary.replace(config)
            try:
                self._reload_herdr_config(workspace, cwd)
            except ValueError:
                temporary.write_text(previous, encoding="utf-8")
                temporary.replace(config)
                try:
                    self._reload_herdr_config(workspace, cwd)
                except ValueError:
                    pass
                raise
        return {"session_id": session.id, "herdr_theme": theme}

    @staticmethod
    def _add_pending_pane(workspace: _HerdrWorkspace, pane: dict[str, Any], cwd: Path) -> None:
        pane_id = pane.get("pane_id")
        if (pane_id and pane_id not in workspace.handled and pane.get("cwd")
                and Path(pane["cwd"]) == cwd):
            workspace.pending[pane_id] = {"pane_id": pane_id, "tab_id": pane["tab_id"]}

    def _watch_herdr_panes(self, workspace: _HerdrWorkspace, cwd: Path) -> None:
        request = {
            "id": "tether", "method": "events.subscribe",
            "params": {"subscriptions": [{"type": "pane.created"}, {"type": "pane.closed"}]},
        }
        subscribe = (json.dumps(request) + "\n").encode()
        while not workspace.stop_events.is_set() and workspace.server.poll() is None:
            try:
                # Status resolves the named-session endpoint using Herdr's own config rules.
                status = subprocess.run(
                    [_herdr_binary(), "--session", workspace.name, "status", "server", "--json"],
                    cwd=cwd, env=workspace.env, capture_output=True, encoding="utf-8",
                    timeout=3, check=True, creationflags=NO_WINDOW if os.name == "nt" else 0,
                )
                endpoint = json.loads(status.stdout)["socket"]
                with ExitStack() as stack:
                    if os.name == "nt":
                        pipe = stack.enter_context(open("\\\\.\\pipe\\" + endpoint, "r+b", buffering=0))
                        pipe.write(subscribe)
                        stream = stack.enter_context(io.BufferedReader(pipe))
                    else:
                        peer = stack.enter_context(socket.socket(socket.AF_UNIX, socket.SOCK_STREAM))
                        peer.connect(endpoint)
                        peer.sendall(subscribe)
                        stream = stack.enter_context(peer.makefile("rb"))
                    if json.loads(stream.readline()).get("result", {}).get("type") != "subscription_started":
                        raise ValueError("Herdr refused the pane subscription")
                    with workspace.lock:
                        panes = self._herdr_cli(workspace, cwd, "pane", "list")["panes"]
                        workspace.pending.clear()
                        for pane in panes:
                            self._add_pending_pane(workspace, pane, cwd)
                        workspace.events_ready = True
                    for line in stream:
                        event = json.loads(line)
                        if "error" in event:
                            break  # Herdr reports events_lost before disconnecting.
                        data = event.get("data", {})
                        with workspace.lock:
                            if data.get("type") == "pane_created":
                                self._add_pending_pane(workspace, data["pane"], cwd)
                            elif data.get("type") == "pane_closed":
                                workspace.pending.pop(data["pane_id"], None)
            except (OSError, ValueError, KeyError, subprocess.SubprocessError):
                pass
            finally:
                with workspace.lock:
                    workspace.events_ready = False
            workspace.stop_events.wait(0.5)

    def _check_pending_pane(self, workspace: _HerdrWorkspace, cwd: Path, pane_id: str) -> None:
        if not workspace.events_ready or pane_id not in workspace.pending:
            raise ValueError("Herdr pane is no longer waiting for an Agent")
        info = self._herdr_cli(workspace, cwd, "pane", "process-info", "--pane", pane_id)["process_info"]
        shell = info.get("shell_pid")
        processes = info.get("foreground_processes", [])
        if (not shell or not processes or any(process.get("pid") != shell for process in processes)
                or any(process.get("cwd") and Path(process["cwd"]) != cwd for process in processes)):
            raise ValueError("Herdr pane is busy or outside the project directory")
        if os.name == "nt":
            import psutil

            # Herdr's Windows foreground report can omit a console child of PowerShell.
            try:
                has_children = bool(psutil.Process(shell).children())
            except psutil.Error:
                raise ValueError("Herdr pane shell could not be verified") from None
            if has_children:
                raise ValueError("Herdr pane is busy or outside the project directory")

    def start_herdr(self, args: dict[str, Any], cwd: Path, prepare: Callable[[], dict[str, Any]] | None,
                    data_dir: Path) -> dict[str, Any]:
        binary = _herdr_binary()
        if not binary:
            raise ValueError("Herdr is not installed on this node")
        parent = args.get("herdr_session_id")
        pending_id = args.get("pending_pane_id")
        if parent:
            if prepare is None:
                raise ValueError("Choose an Agent before starting a Herdr pane")
            session = self._find({"session_id": parent})
            workspace = session.herdr
            if workspace is None or session.closed or Path(session.cwd) != cwd:
                raise ValueError("Herdr project workspace is unavailable")
            if pending_id:
                with workspace.lock:
                    if pending_id in workspace.starting:
                        raise ValueError("Herdr pane is already starting an Agent")
                    self._check_pending_pane(workspace, cwd, pending_id)
                    workspace.starting.add(pending_id)
                try:
                    with (
                        self._herdr_launcher(workspace.directory.name, prepare(), windows=os.name == "nt") as command,
                        workspace.lock,
                    ):
                        if session.closed:
                            raise ValueError("Herdr project workspace is unavailable")
                        self._check_pending_pane(workspace, cwd, pending_id)
                        # Native line editing for the managed PowerShell and /bin/sh prompts.
                        # Clear before submitting; don't signal the foreground process.
                        clear_keys = ("Escape",) if os.name == "nt" else ("ctrl+e", "ctrl+u")
                        self._herdr_cli(workspace, cwd, "pane", "send-keys", pending_id,
                                        *clear_keys, allow_empty=True)
                        pane_id = self._run_herdr_pane(workspace, cwd, {"pane_id": pending_id}, command,
                                                       close_on_failure=False)
                finally:
                    with workspace.lock:
                        workspace.starting.discard(pending_id)
                return {"session_id": session.id, "pane_id": pane_id, "pty": True}
            with (
                self._herdr_launcher(workspace.directory.name, prepare(), windows=os.name == "nt") as command,
                workspace.lock,
            ):
                if session.closed:
                    raise ValueError("Herdr project workspace is unavailable")
                panes = self._herdr_cli(workspace, cwd, "pane", "list").get("panes")
                focused_pane = next((pane.get("pane_id") for pane in panes
                                     if isinstance(pane, dict) and pane.get("focused") is True), None) \
                    if isinstance(panes, list) else None
                if not isinstance(focused_pane, str) or not focused_pane:
                    raise ValueError("Herdr has no focused pane")
                result = self._herdr_cli(workspace, cwd, "pane", "split", "--pane", focused_pane,
                                         "--direction", "right", "--cwd", str(cwd), "--focus")
                pane_id = self._run_herdr_pane(workspace, cwd, result.get("pane"), command)
            return {"session_id": session.id, "pane_id": pane_id, "pty": True}

        theme = args.get("herdr_theme")
        theme_config = _herdr_theme_config(theme) if "herdr_theme" in args else ""
        capabilities = herdr_capabilities()
        if prepare is None and not capabilities["herdr_empty_workspace"]:
            raise ValueError("Update the target Herdr runtime to use empty workspaces.")
        if theme_config and not capabilities["herdr_theme_reload"]:
            raise ValueError("This Node's Herdr does not support theme configuration")
        directory = tempfile.TemporaryDirectory(prefix="herdr-codeg-", dir=data_dir, ignore_cleanup_errors=True)
        try:
            with ExitStack() as stack:
                command = (stack.enter_context(self._herdr_launcher(directory.name, prepare(), windows=os.name == "nt"))
                           if prepare is not None else None)
                return self._start_herdr_workspace(args, cwd, binary, directory, command, capabilities, theme_config)
        except Exception:
            directory.cleanup()
            raise

    def _start_herdr_workspace(self, args: dict[str, Any], cwd: Path, binary: str,
                               directory: tempfile.TemporaryDirectory, command: str | None,
                               capabilities: dict[str, Any], theme_config: str) -> dict[str, Any]:
        config = Path(directory.name) / "config.toml"
        config.write_text(
            'onboarding = false\n[update]\nmanifest_check = false\n'
            '[session]\nresume_agents_on_restore = false\n'
            + ('[terminal]\ndefault_shell = "powershell.exe"\n' if os.name == "nt"
               else '[terminal]\ndefault_shell = "/bin/sh"\n')
            + theme_config,
            encoding="utf-8",
        )
        env = {**self.env, "HERDR_HOME": directory.name, "HERDR_CONFIG_PATH": str(config)}
        name = "tether-codeg-" + secrets.token_hex(8)
        client_command = [binary, "--session", name]
        try:
            server = subprocess.Popen(
                [*client_command, "server"], cwd=cwd, env=env,
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                creationflags=NO_WINDOW if os.name == "nt" else 0,
            )
        except OSError:
            raise ValueError("Herdr workspace could not start") from None
        workspace = _HerdrWorkspace(name, env, server, directory)
        session = None
        try:
            deadline = time.monotonic() + 4
            while True:
                try:
                    result = self._herdr_cli(workspace, cwd, "workspace", "create",
                                             "--cwd", str(cwd), "--label", cwd.name or str(cwd), "--focus")
                    break
                except ValueError:
                    if time.monotonic() >= deadline or server.poll() is not None:
                        raise ValueError("Herdr workspace did not become ready") from None
                    time.sleep(0.1)
            if theme_config:
                self._reload_herdr_config(workspace, cwd)
            root_pane = result.get("root_pane")
            if command is None:
                pane_id = root_pane.get("pane_id") if isinstance(root_pane, dict) else None
                if not isinstance(pane_id, str) or not pane_id:
                    raise ValueError("Herdr did not return a pane ID")
                # The initial pane list in the watcher enrolls the root just like a new split.
            else:
                pane_id = self._run_herdr_pane(workspace, cwd, root_pane, command)
            cols, rows = self._size(args)
            session = self._start_pty(client_command, "herdr-codeg", cwd, cols, rows, env)
            if session is None:
                raise ValueError("Herdr requires an interactive PTY on the target Node")
            session.herdr = workspace
            self._register_session(session)
            if capabilities["herdr_pending_panes"]:
                threading.Thread(target=self._watch_herdr_panes, args=(workspace, cwd), daemon=True).start()
        except Exception:
            self._stop_herdr(workspace, cwd)
            raise
        response = {**self._session_response(session, binary), "pane_id": pane_id}
        if theme_config:
            response["herdr_theme"] = args["herdr_theme"]
        return response

    @staticmethod
    @contextmanager
    def _herdr_launcher(workspace_dir: str, launch: dict[str, Any], *, windows: bool) -> Iterator[str]:
        env: dict[str, str] = {}
        for key, value in launch["env"].items():
            if not _ENV_NAME_RE.fullmatch(key) or "\0" in value:
                raise ValueError("Invalid Herdr launch environment")
            if key.upper() == "CODEG_TOKEN":
                continue
            if windows:
                key = key.upper()
                if key == "PATH":
                    value = _path_join(env.get(key, ""), value)
            env[key] = value

        launches = Path(workspace_dir) / "launches"
        launches.mkdir(mode=0o700, exist_ok=True)
        if windows:
            from .mesh_runtime import MeshRuntimeError, secure_private_directory
            try:
                secure_private_directory(launches)
            except (MeshRuntimeError, OSError, subprocess.SubprocessError):
                raise ValueError("Herdr could not secure the launch directory") from None
        name = secrets.token_hex(16)
        script = launches / (name + (".ps1" if windows else ".sh"))
        claim = launches / (name + ".claimed")
        cwd, cli = launch["cwd"], launch["command"]
        argv = launch.get("argv")
        if windows:
            def quote(value: str) -> str:
                return "'" + re.sub(r"['‘’‚‛]", lambda match: match.group() * 2, value) + "'"

            lines = [f"try {{ [IO.File]::Open({quote(str(claim))}, [IO.FileMode]::CreateNew).Dispose() }} catch {{ exit 1 }}",
                     "Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue",
                     "Remove-Item Env:CODEG_TOKEN -ErrorAction SilentlyContinue"]
            for key, value in env.items():
                encoded = base64.b64encode(value.encode("utf-8")).decode("ascii")
                decoded = f"[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{encoded}'))"
                if key == "PATH":
                    lines.extend([
                        "$seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)",
                        f"$env:Path = (({decoded} + ';' + $env:Path) -split ';' | "
                        "Where-Object { $_ -and $seen.Add($_) }) -join ';'",
                    ])
                else:
                    assignment = f"[Environment]::SetEnvironmentVariable('{key}', {decoded})"
                    if key in _WINDOWS_INHERITED_ENV:
                        assignment = f"if (-not [Environment]::GetEnvironmentVariable('{key}')) {{ {assignment} }}"
                    lines.append(assignment)
            lines.append(f"Set-Location -LiteralPath {quote(cwd)} -ErrorAction Stop")
            if argv:
                # Pass one exact CreateProcess command line without PowerShell
                # or cmd.exe interpreting any of the session instructions.
                arguments = subprocess.list2cmdline(argv[1:])
                encoded = base64.b64encode(arguments.encode("utf-8")).decode("ascii")
                lines.extend((
                    "$ErrorActionPreference = 'Stop'",
                    "$launch = New-Object Diagnostics.ProcessStartInfo",
                    f"$launch.FileName = {quote(argv[0])}",
                    f"$launch.WorkingDirectory = {quote(cwd)}",
                    f"$launch.Arguments = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{encoded}'))",
                    "$launch.UseShellExecute = $false",
                    "$child = [Diagnostics.Process]::Start($launch)",
                    "$child.WaitForExit()",
                    "exit $child.ExitCode",
                ))
            else:
                lines.extend((f"& {quote(cli)}", "exit $LASTEXITCODE"))
            command = f"powershell.exe -NoProfile -ExecutionPolicy Bypass -File {quote(str(script))}"
        else:
            def quote(value: str) -> str:
                return "'" + value.replace("'", "'\"'\"'") + "'"

            lines = ["{", f"mkdir -- {quote(str(claim))} 2>/dev/null || exit 1",
                     'rm -f -- "$0" || exit 1', "unset CODEG_TOKEN"]
            lines.extend(f"export {key}={quote(value)}" for key, value in env.items())
            invocation = " ".join(quote(part) for part in (argv or [cli]))
            lines.extend((f"cd -- {quote(cwd)} || exit 1", f"exec {invocation}", "}"))
            command = f"/bin/sh {quote(str(script))}"

        fd = os.open(script, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            with os.fdopen(fd, "w", encoding="utf-8-sig" if windows else "utf-8", newline="\n") as stream:
                stream.write("\n".join(lines) + "\n")
            yield command
        except Exception:
            with suppress(OSError):
                script.unlink(missing_ok=True)
            if windows:
                with suppress(OSError):
                    claim.unlink(missing_ok=True)
            else:
                with suppress(OSError):
                    claim.rmdir()
            raise

    def _run_herdr_pane(self, workspace: _HerdrWorkspace, cwd: Path, pane: Any, command: str,
                       *, close_on_failure: bool = True) -> str:
        pane_id = pane.get("pane_id") if isinstance(pane, dict) else None
        if not isinstance(pane_id, str) or not pane_id:
            raise ValueError("Herdr did not return a pane ID")
        workspace.handled.add(pane_id)
        workspace.pending.pop(pane_id, None)
        try:
            self._herdr_cli(workspace, cwd, "pane", "run", pane_id, command, allow_empty=True)
        except ValueError:
            if close_on_failure:
                self._herdr_cli(workspace, cwd, "pane", "close", pane_id, allow_empty=True)
            raise
        return pane_id

    @staticmethod
    def _size(args: dict[str, Any]) -> tuple[int, int]:
        try:
            return (max(2, min(500, int(args.get("cols") or DEFAULT_COLS))),
                    max(1, min(300, int(args.get("rows") or DEFAULT_ROWS))))
        except (TypeError, ValueError):
            return DEFAULT_COLS, DEFAULT_ROWS

    def _register_session(self, session: _Session) -> None:
        target = (self._read_pty_win if os.name == "nt" else self._read_pty_posix) if session.pty_mode else self._read_pipe
        session.reader = threading.Thread(target=target, args=(session,), daemon=True)
        self.sessions[session.id] = session
        session.reader.start()

    @staticmethod
    def _session_response(session: _Session, command: str) -> dict[str, Any]:
        return {"session_id": session.id, "shell": session.shell, "command": command,
                "cwd": session.cwd, "pid": session.pid, "pty": session.pty_mode,
                "cols": session.cols, "rows": session.rows, "user": _current_user(),
                "privileged": _is_privileged()}

    def start(self, args: dict[str, Any]) -> dict[str, Any]:
        requested_cwd = args.get("cwd")
        cwd = Path(str(requested_cwd or self.cwd)).expanduser()
        runtime_agent_type = args.get("runtime_agent_type")
        runtime_agent_env = args.get("_runtime_agent_env")
        runtime_agent_start = runtime_agent_type is not None or "_runtime_agent_env" in args
        if runtime_agent_start and (not requested_cwd or not cwd.is_dir()):
            raise ValueError("Agent project directory is unavailable")
        if args.get("herdr_project") is True and args.get("shell") == "herdr" and (not requested_cwd or not cwd.is_dir()):
            raise ValueError("Herdr project directory is unavailable")
        if not cwd.is_dir():
            fallback = Path(self.cwd).expanduser()
            cwd = fallback if fallback.is_dir() else Path.home()
        if not cwd.is_dir():
            raise ValueError("terminal cwd is not a directory")
        raw_command = args.get("command")
        if runtime_agent_start:
            if (not isinstance(runtime_agent_type, str) or runtime_agent_type not in RUNTIME_AGENT_CLI_ALIASES
                    or args.get("shell") != "agent" or not isinstance(raw_command, list)
                    or not raw_command or not all(isinstance(item, str) for item in raw_command)
                    or not isinstance(runtime_agent_env, dict)
                    or any(not isinstance(key, str) or not _ENV_NAME_RE.fullmatch(key)
                           or not isinstance(value, str) for key, value in runtime_agent_env.items())
                    or any(key in args for key in ("agent", "env", "herdr_agent_type", "herdr_project",
                                                   "_herdr_agent_env"))):
                raise ValueError("invalid runtime agent start request")
        if isinstance(raw_command, list) and raw_command and all(isinstance(item, str) for item in raw_command):
            shell_id, command = "agent", list(raw_command)
        else:
            shell_id, command = self._resolve_shell(args.get("shell"))
        cols, rows = self._size(args)
        raw_env = args.get("env")
        extra_env = {str(k): str(v) for k, v in raw_env.items()} if isinstance(raw_env, dict) else None
        if runtime_agent_start:
            extra_env = dict(runtime_agent_env)
        if args.get("herdr_project") is True:
            command, extra_env = _herdr_project_launch(shell_id, command, cwd, extra_env,
                                                       windows=os.name == "nt")
        session = self._start_pty(command, shell_id, cwd, cols, rows, extra_env)
        if session is None:
            kwargs: dict[str, Any] = {
                "cwd": str(cwd),
                "env": self._session_env(shell_id, extra_env),
                "stdin": subprocess.PIPE,
                "stdout": subprocess.PIPE,
                "stderr": subprocess.STDOUT,
                "bufsize": 0,
            }
            if os.name == "nt":
                kwargs["creationflags"] = NO_WINDOW
            else:
                kwargs["start_new_session"] = True
            process = subprocess.Popen(command, **kwargs)
            session = _Session(secrets.token_hex(12), str(cwd), shell_id,
                               process=process, cols=cols, rows=rows)
        self._register_session(session)
        return self._session_response(session, command[0])

    def _find(self, args: dict[str, Any]) -> _Session:
        session = self.sessions.get(str(args.get("session_id") or ""))
        if args.get("herdr_only") and (session is None or session.herdr is None):
            raise ValueError("Herdr session not found")
        if session is None:
            raise ValueError("terminal session not found")
        return session

    def _is_alive(self, session: _Session) -> bool:
        if session.closed:
            return False
        if session.pty is not None:
            try:
                return bool(session.pty.isalive())
            except Exception:
                return False
        if session.process is not None:
            return session.process.poll() is None
        return False

    def write(self, args: dict[str, Any]) -> dict[str, Any]:
        session = self._find(args)
        try:
            data = base64.b64decode(str(args.get("data") or ""), validate=True)
        except (ValueError, TypeError):
            raise ValueError("terminal input must be base64") from None
        if session.closed or not self._is_alive(session):
            raise ValueError("terminal session is closed")
        if session.pty is not None:
            try:
                count = session.pty.write(data.decode("utf-8", "replace"))
            except Exception as exc:
                raise ValueError("terminal session is closed") from exc
            return {"session_id": session.id, "written": int(count or 0)}
        if session.fd is not None:
            try:
                count = os.write(session.fd, data)
            except OSError as exc:
                raise ValueError("terminal session is closed") from exc
            return {"session_id": session.id, "written": count}
        if session.process is None or session.process.stdin is None:
            raise ValueError("terminal session is closed")
        try:
            session.process.stdin.write(data)
            session.process.stdin.flush()
        except (OSError, ValueError) as exc:
            raise ValueError("terminal session is closed") from exc
        return {"session_id": session.id, "written": len(data)}

    def resize(self, args: dict[str, Any]) -> dict[str, Any]:
        session = self._find(args)
        try:
            cols = int(args.get("cols") or 0)
            rows = int(args.get("rows") or 0)
        except (TypeError, ValueError):
            raise ValueError("terminal size is invalid") from None
        if cols < 2 or cols > 500 or rows < 1 or rows > 300:
            raise ValueError("terminal size is invalid")
        if not self._is_alive(session):
            raise ValueError("terminal session is closed")
        if session.pty is not None:
            try:
                session.pty.set_size(cols, rows)
            except Exception as exc:
                raise ValueError("terminal resize failed") from exc
        elif session.fd is not None:
            try:
                import fcntl
                import struct
                import termios
                fcntl.ioctl(session.fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
            except Exception as exc:
                raise ValueError("terminal resize failed") from exc
        session.cols, session.rows = cols, rows
        return {"session_id": session.id, "cols": cols, "rows": rows}

    def poll(self, args: dict[str, Any]) -> dict[str, Any]:
        session = self._find(args)
        try:
            since = max(0, int(args.get("since") or 0))
        except (TypeError, ValueError):
            since = 0
        with session.lock:
            base = session.total - len(session.buffer)
            reset = since < base
            if reset:
                since = base
            start = since - base
            data = bytes(session.buffer[start:start + MAX_POLL])
            next_offset = since + len(data)
            total = session.total
        exit_code = None
        if session.pty is not None:
            try:
                exit_code = session.pty.get_exitstatus()
            except Exception:
                exit_code = None
        elif session.process is not None:
            exit_code = session.process.poll()
        closed = session.closed or not self._is_alive(session)
        if closed:
            session.closed = True
        frame = {
            "session_id": session.id,
            "data": base64.b64encode(data).decode("ascii"),
            "next": next_offset,
            "total": total,
            "reset": reset,
            "closed": closed,
            "exit_code": exit_code,
        }
        if session.herdr:
            with session.herdr.lock:
                frame["pending_panes"] = list(session.herdr.pending.values()) \
                    if session.herdr.events_ready and not closed else []
        return frame

    def stop(self, args: dict[str, Any]) -> dict[str, Any]:
        session = self._find(args)
        if session.herdr and "pane_id" in args:
            pane_id = args.get("pane_id")
            if not isinstance(pane_id, str) or not pane_id:
                raise ValueError("invalid Herdr pane ID")
            with session.herdr.lock:
                if args.get("cancel_pending") is True:
                    if pane_id in session.herdr.pending:
                        session.herdr.handled.add(pane_id)
                        session.herdr.pending.pop(pane_id)
                    return {"session_id": session.id, "pane_id": pane_id, "cancelled": True}
                self._herdr_cli(session.herdr, Path(session.cwd), "pane", "close", pane_id, allow_empty=True)
                session.herdr.pending.pop(pane_id, None)
            return {"session_id": session.id, "pane_id": pane_id, "stopped": True}
        self.sessions.pop(session.id, None)
        session.closed = True
        if session.pty is not None:
            try:
                session.pty.cancel_io()
            except Exception:
                pass
        # On macOS close(master) waits for a concurrent read(master). Stop
        # the writers first so the reader gets EOF before closing the master.
        self._kill(session.process, session.pid)
        if session.fd is not None:
            fd = session.fd
            session.fd = None
            try:
                os.close(fd)
            except OSError:
                pass
        if session.herdr:
            with session.herdr.lock:
                self._stop_herdr(session.herdr, Path(session.cwd))
        return {"session_id": session.id, "stopped": True}

    @staticmethod
    def _kill(process: subprocess.Popen[bytes] | None, pid: int | None) -> None:
        if pid:
            try:
                import psutil
                root = psutil.Process(pid)
                for child in root.children(recursive=True):
                    try:
                        child.kill()
                    except (psutil.Error, OSError):
                        pass
                try:
                    root.kill()
                except (psutil.Error, OSError):
                    pass
            except Exception:
                pass
        if process is not None:
            try:
                process.kill()
            except OSError:
                pass
            try:
                process.wait(timeout=5)
            except Exception:
                pass
        elif pid and os.name != "nt":
            try:
                os.killpg(pid, signal.SIGKILL)
            except OSError:
                pass

    def dispatch(self, action: str, args: dict[str, Any]) -> Any:
        if action == "shells":
            shells = self.shells()
            return {"shells": shells, "default": self.default_shell_id(),
                    "herdr_codeg_panes": int(any(item["id"] == "herdr" and item["available"]
                                                 for item in shells)),
                    "runtime_agent_start": True, **herdr_capabilities()}
        handler = getattr(self, action, None)
        if action not in {"start", "write", "poll", "resize", "stop", "theme"} or not callable(handler):
            raise ValueError("unsupported terminal action")
        return handler(args)
