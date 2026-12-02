"""Run Qoder's official device authorization on the selected Node."""

from __future__ import annotations

import os
import queue
import re
import signal
import subprocess
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

_HOST_REGIONS = {"qoder.com": "international", "qoder.cn": "cn"}
_START_TIMEOUT = 7.0
_AUTH_TIMEOUT = 300.0
_NO_WINDOW = 0x08000000 if os.name == "nt" else 0
_LOGIN_ID = re.compile(r"[a-zA-Z0-9_-]{16,80}")


def qoder_authorization_url(line: str) -> tuple[str, str] | None:
    candidate = line.strip()
    if len(candidate) > 4096 or not candidate.startswith("https://"):
        return None
    try:
        url = urlsplit(candidate)
    except ValueError:
        return None
    region = _HOST_REGIONS.get(url.netloc)
    if not region or url.path != "/device/selectAccounts" or url.fragment:
        return None
    expected = {"challenge", "challenge_method", "client_id", "machine_id", "nonce"}
    query = parse_qs(url.query)
    if not expected.issubset(query) or set(query).difference(expected | {"sourceType"}):
        return None
    return candidate, region


def _start_cli(program: Path, workspace: Path, env: dict[str, str]) -> subprocess.Popen:
    launch_env = {**env, "CI": "1", "BROWSER": "www-browser",
                  "DEBIAN_FRONTEND": "noninteractive", "NO_COLOR": "1"}
    return subprocess.Popen(
        [str(program), "login"], cwd=workspace, env=launch_env,
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, encoding="utf-8", errors="replace",
        creationflags=_NO_WINDOW, start_new_session=os.name != "nt",
    )


def _stop_cli(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(
            [str(Path(os.environ["SystemRoot"]) / "System32" / "taskkill.exe"),
             "/PID", str(process.pid), "/T", "/F"],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=_NO_WINDOW, check=False, timeout=3,
        )
    else:
        os.killpg(process.pid, signal.SIGTERM)


@dataclass
class _Attempt:
    login_id: str
    region: str
    process: subprocess.Popen | None = None
    ready: threading.Event = field(default_factory=threading.Event)
    status: str = "pending"
    url: str = ""

    def public(self) -> dict[str, Any]:
        return {"loginId": self.login_id, "region": self.region, "status": self.status}


class QoderLogin:
    def __init__(self, runtime: Any, workspace: Path) -> None:
        self.runtime = runtime
        self.workspace = workspace
        self.lock = threading.Lock()
        self.attempt: _Attempt | None = None
        self.cancelled_before_start: dict[str, float] = {}

    def probe(self) -> dict[str, Any]:
        status, _, _ = self.runtime.qoder_login_context()
        return status

    def _finish(self, attempt: _Attempt, status: str) -> None:
        with self.lock:
            if attempt.status == "pending":
                attempt.status = status
            attempt.url = ""
            attempt.ready.set()

    def _stop(self, attempt: _Attempt) -> None:
        process = attempt.process
        if process is None:
            return
        try:
            _stop_cli(process)
        except (OSError, subprocess.TimeoutExpired):
            try:
                process.kill()
            except OSError:
                pass

    def _monitor(self, attempt: _Attempt) -> None:
        process = attempt.process
        assert process is not None
        lines: queue.Queue[tuple[str, str] | None] = queue.Queue(maxsize=1)

        def read_url() -> None:
            delivered = False
            with process.stdout as stdout:
                for line in iter(lambda: stdout.readline(4096), ""):
                    if not delivered and (result := qoder_authorization_url(line)):
                        lines.put(result)
                        delivered = True
            if not delivered:
                lines.put(None)

        threading.Thread(target=read_url, daemon=True, name="tether-qoder-login-output").start()
        try:
            challenge = lines.get(timeout=_START_TIMEOUT)
            if challenge:
                with self.lock:
                    if attempt.status == "pending":
                        attempt.url, attempt.region = challenge
                        attempt.ready.set()
            result = process.wait(timeout=_AUTH_TIMEOUT)
            status = "error"
            if result == 0:
                try:
                    if self.probe().get("logged_in") is True:
                        status = "success"
                except (OSError, ValueError):
                    pass
            self._finish(attempt, status)
        except (queue.Empty, OSError, subprocess.TimeoutExpired):
            self._finish(attempt, "error")
            self._stop(attempt)

    def dispatch(self, args: dict[str, Any]) -> dict[str, Any]:
        action = args.get("action")
        if action == "probe":
            return self.probe()
        login_id = args.get("login_id")
        if not isinstance(login_id, str) or not _LOGIN_ID.fullmatch(login_id):
            raise ValueError("Invalid Qoder login ID")
        if action == "start":
            return self.start(login_id)
        if action not in {"status", "cancel"}:
            raise ValueError("Unsupported Qoder account action")
        with self.lock:
            attempt = self.attempt
            if not attempt or attempt.login_id != login_id:
                if action == "cancel":
                    self.cancelled_before_start[login_id] = time.monotonic()
                    if len(self.cancelled_before_start) > 64:
                        self.cancelled_before_start.pop(next(iter(self.cancelled_before_start)))
                    return {"loginId": login_id, "status": "cancelled"}
                return {"loginId": login_id, "status": "unknown"}
            cancelled = (action == "cancel" and attempt.status == "pending" and attempt.process is not None
                         and attempt.process.poll() is None)
            if cancelled:
                attempt.status = "cancelled"
                attempt.url = ""
                attempt.ready.set()
            public = attempt.public()
        if cancelled:
            self._stop(attempt)
        return public

    def start(self, login_id: str) -> dict[str, Any]:
        with self.lock:
            cancelled = self.cancelled_before_start.pop(login_id, None)
            if cancelled is not None and time.monotonic() - cancelled < _AUTH_TIMEOUT:
                return {"loginId": login_id, "status": "cancelled"}
            attempt = self.attempt
            if attempt and attempt.status == "pending":
                if attempt.login_id != login_id:
                    raise ValueError("A Qoder login is already pending on the target")
            else:
                if attempt and attempt.process is not None and attempt.process.poll() is None:
                    raise ValueError("A previous Qoder login is stopping on the target")
                status, program, env = self.runtime.qoder_login_context(launch=True)
                if status.get("logged_in") is True:
                    self.attempt = _Attempt(login_id, status["region"], status="success")
                    return self.attempt.public()
                if not program or status.get("error"):
                    raise ValueError("Qoder login is unavailable on the target")
                process = _start_cli(program, self.workspace, env)
                attempt = _Attempt(login_id, status["region"], process)
                self.attempt = attempt
                threading.Thread(target=self._monitor, args=(attempt,), daemon=True,
                                 name="tether-qoder-login").start()
        attempt.ready.wait(_START_TIMEOUT + 0.5)
        with self.lock:
            public = attempt.public()
            if attempt.status == "pending":
                if not attempt.url:
                    raise ValueError("Qoder did not provide a device authorization link")
                public["url"] = attempt.url
            return public
