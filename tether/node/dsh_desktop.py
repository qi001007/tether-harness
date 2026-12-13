"""Locate, start and install the DeepSeek Harness desktop app on this node.

Tether embeds the DSH web UI but does not own its lifecycle. When the desktop
app is closed (or missing) the native surface has nothing to embed, so this
module gives the node a small, bounded API for status, start and install.
Installers come only from DeepSeek's HTTPS update feed and are verified by the
feed's SHA-512 before they are executed.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import psutil

EXE_NAME = "DeepSeek Harness.exe"
DEFAULT_FEED = "https://download.deepseek.com/dsh-desk/feeds/win-x64/nightly.yml"


def _version_key(value: str) -> tuple:
    match = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)(?:-([a-z]+)\.(\d+))?", value)
    if not match:
        raise DshError("无法确定 DSH 的当前版本或候选版本", "dsh_version_unknown")
    major, minor, patch, phase, number = match.groups()
    rank = {"dev": 0, "alpha": 1, "beta": 2, "rc": 3, None: 4}
    if phase not in rank:
        raise DshError("无法确定 DSH 更新版本顺序", "dsh_version_unknown")
    return int(major), int(minor), int(patch), rank[phase], int(number or 0)
FEED_HOST = "download.deepseek.com"
DETACHED_PROCESS = 0x00000008
CREATE_NEW_PROCESS_GROUP = 0x00000200
CREATE_NO_WINDOW = 0x08000000
MAX_INSTALLER_BYTES = 512 * 1024 * 1024


class DshError(Exception):
    def __init__(self, message: str, code: str = "dsh_error") -> None:
        super().__init__(message)
        self.code = code


def _process_root(process: psutil.Process) -> psutil.Process:
    root = process
    seen = set()
    while True:
        try:
            parent = root.parent()
        except (psutil.Error, OSError):
            break
        if parent is None or parent.pid in seen:
            break
        seen.add(parent.pid)
        try:
            same_exe = parent.exe() == root.exe()
        except (psutil.Error, OSError):
            same_exe = False
        if not same_exe:
            break
        root = parent
    return root


def _app_env() -> dict[str, str]:
    env = dict(os.environ)
    for key in ("ELECTRON_RUN_AS_NODE", "DSH_HOME", "TETHER_NATIVE_DSH_HOME",
                "TETHER_DSH_EXE", "TETHER_DSH_FEED_URL"):
        env.pop(key, None)
    return env


def _query(key: Any, name: str) -> str:
    import winreg
    try:
        value, _kind = winreg.QueryValueEx(key, name)
        return str(value or "").strip()
    except (OSError, ValueError):
        return ""


def _registry_info() -> dict[str, str]:
    if os.name != "nt":
        return {}
    import winreg
    roots = [
        (winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_LOCAL_MACHINE, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_LOCAL_MACHINE, r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
    ]
    for root, subkey in roots:
        try:
            with winreg.OpenKey(root, subkey) as parent:
                for index in range(4096):
                    try:
                        name = winreg.EnumKey(parent, index)
                    except OSError:
                        break
                    try:
                        with winreg.OpenKey(parent, name) as item:
                            display = _query(item, "DisplayName")
                            if "deepseek harness" not in display.lower():
                                continue
                            location = _query(item, "InstallLocation")
                            icon = _query(item, "DisplayIcon")
                            version = _query(item, "DisplayVersion")
                            exe = ""
                            if location:
                                candidate = Path(location) / EXE_NAME
                                if candidate.is_file():
                                    exe = str(candidate)
                            if not exe and icon:
                                candidate = Path(icon.split(",")[0].strip())
                                if candidate.is_file():
                                    exe = str(candidate)
                            if exe or location:
                                return {"exe": exe, "location": location, "version": version}
                    except OSError:
                        continue
        except OSError:
            continue
    for root in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            with winreg.OpenKey(root, r"Software\Microsoft\Windows\CurrentVersion\App Paths\\" + EXE_NAME) as item:
                exe = _query(item, "")
                if exe and Path(exe).is_file():
                    return {"exe": exe, "location": str(Path(exe).parent), "version": ""}
        except OSError:
            continue
    return {}


def _asar_version(exe: Path) -> str:
    asar = exe.parent / "resources" / "app.asar"
    try:
        with asar.open("rb") as handle:
            header = handle.read(16)
            if len(header) < 16:
                return ""
            _pickle, header_size, _length, json_length = struct.unpack("<IIII", header)
            data = json.loads(handle.read(json_length).decode("utf-8", "replace"))
            package = data.get("files", {}).get("package.json") or {}
            offset = int(package.get("offset") or 0)
            size = int(package.get("size") or 0)
            if size <= 0:
                return ""
            handle.seek(8 + header_size + offset)
            parsed = json.loads(handle.read(size).decode("utf-8", "replace"))
            if not isinstance(parsed, dict) or parsed.get("name") != "@deepseek-ai/dsh-desktop":
                return ""
            version = parsed.get("version")
            return str(version) if isinstance(version, str) else ""
    except (OSError, ValueError, KeyError, TypeError):
        return ""


@dataclass(frozen=True)
class DesktopInstall:
    exe: Path
    version: str
    channel: str

    @classmethod
    def read(cls, exe: Path) -> DesktopInstall:
        version = _asar_version(exe)
        _version_key(version)
        try:
            settings = (exe.parent / "resources" / "app-update.yml").read_text(encoding="utf-8")
        except OSError as exc:
            raise DshError("无法读取目标 Desktop 的官方更新渠道", "dsh_channel_unknown") from exc
        values = {key: value.strip().strip("\"'") for key, value in
                  re.findall(r"^(provider|url|channel):[ \t]*([^\r\n]+)$", settings, re.MULTILINE)}
        channel = values.get("channel", "")
        if (not exe.is_file() or values.get("provider") != "generic"
                or values.get("url", "").rstrip("/") != DEFAULT_FEED.rsplit("/", 1)[0]
                or not re.fullmatch(r"[a-zA-Z0-9_-]+", channel)):
            raise DshError("无法确认目标 Desktop 的官方 Windows x64 更新渠道", "dsh_channel_unknown")
        return cls(exe, version, channel)


def _desktop_process(pid: int) -> psutil.Process:
    try:
        host = psutil.Process(pid)
        for proc in [host, *host.parents()]:
            if Path(proc.exe()).name.casefold() == EXE_NAME.casefold():
                return _process_root(proc)
    except (psutil.Error, OSError) as exc:
        raise DshError("无法读取目标 DSH Desktop 进程身份", "dsh_host_unverified") from exc
    raise DshError("无法确认所选 Host 属于哪个 Desktop 安装", "dsh_host_unverified")


def _candidate_exes(home: Path) -> list[Path]:
    values: list[Path] = []
    override = os.environ.get("TETHER_DSH_EXE", "").strip()
    if override:
        values.append(Path(override).expanduser())
    values.extend([
        home.parent / EXE_NAME,
        home / EXE_NAME,
        home.parent / "DeepSeek harness" / EXE_NAME,
    ])
    for root in (os.environ.get("LOCALAPPDATA"), os.environ.get("ProgramFiles"),
                 os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramW6432")):
        if not root:
            continue
        values.extend([
            Path(root) / "Programs" / "DeepSeek Harness" / EXE_NAME,
            Path(root) / "DeepSeek Harness" / EXE_NAME,
            Path(root) / "Programs" / "@deepseek-ai" / "dsh-desktop" / EXE_NAME,
        ])
    for drive in ("C", "D", "E", "F", "G"):
        values.extend([
            Path(f"{drive}:\\DeepSeek Harness\\{EXE_NAME}"),
            Path(f"{drive}:\\DeepSeek harness\\{EXE_NAME}"),
        ])
    unique: list[Path] = []
    seen: set[str] = set()
    for value in values:
        key = os.path.normcase(str(value))
        if key in seen:
            continue
        seen.add(key)
        unique.append(value)
    return unique


def _parse_feed(text: str) -> dict[str, Any]:
    version = re.search(r"(?m)^version:\s*(\S+)", text)
    path = re.search(r"(?ms)^path:\s*>?-\s*\n\s*(https?://\S+)", text)
    if path is None:
        path = re.search(r"(?m)^path:\s*(https?://\S+)", text)
    sha = re.search(r"(?ms)^sha512:\s*>?-\s*\n\s*(\S+)", text)
    if sha is None:
        sha = re.search(r"(?m)^sha512:\s*(\S+)", text)
    size = re.search(r"(?m)^\s*size:\s*(\d+)", text)
    if not version or not path or not sha or not size:
        raise DshError("DSH 更新源格式无效", "dsh_feed_invalid")
    return {
        "version": version.group(1),
        "url": path.group(1),
        "sha512": sha.group(1),
        "size": int(size.group(1)),
    }


class DshDesktop:
    def __init__(self, data_dir: Path, *, dsh_home: Path | None = None) -> None:
        self.data_dir = Path(data_dir)
        self.dsh_home = Path(dsh_home) if dsh_home is not None else (Path.home() / ".dsh")
        self.descriptor = self.dsh_home / "storages" / "tether" / "native-surface.json"
        self.installer_dir = self.data_dir / "dsh-installer"
        self.state_path = self.data_dir / "dsh-desktop-state.json"
        self._lock = threading.Lock()
        self._scan_lock = threading.RLock()
        self._upgrade_lock = threading.Lock()
        self._prepared_upgrade = None
        self._starting_process: subprocess.Popen | None = None
        self._status_at = 0.0
        self._status: dict[str, Any] | None = None
        self._state = self._read_state()

    def _read_state(self) -> dict[str, Any]:
        try:
            data = json.loads(self.state_path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def _write_state(self, **fields: Any) -> None:
        with self._lock:
            self._state.update(fields)
            self._state["updated_at"] = time.time()
            try:
                self.state_path.parent.mkdir(parents=True, exist_ok=True)
                self.state_path.write_text(json.dumps(self._state, ensure_ascii=False), encoding="utf-8")
            except OSError:
                pass

    def _descriptor_pid(self) -> int:
        try:
            data = json.loads(self.descriptor.read_text(encoding="utf-8"))
            pid = data.get("pid")
            if type(pid) is int and 0 < pid <= 2_147_483_647 and psutil.pid_exists(pid):
                return pid
        except (OSError, ValueError):
            pass
        return 0

    def _find_exe(self) -> tuple[Path | None, str]:
        info = _registry_info()
        version = info.get("version", "")
        if info.get("exe"):
            exe = Path(info["exe"])
            if exe.is_file():
                return exe, version or _asar_version(exe)
        if info.get("location"):
            candidate = Path(info["location"]) / EXE_NAME
            if candidate.is_file():
                return candidate, version or _asar_version(candidate)
        for candidate in _candidate_exes(self.dsh_home):
            if candidate.is_file():
                return candidate, _asar_version(candidate)
        return None, version

    def _running(self, exe: Path | None) -> tuple[bool, int]:
        descriptor_pid = self._descriptor_pid()
        if descriptor_pid:
            return True, descriptor_pid
        target = os.path.normcase(str(exe)) if exe else ""
        for process in psutil.process_iter(["pid", "name", "exe"]):
            try:
                name = str(process.info.get("name") or "")
                if name.lower() != EXE_NAME.lower():
                    continue
                executable = str(process.info.get("exe") or "")
                if target and os.path.normcase(executable) != target:
                    continue
                return True, int(process.info.get("pid") or 0)
            except (psutil.Error, OSError, ValueError):
                continue
        return False, 0

    def _cached_status(self, now: float) -> dict[str, Any] | None:
        status = self._status
        if status is None or now - self._status_at >= 4:
            return None
        if status["running"]:
            pid = status["pid"]
            if not (psutil.pid_exists(pid) if pid else self._spawn_pending()):
                return None
        return dict(status)

    def _spawn_pending(self) -> bool:
        return self._starting_process is not None and self._starting_process.poll() is None

    def status(self) -> dict[str, Any]:
        cached = self._cached_status(time.monotonic())
        if cached is not None:
            return cached
        # The UI polls status from several surfaces at once. Serialise the scan
        # and re-check the cache inside the lock so a burst of requests while
        # DSH is booting costs one process scan, not one per caller.
        with self._scan_lock:
            now = time.monotonic()
            cached = self._cached_status(now)
            if cached is not None:
                return cached
            self._status = self._scan_status()
            self._status_at = now
            return dict(self._status)

    def _reconcile_state(self, exe: Path | None) -> None:
        if self._state.get("installing") is True or exe is None:
            return
        stage = str(self._state.get("stage") or "")
        if stage not in ("repair_required", "error"):
            return
        try:
            disk = DesktopInstall.read(exe)
        except (DshError, OSError, ValueError):
            return
        candidate = str(self._state.get("candidate_version") or "")
        recorded = str(self._state.get("current_version") or "")
        # An installer may finish before its new Host can serve requests. Recover
        # that specific final check, including the untagged 1.0.4 status record.
        if (stage == "error" and not candidate and recorded == disk.version
                and (self._state.get("awaiting_surface") is True
                     or self._state.get("error") == "原安装路径和工作区的 DSH 会话读取尚未确认")):
            from .dsh_rpc import DshRpcClient, DshRpcError
            try:
                pid = self._descriptor_pid()
                if not pid or Path(self.upgrade_executable(pid)) != disk.exe:
                    return
                version = self._profile_surface_version()
                if not version or not self._surface_loaded(pid, version):
                    return
                DshRpcClient(home=self.dsh_home, timeout=2).list_sessions()
                if not self._surface_loaded(pid, version):
                    return
            except (DshError, DshRpcError, OSError):
                return
            self._write_state(installing=False, stage="done", progress=100, error="",
                              awaiting_surface=False, channel=disk.channel)
            return
        try:
            disk_key = _version_key(disk.version)
            healed = False
            if candidate:
                healed = disk_key >= _version_key(candidate)
            if not healed and recorded:
                recorded_key = _version_key(recorded)
                healed = disk_key >= recorded_key if stage == "repair_required" else disk_key > recorded_key
            if not healed and stage == "repair_required" and not candidate and not recorded:
                healed = True
        except DshError:
            return
        if healed:
            self._write_state(
                installing=False,
                stage="",
                progress=0,
                error="",
                candidate_version="",
                current_version=disk.version,
                channel=disk.channel,
            )

    def _profile_surface_version(self) -> str:
        from . import dsh_plugin
        profile = self.dsh_home / "profiles" / dsh_plugin.PROFILE
        try:
            verified = dsh_plugin._verify_profile(profile)
        except dsh_plugin.DshPluginError:
            return ""
        if dsh_plugin.profile_needs_sync(profile):
            return ""
        return verified["versions"]["tether-dsh-surface"]

    def _prepare_installed_surface(self, *, running: bool) -> str:
        from . import dsh_plugin
        version = self._profile_surface_version()
        if version:
            return version
        if running:
            raise DshError("DSH 已启动，请在任务结束后修复 Tether 插件", "dsh_plugin_missing")
        plugin = dsh_plugin.install(self, restart=False)
        return plugin["packages"]["tether-dsh-surface"]

    def _surface_loaded(self, pid: int, version: str) -> bool:
        from . import dsh_plugin
        descriptor = dsh_plugin._read_json(self.descriptor)
        return (descriptor.get("pid") == pid and descriptor.get("profile") == dsh_plugin.PROFILE
                and descriptor.get("plugin_version") == version)

    def _ensure_plugin_ready(self) -> bool:
        from . import dsh_plugin
        profile = self.dsh_home / "profiles" / dsh_plugin.PROFILE
        if not (profile / "package.json").is_file() or self._profile_surface_version():
            return False
        try:
            dsh_plugin.install(self, restart=False)
            return True
        except DshError:
            return False

    def _scan_status(self) -> dict[str, Any]:
        exe, version = self._find_exe()
        self._reconcile_state(exe)
        running, pid = self._running(exe)
        return {
            "installed": exe is not None,
            "running": running,
            "surface": bool(self._descriptor_pid()),
            "version": version,
            "exe": str(exe) if exe else "",
            "home": str(self.dsh_home),
            "pid": pid,
            "installing": self._state.get("installing") is True,
            "stage": str(self._state.get("stage") or ""),
            "progress": int(self._state.get("progress") or 0),
            "error": str(self._state.get("error") or ""),
            "candidate_version": str(self._state.get("candidate_version") or ""),
            "current_version": str(self._state.get("current_version") or ""),
            "channel": str(self._state.get("channel") or ""),
        }

    def start(self) -> dict[str, Any]:
        return self._start(verify_plugin=True)

    def _start(self, *, verify_plugin: bool = True) -> dict[str, Any]:
        with self._scan_lock:
            current = self._scan_status()
            if (verify_plugin and current["running"] and not current["surface"]
                    and not current.get("installing") and not current.get("error")
                    and not self._profile_surface_version()):
                current["error"] = "DSH 正在运行，Tether 插件需要修复。请在任务结束后点击“修复”。"
            if not current["running"]:
                if self._spawn_pending():
                    current["running"] = True
                else:
                    if verify_plugin and self._ensure_plugin_ready():
                        current = self._scan_status()
                    if not current["running"]:
                        self._spawn(current)
                        current.update({"started": True, "running": True, "surface": False, "pid": 0})
            self._status = dict(current)
            self._status_at = time.monotonic()
            return current

    def _spawn(self, current: dict[str, Any]) -> None:
        if not current["installed"]:
            raise DshError("DSH 未安装", "dsh_not_installed")
        exe = Path(current["exe"])
        env = _app_env()
        env["DSH_HOME"] = str(self.dsh_home)
        kwargs: dict[str, Any] = {
            "cwd": str(exe.parent),
            "env": env,
            "stdin": subprocess.DEVNULL,
            "stdout": subprocess.DEVNULL,
            "stderr": subprocess.DEVNULL,
            "close_fds": True,
        }
        if os.name == "nt":
            kwargs["creationflags"] = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
        try:
            self._starting_process = subprocess.Popen([str(exe)], **kwargs)
        except OSError as exc:
            raise DshError(f"DSH 启动失败: {exc}", "dsh_start_failed") from exc

    def stop(self) -> dict[str, Any]:
        targets = []
        try:
            for process in psutil.process_iter(["pid", "name"]):
                try:
                    if str(process.info.get("name") or "").lower() == EXE_NAME.lower():
                        targets.append(psutil.Process(int(process.info["pid"])))
                except (psutil.Error, OSError, ValueError, KeyError):
                    continue
        except (psutil.Error, OSError):
            targets = []
        roots = []
        for process in targets:
            try:
                roots.append(_process_root(process))
            except (psutil.Error, OSError):
                roots.append(process)
        seen = set()
        for root in roots:
            if root.pid in seen:
                continue
            seen.add(root.pid)
            try:
                children = root.children(recursive=True)
                for item in children + [root]:
                    try:
                        item.terminate()
                    except (psutil.Error, OSError):
                        pass
                try:
                    psutil.wait_procs(children + [root], timeout=8)
                except (psutil.Error, OSError):
                    pass
                for item in children + [root]:
                    try:
                        if item.is_running():
                            item.kill()
                    except (psutil.Error, OSError):
                        pass
            except (psutil.Error, OSError):
                pass
        self._status = None
        return self.status()

    def repair_auth(self) -> dict[str, Any]:
        current = self.status()
        if not current["installed"]:
            raise DshError("DSH 未安装", "dsh_not_installed")
        stamp = time.strftime("%Y%m%d-%H%M%S")
        appdata_root = Path(os.environ.get("APPDATA") or (Path.home() / "AppData" / "Roaming"))
        appdata = appdata_root / "@deepseek-ai" / "dsh-desktop"
        appdata_backup = appdata.with_name(appdata.name + ".bak-tether-" + stamp)
        credentials = self.dsh_home / ".credentials.yaml"
        credentials_backup = credentials.with_name(credentials.name + ".bak-tether-" + stamp)
        self.stop()
        try:
            if appdata.exists():
                if appdata_backup.exists():
                    raise DshError("认证备份已存在", "dsh_backup_exists")
                shutil.move(str(appdata), str(appdata_backup))
            if credentials.exists():
                shutil.move(str(credentials), str(credentials_backup))
        except (OSError, shutil.Error) as exc:
            raise DshError(f"DSH 认证备份失败: {exc}", "dsh_repair_failed") from exc
        try:
            started = self.start()
        except DshError:
            if appdata_backup.exists() and not appdata.exists():
                shutil.move(str(appdata_backup), str(appdata))
            if credentials_backup.exists() and not credentials.exists():
                shutil.move(str(credentials_backup), str(credentials))
            raise
        return {
            "appdata_backup": str(appdata_backup) if appdata_backup.exists() else "",
            "credentials_backup": str(credentials_backup) if credentials_backup.exists() else "",
            "started": True,
            **started,
        }

    def restart(self) -> dict[str, Any]:
        current = self.status()
        if not current["installed"]:
            raise DshError("DSH 未安装", "dsh_not_installed")
        if not current["running"]:
            return self.start()
        if self._ensure_plugin_ready():
            current = self._scan_status()
            self._status = dict(current)
            self._status_at = time.monotonic()
            if not current["running"]:
                return self._start(verify_plugin=False)
        log = self.dsh_home / "storages" / "tether" / "dsh-restart.log"
        env = _app_env()
        env["PYTHONPATH"] = str(Path(__file__).resolve().parents[2]) + (
            os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
        env["PYTHONIOENCODING"] = "utf-8"
        args = [sys.executable, "-m", "tether.node.dsh_restart",
                "--descriptor", str(self.descriptor), "--log", str(log),
                "--delay", "0.8", "--wait", "60",
                "--host-pid", str(int(current.get("pid") or 0)),
                "--dsh-home", str(self.dsh_home)]
        kwargs: dict[str, Any] = {
            "cwd": str(Path(__file__).resolve().parents[2]),
            "env": env,
            "stdin": subprocess.DEVNULL,
            "stdout": subprocess.DEVNULL,
            "stderr": subprocess.DEVNULL,
            "close_fds": True,
        }
        if os.name == "nt":
            kwargs["creationflags"] = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
        try:
            subprocess.Popen(args, **kwargs)
        except OSError as exc:
            raise DshError(f"DSH 重启失败: {exc}", "dsh_restart_failed") from exc
        self._status = None
        return {"restarting": True, **self.status()}

    def install(self) -> dict[str, Any]:
        current = self.status()
        if current["running"]:
            return current
        if self._state.get("installing") is True:
            return self.status()
        feed = self._feed()
        self._write_state(installing=True, stage="download", progress=0, version=feed["version"], error="")
        self._status = None
        thread = threading.Thread(target=self._install_worker, args=(feed,), daemon=True, name="tether-dsh-install")
        thread.start()
        return self.status()

    def upgrade(self, action: str, expected: str, check_target) -> dict[str, Any]:
        with self._upgrade_lock:
            if self._state.get("installing"):
                return self.status()
            instance = check_target(require_idle=action == "apply")
            installation = DesktopInstall.read(Path(instance["exe"]))
            if action == "apply":
                prepared = self._prepared_upgrade
                if (not prepared or prepared[0]["version"] != expected or prepared[2] != installation
                        or prepared[3] != instance):
                    raise DshError("DSH 版本已变化，请重新检查更新", "dsh_version_changed")
                self._prepared_upgrade = None
                self._write_state(installing=True, stage="verify", progress=90, error="", awaiting_surface=False)
                threading.Thread(target=self._apply_upgrade, args=(*prepared, check_target),
                                 daemon=True, name="tether-dsh-upgrade").start()
                self._status = None
                return self.status()
            feed = self._feed(installation.channel)
            available = _version_key(feed["version"]) > _version_key(installation.version)
            if action == "check":
                return {"current_version": installation.version, "channel": installation.channel,
                        "candidate_version": feed["version"], "available": available}
            if not available or expected != feed["version"]:
                raise DshError("没有匹配的 DSH 更新，请重新检查", "dsh_version_changed")
            self._prepared_upgrade = None
            self._write_state(installing=True, stage="download", progress=0, candidate_version=expected,
                              current_version=installation.version, channel=installation.channel, error="")
            self._status = None
            threading.Thread(target=self._install_worker, args=(feed,), kwargs={"prepare": (installation, instance)},
                             daemon=True, name="tether-dsh-upgrade-download").start()
            return self.status()

    @staticmethod
    def upgrade_executable(pid: int) -> str:
        try:
            return str(Path(_desktop_process(pid).exe()).resolve(strict=True))
        except (psutil.Error, OSError) as exc:
            raise DshError("无法核实目标 Desktop 的程序路径", "dsh_host_unverified") from exc

    def _apply_upgrade(self, feed, installer, installation, instance, check_target) -> None:
        stopped = False
        upgraded_install: DesktopInstall | None = None
        try:
            digest = hashlib.sha512()
            with installer.open("rb") as archive:
                for chunk in iter(lambda: archive.read(1024 * 1024), b""):
                    digest.update(chunk)
            if installer.stat().st_size != feed["size"] or digest.digest() != base64.b64decode(feed["sha512"]):
                raise DshError("DSH 安装包校验失败", "dsh_install_invalid")
            if check_target(require_idle=True) != instance or DesktopInstall.read(installation.exe) != installation:
                raise DshError("目标 DSH 安装或实例已变化，请重新检查", "dsh_version_changed")
            self._stop_upgrade_instance(instance["pid"], instance["exe"])
            stopped = True
            self._status = None
            # Some installers start the new host themselves. Stage the compatible
            # plugin in the existing profile while the old, idle host is stopped.
            if (self.dsh_home / "profiles" / "desktop" / "package.json").is_file():
                self._prepare_installed_surface(running=self._running(installation.exe)[0])
            self._run_installer(installer, installation.exe.parent)
            actual = DesktopInstall.read(installation.exe)
            if actual.exe != installation.exe or actual.version != feed["version"]:
                raise DshError("原安装路径中的产品或版本与候选不符", "dsh_version_changed")
            upgraded_install = actual
            version = self._prepare_installed_surface(running=self._running(actual.exe)[0])
            self._reopen_upgrade_host(instance, check_target, plugin_version=version)
            self._write_state(
                installing=False,
                stage="done",
                progress=100,
                current_version=actual.version,
                channel=actual.channel,
                candidate_version="",
                error="",
            )
        except (DshError, OSError, ValueError) as exc:
            message = str(exc)
            stage = "error"
            extra: dict[str, Any] = {}
            if stopped:
                if upgraded_install is not None:
                    extra = {
                        "current_version": upgraded_install.version,
                        "channel": upgraded_install.channel,
                        "candidate_version": "",
                        "awaiting_surface": True,
                    }
                else:
                    try:
                        if DesktopInstall.read(installation.exe) != installation:
                            raise DshError("原版本已被更改")
                        self._reopen_upgrade_host(instance, check_target)
                        message += "。原版本已在原工作区重新启动，会话读取已确认。"
                    except (DshError, OSError) as recovery:
                        stage = "repair_required"
                        message += (f"。{recovery}。请在目标节点使用原版本 {installation.version} "
                                    f"的官方安装器修复 {installation.exe.parent}，保留 {self.dsh_home}。"
                                    "官方桌面端下载：https://www.deepseek.com/zh/download/")
            self._write_state(installing=False, stage=stage, error=message, **extra)
        finally:
            self._status = None

    def _reopen_upgrade_host(self, previous, check_target, *, plugin_version: str = "") -> None:
        from . import dsh_plugin

        def is_ready() -> bool:
            try:
                live = check_target(require_idle=False, after_restart=True)
            except DshError:
                return False
            return (live["pid"] != previous["pid"] and live["profile"] == previous["profile"]
                    and Path(live["exe"]) == Path(previous["exe"])
                    and (not plugin_version or self._surface_loaded(live["pid"], plugin_version)))

        if is_ready():
            return
        if not self._running(Path(previous["exe"]))[0]:
            self._spawn({"installed": True, "exe": previous["exe"]})
        deadline = time.monotonic() + (dsh_plugin.DESCRIPTOR_TIMEOUT if plugin_version else 30)
        while time.monotonic() < deadline:
            if is_ready():
                return
            time.sleep(1)
        if plugin_version:
            raise DshError("新版 DSH 已安装，但尚未确认原工作区的 Tether 插件已加载且会话可读",
                           "dsh_host_unverified")
        raise DshError("原安装路径和工作区的 DSH 会话读取尚未确认", "dsh_host_unverified")

    def _stop_upgrade_instance(self, pid: int, exe: str) -> None:
        try:
            root = _desktop_process(pid)
            if Path(root.exe()).resolve() != Path(exe):
                raise DshError("无法确认 DSH Desktop 进程归属", "dsh_host_unverified")
            processes = root.children(recursive=True) + [root]
            root.terminate()
            _, alive = psutil.wait_procs(processes, timeout=8)
            if alive:
                raise DshError("目标 DSH 未完全退出，请在笔记本结束该 DSH 后重试", "dsh_stop_failed")
        except psutil.Error as exc:
            raise DshError("目标 DSH 实例已变化或没有结束进程的权限", "dsh_stop_failed") from exc

    def _feed(self, channel: str | None = None) -> dict[str, Any]:
        override = os.environ.get("TETHER_DSH_FEED_URL", "").strip() if channel is None else ""
        url = (DEFAULT_FEED.rsplit("/", 1)[0] + "/" + channel + ".yml") if channel else override or DEFAULT_FEED
        parsed = urllib.parse.urlsplit(url)
        if parsed.scheme != "https":
            raise DshError("DSH 更新源必须是 HTTPS", "dsh_feed_invalid")
        if parsed.hostname != FEED_HOST and not override:
            raise DshError("DSH 更新源不在允许的域名", "dsh_feed_invalid")
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "Tether/DSH-installer"})
            with urllib.request.urlopen(request, timeout=30) as response:
                text = response.read(512 * 1024).decode("utf-8", "replace")
        except OSError as exc:
            raise DshError(f"读取 DSH 更新源失败: {exc}", "dsh_feed_unreachable") from exc
        feed = _parse_feed(text)
        artifact = urllib.parse.urlsplit(feed["url"])
        if artifact.scheme != "https" or (artifact.hostname != FEED_HOST and not override):
            raise DshError("DSH 安装包地址不在允许的域名", "dsh_feed_invalid")
        if feed["size"] > MAX_INSTALLER_BYTES:
            raise DshError("DSH 安装包超过大小上限", "dsh_feed_invalid")
        return feed

    def _install_worker(self, feed: dict[str, Any], *, prepare=None) -> None:
        try:
            self.installer_dir.mkdir(parents=True, exist_ok=True)
            installer = self.installer_dir / f"deepseek-harness-{feed['version']}-win-x64.exe"
            partial = installer.with_suffix(".part")
            digest = hashlib.sha512()
            received = 0
            request = urllib.request.Request(feed["url"], headers={"User-Agent": "Tether/DSH-installer"})
            with urllib.request.urlopen(request, timeout=60) as response, partial.open("wb") as output:
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    received += len(chunk)
                    if received > feed["size"]:
                        raise DshError("DSH 安装包大小与清单不一致", "dsh_install_invalid")
                    digest.update(chunk)
                    output.write(chunk)
                    self._write_state(progress=min(90, int(received * 90 / max(1, feed["size"]))))
            if received != feed["size"]:
                raise DshError("DSH 安装包大小与清单不一致", "dsh_install_invalid")
            expected = base64.b64decode(feed["sha512"])
            if digest.digest() != expected:
                raise DshError("DSH 安装包校验失败", "dsh_install_invalid")
            partial.replace(installer)
            if prepare is not None:
                self._prepared_upgrade = (feed, installer, *prepare)
                self._write_state(installing=False, stage="upgrade_ready", progress=90, error="")
                return
            self._apply_installer(installer)
            self._write_state(installing=False, stage="done", progress=100, error="")
        except DshError as exc:
            self._write_state(installing=False, stage="error", error=str(exc))
        except (OSError, ValueError) as exc:
            self._write_state(installing=False, stage="error", error=f"DSH 安装失败: {exc}")
        finally:
            self._status = None

    def _run_installer(self, installer: Path, directory: Path | None = None) -> None:
        self._write_state(stage="install", progress=95)
        kwargs = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL,
                  "stderr": subprocess.DEVNULL, "close_fds": True}
        if os.name == "nt":
            kwargs["creationflags"] = CREATE_NO_WINDOW
        # NSIS requires /D= to be last and unquoted, even for paths with spaces.
        command = f'"{installer}" /S /D={directory}' if directory else [str(installer), "/S"]
        process = subprocess.Popen(command, **kwargs)
        try:
            exit_code = process.wait(timeout=600)
        except subprocess.TimeoutExpired:
            self._write_state(stage="installer_wait", error="安装器仍在运行，正在等待其退出。")
            self._status = None
            exit_code = process.wait()
        if exit_code:
            raise DshError(f"DSH 安装程序退出码为 {exit_code}", "dsh_install_failed")
        self._write_state(stage="verify", progress=98)
        self._status = None

    def _apply_installer(self, installer: Path) -> None:
        from . import dsh_plugin
        self._run_installer(installer)
        current = self.status()
        if not current["installed"]:
            raise DshError("DSH 安装后未找到程序", "dsh_install_failed")
        version = self._prepare_installed_surface(running=current["running"])
        self._start(verify_plugin=False)
        descriptor = dsh_plugin._wait_descriptor(self, 0, time.time())
        if not self._surface_loaded(descriptor["pid"], version):
            raise DshError("DSH 已安装，但原工作区尚未加载匹配的 Tether 插件", "dsh_host_unverified")
