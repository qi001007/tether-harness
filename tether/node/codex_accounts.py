"""Codex app-server bridge for native account login, switching and usage."""

from __future__ import annotations

import base64
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
from functools import lru_cache
from pathlib import Path
from typing import Any

from .agent_installation import cli_launch_environment
from .agent_registry import resolve_agent_executable

CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0


class CodexCliMissing(RuntimeError):
    pass


def codex_command_override(record: dict[str, Any]) -> str:
    return str(record.get("command") or "") if record.get("source") == "overridden" else ""


def _desktop_codex_binaries() -> list[Path]:
    if os.name == "nt":
        local = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData/Local")
        root = local / "OpenAI/Codex/bin"
        return [path for path in root.glob("*/codex.exe")
                if re.fullmatch(r"[0-9a-f]{8,64}", path.parent.name, re.IGNORECASE)
                and path.resolve().is_relative_to(root.resolve())]
    if sys.platform == "darwin":
        return [root / "Codex.app/Contents/Resources/codex"
                for root in (Path.home() / "Applications", Path("/Applications"))]
    return []


@lru_cache(maxsize=16)
def _codex_version(path: Path, modified_ns: int, size: int) -> tuple[int, ...]:
    try:
        result = subprocess.run(
            [path, "--version"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, encoding="utf-8", errors="replace",
            creationflags=CREATE_NO_WINDOW, timeout=2, check=True,
        )
    except (OSError, subprocess.SubprocessError):
        return ()
    version = re.fullmatch(r"codex-cli (\d+)\.(\d+)\.(\d+)([-+][\w.-]+)?", result.stdout.strip())
    if not version:
        return ()
    return (*map(int, version.groups()[:3]), int(not (version[4] or "").startswith("-")))


def _installed_codex_version(path: Path) -> tuple[int, ...]:
    if os.name == "nt" and path.suffix.lower() != ".exe":
        return ()
    try:
        stat = path.stat()
    except OSError:
        return ()
    return _codex_version(path, stat.st_mtime_ns, stat.st_size)


def _newest_installed_codex(command: Path | None) -> Path | None:
    desktop = [path for path in _desktop_codex_binaries() if path.is_file()]
    if not desktop:
        return command
    if command is not None and command.is_absolute():
        best_version = _installed_codex_version(command)
    else:
        best_version = ()
    for candidate in desktop:
        version = _installed_codex_version(candidate)
        if version > best_version:
            command, best_version = candidate, version
    return command


def resolve_codex_command(executable: str = "") -> list[str]:
    """Preserve an explicit CLI. For automatic selection, use the newest installed Codex."""
    selection = os.environ.get("CODEX_PATH") or os.environ.get("TETHER_CODEX_COMMAND") or executable
    found = shutil.which(selection or "codex")
    if not found and selection and Path(selection).is_absolute() and Path(selection).is_file():
        found = selection
    if not found and not selection:
        found = resolve_agent_executable("codex")
    if not found and not selection and os.name == "nt":
        for candidate in (
            Path.home() / "AppData/Roaming/npm/codex.cmd",
            Path("E:/npm-global/codex.CMD"),
        ):
            if candidate.is_file():
                found = str(candidate)
                break
    path = Path(found) if found else None
    if path and os.name == "nt" and path.suffix.lower() in (".cmd", ".bat"):
        prefix = path.parent
        candidates = [
            prefix / "node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe",
            prefix / "node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe",
        ]
        path = next((candidate for candidate in candidates if candidate.is_file()), path)
    if not selection:
        path = _newest_installed_codex(path)
    if not path:
        raise CodexCliMissing("codex is not installed on this node")
    return [str(path)]


def _b64_json(part: str) -> dict[str, Any]:
    padded = part + "=" * (-len(part) % 4)
    try:
        value = json.loads(base64.urlsafe_b64decode(padded))
    except Exception:
        return {}
    return value if isinstance(value, dict) else {}


def identity(home: Path) -> dict[str, Any]:
    path = Path(home) / "auth.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    tokens = data.get("tokens") if isinstance(data.get("tokens"), dict) else {}
    id_token = str(tokens.get("id_token") or "")
    claims = _b64_json(id_token.split(".")[1]) if id_token.count(".") >= 2 else {}
    auth = claims.get("https://api.openai.com/auth") if isinstance(claims, dict) else {}
    auth = auth if isinstance(auth, dict) else {}
    return {
        "email": claims.get("email") or "",
        "name": claims.get("name") or "",
        "plan": auth.get("chatgpt_plan_type") or "",
        "account_id": auth.get("chatgpt_account_id") or tokens.get("account_id") or "",
        "auth_mode": data.get("auth_mode") or "",
        "last_refresh": data.get("last_refresh") or "",
        "has_tokens": bool(tokens.get("access_token")),
    }


def _window(raw: Any, default_mins: int) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    used = raw.get("usedPercent")
    reset = raw.get("resetsAt")
    if not isinstance(used, (int, float)):
        return None
    return {
        "usedPercent": max(0, min(100, float(used))),
        "windowMins": int(raw.get("windowDurationMins") or default_mins),
        "resetsAt": int(reset) if isinstance(reset, (int, float)) else None,
    }


def normalize_usage(result: dict[str, Any]) -> dict[str, Any]:
    rate = result.get("rateLimits") if isinstance(result.get("rateLimits"), dict) else {}
    if not rate:
        by_id = result.get("rateLimitsByLimitId")
        if isinstance(by_id, dict) and isinstance(by_id.get("codex"), dict):
            rate = by_id["codex"]
    primary = _window(rate.get("primary"), 300)
    secondary = _window(rate.get("secondary"), 10080)
    credits = rate.get("credits") if isinstance(rate.get("credits"), dict) else {}
    return {
        "primary": primary,
        "secondary": secondary,
        "plan": rate.get("planType") or result.get("planType") or "",
        "credits": credits,
        "checkedAt": int(time.time()),
    }


class CodexAppServer:
    def __init__(self, home: Path, command: list[str] | None = None, timeout: float = 12.0,
                 *, file_credentials: bool = False) -> None:
        self.home = Path(home)
        self.command = command or resolve_codex_command()
        self.timeout = timeout
        self.lines: queue.Queue[str | None] = queue.Queue()
        self.stderr: list[str] = []
        env = os.environ.copy()
        env.update(cli_launch_environment(self.command[0], env, {}))
        env["CODEX_HOME"] = str(self.home)
        env.setdefault("RUST_LOG", "error")
        self.proc = subprocess.Popen(
            self.command + (["-c", 'cli_auth_credentials_store="file"'] if file_credentials else []) + ["app-server"],
            cwd=self.home if file_credentials else None,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            env=env,
            creationflags=CREATE_NO_WINDOW,
        )
        threading.Thread(target=self._read_stdout, daemon=True).start()
        threading.Thread(target=self._read_stderr, daemon=True).start()
        self.counter = 0
        self.lock = threading.Lock()

    def _read_stdout(self) -> None:
        try:
            assert self.proc.stdout is not None
            for line in self.proc.stdout:
                self.lines.put(line)
        finally:
            self.lines.put(None)

    def _read_stderr(self) -> None:
        try:
            assert self.proc.stderr is not None
            for line in self.proc.stderr:
                self.stderr.append(line.rstrip())
                if len(self.stderr) > 80:
                    self.stderr.pop(0)
        except Exception:
            pass

    def _send(self, method: str, params: Any) -> int:
        with self.lock:
            self.counter += 1
            request_id = self.counter
            assert self.proc.stdin is not None
            self.proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": request_id, "method": method,
                                              "params": params}) + "\n")
            self.proc.stdin.flush()
            return request_id

    def request(self, method: str, params: Any = None, timeout: float | None = None) -> Any:
        request_id = self._send(method, params)
        end = time.time() + (timeout or self.timeout)
        while time.time() < end:
            try:
                line = self.lines.get(timeout=max(0.05, end - time.time()))
            except queue.Empty:
                break
            if line is None:
                detail = " | ".join(self.stderr[-3:])
                raise RuntimeError("codex app-server exited" + (": " + detail if detail else ""))
            try:
                message = json.loads(line)
            except ValueError:
                continue
            if message.get("id") != request_id:
                continue
            if "error" in message:
                error = message["error"] or {}
                raise RuntimeError(str(error.get("message") or error))
            return message.get("result")
        raise RuntimeError("codex app-server timed out")

    def wait_notification(self, method: str, timeout: float) -> dict[str, Any] | None:
        end = time.time() + timeout
        while time.time() < end:
            try:
                line = self.lines.get(timeout=max(0.05, end - time.time()))
            except queue.Empty:
                return None
            if line is None:
                return None
            try:
                message = json.loads(line)
            except ValueError:
                continue
            if message.get("method") == method:
                params = message.get("params")
                return params if isinstance(params, dict) else {}
        return None

    def initialize(self) -> None:
        self.request("initialize", {
            "clientInfo": {"name": "tether", "title": "Tether", "version": "0.3.6"},
            "capabilities": None,
        })

    def account_read(self) -> dict[str, Any]:
        result = self.request("account/read", {"refreshToken": True})
        return result if isinstance(result, dict) else {}

    def rate_limits(self) -> dict[str, Any]:
        result = self.request("account/rateLimits/read")
        return result if isinstance(result, dict) else {}

    def login_start(self, *, loopback: bool = False) -> dict[str, Any]:
        result = self.request("account/login/start", {"type": "chatgpt" if loopback else "chatgptDeviceCode"})
        return result if isinstance(result, dict) else {}

    def login_cancel(self, login_id: str) -> None:
        try:
            # The completion worker owns stdout until login finishes.
            self._send("account/login/cancel", {"loginId": login_id})
        except Exception:
            pass

    def owns_callback_listener(self) -> bool:
        import psutil

        try:
            root = psutil.Process(self.proc.pid)
            for process in [root, *root.children(recursive=True)]:
                for connection in process.net_connections(kind="tcp"):
                    if (connection.status == psutil.CONN_LISTEN and connection.laddr.ip == "127.0.0.1"
                            and connection.laddr.port == 1455):
                        return True
        except psutil.Error:
            return False
        return False

    def logout(self) -> None:
        self.request("account/logout")

    def close(self) -> None:
        self.lines.put(None)
        with self.lock:
            try:
                if self.proc.poll() is not None:
                    return
                if self.proc.stdin is not None:
                    self.proc.stdin.close()
                try:
                    self.proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    self.proc.terminate()
                    try:
                        self.proc.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        self.proc.kill()
                        self.proc.wait(timeout=2)
            except (OSError, subprocess.SubprocessError):
                pass


def probe(home: Path, command: list[str] | None = None) -> dict[str, Any]:
    home = Path(home)
    info = identity(home)
    server = None
    try:
        server = CodexAppServer(home, command)
        server.initialize()
        read = server.account_read()
        account = read.get("account")
        routing = read.get("workspaceRouting") if isinstance(read.get("workspaceRouting"), dict) else {}
        if not isinstance(account, dict):
            return {"loggedIn": False, "identity": info}
        try:
            usage = normalize_usage(server.rate_limits())
        except Exception:
            usage = {}
        return {
            "loggedIn": True,
            "email": account.get("email") or info.get("email") or "",
            "plan": account.get("planType") or info.get("plan") or "",
            "accountId": routing.get("chatgptAccountId") or info.get("account_id") or "",
            "usage": usage,
        }
    except Exception as exc:
        return {"loggedIn": False, "identity": info, "error": str(exc)[:200]}
    finally:
        if server is not None:
            server.close()
