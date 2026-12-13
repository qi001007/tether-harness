"""Per-node agent catalog: detected CLIs plus user-registered entries.

Detection never installs anything. A user can override a built-in command or
register an agent that is not on PATH; the record is stored under the node's
data directory so it survives restarts.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import time
from functools import partial
from pathlib import Path
from sys import platform
from typing import Any, Callable

from .acp import EXECUTABLE_SUFFIXES, resolve_executable
from .agent_installation import (
    ADAPTERS, IDES, cli_launch_environment, desktop_codex_binaries, detect_ide, executable_file, install_bin_dirs,
    matches_cli_name, windows_app_path,
)
from .agent_shortcuts import read_agent_shortcuts
from .antigravity import INSTALL_GUIDE, detect_antigravity, is_antigravity_cli

NO_WINDOW = 0x08000000
CACHE_TTL = 30.0
INSTALL_TIMEOUT = 600.0
KINDS = ("app-server", "acp", "web", "cli")

# Codeg's built-in list (https://github.com/xintaofei/codeg, Apache-2.0) plus
# DeepSeek Harness and GitHub Copilot CLI. `install` is only used for explicit
# user actions; detection never installs anything on its own.
BUILTINS: tuple[dict[str, Any], ...] = (
    {"id": "claude", "name": "Claude Code", "commands": ("claude",), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "claude", "color": "#c2410c",
     "install": {"kind": "npm", "package": "@anthropic-ai/claude-code"}},
    {"id": "codex", "name": "Codex", "commands": ("codex",), "kind": "app-server",
     "transports": ("app-server", "acp", "terminal"), "icon": "codex", "color": "#111827",
     "install": {"kind": "npm", "package": "@openai/codex"}},
    {"id": "opencode", "name": "OpenCode", "commands": ("opencode",), "kind": "web",
     "transports": ("web", "acp", "terminal"), "icon": "opencode", "color": "#0f766e",
     "install": {"kind": "npm", "package": "opencode-ai"}},
    {"id": "gemini", "name": "Gemini CLI", "commands": ("gemini",), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "gemini", "color": "#2563eb",
     "install": {"kind": "npm", "package": "@google/gemini-cli"}},
    {"id": "openclaw", "name": "OpenClaw", "commands": ("openclaw",), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "openclaw", "color": "#b91c1c",
     "install": {"kind": "npm", "package": "openclaw"}},
    {"id": "cline", "name": "Cline", "commands": ("cline",), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "cline", "color": "#1f2937",
     "install": {"kind": "npm", "package": "cline"}},
    {"id": "hermes", "name": "Hermes Agent", "commands": ("hermes",), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "hermes", "color": "#7c3aed",
     "install": {"kind": "npm", "package": "hermes-agent"}},
    {"id": "codebuddy", "name": "CodeBuddy", "commands": ("codebuddy",), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "codebuddy", "color": "#0891b2",
     "install": {"kind": "npm", "package": "@tencent-ai/codebuddy-code"}},
    {"id": "kimi", "name": "Kimi Code", "commands": ("kimi",), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "kimi", "color": "#be185d",
     "install": {"kind": "npm", "package": "@moonshot-ai/kimi-code"}},
    {"id": "pi", "name": "Pi", "commands": ("pi",), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "pi", "color": "#4d7c0f",
     "install": {"kind": "system", "url": "https://github.com/badlogic/pi-mono"}},
    {"id": "grok", "name": "Grok", "commands": ("grok",), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "grok", "color": "#0f172a",
     "install": {"kind": "npm", "package": "@xai-official/grok"}},
    {"id": "cursor", "name": "Cursor Agent", "commands": ("cursor-agent",), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "cursor", "color": "#0f172a",
     "install": {"kind": "system", "url": "https://cursor.com/cli"}},
    {"id": "dsh", "name": "DeepSeek Harness", "commands": ("dsh", "dsh-cli"), "kind": "web",
     "transports": ("workbench",), "icon": "dsh", "color": "#1d4ed8",
     "install": {"kind": "system", "url": "https://deepseek.com/harness"}},
    {"id": "qoder", "name": "Qoder", "commands": ("qodercli", "qoderclicn", "qoder", "qoder-cli"), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "qoder", "color": "#7c3aed",
     "install": {"kind": "npm", "package": "@qoder-ai/qodercli"}},
    {"id": "antigravity", "name": "Google Antigravity", "commands": ("agy_acp_server",), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "antigravity", "color": "#4285f4",
     "install": {"kind": "system", "url": INSTALL_GUIDE}},
    {"id": "kiro", "name": "Kiro CLI", "commands": ("kiro-cli",), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "kiro", "color": "#6d28d9",
     "install": {"kind": "system", "url": "https://kiro.dev"}},
    {"id": "zcode", "name": "ZCode", "commands": ("zcode",), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "zcode", "color": "#0f766e",
     "install": {"kind": "system", "url": "https://zcode.z.ai"}},
    {"id": "trae", "name": "TRAE CLI", "commands": ("traecli", "trae"), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "trae", "color": "#2563eb",
     "install": {"kind": "system", "url": "https://trae.ai"}},
    {"id": "command-code", "name": "Command Code", "commands": ("command-code",), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "command-code", "color": "#111827",
     "install": {"kind": "npm", "package": "command-code"}},
    {"id": "minimax", "name": "MiniMax Code", "commands": ("mcode",), "kind": "acp",
     "transports": ("acp", "terminal"), "icon": "minimax", "color": "#dc2626",
     "install": {"kind": "system", "url": "https://www.minimaxi.com"}},
    {"id": "copilot", "name": "GitHub Copilot CLI", "commands": ("copilot",), "kind": "cli",
     "transports": ("terminal",), "icon": "copilot", "color": "#0891b2",
     "install": {"kind": "npm", "package": "@github/copilot"}},
)

COLORS = ("#2563eb", "#d97706", "#7c3aed", "#0f766e", "#c2410c", "#0891b2", "#be185d", "#111827")
_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
LOGIN_MODES = {agent_id: agent_id for agent_id in ("codex", "qoder", "dsh", "antigravity")}
LOGIN_HINTS = {"copilot": "copilot_cli", "zcode": "zcode_vendor"}


def selectable_cli_names(spec: dict[str, Any]) -> list[str]:
    agent_id = spec["id"]
    if agent_id == "dsh":
        return []
    if agent_id == "antigravity":
        return ["agy.exe" if os.name == "nt" else "agy"]
    suffixes = EXECUTABLE_SUFFIXES if os.name == "nt" else ("",)
    return [name + suffix for name in spec["commands"] for suffix in suffixes]


def _ensure_user_path(home: Path) -> None:
    if os.name != "nt":
        return
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Environment", 0,
                            winreg.KEY_READ | winreg.KEY_SET_VALUE) as key:
            try:
                current, _ = winreg.QueryValueEx(key, "Path")
            except FileNotFoundError:
                current = ""
            parts = [item for item in str(current).split(";") if item.strip()]
            if str(home) in parts:
                return
            backup = Path.home() / ".tether" / "env-path-backup.txt"
            try:
                if not backup.exists():
                    backup.parent.mkdir(parents=True, exist_ok=True)
                    backup.write_text(str(current), encoding="utf-8")
            except OSError:
                pass
            updated = ";".join(parts + [str(home)])
            winreg.SetValueEx(key, "Path", 0, winreg.REG_EXPAND_SZ, updated)
    except OSError:
        return


def agent_home() -> Path:
    raw = str(os.environ.get("TETHER_AGENT_HOME") or "").strip()
    if raw:
        return Path(raw).expanduser()
    return Path("D:/Tether/agents") if os.name == "nt" else Path("/opt/tether/agents")


def resolve_agent_executable(name: str, *, directories: tuple[Path, ...] | None = None,
                             exclude: str = "") -> str:
    """Check PATH and standard install directories for this exact command."""
    def usable(candidate: Path) -> bool:
        return executable_file(candidate) and not _same_path(str(candidate), exclude)

    found = resolve_executable(name)
    if found and usable(path := Path(found)):
        return str(path)
    suffixes = EXECUTABLE_SUFFIXES if os.name == "nt" else ("",)
    if found and _same_path(found, exclude):
        # An IDE can share the command name with its CLI and appear earlier on PATH.
        for folder in os.environ.get("PATH", "").split(os.pathsep):
            for suffix in suffixes:
                candidate = Path(folder) / (name + suffix)
                if usable(candidate):
                    return str(candidate)
    home = agent_home().absolute()
    roots = (home, home / "bin", home / "node_modules" / ".bin")
    roots += install_bin_dirs() if directories is None else directories
    for root in roots:
        for suffix in suffixes:
            candidate = root / (name + suffix)
            if usable(candidate):
                return str(candidate)
    # Microsoft Copilot also registers a desktop application under this name.
    registered = windows_app_path(name + ".exe") if os.name == "nt" and name != "copilot" else ""
    return registered if registered and usable(Path(registered)) else ""


def _same_path(path: str, other: str) -> bool:
    return bool(path and other and os.path.normcase(os.path.realpath(path)) == os.path.normcase(os.path.realpath(other)))


class AgentRegistry:
    def __init__(self, data_dir: Path) -> None:
        self.path = Path(data_dir) / "agents.json"
        self.lock = threading.Lock()
        self._cache: dict[str, Any] | None = None
        self._cache_at = 0.0

    def _load(self) -> dict[str, Any]:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        agents = data.get("agents") if isinstance(data, dict) else None
        return agents if isinstance(agents, dict) else {}

    def _save(self, agents: dict[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temp = self.path.with_suffix(".tmp")
        temp.write_text(json.dumps({"schema": 1, "agents": agents}, ensure_ascii=False, indent=2) + "\n",
                        encoding="utf-8")
        os.replace(temp, self.path)

    def _install_info(self, spec: dict[str, Any]) -> dict[str, Any]:
        return dict(spec.get("install") or {})

    def _installation(self, spec: dict[str, Any], entry: dict[str, Any], shortcut: dict[str, str],
                      find_cli: Callable[[str], str]) -> dict[str, Any]:
        agent_id = spec["id"]
        ide = detect_ide(agent_id) or shortcut.get("ide_path", "")
        selected_path = str(entry.get("cli_path") or "")
        configured = selected_path
        if agent_id == "qoder" and not configured and not entry.get("command"):
            selected = os.environ.get("TETHER_CODEG_QODER_CLI", "").strip()
            if Path(selected).is_absolute():
                configured = selected
            elif selected in spec["commands"]:
                configured = find_cli(selected)
        manual = str(entry.get("command") or "")
        if manual and not configured:
            manual = (find_cli(manual, exclude=ide) if Path(manual).name == manual else resolve_executable(manual)) or manual
        paths = (configured or manual,) if configured or manual else (
            find_cli(name, exclude=ide) for name in spec["commands"]
        )
        cli = next((path for path in paths if path and executable_file(Path(path))
                    and not _same_path(path, ide)
                    and not matches_cli_name(Path(path), ADAPTERS.get(agent_id, ()))), "")
        if not (cli or configured or manual):
            cli = shortcut.get("cli_path", "")
        if agent_id == "codex" and not (cli or configured or manual):
            cli = next((str(path) for path in sorted(desktop_codex_binaries()) if executable_file(path)), "")
        adapter = next((path for name in ADAPTERS.get(agent_id, ())
                        if (path := find_cli(name))), "")
        if manual and matches_cli_name(Path(manual), ADAPTERS.get(agent_id, ())) and executable_file(Path(manual)):
            adapter = manual
        command_name = Path(cli).stem if os.name == "nt" else Path(cli).name
        on_path = _same_path(cli, resolve_executable(command_name)) if cli else False
        return {"cli_path": cli, "ide_path": ide, "adapter_path": adapter, "configurable": agent_id != "dsh",
                "cli_names": selectable_cli_names(spec), "selected": bool(selected_path),
                "selected_path": selected_path, "on_path": on_path}

    def _detected(self, spec: dict[str, Any], entry: dict[str, Any], shortcut: dict[str, str],
                  find_cli: Callable[[str], str]) -> dict[str, Any]:
        installation = self._installation(spec, entry, shortcut, find_cli)
        path = installation["cli_path"]
        record = {
            "id": spec["id"], "name": spec["name"], "kind": spec["kind"],
            "command": path, "args": [str(item) for item in (spec.get("args") or [])],
            "enabled": True, "source": "overridden" if entry.get("cli_path") else "detected" if path else "builtin",
            "cwd": "", "env": {}, "icon": spec.get("icon") or spec["id"],
            "color": spec.get("color") or COLORS[0],
            "transports": list(spec["transports"]), "available": bool(path), "version": "",
            "install": self._install_info(spec), "installation": installation,
        }
        return record

    def _antigravity_record(self, spec: dict[str, Any], entry: dict[str, Any], shortcut: dict[str, str],
                            find_cli: Callable[[str], str]) -> dict[str, Any]:
        configured = str(entry.get("command") or "")
        selected_path = str(entry.get("cli_path") or entry.get("antigravity_cli_path") or "")
        cli_override = selected_path or (configured if Path(configured).is_absolute()
                                         and is_antigravity_cli(configured) else "")
        legacy = configured if Path(configured).stem.casefold() == "agy_acp_server" else ""
        detail = detect_antigravity(cli_override, legacy or find_cli("agy_acp_server"))
        if cli_override:
            detail["cli_path"] = cli_override if is_antigravity_cli(cli_override) and executable_file(Path(cli_override)) else ""
        elif not detail["cli_path"]:
            detail["cli_path"] = find_cli("agy") or shortcut.get("cli_path", "")
        detail["ide_path"] = detail["ide_path"] or shortcut.get("ide_path", "")
        cli = detail["cli_path"]
        command = cli if cli_override else cli or detail["legacy_acp_path"]
        return {
            **self._manual_record(spec["id"], {
                **entry, "command": command, "name": spec["name"], "kind": "acp",
                "icon": spec["icon"], "color": spec["color"]
            }),
            "args": ["acp"] if cli else [],
            "terminal_args": [],
            "transports": ["acp", "terminal"] if cli else ["acp"],
            "source": "overridden" if cli_override else "detected" if command else "builtin",
            "install": self._install_info(spec),
            "antigravity": detail,
            "installation": {
                "cli_path": cli, "ide_path": detail["ide_path"],
                "adapter_path": detail["legacy_acp_path"], "configurable": True,
                "cli_names": selectable_cli_names(spec), "selected": bool(selected_path),
                "selected_path": selected_path, "on_path": _same_path(cli, resolve_executable("agy")),
            },
        }

    def _manual_record(self, agent_id: str, entry: dict[str, Any]) -> dict[str, Any]:
        command = str(entry.get("command") or "").strip()
        resolved = command
        if command:
            candidate = Path(command)
            resolved = str(candidate) if candidate.is_absolute() and candidate.is_file() else (resolve_executable(command) or command)
        kind = entry.get("kind") if entry.get("kind") in KINDS else "cli"
        transports = ["terminal"]
        if kind == "app-server":
            transports.insert(0, "app-server")
        elif kind == "acp":
            transports.insert(0, "acp")
        elif kind == "web":
            transports.insert(0, "web")
        record = {
            "id": agent_id, "name": str(entry.get("name") or agent_id), "kind": kind,
            "command": resolved, "args": [str(item) for item in (entry.get("args") or [])],
            "enabled": entry.get("enabled") is not False, "source": "manual",
            "cwd": str(entry.get("cwd") or ""), "env": dict(entry.get("env") or {}),
            "icon": str(entry.get("icon") or "bot"), "color": str(entry.get("color") or COLORS[0]),
            "transports": transports,
            "available": bool(resolved and (Path(resolved).is_file() if Path(resolved).is_absolute() else resolve_executable(resolved))),
        }
        record["version"] = ""
        return record

    def catalog(self, force: bool = False) -> dict[str, Any]:
        with self.lock:
            now = time.time()
            if self._cache is not None and not force and now - self._cache_at < CACHE_TTL:
                return self._cache
            configured = self._load()
            shortcuts = read_agent_shortcuts(BUILTINS, IDES)
            find_cli = partial(resolve_agent_executable, directories=install_bin_dirs())
            records: list[dict[str, Any]] = []
            seen: set[str] = set()
            for spec in BUILTINS:
                shortcut = shortcuts.get(spec["id"], {})
                entry = configured.get(spec["id"]) if isinstance(configured.get(spec["id"]), dict) else None
                if spec["id"] == "antigravity":
                    record = self._antigravity_record(spec, entry or {}, shortcut, find_cli)
                elif entry is not None and entry.get("command"):
                    record = self._manual_record(spec["id"], entry)
                    record["name"] = str(entry.get("name") or spec["name"])
                    record["source"] = "overridden"
                    record["install"] = self._install_info(spec)
                    record["installation"] = self._installation(spec, entry, shortcut, find_cli)
                    installation = record["installation"]
                    command = installation["cli_path"]
                    if not command and not installation["selected"] and _same_path(record["command"], installation["adapter_path"]):
                        command = installation["adapter_path"]
                    record.update(command=command, available=bool(command))
                else:
                    record = self._detected(spec, entry or {}, shortcut, find_cli)
                record["login_mode"] = LOGIN_MODES.get(spec["id"],
                    "vendor" if spec["id"] in LOGIN_HINTS else "provider_settings")
                if spec["id"] in LOGIN_HINTS:
                    record["login_hint"] = LOGIN_HINTS[spec["id"]]
                records.append(record)
                seen.add(spec["id"])
            for agent_id, entry in configured.items():
                if agent_id in seen or not isinstance(entry, dict):
                    continue
                records.append(self._manual_record(agent_id, entry))
            records.sort(key=lambda item: (not item["available"], item["name"].lower()))
            payload = {"agents": records, "path": str(self.path), "kinds": list(KINDS),
                       "colors": list(COLORS), "home": str(agent_home()), "platform": platform}
            self._cache = payload
            self._cache_at = now
            return payload

    def get(self, agent_id: str) -> dict[str, Any] | None:
        return next((item for item in self.catalog(force=True)["agents"]
                     if item.get("id") == str(agent_id or "")), None)

    def install(self, agent_id: str) -> dict[str, Any]:
        spec = next((item for item in BUILTINS if item["id"] == str(agent_id or "")), None)
        if spec is None:
            raise ValueError("unknown built-in agent")
        info = self._install_info(spec)
        kind = str(info.get("kind") or "")
        if kind == "system":
            if spec["id"] == "antigravity":
                detail = (self.get("antigravity") or {}).get("antigravity", {})
                if detail.get("cli_path"):
                    return {"ok": True, "installed": True, "action": "reuse", "path": detail["cli_path"]}
            return {"ok": True, "installed": False, "action": "manual",
                    "url": str(info.get("url") or ""),
                    "message": "该 Agent 需要官方安装器，请使用官网安装后刷新"}
        if kind != "npm":
            raise ValueError("this agent has no automatic installer")
        package = str(info.get("package") or "").strip()
        if not package or not re.fullmatch(r"[@a-zA-Z0-9._/-]+", package):
            raise ValueError("invalid install package")
        npm = resolve_executable("npm")
        if not npm:
            raise ValueError("npm is not installed on this node")
        home = agent_home()
        home.mkdir(parents=True, exist_ok=True)
        env = {**os.environ,
               "npm_config_prefix": str(home), "npm_config_cache": str(home / "cache")}
        argv = [npm, "install", "-g", "--prefix", str(home), "--cache", str(home / "cache"),
                "--no-fund", "--no-audit", package]
        if os.name == "nt" and npm.lower().endswith((".cmd", ".bat")):
            argv = ["cmd.exe", "/d", "/s", "/c", subprocess.list2cmdline(argv)]
        kwargs: dict[str, Any] = {
            "stdin": subprocess.DEVNULL, "stdout": subprocess.PIPE, "stderr": subprocess.STDOUT,
            "text": True, "encoding": "utf-8", "errors": "replace", "timeout": INSTALL_TIMEOUT,
            "env": env, "cwd": str(home),
        }
        if os.name == "nt":
            kwargs["creationflags"] = NO_WINDOW
        try:
            result = subprocess.run(argv, **kwargs)
        except subprocess.TimeoutExpired:
            raise ValueError("安装超时") from None
        except OSError as exc:
            raise ValueError("无法运行 npm: " + str(exc)) from None
        output = (result.stdout or "").strip()
        if result.returncode != 0:
            raise ValueError("安装失败：" + output[-600:])
        _ensure_user_path(home)
        self._cache = None
        return {"ok": True, "installed": True, "package": package, "home": str(home),
                "output": output[-600:], "catalog": self.catalog(force=True)}

    def test(self, agent_id: str) -> dict[str, Any]:
        record = self.get(agent_id)
        if not record or not record.get("available") or not record.get("command"):
            raise ValueError("agent is not installed on this node")
        args = record.get("terminal_args", record.get("args")) or []
        argv = [str(record["command"])] + [str(item) for item in args] + ["--version"]
        if os.name == "nt" and argv[0].lower().endswith((".cmd", ".bat")):
            argv = ["cmd.exe", "/d", "/s", "/c", subprocess.list2cmdline(argv)]
        configured = cli_launch_environment(str(record["command"]), os.environ, record.get("env") or {})
        kwargs: dict[str, Any] = {
            "stdin": subprocess.DEVNULL, "stdout": subprocess.PIPE, "stderr": subprocess.STDOUT,
            "text": True, "encoding": "utf-8", "errors": "replace", "timeout": 6,
            "cwd": record.get("cwd") or None, "env": {**os.environ, **configured},
        }
        if os.name == "nt":
            kwargs["creationflags"] = NO_WINDOW
        try:
            result = subprocess.run(argv, **kwargs)
        except subprocess.TimeoutExpired:
            return {"ok": False, "exit": -1, "output": "timeout"}
        except OSError as exc:
            return {"ok": False, "exit": -1, "output": str(exc)}
        output = (result.stdout or "").strip()
        return {"ok": result.returncode == 0, "exit": result.returncode, "output": output[-1200:]}

    def save(self, args: dict[str, Any]) -> dict[str, Any]:
        agent_id = str(args.get("id") or "").strip().lower()
        if not agent_id:
            name = str(args.get("name") or "agent").strip().lower()
            agent_id = re.sub(r"[^a-z0-9]+", "-", name).strip("-")[:48] or "agent"
            base, index = agent_id, 2
            existing = self._load()
            while agent_id in existing and existing[agent_id].get("source") != "manual":
                agent_id = base + "-" + str(index)
                index += 1
        if not _ID_RE.fullmatch(agent_id):
            raise ValueError("agent id must be lowercase letters, digits, dot, dash or underscore")
        name = str(args.get("name") or "").strip()
        command = str(args.get("command") or "").strip()
        if not name or not command:
            raise ValueError("name and command are required")
        selected_kind = args.get("kind")
        if selected_kind is not None and selected_kind not in KINDS:
            raise ValueError("kind must be one of " + ", ".join(KINDS))
        kind = selected_kind or "cli"
        raw_args = args.get("args") or []
        if isinstance(raw_args, str):
            raw_args = [item for item in raw_args.split(" ") if item]
        if not isinstance(raw_args, list) or not all(isinstance(item, str) for item in raw_args):
            raise ValueError("args must be a list of strings")
        raw_env = args.get("env") or {}
        if not isinstance(raw_env, dict):
            raise ValueError("env must be an object")
        env = {}
        for key, value in raw_env.items():
            key = str(key).strip()
            if not key or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,63}", key):
                raise ValueError("env names must be shell identifiers")
            env[key] = str(value)
        cwd = str(args.get("cwd") or "").strip()
        with self.lock:
            configured = self._load()
            previous = configured.get(agent_id)
            configured[agent_id] = {
                "name": name, "command": command, "args": raw_args, "kind": kind,
                "enabled": args.get("enabled") is not False,
                "cwd": cwd, "env": env,
                "icon": str(args.get("icon") or "bot"),
                "color": str(args.get("color") or COLORS[0]),
                "source": "manual",
            }
            if isinstance(previous, dict):
                for key in ("cli_path", "antigravity_cli_path"):
                    if key in previous:
                        configured[agent_id][key] = previous[key]
            self._save(configured)
            self._cache = None
        return self.catalog(force=True)

    def bind_cli(self, agent_id: str, path: Path) -> dict[str, Any]:
        spec = next((item for item in BUILTINS if item["id"] == agent_id), None)
        if spec is None or agent_id == "dsh":
            raise ValueError("This agent does not have a selectable CLI")
        if agent_id == "antigravity":
            if not is_antigravity_cli(str(path)) or not executable_file(path):
                name = "agy.exe" if os.name == "nt" else "agy"
                raise ValueError(f"Select the Google Antigravity executable {name} on the target")
        else:
            ide = detect_ide(agent_id) or read_agent_shortcuts((spec,), IDES).get(agent_id, {}).get("ide_path", "")
            known = matches_cli_name(path, spec["commands"]) and not _same_path(str(path), ide)
            if not known or not executable_file(path):
                names = ", ".join(selectable_cli_names(spec))
                raise ValueError(f"Select an installed {spec['name']} executable on the target ({names})")
        with self.lock:
            configured = self._load()
            record = configured.get(agent_id)
            entry = dict(record) if isinstance(record, dict) else {}
            configured[agent_id] = {**entry, "cli_path": str(path)}
            self._save(configured)
            self._cache = None
        return self.catalog(force=True)

    def bind_antigravity_cli(self, path: Path) -> dict[str, Any]:
        return self.bind_cli("antigravity", path)

    def clear_cli_binding(self, agent_id: str) -> dict[str, Any]:
        if not any(spec["id"] == agent_id and selectable_cli_names(spec) for spec in BUILTINS):
            raise ValueError("This agent does not have a selectable CLI")
        with self.lock:
            configured = self._load()
            entry = configured.get(agent_id)
            if isinstance(entry, dict):
                selected = entry.pop("cli_path", None)
                legacy = entry.pop("antigravity_cli_path", None)
                if selected is not None or legacy is not None:
                    if not entry:
                        configured.pop(agent_id)
                    self._save(configured)
        return self.catalog(force=True)

    def remove(self, agent_id: str) -> dict[str, Any]:
        with self.lock:
            configured = self._load()
            configured.pop(str(agent_id or ""), None)
            self._save(configured)
            self._cache = None
        return self.catalog(force=True)
