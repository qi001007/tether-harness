"""Redacted account state for the agent selected on a target Node."""
from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path
from typing import Any

from .agent_installation import cli_launch_environment, executable_file, matches_cli_name
from .agent_registry import LOGIN_HINTS, LOGIN_MODES
from .antigravity import antigravity_account_state
from .codex_accounts import CodexAppServer, CodexCliMissing, codex_command_override, resolve_codex_command
from .dsh_rpc import DshRpcError
from .gemini_credentials import gemini_key_configured

CODEG_IDS = {
    "claude": "claude_code", "opencode": "open_code", "openclaw": "open_claw",
    "codebuddy": "code_buddy", "kimi": "kimi_code", "dsh": "deepseek",
    "command-code": "command_code", "minimax": "minimax_code", "copilot": "custom:github-copilot-cli",
}
NODE_IDS = {value: key for key, value in CODEG_IDS.items()}
_AGENT_ID = re.compile(r"(?:custom:)?[A-Za-z0-9][A-Za-z0-9._-]{0,95}")
_CREDENTIAL_VARIABLE = re.compile(r"(?:^|_)(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|PERSONAL_ACCESS_TOKEN)$")
_ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")


def _vendor_status(node_id: str, record: dict, config: dict, cwd: Path) -> str:
    probes = {"claude": ("auth", "status", "--json"), "kiro": ("whoami",), "opencode": ("auth", "list")}
    executable = Path(record.get("command") or "")
    expected = "kiro-cli" if node_id == "kiro" else node_id
    if node_id not in probes or not executable_file(executable) or not matches_cli_name(executable, (expected,)):
        return "unknown"
    env = dict(os.environ)
    for key in ("CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "OPENCODE_CONFIG"):
        if isinstance(config.get(key), str) and config[key]:
            env[key] = config[key]
    env.update(cli_launch_environment(str(executable), env, {}))
    try:
        result = subprocess.run(
            [str(executable), *probes[node_id]], cwd=cwd, env=env,
            stdin=subprocess.DEVNULL, capture_output=True, text=True,
            encoding="utf-8", errors="replace", timeout=5,
            creationflags=0x08000000 if os.name == "nt" else 0,
        )
        output = _ANSI.sub("", result.stdout + result.stderr)
        if node_id == "claude":
            auth = json.loads(result.stdout)
            if isinstance(auth, dict) and type(auth.get("loggedIn")) is bool:
                if not auth["loggedIn"]:
                    return "logged_out"
                return "logged_in" if result.returncode == 0 else "unknown"
        elif node_id == "kiro":
            if result.returncode == 0 and "logged in with" in output.lower():
                return "logged_in"
            if "not logged in" in output.lower():
                return "logged_out"
        elif result.returncode == 0:
            count = re.search(r"\b(\d+)\s+credentials?\b", output, re.IGNORECASE)
            if count and int(count.group(1)):
                return "configured"
    except (OSError, ValueError, subprocess.TimeoutExpired):
        pass
    return "unknown"


def read_agent_account(service: Any, requested: Any) -> dict[str, Any]:
    if not isinstance(requested, str) or not _AGENT_ID.fullmatch(requested):
        raise ValueError("Invalid agent account ID")
    node_id = NODE_IDS.get(requested, requested)
    codeg_id = CODEG_IDS.get(node_id, node_id)
    node = next((item for item in service.agents.catalog()["agents"] if item["id"] == node_id), {})
    if node_id == "antigravity":
        executable = node.get("antigravity", {}).get("cli_path")
        installed = bool(node.get("available") and executable)
        env = {**service._terminal_node_env(), **(node.get("env") or {})} if installed else {}
        state = antigravity_account_state(executable, service.workspace, env) if installed else "not_installed"
        return {"agent_id": requested, "codeg_agent_type": None, "state": state,
                "login_mode": "antigravity", "installed": installed}
    runtime = service.agents_runtime
    runtime_state = runtime._read_state()
    port, token = runtime_state.get("port"), runtime_state.get("token")
    running = bool(port and token and runtime._pid_matches(runtime_state.get("pid") or 0))
    codeg = {}
    if running:
        try:
            agents = runtime._api_post("acp_list_agents", {}, int(port), token, 4)
            if isinstance(agents, dict):
                agents = agents.get("agents")
            if isinstance(agents, list):
                codeg = next((item for item in agents if isinstance(item, dict)
                              and item.get("agent_type") == codeg_id), {})
        except (OSError, ValueError):
            pass
    if not node and not codeg:
        raise ValueError("Agent is not registered on the target")

    config = codeg.get("env")
    config = config if isinstance(config, dict) else {}
    installation = node.get("installation") or {}
    if node_id == "zcode":
        # CodeG's version describes its community ACP adapter. The official app or
        # runtime can be present without providing a standalone terminal launcher.
        zcode_entry = config.get("ZCODE_BIN")
        runtime_installed = False
        if isinstance(zcode_entry, str) and zcode_entry:
            try:
                path = Path(zcode_entry).expanduser()
                runtime_installed = path.is_absolute() and path.is_file()
            except (OSError, ValueError):
                pass
        installed = bool(node.get("available") or installation.get("ide_path") or runtime_installed)
    else:
        installed = bool(node.get("available") or codeg.get("installed_version"))
    codex_command = None
    if node_id == "codex":
        try:
            codex_command = resolve_codex_command(codex_command_override(node))
        except CodexCliMissing:
            pass
        installed = codex_command is not None
    mode = LOGIN_MODES.get(node_id)
    if mode is None:
        mode = "provider_settings" if codeg and node_id not in LOGIN_HINTS else "vendor"
    result = {"agent_id": requested, "codeg_agent_type": codeg_id if codeg else None,
              "state": "unknown" if installed else "not_installed",
              "login_mode": mode, "installed": installed}
    if node_id in LOGIN_HINTS:
        result["login_hint"] = LOGIN_HINTS[node_id]
    if node_id == "codex" and not installed:
        return result
    node_env = node.get("env") if isinstance(node.get("env"), dict) else {}
    configured = installed and (codeg.get("model_provider_id") is not None or any(
        isinstance(key, str) and _CREDENTIAL_VARIABLE.search(key) and isinstance(val, str) and val.strip()
        for key, val in {**node_env, **config}.items()
    ))
    state = "configured" if configured else result["state"]
    try:
        if node_id == "codex" and installed:
            server = CodexAppServer(service.accounts.codex_home, codex_command)
            try:
                server.initialize()
                current = server.account_read().get("account")
            finally:
                server.close()
            if current is None:
                state = "logged_out"
            elif isinstance(current, dict):
                mode = current.get("type")
                state = "logged_in" if mode == "chatgpt" else "configured"
        elif node_id == "qoder" and running:
            current, program, _ = runtime.qoder_login_context()
            if current.get("installed") and not current.get("error"):
                selected = installation.get("selected_path")
                if not selected or (program and os.path.normcase(os.path.realpath(program)) ==
                                    os.path.normcase(os.path.realpath(selected))):
                    result["installed"] = True
                    state = "logged_in" if current["logged_in"] else "logged_out"
        elif node_id == "dsh" and getattr(service, "dsh_account_surface", None):
            instance = service.dsh_account_surface.descriptor_info()
            if instance.get("pid"):
                result["installed"] = True
                current = service._op_dsh_account_status({"instance": instance})
                if current.get("api_key_configured") is True and current.get("state") != "logged_in":
                    result["api_key_configured"] = True
                    state = "configured"
                elif current.get("state") in {"logged_in", "logged_out", "unknown"}:
                    state = current["state"]
        elif node_id == "cursor" and running:
            current = runtime._api_post("acp_cursor_auth_status", {}, int(port), token, 6)
            if not isinstance(current, dict):
                return {**result, "state": state}
            result["installed"] = installed or current.get("installed") is True
            if current.get("credential_verified") is True:
                state = "logged_in"
            elif current.get("credential_verified") is False:
                state = "logged_out"
            elif current.get("installed") is True and current.get("is_authenticated") is False and not current.get("error"):
                state = "logged_out"
            elif current.get("is_authenticated") is True:
                state = "configured"
        elif node_id == "gemini" and gemini_key_configured(codeg):
            state = "configured"
        elif installed:
            observed = _vendor_status(node_id, node, {**node_env, **config}, service.workspace)
            if observed != "unknown":
                state = observed
    except (DshRpcError, OSError, ValueError, RuntimeError):
        pass
    result["state"] = state
    return result
