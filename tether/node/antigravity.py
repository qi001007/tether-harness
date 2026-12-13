"""Locate the target's Google Antigravity CLI, IDE and legacy ACP server."""

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from sys import platform


INSTALL_GUIDE = "https://antigravity.google/docs/cli/tutorial/"
WINDOWS_IDE_NAMES = (("Antigravity", "Antigravity.exe"), ("Antigravity IDE", "Antigravity IDE.exe"))


def _executable(path: str | Path | None) -> str:
    if not path:
        return ""
    try:
        file = Path(path).expanduser()
        if file.is_absolute() and file.is_file() and (os.name == "nt" or os.access(file, os.X_OK)):
            return str(file)
    except (OSError, ValueError):
        pass
    return ""


def is_antigravity_cli(path: str) -> bool:
    return Path(path).name.casefold() in {"agy", "agy.exe"}


def antigravity_login_arguments(executable: str, env: dict[str, str], *, allow_local_browser: bool) -> list[str]:
    """Use the CLI's browserless sign-in when its help advertises it."""
    try:
        help_result = subprocess.run(
            [executable, "login", "--help"], env=env, stdin=subprocess.DEVNULL,
            capture_output=True, encoding="utf-8", errors="replace", timeout=5,
            creationflags=0x08000000 if os.name == "nt" else 0,
        )
    except (OSError, subprocess.TimeoutExpired):
        raise ValueError("无法检查目标 Antigravity CLI 的登录能力。") from None
    if help_result.returncode == 0 and re.search(r"(?m)^[ \t]*--no-browser(?:\s|$)", help_result.stdout + help_result.stderr):
        return ["login", "--no-browser"]
    if not allow_local_browser:
        reply = _acp_probe(executable, env)
        result = reply.get("result")
        methods = result.get("authMethods") if isinstance(result, dict) else None
        if not isinstance(methods, list) or not any(
            isinstance(method, dict) and method.get("id") == "terminal-login"
            and method.get("type") == "terminal" and method.get("args") == ["--login"]
            for method in methods
        ):
            raise ValueError("目标 Antigravity CLI 未提供终端验证码登录，请在目标设备登录或更新 CLI。")
    return ["acp", "--login"]


def _acp_probe(executable: str, env: dict[str, str], cwd: Path | None = None) -> dict:
    """Query advertised login methods, or check cached auth without starting a chat."""
    requests = [
        {"jsonrpc": "2.0", "id": 1, "method": "initialize",
         "params": {"protocolVersion": 1, "clientCapabilities": {"terminal": True, "auth": {"terminal": True}},
                    "clientInfo": {"name": "Tether", "version": "1"}}},
    ]
    if cwd is not None:
        requests.append({"jsonrpc": "2.0", "id": 2, "method": "session/list", "params": {"cwd": str(cwd)}})
    try:
        result = subprocess.run(
            [executable, "acp", "--disable-telemetry", "--log-file", os.devnull],
            cwd=cwd, env=env, input="".join(json.dumps(request) + "\n" for request in requests),
            capture_output=True, encoding="utf-8", errors="replace", timeout=5,
            creationflags=0x08000000 if os.name == "nt" else 0,
        )
        for line in result.stdout.splitlines():
            try:
                reply = json.loads(line)
            except ValueError:
                continue
            if isinstance(reply, dict) and reply.get("id") == requests[-1]["id"]:
                return reply
    except (OSError, subprocess.TimeoutExpired):
        pass
    return {}


def antigravity_account_state(executable: str, cwd: Path, env: dict[str, str]) -> str:
    reply = _acp_probe(executable, env, cwd)
    error = reply.get("error")
    if (isinstance(error, dict) and error.get("code") == -32000
            and "authentication required" in str(error.get("message", "")).casefold()):
        return "logged_out"
    response = reply.get("result")
    if isinstance(response, dict) and isinstance(response.get("sessions"), list):
        if env.get("GEMINI_API_KEY") or env.get("AGY_ADC_AUTH", "").lower() == "true":
            return "configured"
        return "logged_in"
    return "unknown"


def detect_antigravity(selected: str = "", legacy_acp: str = "") -> dict[str, str]:
    home = Path.home()
    if platform == "win32":
        local = Path(os.environ.get("LOCALAPPDATA") or home / "AppData" / "Local")
        cli_dir = local / "agy" / "bin"
        cli_default = cli_dir / "agy.exe"
        ide_roots = [local / "Programs"]
        ide_roots.extend(Path(value) for key in ("ProgramFiles", "ProgramFiles(x86)")
                         if (value := os.environ.get(key)))
        ide_candidates = [root / folder / program for root in ide_roots
                          for folder, program in WINDOWS_IDE_NAMES]
    else:
        cli_dir = home / ".local" / "bin"
        cli_default = cli_dir / "agy"
        if platform == "darwin":
            ide_candidates = [root / "Antigravity.app" / "Contents" / "MacOS" / name
                              for root in (home / "Applications", Path("/Applications"))
                              for name in ("Antigravity", "Electron")]
        else:
            ide_candidates = [shutil.which("antigravity"), Path("/usr/share/antigravity/antigravity")]

    configured = selected or os.environ.get("TETHER_CODEG_ANTIGRAVITY_CLI", "")
    cli = (_executable(configured) if is_antigravity_cli(configured) else "")
    cli = cli or _executable(shutil.which("agy")) or _executable(cli_default)
    return {
        "cli_path": cli,
        "ide_path": next((found for candidate in ide_candidates if (found := _executable(candidate))), ""),
        "legacy_acp_path": _executable(legacy_acp or shutil.which("agy_acp_server")),
        "install_dir": str(cli_dir),
    }
