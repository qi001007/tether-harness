"""Detached local health sentinel and offline auto-rollback watchdog."""

from __future__ import annotations

import argparse
import filecmp
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

try:
    import psutil
except ImportError:
    psutil = None  # type: ignore[assignment]

CREATE_NO_WINDOW = 0x08000000
DETACHED_PROCESS = 0x00000008
CREATE_NEW_PROCESS_GROUP = 0x00000200
DEFAULT_HEALTH_DEADLINE_SECONDS = 30.0
DEFAULT_MIN_ALIVE_SECONDS = 5.0
DEFAULT_HEALTH_PORT = 18894 if sys.platform == "win32" else 18893


def _write_atomic(target: Path, data: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix=".tether-sentinel-", dir=target.parent)
    temp = Path(temp_name)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(temp, target)
    finally:
        if temp.exists():
            temp.unlink()


def restore_directory_tree(snapshot: Path, target: Path) -> None:
    """Restore a directory tree in-place without replacing identical locked binaries."""
    for live in target.iterdir():
        old = snapshot / live.name
        if old.is_symlink() and live.is_symlink() and os.readlink(old) == os.readlink(live):
            continue
        if not old.is_symlink() and not live.is_symlink():
            if old.is_dir() and live.is_dir():
                restore_directory_tree(old, live)
                continue
            if old.is_file() and live.is_file() and filecmp.cmp(old, live, shallow=False):
                continue
        if live.is_dir() and not live.is_symlink():
            shutil.rmtree(live)
        else:
            live.unlink()
    for old in snapshot.iterdir():
        live = target / old.name
        if live.exists() or live.is_symlink():
            continue
        if old.is_dir() and not old.is_symlink():
            shutil.copytree(old, live, symlinks=True)
        else:
            shutil.copy2(old, live, follow_symlinks=False)


def _installed_node_version(root: Path) -> str:
    try:
        data = json.loads((root / "version.json").read_text(encoding="utf-8"))
        return str((data.get("components") or {}).get("node") or "")
    except (OSError, ValueError, AttributeError):
        return ""


def probe_local_health(
    port: int,
    expected_version: str,
    root: Path,
    *,
    timeout: float = 2.0,
) -> tuple[bool, str]:
    """Probe loopback console/health endpoint and confirm target version is live."""
    disk_version = _installed_node_version(root)
    if expected_version and disk_version != expected_version:
        return False, f"version_file_mismatch:{disk_version}"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    last_reason = "probe_unreachable"
    for endpoint in ("/health", "/state"):
        url = f"http://127.0.0.1:{port}{endpoint}"
        request = urllib.request.Request(url, headers={"User-Agent": "Tether-Sentinel/2"})
        try:
            with opener.open(request, timeout=timeout) as response:
                if getattr(response, "status", 200) != 200:
                    last_reason = f"http_{getattr(response, 'status', 0)}"
                    continue
                raw = response.read(256 * 1024)
                payload = json.loads(raw.decode("utf-8")) if raw else {}
                if isinstance(payload, dict):
                    reported = payload.get("node_version") or payload.get("version") or ""
                    if reported and expected_version and str(reported) != expected_version:
                        return False, f"reported_version_mismatch:{reported}"
                    if payload.get("ok") is False:
                        return False, "health_reported_not_ok"
                return True, "ok"
        except urllib.error.HTTPError as exc:
            last_reason = f"http_{exc.code}"
        except Exception:
            last_reason = "probe_unreachable"
    return False, last_reason


def _pid_alive(pid: int | None) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    if psutil is None:
        try:
            os.kill(pid, 0)
            return True
        except OSError:
            return False
    try:
        proc = psutil.Process(pid)
        return proc.is_running() and proc.status() != psutil.STATUS_ZOMBIE
    except (psutil.Error, OSError):
        return False


def _find_restarted_node_pid(root: Path, exclude_pid: int | None) -> int | None:
    """Locate a newly restarted Node process running against `root`."""
    if psutil is None:
        return None
    resolved_root = str(root.resolve()).casefold()
    for proc in psutil.process_iter(["pid", "cmdline", "cwd"]):
        try:
            pid = proc.info.get("pid")
            if type(pid) is not int or pid == exclude_pid or pid == os.getpid():
                continue
            cmdline = " ".join(str(part) for part in (proc.info.get("cmdline") or ()))
            if "tether.node" not in cmdline and "tether_node" not in cmdline:
                continue
            cwd = str(proc.info.get("cwd") or "").casefold()
            if resolved_root in cmdline.casefold() or cwd == resolved_root:
                return pid
        except (psutil.Error, OSError):
            continue
    return None


def _rollback_transaction_files(
    *,
    state_dir: Path,
    root: Path,
    prepared_id: str,
    reason: str,
) -> dict[str, Any]:
    """Restore backed-up targets and venv, then mark completed/rolled_back."""
    tx_path = state_dir / "transactions" / prepared_id / "transaction.json"
    record = json.loads(tx_path.read_text(encoding="utf-8"))
    if record.get("id") != prepared_id or record.get("component") != "node":
        raise ValueError("transaction_mismatch")
    if record.get("state") == "committing":
        return {"ok": False, "outcome": "already_committing"}

    root_resolved = root.resolve()
    state_resolved = state_dir.resolve()
    backup_root = (state_dir / "backups" / "node" / prepared_id).resolve()

    for entry in reversed(record.get("targets") or []):
        target = Path(entry["target"]).resolve(strict=False)
        if not (target == root_resolved or root_resolved in target.parents or target.parent == state_resolved):
            raise ValueError("transaction_target_invalid")
        backup_raw = entry.get("backup")
        if backup_raw is None:
            if target.exists():
                target.unlink()
        else:
            backup = Path(backup_raw)
            if not backup.resolve(strict=False).is_relative_to(backup_root):
                raise ValueError("transaction_backup_invalid")
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(backup, target)

    venv_prefix = record.get("python_venv")
    venv_snapshot = backup_root / "venv"
    if venv_prefix and venv_snapshot.is_dir() and not venv_snapshot.is_symlink():
        restore_directory_tree(venv_snapshot, Path(venv_prefix))

    completed = state_dir / "transactions" / "completed"
    _write_atomic(
        completed / f"{prepared_id}.json",
        json.dumps(
            {
                "id": prepared_id,
                "component": "node",
                "from_version": record.get("from_version", ""),
                "to_version": record.get("to_version", ""),
                "state": "rolled_back",
                "reason": reason,
                "rolled_back_at": time.time(),
                "reported_to_hub": False,
            },
            indent=2,
        ).encode("utf-8"),
    )
    shutil.rmtree(state_dir / "prepared" / prepared_id, ignore_errors=True)
    shutil.rmtree(backup_root, ignore_errors=True)
    shutil.rmtree(tx_path.parent, ignore_errors=True)
    return {
        "ok": True,
        "outcome": "rolled_back",
        "reason": reason,
        "from_version": record.get("from_version", ""),
        "to_version": record.get("to_version", ""),
    }


def _relaunch_old_node(restart_cmd: list[str] | None, cwd: Path, kill_pid: int | None = None) -> bool:
    """Terminate broken new node if still alive and relaunch the old node command."""
    if isinstance(kill_pid, int) and kill_pid > 0 and kill_pid != os.getpid():
        if psutil is not None:
            try:
                proc = psutil.Process(kill_pid)
                proc.terminate()
                proc.wait(timeout=3)
            except (psutil.Error, OSError):
                pass
        else:
            try:
                os.kill(kill_pid, 15)
            except OSError:
                pass
    if not restart_cmd or not isinstance(restart_cmd, list):
        return False
    kwargs: dict[str, Any] = {
        "cwd": str(cwd),
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "close_fds": True,
    }
    if os.name == "nt":
        kwargs["creationflags"] = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
    else:
        kwargs["start_new_session"] = True
    try:
        subprocess.Popen([str(part) for part in restart_cmd], **kwargs)
        return True
    except OSError:
        return False


class WatchdogSentinel:
    """Monitors a pending node transaction and auto-rolls back on timeout or crash."""

    def __init__(
        self,
        *,
        state_dir: Path,
        root: Path,
        prepared_id: str,
        deadline_s: float = DEFAULT_HEALTH_DEADLINE_SECONDS,
        min_alive_s: float = DEFAULT_MIN_ALIVE_SECONDS,
        health_port: int = DEFAULT_HEALTH_PORT,
        node_pid: int | None = None,
        restart_cmd: list[str] | None = None,
        poll_interval: float = 0.5,
        auto_commit_on_healthy: bool = False,
    ) -> None:
        if not re.fullmatch(r"[a-f0-9]{32}", prepared_id):
            raise ValueError("invalid prepared_id")
        self.state_dir = Path(state_dir)
        self.root = Path(root)
        self.prepared_id = prepared_id
        self.deadline_s = float(deadline_s)
        self.min_alive_s = float(min_alive_s)
        self.health_port = int(health_port)
        self.node_pid = node_pid
        self.restart_cmd = restart_cmd
        self.poll_interval = max(0.05, float(poll_interval))
        self.auto_commit_on_healthy = bool(auto_commit_on_healthy)

    def _completed_state(self) -> dict[str, Any] | None:
        path = self.state_dir / "transactions" / "completed" / f"{self.prepared_id}.json"
        if not path.is_file():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else None
        except (OSError, ValueError):
            return None

    def _tx_record(self) -> dict[str, Any] | None:
        path = self.state_dir / "transactions" / self.prepared_id / "transaction.json"
        if not path.is_file():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else None
        except (OSError, ValueError):
            return None

    def run(self) -> dict[str, Any]:
        started = time.monotonic()
        deadline = started + self.deadline_s
        tracked_pid = self.node_pid
        saw_restart = tracked_pid is None
        healthy_since: float | None = None
        last_probe_reason = "health_timeout"

        while time.monotonic() < deadline:
            done = self._completed_state()
            if done is not None:
                return {"ok": True, "outcome": done.get("state", "committed"), "reason": "completed"}

            record = self._tx_record()
            if record is None:
                return {"ok": True, "outcome": "committed", "reason": "transaction_cleared"}
            if record.get("state") == "committing":
                time.sleep(self.poll_interval)
                continue

            to_version = str(record.get("to_version") or "")
            if tracked_pid is not None and not _pid_alive(tracked_pid):
                # Old PID exited for restart; look for the new process or wait briefly.
                new_pid = _find_restarted_node_pid(self.root, exclude_pid=self.node_pid)
                if new_pid is not None:
                    tracked_pid = new_pid
                    saw_restart = True
                elif saw_restart and tracked_pid != self.node_pid:
                    last_probe_reason = "node_crashed"
                    break

            healthy, probe_reason = probe_local_health(self.health_port, to_version, self.root, timeout=1.5)
            if healthy:
                if healthy_since is None:
                    healthy_since = time.monotonic()
                alive_for = time.monotonic() - healthy_since
                if self.auto_commit_on_healthy and alive_for >= self.min_alive_s:
                    # Caller explicitly allowed local-health auto-commit (e.g. standalone mode).
                    return {"ok": True, "outcome": "healthy_ready", "alive_for": alive_for}
            else:
                healthy_since = None
                last_probe_reason = probe_reason

            time.sleep(self.poll_interval)

        done = self._completed_state()
        if done is not None:
            return {"ok": True, "outcome": done.get("state", "committed"), "reason": "completed"}
        if self._tx_record() is None:
            return {"ok": True, "outcome": "committed", "reason": "transaction_cleared"}

        reason = f"commit_deadline_expired:{last_probe_reason}"
        rollback_result = _rollback_transaction_files(
            state_dir=self.state_dir,
            root=self.root,
            prepared_id=self.prepared_id,
            reason=reason,
        )
        relaunched = _relaunch_old_node(self.restart_cmd, self.root, kill_pid=tracked_pid)
        return {**rollback_result, "relaunched": relaunched}


def stage_sentinel_runtime(repo_tether_dir: Path, staging_dir: Path) -> Path:
    """Copy updater_core into an isolated directory outside install root."""
    core_src = repo_tether_dir / "updater_core"
    core_dst = staging_dir / "tether" / "updater_core"
    core_dst.mkdir(parents=True, exist_ok=True)
    (staging_dir / "tether" / "__init__.py").write_text("", encoding="utf-8")
    for sibling in ("release.py", "ed25519.py"):
        src_file = repo_tether_dir / sibling
        if src_file.is_file():
            shutil.copy2(src_file, staging_dir / "tether" / sibling)
    for py_file in core_src.glob("*.py"):
        shutil.copy2(py_file, core_dst / py_file.name)
    return staging_dir


def spawn_detached_sentinel(
    *,
    repo_tether_dir: Path,
    state_dir: Path,
    root: Path,
    prepared_id: str,
    deadline_s: float = DEFAULT_HEALTH_DEADLINE_SECONDS,
    min_alive_s: float = DEFAULT_MIN_ALIVE_SECONDS,
    health_port: int = DEFAULT_HEALTH_PORT,
    node_pid: int | None = None,
    restart_cmd: list[str] | None = None,
    poll_interval: float = 0.5,
) -> int | None:
    """Spawn a detached watchdog sentinel outside the target installation directory."""
    runtime_dir = state_dir / "sentinel-runtime" / prepared_id
    try:
        stage_sentinel_runtime(repo_tether_dir, runtime_dir)
        cfg_path = runtime_dir / "sentinel.json"
        cfg_path.write_text(
            json.dumps(
                {
                    "state_dir": str(state_dir),
                    "root": str(root),
                    "prepared_id": prepared_id,
                    "deadline_s": float(deadline_s),
                    "min_alive_s": float(min_alive_s),
                    "health_port": int(health_port),
                    "node_pid": node_pid,
                    "restart_cmd": restart_cmd,
                    "poll_interval": float(poll_interval),
                },
                indent=2,
            ),
            encoding="utf-8",
        )
        env = dict(os.environ)
        env["PYTHONPATH"] = str(runtime_dir)
        env["PYTHONIOENCODING"] = "utf-8"
        kwargs: dict[str, Any] = {
            "cwd": str(runtime_dir),
            "env": env,
            "stdin": subprocess.DEVNULL,
            "stdout": subprocess.DEVNULL,
            "stderr": subprocess.DEVNULL,
            "close_fds": True,
        }
        if os.name == "nt":
            kwargs["creationflags"] = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
        else:
            kwargs["start_new_session"] = True
        proc = subprocess.Popen(
            [sys.executable, "-m", "tether.updater_core.sentinel", "--config", str(cfg_path)],
            **kwargs,
        )
        return proc.pid
    except Exception:
        return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="tether-updater-sentinel")
    parser.add_argument("--config", type=Path, required=True)
    args = parser.parse_args(argv)
    cfg = json.loads(args.config.read_text(encoding="utf-8"))
    sentinel = WatchdogSentinel(
        state_dir=Path(cfg["state_dir"]),
        root=Path(cfg["root"]),
        prepared_id=cfg["prepared_id"],
        deadline_s=float(cfg.get("deadline_s", DEFAULT_HEALTH_DEADLINE_SECONDS)),
        min_alive_s=float(cfg.get("min_alive_s", DEFAULT_MIN_ALIVE_SECONDS)),
        health_port=int(cfg.get("health_port", DEFAULT_HEALTH_PORT)),
        node_pid=cfg.get("node_pid"),
        restart_cmd=cfg.get("restart_cmd"),
        poll_interval=float(cfg.get("poll_interval", 0.5)),
    )
    result = sentinel.run()
    try:
        shutil.rmtree(args.config.parent, ignore_errors=True)
    except OSError:
        pass
    sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
