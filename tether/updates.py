"""Safe, transactional updater for Tether APP, plugin, and node artifacts."""

from __future__ import annotations

import filecmp
import hashlib
import copy
import http.client
import socket
import subprocess
import sys
import threading
import time
import io
import json
import os
import platform
import re
import shutil
import sqlite3
import stat
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from concurrent.futures import wait as futures_wait
from pathlib import Path, PurePosixPath
from typing import Any, Callable

import psutil

from .release import ReleaseSignatureError, verify_signature
try:
    from .updater_core import (
        DEFAULT_HEALTH_DEADLINE_SECONDS,
        DEFAULT_HEALTH_PORT,
        DEFAULT_MIN_ALIVE_SECONDS,
        ArtifactDownloader,
        collect_artifact_sources,
        require_disk_space,
        resolve_component_artifact,
        validate_manifest_v2_fields,
    )
    from .updater_core.sentinel import spawn_detached_sentinel
    _HAS_UPDATER_CORE = True
except ImportError:
    _HAS_UPDATER_CORE = False
    DEFAULT_HEALTH_DEADLINE_SECONDS = 30.0
    DEFAULT_MIN_ALIVE_SECONDS = 5.0
    DEFAULT_HEALTH_PORT = 18894 if sys.platform == "win32" else 18893
    ArtifactDownloader = None  # type: ignore[assignment]
    collect_artifact_sources = None  # type: ignore[assignment]
    require_disk_space = None  # type: ignore[assignment]
    resolve_component_artifact = None  # type: ignore[assignment]
    validate_manifest_v2_fields = None  # type: ignore[assignment]
    spawn_detached_sentinel = None  # type: ignore[assignment]


UPDATER_VERSION = "0.2.31"
CREATE_NO_WINDOW = 0x08000000
DETACHED_PROCESS = 0x00000008
CREATE_NEW_PROCESS_GROUP = 0x00000200
# Byte locked on Windows so the JSON holder record at offset 0 stays readable.
LOCK_BYTE_OFFSET = 4096
LEGACY_BASELINE_VERSION = "0.2.0"
UPDATE_PROTOCOL = 1
MIN_UPDATE_PROTOCOL = 1
MAX_UPDATE_PROTOCOL = 1
DEFAULT_MANIFEST_URL = (
    "https://github.com/qi001007/tether-harness/releases/latest/download/tether-update.json"
)
MAX_MANIFEST_BYTES = 256 * 1024

GITHUB_LATEST_RE = re.compile(r"https://github\.com/([^/]+)/([^/]+)/releases/latest/download/([^/?#]+)")
_LATEST_RESOLVE_CACHE: dict[str, tuple[float, str]] = {}
_LATEST_RESOLVE_TTL = 300.0


def _resolve_latest_manifest_url(url: str) -> str:
    """Resolve GitHub's edge-cached latest redirect through the release API."""
    match = GITHUB_LATEST_RE.fullmatch(url)
    if not match:
        return url
    now = time.monotonic()
    cached = _LATEST_RESOLVE_CACHE.get(url)
    if cached is not None and cached[0] > now:
        return cached[1]
    owner, repo, asset = match.groups()
    resolved = url
    try:
        request = urllib.request.Request(
            f"https://api.github.com/repos/{owner}/{repo}/releases/latest",
            headers={"Accept": "application/vnd.github+json", "User-Agent": "Tether-Updater"})
        with urllib.request.urlopen(request, timeout=MANIFEST_SOURCE_TIMEOUT) as response:
            data = json.loads(response.read(MAX_MANIFEST_BYTES))
        tag = data.get("tag_name")
        if isinstance(tag, str) and re.fullmatch(r"v\d+\.\d+\.\d+", tag):
            resolved = f"https://github.com/{owner}/{repo}/releases/download/{tag}/{asset}"
    except Exception:
        resolved = url
    _LATEST_RESOLVE_CACHE[url] = (now + _LATEST_RESOLVE_TTL, resolved)
    return resolved
MAX_ARCHIVE_BYTES = 180 * 1024 * 1024
MAX_DEB_BYTES = 1024 * 1024 * 1024
MAX_UNPACKED_BYTES = 640 * 1024 * 1024
MAX_FILE_BYTES = 128 * 1024 * 1024
MAX_ARCHIVE_FILES = 8192
MAX_COMPRESSION_RATIO = 200
COMPONENTS = {"app", "plugin", "node"}
# The plugin can load into a running DSH host through HMR; only restart the host
# when that handshake has not landed within this window.
PLUGIN_HOT_RELOAD_GRACE = 8.0
MANIFEST_CHECK_CACHE_TTL = 60.0
MANIFEST_DISK_CACHE_TTL = 600.0
MANIFEST_DISK_MAX_AGE = 7 * 24 * 3600.0
# Discovery is raced, not queued: the update page needs the first signed manifest
# in seconds, so no single source may hold the whole check behind its own timeout.
MANIFEST_SOURCE_TIMEOUT = 3.0
MANIFEST_RACE_TIMEOUT = 4.5
# Artifacts stream to disk. A node capped at 384 MiB has to be able to pull a
# 900 MiB Debian package, so the budget is per stalled read, never per download.
DOWNLOAD_BLOCK_BYTES = 256 * 1024
DOWNLOAD_READ_TIMEOUT = 20.0
SLOW_SOURCE_SAMPLE_SECONDS = 30
SLOW_SOURCE_BYTES_PER_SECOND = 128 * 1024
SLOW_SOURCE_REMAINING_SECONDS = 180
DOWNLOAD_ATTEMPTS = 4
DOWNLOAD_BACKOFF_SECONDS = (0.5, 2.0, 5.0)
DOWNLOAD_HEADROOM_BYTES = 512 * 1024 * 1024
# A release aimed at a fleet must not start a hundred pulls on the same second.
# Unless the Hub narrows the window, each device offsets by hash(device_id) inside
# this span.
PREFETCH_JITTER_SECONDS = 1800.0
ARTIFACT_SOURCE_KINDS = ("origin", "hub_mirror", "explicit_mirror", "lan_mirror")
# A source that answered and then refused us on release policy is a different
# fact from a source that never replied. Only the first is worth showing: if
# network noise landed in here, people would stop reading the field.
TRANSPORT_REJECTION_CODES = frozenset({
    "download_failed", "manifest_missing", "manifest_unavailable",
    "insecure_url", "insecure_redirect",
})
_manifest_cache_lock = threading.Lock()
_manifest_check_cache: dict[tuple, tuple[float, dict[str, Any]]] = {}
_manifest_check_flights: dict[tuple, Future[dict[str, Any]]] = {}
_download_locks: dict[str, threading.Lock] = {}

PLUGIN_PACKAGE_MAP = {
    "dsh-plugin-tether": "tether-dsh-plugin",
    "dsh-plugin-tether-client": "tether-dsh-client",
    "tether-dsh-native-ui": "tether-dsh-native-ui",
    "tether-dsh-surface": "tether-dsh-surface",
}
PLUGIN_ALLOWED_FILES = {
    "dsh-plugin-tether": {"lib/index.js", "cordis.patch.yml", "package.json"},
    "dsh-plugin-tether-client": {"lib/index.js", "lib/client.js", "package.json", "version.json"},
    "tether-dsh-native-ui": {"lib/index.js", "lib/client.js", "package.json", "LICENSE", "README.md"},
    "tether-dsh-surface": {"lib/index.js", "lib/local-updates.js", "package.json"},
}
PLUGIN_UPDATER_FILES = {
    "updater/tether/__init__.py",
    "updater/tether/updates.py",
    "updater/tether/updates_cli.py",
    "updater/tether/release.py",
    "updater/tether/ed25519.py",
    "updater/tether/node/__init__.py",
    "updater/tether/node/dsh_sessions.py",
    "updater/tether/node/dsh_restart.py",
}

APP_ALLOWED = (
    "apps/tether-app/",
    "packages/tether-ui/src/",
    "packages/tether-ui/web/",
    "assets/",
    "tether/__init__.py",
    "tether/updates.py",
    "tether/updates_cli.py",
    "tether/release.py",
    "tether/ed25519.py",
    "tether/updater_core/",
    "desktop/install-app.ps1",
    "desktop/install-app.cmd",
    "version.json",
)
NODE_ALLOWED = (
    "tether/",
    "packages/dsh-plugin-tether/",
    "packages/dsh-plugin-tether-client/",
    "packages/tether-dsh-native-ui/",
    "packages/tether-dsh-surface/",
    "laptop/tether-node.ps1",
    "laptop/bootstrap-node.ps1",
    "laptop/install-node.sh",
    "pyproject.toml",
    "version.json",
    "THIRD_PARTY_NOTICES.md",
)
EXCLUDED_PARTS = {
    ".env", ".git", ".venv", "node_modules", "data", ".runtime", "work-local",
    "work", "__pycache__", ".pytest_cache", "credentials", ".credentials.yaml",
}
ERROR_MESSAGES = {
    "insecure_url": "更新地址必须使用受信任的 HTTPS 地址。",
    "insecure_redirect": "更新服务器尝试了不安全的跳转。",
    "manifest_missing": "当前更新源尚未提供统一更新清单。",
    "download_failed": "更新文件下载失败。",
    "download_waiting_recovery": "更新下载等待恢复。",
    "artifact_not_found": "更新源尚未提供该更新文件。",
    "download_too_large": "更新文件超过大小限制。",
    "hash_mismatch": "更新文件校验失败。",
    "invalid_manifest": "更新清单格式无效。",
    "unsupported_manifest": "更新清单版本不受支持。",
    "unsupported_protocol": "更新协议版本不兼容。",
    "client_update_required": "更新源要求更高版本的 Tether 客户端，请先手动安装最新发行版。",
    "signature_missing": "更新清单未签名，已阻止安装。",
    "signature_invalid": "更新清单签名校验失败，已阻止安装。",
    "manifest_unavailable": "暂时无法获取更新清单，请稍后重试。",
    "artifact_too_large": "更新文件超过大小限制。",
    "artifact_hash_mismatch": "更新文件校验失败。",
    "debian_artifact_unavailable": "当前设备没有可用的受签名 Debian 更新包。",
    "debian_package_invalid": "准备的 Debian 更新包与签名清单不匹配。",
    "rollout_paused": "该版本正在分批发布，当前设备暂未开放。",
    "updater_too_old": "当前更新器版本过旧。",
    "dirty_checkout": "检测到未提交的开发文件，已阻止更新以保留本地工作。",
    "plugin_package_missing": "DeepSeek Harness 桌面配置中缺少待更新的 Tether 插件包。",
    "plugin_source_unavailable": "DSH 插件 file: 源码依赖目录无法安全确认，已阻止更新。",
    "plugin_profile_changed": "更新准备后当前 DSH profile 已变化，请重新检查并准备更新。",
    "dependency_install_failed": "虚拟环境依赖安装失败，已尝试恢复原环境。",
    "channel_not_selected": "此更新清单与设备选择的更新通道不匹配。",
    "dependency_change_requires_manual_install": "更新包含依赖变化，需要手动安装依赖后再更新。",
    "update_busy": "另一个更新正在进行。",
    "no_update": "当前组件已经是最新版本。",
    "apply_failed": "更新失败，已尝试恢复备份。",
    "rollback_failed": "更新失败且自动恢复未完成，原始文件备份已保留，请先恢复备份。",
    "local_state_error": "更新状态无法读取或写入。",
    "local_version_unknown": "无法确认当前安装版本，已阻止更新。",
    "target_missing": "未找到可更新的安装目录。",
    "app_not_installed": "未找到与当前设备和 Hub 凭据匹配的本机 APP 安装记录。",
    "checkout_state_unknown": "无法确认开发目录状态，已阻止更新。",
    "prepared_id_required": "apply 操作需要 prepared_id。",
    "transaction_not_found": "未找到该 Node 更新事务。",
    "transaction_mismatch": "该更新事务不属于当前组件。",
    "transaction_state_invalid": "该更新事务当前状态不允许此操作。",
    "transaction_path_invalid": "更新事务目录不安全。",
    "transaction_target_invalid": "更新事务包含安装目录之外的目标。",
    "transaction_backup_invalid": "更新事务备份路径不安全。",
    "prepared_stale": "准备的更新已过期，当前版本已变化，请重新检查和准备。",
    "invalid_archive_version": "更新压缩包版本与清单不一致。",
    "invalid_json": "更新数据格式无效。",
    "invalid_version": "更新版本号不符合 SemVer。",
    "invalid_response": "更新服务器返回了无效响应。",
    "file_not_allowed": "更新包包含不允许修改的文件。",
    "unsafe_archive_path": "更新包包含不安全的文件路径。",
    "unsafe_archive_entry": "更新包包含不安全的文件类型。",
    "invalid_archive": "更新压缩包损坏。",
    "invalid_archive_layout": "更新压缩包目录结构不受支持。",
    "incomplete_archive": "更新压缩包缺少必要组件文件。",
    "prepared_hash_mismatch": "暂存文件校验失败，请重新准备更新。",
    "transaction_already_rolled_back": "更新已在本地健康哨兵超时或崩溃后自动回滚。",
    "health_probe_failed": "新版本本地健康探测未通过，已触发自动回滚。",
    "app_busy": "APP或原生DSH中仍有运行任务，请等待任务结束后重试。",
}
ACTIVE_RUN_STATES = ("queued", "dispatching", "running", "cancelling")
SEMVER_RE = re.compile(
    r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?"
    r"(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$"
)


class UpdateError(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code
        # Which configured feed produced this refusal. Without it a policy
        # rejection and a dead mirror look identical in every downstream report.
        self.source = ""


def _semver(value: Any) -> tuple[int, int, int, tuple[str, ...]]:
    if not isinstance(value, str):
        raise UpdateError("invalid_version")
    match = SEMVER_RE.fullmatch(value)
    if not match:
        raise UpdateError("invalid_version")
    major, minor, patch = (int(match.group(i)) for i in (1, 2, 3))
    prerelease = tuple((match.group(4) or "").split(".")) if match.group(4) else ()
    return major, minor, patch, prerelease


def _tree_path(path: Path) -> Path:
    """Staged assets and backups can exceed MAX_PATH even when their roots are short."""
    if os.name != "nt":
        return path
    absolute = os.path.abspath(path)
    if absolute.startswith("\\\\?\\"):
        return Path(absolute)
    if absolute.startswith("\\\\"):
        return Path("\\\\?\\UNC\\" + absolute[2:])
    return Path("\\\\?\\" + absolute)


def _long_path(path: Path) -> Path:
    """Expand Windows 8.3 components without resolving links in the path."""
    if os.name != "nt":
        return path
    try:
        import ctypes
        kernel32 = ctypes.windll.kernel32
        size = kernel32.GetLongPathNameW(str(path), None, 0)
        if not size:
            return path
        buffer = ctypes.create_unicode_buffer(size)
        if not kernel32.GetLongPathNameW(str(path), buffer, size):
            return path
        return Path(buffer.value)
    except (AttributeError, OSError, ValueError):
        return path


def _restart_cleared(applied: dict[str, Any] | None, current_pid: int | None,
                     current_updated_at: float | None = None) -> bool:
    """Clear restart_required once a DSH host has loaded the new plugin bundle.

    A recorded host pid clears when that host is replaced. When the apply found no
    running host (DSH was closed), nothing was holding the old bundle in memory, so
    the next host that publishes its descriptor after the apply has the new files.
    """
    if not isinstance(applied, dict) or applied.get("restart_required") is not True:
        return False
    applied_pid = applied.get("dsh_pid")
    if type(applied_pid) is int:
        return current_pid is not None and current_pid != applied_pid
    applied_at = applied.get("applied_at")
    return bool(current_pid is not None
                and (type(applied_at) is int or type(applied_at) is float)
                and current_updated_at is not None
                and current_updated_at >= applied_at - 5000)


def _runtime_loaded(applied: dict[str, Any] | None, host: dict[str, Any] | None) -> bool:
    """The live DSH host already runs the applied plugin bundle.

    A hot reload keeps the host pid; the surface descriptor carries the version
    of the plugin bundle the host actually loaded, so that version is the
    handshake instead of a pid change.
    """
    if not isinstance(applied, dict) or applied.get("restart_required") is not True:
        return False
    version = applied.get("version")
    if not isinstance(version, str) or not version:
        return False
    if not isinstance(host, dict) or host.get("descriptor_pid") is None:
        return False
    return host.get("plugin_version") == version


def _dsh_host_restarted(applied: dict[str, Any], host: dict[str, Any]) -> bool:
    if not _runtime_loaded(applied, host) or host.get("profile") != applied.get("dsh_profile"):
        return False
    applied_at, started_at = applied.get("applied_at"), host.get("started_at")
    if type(applied_at) not in (int, float) or type(started_at) not in (int, float):
        return False
    old_pid = applied.get("dsh_pid")
    # When no old PID was discoverable, the Host start time still distinguishes
    # a fresh launch from an existing Host republishing after hot reload.
    return started_at >= applied_at and (
        old_pid is None or (host["descriptor_pid"] != old_pid and not psutil.pid_exists(old_pid))
    )


def _looks_like_dsh_host(process: psutil.Process) -> bool | None:
    """True for the running DSH host, None when its command line is unreadable."""
    try:
        cmdline = process.cmdline()
    except psutil.NoSuchProcess:
        return False
    except (psutil.Error, OSError):
        return None
    if any(isinstance(arg, str) and "dsh-desktop-host" in arg for arg in cmdline):
        return True
    try:
        name = (process.name() or "").lower()
    except (psutil.Error, OSError):
        name = ""
    return None if "deepseek harness" in name else False


def _scan_dsh_host_pid(dsh_home: Path | None = None) -> int | None:
    """Find the DSH host when the descriptor is missing or holds a stale pid.

    With a home, only a host whose profile lives below that home counts; the
    scanner must never pick an unrelated DSH installation or a test fixture.
    """
    root = Path(dsh_home).resolve() if dsh_home is not None else None
    for process in psutil.process_iter(["pid", "name", "cmdline"]):
        try:
            pid = process.info.get("pid")
            name = str(process.info.get("name") or "").lower()
            cmdline = process.info.get("cmdline") or []
        except (psutil.Error, OSError):
            continue
        if type(pid) is not int or not any(
                isinstance(arg, str) and "dsh-desktop-host" in arg for arg in cmdline):
            continue
        if not ("deepseek harness" in name or any(
                isinstance(arg, str) and "deepseek harness" in arg.lower() for arg in cmdline[:1])):
            continue
        if root is not None:
            profile = next((arg for arg in cmdline
                            if isinstance(arg, str) and os.path.isabs(arg)
                            and os.path.basename(os.path.dirname(arg)) == "profiles"), None)
            if profile is None:
                try:
                    home = process.environ().get("DSH_HOME")
                except (psutil.Error, OSError):
                    home = None
                if not home:
                    continue
                profile = os.path.join(home, "profiles", "desktop")
            try:
                Path(profile).resolve().relative_to(root)
            except (ValueError, OSError):
                continue
        return pid
    return None


def _is_newer(remote: str, current: str) -> bool:
    r = _semver(remote)
    c = _semver(current)
    if r[:3] != c[:3]:
        return r[:3] > c[:3]
    if not r[3] and c[3]:
        return True
    if r[3] and not c[3]:
        return False
    for left, right in zip(r[3], c[3]):
        if left == right:
            continue
        left_num = left.isdigit()
        right_num = right.isdigit()
        if left_num and right_num:
            return int(left) > int(right)
        if left_num != right_num:
            return not left_num
        return left > right
    return len(r[3]) > len(c[3])


def _rollout_item(item: dict[str, Any]) -> dict[str, Any] | None:
    rollout = item.get("rollout")
    if not isinstance(rollout, dict):
        return None
    percent = rollout.get("percent", 100)
    if type(percent) is not int or not 0 <= percent <= 100:
        raise UpdateError("invalid_manifest")
    include = rollout.get("include", [])
    exclude = rollout.get("exclude", [])
    for values in (include, exclude):
        if not isinstance(values, list) or len(values) > 500:
            raise UpdateError("invalid_manifest")
        if any(not isinstance(value, str) or not value or len(value) > 200 for value in values):
            raise UpdateError("invalid_manifest")
    return {"percent": percent, "include": include, "exclude": exclude, "hold": rollout.get("hold") is True}


def _rollout_allows(item: dict[str, Any], component: str, version: str, device: str) -> bool:
    rollout = _rollout_item(item)
    if rollout is None:
        return True
    if rollout["hold"]:
        return False
    if device and device in rollout["include"]:
        return True
    if device and device in rollout["exclude"]:
        return False
    percent = rollout["percent"]
    if percent >= 100:
        return True
    if percent <= 0:
        return False
    bucket = int(hashlib.sha256(f"{device}|{component}|{version}".encode("utf-8")).hexdigest()[:8], 16) % 100
    return bucket < percent


def _is_withdrawn(manifest: dict[str, Any], component: str, version: str) -> bool:
    """Whether the release feed marks this package as withdrawn.

    The list reaches us either inside a signed manifest or merged in afterwards from
    the Hub's withdrawal header, never from a table baked into one APP build: a
    device still on an older release has no such table and would keep offering the
    pulled package.
    """
    listed = manifest.get("withdrawn")
    if not isinstance(listed, dict):
        return False
    try:
        base = _semver(version)[:3]
        return any(_semver(value)[:3] == base for value in listed.get(component) or [])
    except UpdateError:
        return False


def parse_withdrawn_header(value: str | None) -> dict[str, list[str]]:
    """Decode the Hub's `X-Tether-Withdrawn: app:0.5.14;node:` ledger.

    The ledger is a header rather than a manifest field because canonical_bytes()
    signs every key except `signature`: an injected field would change the signed
    bytes and every client would answer signature_invalid.
    """
    table: dict[str, list[str]] = {}
    for group in str(value or "").split(";"):
        if not group or ":" not in group:
            continue
        component, _, versions = group.partition(":")
        component = component.strip()
        if component not in COMPONENTS:
            continue
        entries = [entry.strip() for entry in versions.split(",") if entry.strip()]
        if entries:
            table.setdefault(component, []).extend(entries)
    return table


class _ManifestWithWithdrawals(dict):
    """Cache the signed document separately from the Hub's additional vetoes."""

    def __init__(self, manifest: dict, withdrawals: dict):
        super().__init__(manifest)
        self.signed_document = manifest
        self.withdrawals = withdrawals


def merge_withdrawn(manifest: dict[str, Any], table: dict[str, list[str]]) -> dict[str, Any]:
    """Fold the header ledger into a manifest that has already been verified.

    Upstream-declared entries are kept: the header is an additional authority, not a
    replacement, so a Hub that has not been told about a withdrawal cannot undo one
    the release owner signed.
    """
    if not table:
        return manifest
    merged = _ManifestWithWithdrawals(manifest, table)
    existing = merged.get("withdrawn")
    combined: dict[str, list[str]] = ({str(key): list(value) for key, value in existing.items()}
                                      if isinstance(existing, dict) else {})
    for component, versions in table.items():
        combined[component] = sorted(set(combined.get(component, [])) | set(versions))
    merged["withdrawn"] = combined
    return merged


def _safe_device(value: str | None) -> str:
    raw = value if isinstance(value, str) and value.strip() else os.environ.get("TETHER_DEVICE", "")
    if not raw:
        raw = socket.gethostname()
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", str(raw).strip())[:120].strip("-")
    return cleaned or "unknown"


def select_profile(dsh_home: Path, preferred: str | None = None) -> str | None:
    """Pick the DSH profile that actually contains the Tether plugin."""
    if preferred and re.fullmatch(r"[A-Za-z0-9_-]{1,80}", preferred):
        candidate = Path(dsh_home) / "profiles" / preferred / "node_modules" / "tether-dsh-client"
        if candidate.is_dir():
            return preferred
    profiles = Path(dsh_home) / "profiles"
    try:
        entries = [path for path in profiles.iterdir() if path.is_dir()]
    except OSError:
        return None
    found: list[tuple[float, str]] = []
    for path in entries:
        client = path / "node_modules" / "tether-dsh-client" / "package.json"
        if client.is_file():
            try:
                found.append((client.stat().st_mtime, path.name))
            except OSError:
                found.append((0.0, path.name))
    if not found:
        return None
    for _mtime, name in found:
        if name == "desktop":
            return name
    return max(found)[1]


def _json_object(raw: bytes) -> dict[str, Any]:
    try:
        value = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeError, ValueError):
        raise UpdateError("invalid_json") from None
    if not isinstance(value, dict):
        raise UpdateError("invalid_json")
    return value


def _controller_origin(value: str | None) -> str:
    try:
        parsed = urllib.parse.urlsplit(str(value or ""))
        scheme = {"ws": "http", "wss": "https"}.get(parsed.scheme.lower(), parsed.scheme.lower())
        if scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
            return ""
        host = parsed.hostname.lower()
        if ":" in host:
            host = f"[{host}]"
        port = parsed.port
        default = (scheme == "http" and port == 80) or (scheme == "https" and port == 443)
        return f"{scheme}://{host}" + (f":{port}" if port and not default else "")
    except (TypeError, ValueError):
        return ""


def app_installation_path(controller_url: str | None, device: str) -> Path | None:
    origin = _controller_origin(controller_url)
    if not origin or not device:
        return None
    key = hashlib.sha256(f"{origin}\n{device}".encode("utf-8")).hexdigest()
    return Path.home() / ".tether" / "app-installations" / f"{key}.json"


def load_app_installation(controller_url: str | None, device: str, credential: str,
                          expected_root: Path | None = None) -> dict[str, Any] | None:
    """Load a local APP binding; a dead PID remains an installation, never a runtime."""
    path = app_installation_path(controller_url, device)
    if path is None or not credential:
        return None
    try:
        record = _json_object(path.read_bytes())
        origin = _controller_origin(controller_url)
        fingerprint = hashlib.sha256(f"{origin}\n{device}\n{credential}".encode("utf-8")).hexdigest()
        root_text = record.get("root")
        root_candidate = Path(root_text).expanduser() if isinstance(root_text, str) else None
        root = root_candidate.resolve() if root_candidate is not None and root_candidate.is_absolute() else None
        app_dir = root / "apps" / "tether-app" if root else None
        if (record.get("schema") != 1 or record.get("controller_origin") != origin
                or record.get("device_id") != device or record.get("credential_fingerprint") != fingerprint
                or root is None or root_candidate.is_symlink() or not root.is_dir()
                or str(root).startswith(("\\\\", "//")) or (root / "apps").is_symlink()
                or (root / "version.json").is_symlink()
                or app_dir is None or not (app_dir / "main.js").is_file()
                or app_dir.is_symlink()
                or (expected_root is not None and root != Path(expected_root).expanduser().resolve())):
            return None
        if os.name == "nt":
            import ctypes
            if ctypes.windll.kernel32.GetDriveTypeW(str(root.drive + "\\")) == 4:
                return None
        _semver(record.get("started_version"))
        pid = record.get("pid")
        started_at = record.get("process_started_at")
        if type(pid) is not int or pid <= 0 or type(started_at) not in (int, float):
            return None
        runtime_running = False
        try:
            process = psutil.Process(pid)
            exe = Path(process.exe()).resolve()
            argv = process.cmdline()
            command_paths = [str(arg).replace("/", "\\").casefold() for arg in argv if not str(arg).startswith("--")]
            app_folded = str(app_dir).replace("/", "\\").casefold().rstrip("\\")
            expected_exe = app_dir / "node_modules" / "electron" / "dist" / ("electron.exe" if os.name == "nt" else "electron")
            command_has_app = any(arg == app_folded or arg.startswith(app_folded + "\\") for arg in command_paths)
            runtime_running = (exe == expected_exe.resolve() and command_has_app
                               and not any(str(arg).startswith("--type=") for arg in argv)
                               and abs(process.create_time() - float(started_at)) <= 2.0)
        except (psutil.Error, OSError, ValueError):
            pass
        return {**record, "root": root, "runtime_running": runtime_running,
                "installed_version": _versions_from_root(root).get("app", "")}
    except (OSError, UpdateError, TypeError, ValueError):
        return None


def _versions_from_root(root: Path) -> dict[str, str]:
    try:
        data = _json_object((root / "version.json").read_bytes())
        components = data.get("components")
        if isinstance(components, dict) and isinstance(components.get("app"), str):
            _semver(components["app"])
            return {"app": components["app"]}
    except (OSError, UpdateError):
        pass
    return {}


def _sha256_path(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(64 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def __init__(self, allow_loopback_http: bool) -> None:
        super().__init__()
        self.allow_loopback_http = allow_loopback_http

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        old = urllib.parse.urlsplit(req.full_url)
        new = urllib.parse.urlsplit(newurl)
        if new.username or new.password or new.fragment:
            raise UpdateError("insecure_url")
        if old.scheme == "https" and new.scheme != "https":
            raise UpdateError("insecure_redirect")
        if new.scheme not in ({"https", "http"} if self.allow_loopback_http else {"https"}):
            raise UpdateError("insecure_url")
        if new.scheme == "http" and not _is_loopback(new.hostname):
            raise UpdateError("insecure_url")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _is_loopback(host: str | None) -> bool:
    if not host:
        return False
    normalized = host.strip("[]").lower()
    return normalized == "localhost" or normalized == "::1" or normalized.startswith("127.")


def _content_range(value: str | None) -> tuple[int, int, int] | None:
    match = re.fullmatch(r"bytes\s+(\d+)-(\d+)/(\d+)", (value or "").strip())
    if match:
        start, end, total = map(int, match.groups())
        return start, end, total
    return None


def hub_manifest_url(controller_url: str | None) -> str:
    """Derive the self-hosted Hub manifest from a controller origin.

    The Hub mirrors and re-verifies release artifacts, so it is the fast path;
    GitHub is only the upstream origin and stays last in the candidate list.
    """
    value = str(controller_url or "").strip()
    if not value:
        return ""
    try:
        parts = urllib.parse.urlsplit(value)
    except ValueError:
        return ""
    host = (parts.hostname or "").lower()
    if not host or host in {"127.0.0.1", "::1", "localhost"}:
        return ""
    if parts.scheme not in {"http", "https", "ws", "wss"}:
        return ""
    scheme = "https" if parts.scheme in {"wss", "https"} else "http"
    return f"{scheme}://{parts.netloc}/releases/manifest"


def debian_architecture(machine: str | None = None) -> str | None:
    """Map a host machine name to the Debian architecture used in package names.

    One mapping for the whole updater: the manifest validator, the deb artifact
    selector and the dpkg-owned update path must not each keep their own table,
    or an arm64 device gets a package built for one name and verified against
    another.
    """
    if sys.platform != "linux" and machine is None:
        return None
    value = (machine if machine is not None else platform.machine()).lower()
    return {"x86_64": "amd64", "amd64": "amd64",
            "aarch64": "arm64", "arm64": "arm64"}.get(value)


class UpdateManager:
    """Check, stage, and apply allowlisted component updates from a trusted manifest."""

    def __init__(
        self,
        root: Path,
        component: str = "node",
        dsh_home: Path | None = None,
        manifest_url: str | None = None,
        state_dir: Path | None = None,
        profile: str = "desktop",
        device: str | None = None,
        fallback_manifest_urls: list[str] | None = None,
        allow_unsigned: bool | None = None,
        public_key_hex: str | None = None,
        app_binding_required: bool = False,
        app_credential: str | None = None,
        controller_url: str | None = None,
        installation_device: str | None = None,
        enable_sentinel: bool | None = None,
        sentinel_deadline_s: float | None = None,
        health_port: int | None = None,
    ) -> None:
        if component not in COMPONENTS:
            raise ValueError("component must be app, plugin, or node")
        self.root = Path(root).expanduser().resolve()
        self.component = component
        if not isinstance(profile, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", profile):
            raise ValueError("profile must be a simple profile name")
        self.profile = profile
        self.dsh_home = Path(dsh_home or (Path.home() / ".dsh")).expanduser().resolve()
        self.state_dir = Path(state_dir or (self.root / ".runtime" / "updates")).expanduser().resolve()
        self._prepared_dir = _tree_path(self.state_dir / "prepared")
        self._backups_dir = _tree_path(self.state_dir / "backups")
        self.device = _safe_device(device)
        self.installation_device = installation_device or device or os.environ.get("TETHER_DEVICE") or socket.gethostname()
        self.app_binding_required = bool(app_binding_required)
        self.app_credential = app_credential
        explicit_url = manifest_url is not None
        configured = str(manifest_url or os.environ.get("TETHER_UPDATE_MANIFEST_URL") or "").strip()
        controller = str(controller_url or os.environ.get("TETHER_CONTROLLER_URL") or "").strip()
        candidates: list[str] = []
        if configured:
            candidates.append(configured)
        else:
            # With no feed pinned by hand, the Hub this device is paired to answers
            # from its own cache; GitHub needs an extra api.github.com hop first.
            candidates.append(hub_manifest_url(controller))
        candidates.append(configured or DEFAULT_MANIFEST_URL)
        candidates.extend(fallback_manifest_urls if fallback_manifest_urls is not None
                          else ([DEFAULT_MANIFEST_URL] if configured else []))
        self.manifest_url = next((url for url in candidates if isinstance(url, str) and url), DEFAULT_MANIFEST_URL)
        self.controller_url = controller or self.manifest_url
        self._manifest_urls = []
        for url in candidates:
            if isinstance(url, str) and url and url not in self._manifest_urls:
                self._manifest_urls.append(url)
        self._allow_loopback_http = explicit_url and self._is_loopback_http_url(self.manifest_url)
        self._allow_unsigned_explicit = allow_unsigned is not None
        if allow_unsigned is None:
            allow_unsigned = os.environ.get("TETHER_ALLOW_UNSIGNED_RELEASE", "") == "1"
        self._allow_unsigned = bool(allow_unsigned)
        self._public_key_hex = public_key_hex
        self.channel = str(os.environ.get("TETHER_UPDATE_CHANNEL") or "stable").strip().lower()
        if self.channel not in {"stable", "beta", "preview"}:
            self.channel = "stable"
        self._manifest_key = (tuple(self._manifest_urls), self.channel, self._public_key_hex,
                              self._allow_unsigned, self._allow_unsigned_explicit, self._allow_loopback_http)
        self._disk_manifest_path = self.state_dir / "manifest-cache.json"
        self._cancel = threading.Event()
        self._last_source = ""
        self._source_rejections: list[dict[str, str]] = []
        self._policy_rejected_primary = False
        self._last_stale = False
        self._last_checked_at = 0.0
        self._checkout_cache: tuple[float, dict[str, Any]] | None = None
        if enable_sentinel is not None:
            self._enable_sentinel = bool(enable_sentinel)
        elif os.environ.get("TETHER_UPDATER_SENTINEL") in ("0", "1"):
            self._enable_sentinel = os.environ.get("TETHER_UPDATER_SENTINEL") == "1"
        else:
            self._enable_sentinel = (
                self.component == "node"
                and "PYTEST_CURRENT_TEST" not in os.environ
                and (self.root / "tether" / "node" / "agent.py").is_file()
            )
        self._sentinel_deadline_s = (
            float(sentinel_deadline_s) if sentinel_deadline_s is not None else DEFAULT_HEALTH_DEADLINE_SECONDS
        )
        self._health_port = (
            int(health_port)
            if health_port is not None
            else int(os.environ.get("TETHER_CONSOLE_PORT") or DEFAULT_HEALTH_PORT)
        )

    @staticmethod
    def _is_loopback_http_url(value: str) -> bool:
        parsed = urllib.parse.urlsplit(value)
        return parsed.scheme == "http" and _is_loopback(parsed.hostname)

    def _url_allowed(self, value: Any) -> bool:
        if not isinstance(value, str):
            return False
        parsed = urllib.parse.urlsplit(value)
        if parsed.username or parsed.password or parsed.fragment or not parsed.hostname:
            return False
        if parsed.scheme == "https":
            return True
        return self._allow_loopback_http and parsed.scheme == "http" and _is_loopback(parsed.hostname)

    @staticmethod
    def _debian_architecture() -> str | None:
        return debian_architecture()

    def _node_debian_artifact(self, item: dict[str, Any]) -> dict[str, Any]:
        architecture = self._debian_architecture()
        packages = item.get("debian")
        package = packages.get(architecture) if architecture and isinstance(packages, dict) else None
        if (not isinstance(package, dict) or package.get("format") != "deb"
                or package.get("package") != "tether-node"
                or package.get("architecture") != architecture
                or package.get("version") != item.get("version")):
            raise UpdateError("debian_artifact_unavailable")
        return package

    def _opener(self, url: str | None = None) -> urllib.request.OpenerDirector:
        hub_origin = ""
        try:
            parsed = urllib.parse.urlsplit(self.manifest_url)
            if (self.manifest_url != DEFAULT_MANIFEST_URL
                    and parsed.path.rstrip("/") == "/releases/manifest"):
                hub_origin = _controller_origin(self.manifest_url)
        except ValueError:
            pass
        handlers: list[Any] = [_SafeRedirectHandler(self._allow_loopback_http)]
        if (hub_origin and _controller_origin(url) == hub_origin
                and os.environ.get("TETHER_USE_SYSTEM_PROXY") != "1"):
            handlers.append(urllib.request.ProxyHandler({}))
        return urllib.request.build_opener(*handlers)

    def _fetch(self, url: str, limit: int, *, timeout: float = 15.0,
               progress: Callable[[int, int | None], None] | None = None) -> bytes:
        if not self._url_allowed(url):
            raise UpdateError("insecure_url")
        request = urllib.request.Request(url, headers={"User-Agent": "Tether-Updater/" + UPDATER_VERSION})
        try:
            with self._opener(url).open(request, timeout=timeout) as response:
                final_url = response.geturl()
                if not self._url_allowed(final_url):
                    raise UpdateError("insecure_redirect")
                length = response.headers.get("Content-Length")
                expected = None
                if length:
                    try:
                        expected = int(length)
                        if expected > limit:
                            raise UpdateError("download_too_large")
                    except ValueError:
                        raise UpdateError("invalid_response") from None
                chunks: list[bytes] = []
                total = 0
                while True:
                    chunk = response.read(min(64 * 1024, limit + 1 - total))
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > limit:
                        raise UpdateError("download_too_large")
                    chunks.append(chunk)
                    if progress is not None:
                        progress(total, expected)
                return b"".join(chunks)
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                raise UpdateError("manifest_missing" if url == self.manifest_url else "download_failed") from None
            raise UpdateError("download_failed") from None
        except UpdateError:
            raise
        except (OSError, urllib.error.URLError, TimeoutError, http.client.HTTPException):
            raise UpdateError("download_failed") from None

    def _download_dir(self) -> Path:
        return _tree_path(self.state_dir / "downloads")

    @staticmethod
    def _artifact_key(sha256: Any) -> str:
        if not isinstance(sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", sha256):
            raise UpdateError("invalid_manifest")
        return sha256

    def _artifact_sources(self, item: dict[str, Any],
                          manifest: dict[str, Any] | None = None) -> list[tuple[str, str]]:
        """Ordered (layer, url) pairs the bytes may come from."""
        explicit_mirror = os.environ.get("TETHER_UPDATE_ARTIFACT_MIRROR", "").strip()
        if _HAS_UPDATER_CORE and collect_artifact_sources is not None:
            return collect_artifact_sources(
                item,
                manifest=manifest,
                last_source=self._last_source,
                explicit_mirror=explicit_mirror,
            )
        sha256 = item["sha256"]
        candidates: dict[str, str] = {"origin": str(item.get("url") or "")}
        if isinstance(self._last_source, str) and self._last_source.endswith("/releases/manifest"):
            candidates["hub_mirror"] = self._last_source[: -len("/manifest")] + "/artifacts/" + sha256
        if explicit_mirror:
            candidates["explicit_mirror"] = explicit_mirror.rstrip("/") + "/" + sha256
        policy = (manifest or {}).get("artifact_sources")
        if not isinstance(policy, list):
            policy = ["explicit_mirror", "origin", "hub_mirror"] if explicit_mirror else ["origin", "hub_mirror"]
        ordered = [kind for kind in policy if kind in candidates]
        ordered += [kind for kind in candidates if kind not in ordered]
        return [(kind, candidates[kind]) for kind in dict.fromkeys(ordered) if candidates[kind]]

    def _artifact_urls(self, item: dict[str, Any],
                       manifest: dict[str, Any] | None = None) -> list[str]:
        return [url for _kind, url in self._artifact_sources(item, manifest)]

    def _cached_artifact(self, key: str, size: int) -> Path | None:
        """Return a previously verified artifact, trusting only its own stamp."""
        path = self._download_dir() / key
        try:
            if path.is_symlink() or path.stat().st_size != size:
                return None
            stamp = _json_object(path.with_name(key + ".verified").read_bytes())
        except (OSError, UpdateError):
            return None
        if stamp.get("sha256") != key or stamp.get("size") != size:
            return None
        return path

    def _require_disk_space(self, needed: int) -> None:
        if _HAS_UPDATER_CORE and require_disk_space is not None:
            require_disk_space(
                self._download_dir(),
                needed,
                headroom_bytes=DOWNLOAD_HEADROOM_BYTES,
                disk_usage_fn=shutil.disk_usage,
                error_cls=UpdateError,
            )
            return
        directory = self._download_dir()
        directory.mkdir(parents=True, exist_ok=True)
        try:
            free = shutil.disk_usage(directory).free
        except OSError:
            return
        if free < needed + DOWNLOAD_HEADROOM_BYTES:
            raise UpdateError("insufficient_disk_space")

    def _stream_once(self, url: str, part: Path, *, size: int, limit: int,
                     progress: Callable[[int, int | None], None] | None,
                     try_alternate: bool = False) -> tuple[int, str]:
        """Append ``url`` into ``part`` honouring Range; return (bytes, sha256).

        The timeout bounds a single stalled read, so a slow mirror costs one
        attempt instead of the whole download budget.
        """
        if not self._url_allowed(url):
            raise UpdateError("insecure_url")
        offset = part.stat().st_size if part.is_file() else 0
        digest = hashlib.sha256()
        if offset:
            with part.open("rb") as existing:
                for block in iter(lambda: existing.read(DOWNLOAD_BLOCK_BYTES), b""):
                    digest.update(block)
        headers = {"User-Agent": "Tether-Updater/" + UPDATER_VERSION}
        if offset:
            headers["Range"] = f"bytes={offset}-"
        request = urllib.request.Request(url, headers=headers)
        try:
            with self._opener(url).open(request, timeout=DOWNLOAD_READ_TIMEOUT) as response:
                if not self._url_allowed(response.geturl()):
                    raise UpdateError("insecure_redirect")
                status = getattr(response, "status", 200) or 200
                partial = status == 206
                if partial:
                    content_range = _content_range(response.headers.get("Content-Range"))
                    if offset >= size or content_range != (offset, size - 1, size):
                        raise UpdateError("download_resume_mismatch")
                    content_length = response.headers.get("Content-Length")
                    if content_length is not None and content_length.strip().lstrip("0") != str(size - offset):
                        raise UpdateError("download_resume_mismatch")
                elif offset:
                    offset = 0
                    digest = hashlib.sha256()
                total = offset
                with part.open("ab" if offset else "wb") as handle:
                    keep_append = False
                    started = time.monotonic()
                    try:
                        while True:
                            if self._cancel.is_set():
                                raise UpdateError("cancelled")
                            try:
                                chunk = response.read(DOWNLOAD_BLOCK_BYTES)
                            except (OSError, http.client.IncompleteRead):
                                keep_append = total < size
                                raise
                            if not chunk:
                                break
                            total += len(chunk)
                            if partial and total > size:
                                raise UpdateError("download_resume_mismatch")
                            if total > limit:
                                raise UpdateError("download_too_large")
                            handle.write(chunk)
                            digest.update(chunk)
                            if progress is not None:
                                progress(total, size)
                            # A trickle never trips the socket timeout. Switch only once,
                            # keeping these bytes for a verified Range resume on the next source.
                            if try_alternate and total < size:
                                elapsed = time.monotonic() - started
                                if elapsed >= SLOW_SOURCE_SAMPLE_SECONDS:
                                    rate = (total - offset) / elapsed
                                    if rate < SLOW_SOURCE_BYTES_PER_SECOND and size - total > rate * SLOW_SOURCE_REMAINING_SECONDS:
                                        keep_append = True
                                        raise UpdateError("slow_download")
                        if partial and total != size:
                            keep_append = True
                            raise UpdateError("download_failed")
                        keep_append = True
                    finally:
                        if partial and not keep_append:
                            handle.truncate(offset)
                return total, digest.hexdigest()
        except urllib.error.HTTPError as exc:
            code = "artifact_not_found" if exc.code == 404 else "download_failed"
            raise UpdateError(code) from None
        except UpdateError:
            raise
        except (OSError, urllib.error.URLError, TimeoutError, http.client.HTTPException):
            raise UpdateError("download_failed") from None

    def _download_lock(self, key: str) -> threading.Lock:
        with _manifest_cache_lock:
            lock = _download_locks.get(key)
            if lock is None:
                lock = _download_locks[key] = threading.Lock()
            return lock

    def cancel(self) -> dict[str, Any]:
        """Ask an in-flight download or prepare to stop at the next block."""
        self._cancel.set()
        return {"ok": True, "component": self.component, "cancelled": True, "error": ""}

    def _download_artifact(self, item: dict[str, Any], *, limit: int,
                           manifest: dict[str, Any] | None = None,
                           progress: Callable[[int, int | None], None] | None = None) -> dict[str, Any]:
        """Fetch one artifact to disk, resuming across retries and reusing the cache."""
        key = self._artifact_key(item.get("sha256"))
        size = item["size"]
        if _HAS_UPDATER_CORE and ArtifactDownloader is not None:
            downloader = ArtifactDownloader(
                self._download_dir(),
                stream_once=self._stream_once,
                cached_lookup=self._cached_artifact,
                write_atomic=self._write_atomic,
                cancel_event=self._cancel,
                lock_for=self._download_lock,
                disk_usage_fn=shutil.disk_usage,
                error_cls=UpdateError,
            )
            return downloader.download(
                key,
                size,
                self._artifact_sources(item, manifest),
                limit=limit,
                progress=progress,
            )
        cached = self._cached_artifact(key, size)
        if cached is not None:
            if progress is not None:
                progress(size, size)
            return {"path": cached, "served_by": "cache", "attempts": []}
        directory = self._download_dir()
        directory.mkdir(parents=True, exist_ok=True)
        with self._download_lock(key):
            cached = self._cached_artifact(key, size)
            if cached is not None:
                if progress is not None:
                    progress(size, size)
                return {"path": cached, "served_by": "cache", "attempts": []}
            self._require_disk_space(size)
            part = directory / (key + ".part")
            if part.is_file() and part.stat().st_size > size:
                part.unlink()
            sources = self._artifact_sources(item, manifest)
            attempts: list[dict[str, Any]] = []
            errors: list[UpdateError] = []
            for attempt in range(DOWNLOAD_ATTEMPTS):
                if self._cancel.is_set():
                    raise UpdateError("cancelled")
                for kind, url in sources:
                    if self._cancel.is_set():
                        raise UpdateError("cancelled")
                    try:
                        total, digest = self._stream_once(url, part, size=size, limit=limit, progress=progress,
                                                          try_alternate=len(sources) > 1 and not attempts)
                        if total != size:
                            raise UpdateError("download_failed")
                        if digest != key:
                            raise UpdateError("hash_mismatch")
                    except UpdateError as exc:
                        if exc.code == "cancelled":
                            raise
                        if exc.code == "hash_mismatch":
                            part.unlink(missing_ok=True)
                        attempts.append({"attempt": attempt + 1, "source": kind,
                                         "error": exc.code, "bytes": part.stat().st_size if part.is_file() else 0})
                        errors.append(exc)
                        continue
                    artifact = directory / key
                    os.replace(part, artifact)
                    self._write_atomic(artifact.with_name(key + ".verified"), json.dumps({
                        "sha256": key, "size": size, "verified_at": time.time(),
                    }).encode())
                    return {"path": artifact, "served_by": kind, "attempts": attempts}
                if attempt + 1 < DOWNLOAD_ATTEMPTS:
                    time.sleep(DOWNLOAD_BACKOFF_SECONDS[min(attempt, len(DOWNLOAD_BACKOFF_SECONDS) - 1)])
            if errors:
                raise errors[-1]
            raise UpdateError("download_failed")

    def _prefetch_due(self, item: dict[str, Any], now: float) -> tuple[bool, float]:
        """Whether this device may start pulling bytes yet.

        A release pushed to a hundred nodes at once would otherwise have a
        hundred simultaneous pulls on the same second. The Hub supplies the
        window; the per-device offset comes from the device id so the batch
        spreads itself without needing a central scheduler.
        """
        not_before = item.get("not_before")
        start = float(not_before) if isinstance(not_before, (int, float)) else 0.0
        window = item.get("prefetch_window")
        span = float(window) if isinstance(window, (int, float)) and window else PREFETCH_JITTER_SECONDS
        offset = int.from_bytes(hashlib.sha256(self.device.encode()).digest()[:4], "big") % max(1, int(span))
        due = start + offset
        return now >= due, due

    def prefetch(self, now: float | None = None) -> dict[str, Any]:
        """Download and verify the newest package without staging or applying it.

        The update page calls this as soon as a newer version is discovered, so
        pressing 更新 later does not put the download in the user's way. Outside
        the Hub-pushed window it reports when it will be due and does nothing.
        """
        try:
            self._cancel.clear()
            clock = time.time() if now is None else float(now)
            manifest = self._load_manifest(force=True)
            item, debian_package = self._selected_artifacts(manifest)
            component_version = self._versions()[self.component]
            target = debian_package or item
            base = {"ok": True, "component": self.component, "version": item["version"],
                    "error": "", "error_code": "",
                    "source_rejections": list(self._source_rejections),
                    "policy_rejected_primary": self._policy_rejected_primary}
            if not _is_newer(item["version"], component_version):
                return {**base, "skipped": "no_update", "size": 0}
            if not _rollout_allows(item, self.component, item["version"], self.device):
                return {**base, "skipped": "rollout_paused", "size": 0}
            if _is_withdrawn(manifest, self.component, item["version"]):
                return {**base, "ok": False, "error": "update_withdrawn", "error_code": "update_withdrawn"}
            due, scheduled_for = self._prefetch_due(item, clock)
            if not due:
                return {**base, "skipped": "scheduled", "size": 0,
                        "scheduled_for": int(scheduled_for), "retry_in_s": int(scheduled_for - clock)}
            limit = MAX_DEB_BYTES if debian_package is not None else MAX_ARCHIVE_BYTES
            served = self._download_artifact(target, limit=limit, manifest=manifest)
            return {**base, "size": target["size"], "sha256": target["sha256"],
                    "artifact_path": str(served["path"]), "served_by": served["served_by"],
                    "source_attempts": served["attempts"]}
        except UpdateError as exc:
            return {"ok": False, "component": self.component, "error": exc.code, "error_code": exc.code}
        except OSError:
            return {"ok": False, "component": self.component, "error": "prefetch_failed",
                    "error_code": "prefetch_failed"}

    def _stage_artifact_copy(self, source: Path, target: Path) -> None:
        """Put a cached artifact where the prepared record expects it, without a copy when possible."""
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists():
            target.unlink()
        try:
            os.link(source, target)
        except OSError:
            shutil.copyfile(source, target)

    def _selected_artifacts(self, manifest: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any] | None]:
        item = manifest["components"][self.component]
        if _HAS_UPDATER_CORE and resolve_component_artifact is not None:
            item = resolve_component_artifact(item)
        debian_package = None
        if (self.component == "node"
                and os.environ.get("TETHER_NODE_UPDATE_OWNER", "").strip().lower() == "deb_package_manager"):
            debian_package = self._node_debian_artifact(item)
        return item, debian_package

    def _fetch_manifest(self, url: str, *, timeout: float) -> tuple[bytes, str]:
        """Fetch a manifest body plus its withdrawal header.

        Kept separate from _fetch() because the manifest is the one small response
        whose headers carry release policy the body cannot hold without breaking the
        signature.
        """
        if not self._url_allowed(url):
            raise UpdateError("insecure_url")
        request = urllib.request.Request(url, headers={"User-Agent": "Tether-Updater/" + UPDATER_VERSION})
        try:
            with self._opener(url).open(request, timeout=timeout) as response:
                if not self._url_allowed(response.geturl()):
                    raise UpdateError("insecure_redirect")
                body = response.read(MAX_MANIFEST_BYTES + 1)
                if len(body) > MAX_MANIFEST_BYTES:
                    raise UpdateError("download_too_large")
                return body, str(response.headers.get("X-Tether-Withdrawn") or "")
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                raise UpdateError("manifest_missing") from None
            raise UpdateError("download_failed") from None
        except UpdateError:
            raise
        except (OSError, urllib.error.URLError, TimeoutError, http.client.HTTPException):
            raise UpdateError("download_failed") from None

    def _read_manifest(self, url: str | None = None, *, timeout: float = MANIFEST_SOURCE_TIMEOUT) -> dict[str, Any]:
        """Fetch and validate one source. The caller owns which source answered."""
        source = url or self.manifest_url
        body, withdrawn_header = self._fetch_manifest(_resolve_latest_manifest_url(source), timeout=timeout)
        manifest = _json_object(body)
        self.validate_manifest(manifest, source=source)
        # Withdrawal headers are transport metadata and must not enter signature verification.
        return merge_withdrawn(manifest, parse_withdrawn_header(withdrawn_header))

    def validate_manifest(self, manifest: dict[str, Any], *, source: str = "") -> None:
        """Check the exact same signed payload during release assembly and on the device."""
        if type(manifest.get("schema")) is not int or manifest.get("schema") != 1:
            raise UpdateError("unsupported_manifest")
        channel = manifest.get("channel", "stable")
        if not isinstance(channel, str) or channel not in {"stable", "beta", "preview"}:
            raise UpdateError("invalid_manifest")
        if channel != "stable" and channel != self.channel:
            raise UpdateError("channel_not_selected")
        components = manifest.get("components")
        if not isinstance(components, dict) or not COMPONENTS.issubset(components):
            raise UpdateError("invalid_manifest")
        for name in COMPONENTS:
            item = components.get(name)
            if not isinstance(item, dict):
                raise UpdateError("invalid_manifest")
            _semver(item.get("version"))
            _semver(item.get("min_updater"))
            if _is_newer(item["min_updater"], UPDATER_VERSION):
                raise UpdateError("updater_too_old")
            protocol = item.get("protocol")
            if type(protocol) is not int or protocol < MIN_UPDATE_PROTOCOL:
                raise UpdateError("invalid_manifest")
            if protocol > MAX_UPDATE_PROTOCOL:
                raise UpdateError("client_update_required")
            min_protocol = item.get("min_protocol", MIN_UPDATE_PROTOCOL)
            if type(min_protocol) is not int or not MIN_UPDATE_PROTOCOL <= min_protocol <= protocol:
                raise UpdateError("invalid_manifest")
            if min_protocol > UPDATE_PROTOCOL:
                raise UpdateError("client_update_required")
            _rollout_item(item)
            if not self._url_allowed(item.get("url")):
                raise UpdateError("insecure_url")
            if type(item.get("size")) is not int or not 0 < item["size"] <= MAX_ARCHIVE_BYTES:
                raise UpdateError("invalid_manifest")
            if not isinstance(item.get("sha256"), str) or not re.fullmatch(r"[0-9a-f]{64}", item["sha256"]):
                raise UpdateError("invalid_manifest")
            if "debian" in item:
                if name != "node" or not isinstance(item["debian"], dict):
                    raise UpdateError("invalid_manifest")
                for architecture, package in item["debian"].items():
                    if architecture not in {"amd64", "arm64"} or not isinstance(package, dict):
                        raise UpdateError("invalid_manifest")
                    if set(package) != {"format", "package", "architecture", "version", "url", "size", "sha256"}:
                        raise UpdateError("invalid_manifest")
                    if (package.get("format") != "deb" or package.get("package") != "tether-node"
                            or package.get("architecture") != architecture
                            or package.get("version") != item.get("version")):
                        raise UpdateError("invalid_manifest")
                    _semver(package.get("version"))
                    if not self._url_allowed(package.get("url")):
                        raise UpdateError("insecure_url")
                    if type(package.get("size")) is not int or not 0 < package["size"] <= MAX_DEB_BYTES:
                        raise UpdateError("invalid_manifest")
                    if not isinstance(package.get("sha256"), str) or not re.fullmatch(r"[0-9a-f]{64}", package["sha256"]):
                        raise UpdateError("invalid_manifest")
        withdrawn = manifest.get("withdrawn")
        if withdrawn is not None:
            if not isinstance(withdrawn, dict):
                raise UpdateError("invalid_manifest")
            for name, versions in withdrawn.items():
                if name not in COMPONENTS or not isinstance(versions, list):
                    raise UpdateError("invalid_manifest")
                for value in versions:
                    _semver(value)
        sources = manifest.get("artifact_sources")
        if sources is not None:
            if (not isinstance(sources, list) or not sources
                    or any(not isinstance(kind, str) or kind not in ARTIFACT_SOURCE_KINDS for kind in sources)):
                raise UpdateError("invalid_manifest")
        for name in COMPONENTS:
            item = manifest["components"][name]
            for key in ("not_before", "prefetch_window"):
                if key in item and (type(item[key]) not in (int, float) or item[key] < 0):
                    raise UpdateError("invalid_manifest")
        if _HAS_UPDATER_CORE and validate_manifest_v2_fields is not None:
            validate_manifest_v2_fields(
                manifest,
                url_allowed=self._url_allowed,
                max_archive_bytes=MAX_ARCHIVE_BYTES,
                error_cls=UpdateError,
            )
        try:
            verify_signature(manifest, self._public_key_hex)
        except ReleaseSignatureError as exc:
            dev_loopback = not self._allow_unsigned_explicit and self._is_loopback_http_url(source)
            if not (exc.code == "signature_missing" and (self._allow_unsigned or dev_loopback)):
                raise UpdateError(exc.code) from None

    def _load_disk_manifest(self, max_age: float) -> dict[str, Any] | None:
        try:
            record = _json_object(self._disk_manifest_path.read_bytes())
        except (OSError, UpdateError):
            return None
        if record.get("schema") != 1:
            return None
        fetched_at = record.get("fetched_at")
        manifest = record.get("manifest")
        if not isinstance(fetched_at, (int, float)) or not isinstance(manifest, dict):
            return None
        if manifest.get("channel", "stable") not in ("stable", self.channel):
            return None
        if time.time() - float(fetched_at) > max_age:
            return None
        try:
            verify_signature(manifest, self._public_key_hex)
        except ReleaseSignatureError as exc:
            source = record.get("source")
            dev_loopback = not self._allow_unsigned_explicit and self._is_loopback_http_url(source)
            if not (exc.code == "signature_missing" and (self._allow_unsigned or dev_loopback)):
                return None
        return merge_withdrawn(manifest, parse_withdrawn_header(record.get("withdrawn_header")))

    def _save_disk_manifest(self, manifest: dict[str, Any], source: str) -> None:
        try:
            self.state_dir.mkdir(parents=True, exist_ok=True)
            overlay = getattr(manifest, "withdrawals", {})
            header = ";".join(f"{name}:{','.join(versions)}" for name, versions in overlay.items())
            self._write_atomic(self._disk_manifest_path, (json.dumps({
                "schema": 1, "fetched_at": time.time(), "source": source, "withdrawn_header": header,
                "manifest": getattr(manifest, "signed_document", manifest),
            }, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
        except OSError:
            pass

    def _disk_manifest_source(self) -> str:
        """The origin URL stored beside a cached manifest, so an offline start still
        resolves artifacts through the Hub mirror it was pinned from."""
        try:
            record = _json_object(self._disk_manifest_path.read_bytes())
        except (OSError, UpdateError):
            return ""
        source = record.get("source")
        return source if isinstance(source, str) else ""

    def _race_manifest_sources(self) -> tuple[dict[str, Any] | None, str, list[UpdateError]]:
        """Ask every configured source at once and keep the first signed answer.

        The list is ordered Hub-mirror first, GitHub last. Waiting for the
        preferred source while a fallback is already in hand costs at most one
        source timeout, which keeps the mirror authoritative without letting a
        slow GitHub answer decide how long 刷新 takes.
        """
        urls = list(self._manifest_urls)
        errors: list[UpdateError] = []
        if not urls:
            return None, "", errors
        if len(urls) == 1:
            try:
                return (self._read_manifest(urls[0], timeout=MANIFEST_SOURCE_TIMEOUT), urls[0], errors)
            except UpdateError as exc:
                exc.source = urls[0]
                return None, "", [exc]
        preferred = urls[0]
        pool = ThreadPoolExecutor(max_workers=min(3, len(urls)), thread_name_prefix="tether-manifest")
        futures = {pool.submit(self._read_manifest, url, timeout=MANIFEST_SOURCE_TIMEOUT): url for url in urls}
        fallback: tuple[dict[str, Any], str] | None = None
        preferred_settled = False
        try:
            pending = set(futures)
            deadline = time.monotonic() + MANIFEST_RACE_TIMEOUT
            while pending and (not preferred_settled or fallback is None):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                done, pending = futures_wait(pending, timeout=remaining, return_when=FIRST_COMPLETED)
                if not done:
                    break
                for future in done:
                    url = futures[future]
                    try:
                        result = future.result()
                    except UpdateError as exc:
                        exc.source = url
                        errors.append(exc)
                        if url == preferred:
                            preferred_settled = True
                        continue
                    except Exception:
                        errors.append(UpdateError("download_failed"))
                        if url == preferred:
                            preferred_settled = True
                        continue
                    if url == preferred:
                        return result, url, errors
                    if fallback is None:
                        fallback = (result, url)
        finally:
            pool.shutdown(wait=False, cancel_futures=True)
        if fallback is not None:
            return fallback[0], fallback[1], errors
        return None, "", errors

    def _load_manifest(self, *, use_check_cache: bool = False, force: bool = False) -> dict[str, Any]:
        self._source_rejections = []
        self._policy_rejected_primary = False
        if not force and use_check_cache:
            cached = self._load_disk_manifest(MANIFEST_DISK_CACHE_TTL)
            if cached is not None:
                self._last_source = self._disk_manifest_source() or "disk-cache"
                self._last_stale = False
                return cached
        now = time.monotonic()
        if not force and use_check_cache:
            with _manifest_cache_lock:
                cached = _manifest_check_cache.get(self._manifest_key)
                if cached is not None and cached[0] > now:
                    self._last_source = self.manifest_url
                    self._last_stale = False
                    return copy.deepcopy(cached[1])
        with _manifest_cache_lock:
            flight = _manifest_check_flights.get(self._manifest_key)
            leader = flight is None
            if leader:
                flight = Future()
                _manifest_check_flights[self._manifest_key] = flight
        assert flight is not None
        if not leader and use_check_cache and not force:
            try:
                return copy.deepcopy(flight.result(timeout=MANIFEST_RACE_TIMEOUT + 0.5))
            except FutureTimeout:
                raise UpdateError("download_failed") from None
        errors: list[UpdateError] = []
        manifest: dict[str, Any] | None = None
        try:
            manifest, source, errors = self._race_manifest_sources()
            # Record every feed's outcome before anything below can raise: "not a
            # single new version" happens precisely when all feeds refused, and that
            # is the moment an operator asks who refused and for what reason. The
            # boolean stays driven by policy refusals only, so a timeout on one feed
            # cannot make a healthy fleet look policy-blocked.
            self._source_rejections = [{"source": error.source, "code": error.code}
                                       for error in errors]
            preferred = self._manifest_urls[0] if self._manifest_urls else ""
            self._policy_rejected_primary = bool(preferred) and any(
                item["source"] == preferred and item["code"] not in TRANSPORT_REJECTION_CODES
                for item in self._source_rejections)
            if manifest is None:
                stale = self._load_disk_manifest(MANIFEST_DISK_MAX_AGE)
                if stale is not None:
                    source = self._disk_manifest_source() or "disk-cache"
                    self._last_stale = True
                    manifest = stale
            if manifest is None:
                priority = ("client_update_required", "signature_invalid", "signature_missing",
                            "channel_not_selected", "unsupported_manifest", "invalid_manifest", "manifest_missing")
                for code in priority:
                    match = next((error for error in errors if error.code == code), None)
                    if match is not None:
                        raise match
                raise UpdateError("manifest_unavailable")
            self._last_source = source
            self._save_disk_manifest(manifest, source)
            with _manifest_cache_lock:
                _manifest_check_cache[self._manifest_key] = (
                    time.monotonic() + MANIFEST_CHECK_CACHE_TTL, copy.deepcopy(manifest))
                if leader:
                    _manifest_check_flights.pop(self._manifest_key, None)
                    flight.set_result(copy.deepcopy(manifest))
            return copy.deepcopy(manifest)
        except Exception as exc:
            if leader:
                with _manifest_cache_lock:
                    _manifest_check_flights.pop(self._manifest_key, None)
                    if not flight.done():
                        flight.set_exception(exc if isinstance(exc, UpdateError)
                                             else UpdateError("download_failed"))
            if isinstance(exc, UpdateError):
                raise
            raise UpdateError("download_failed") from None

    def _versions(self) -> dict[str, str]:
        path = self.root / "version.json"
        versions: dict[str, str] = {}
        if path.is_file():
            data = _json_object(path.read_bytes())
            components = data.get("components")
            if not isinstance(components, dict):
                raise UpdateError("local_version_invalid")
            for name in COMPONENTS:
                value = components.get(name, LEGACY_BASELINE_VERSION)
                _semver(value)
                versions[name] = value
        else:
            versions = {name: LEGACY_BASELINE_VERSION for name in COMPONENTS}
        if self.component == "plugin":
            versions["plugin"] = self._installed_plugin_version()
            return versions
        if self.dsh_home is not None:
            try:
                versions["plugin"] = self._installed_plugin_version()
            except UpdateError:
                pass
        return versions

    def _app_binding(self) -> dict[str, Any] | None:
        if self.component != "app":
            return None
        credential = self.app_credential or os.environ.get("TETHER_NODE_TOKEN", "")
        return load_app_installation(self.controller_url, self.installation_device, credential, self.root)

    def _app_restart_state(self, applied: dict[str, Any] | None = None) -> tuple[bool, str]:
        if self.component != "app":
            return False, ""
        try:
            if applied is None:
                applied = _json_object((self.state_dir / "applied-app.json").read_bytes())
        except (OSError, UpdateError):
            applied = None
        restart = bool(isinstance(applied, dict) and applied.get("component") == "app"
                       and applied.get("restart_required") is True)
        if restart and self._app_restart_cleared(applied):
            applied["restart_required"] = False
            try:
                self._write_atomic(self.state_dir / "applied-app.json",
                                   (json.dumps(applied, indent=2) + "\n").encode("utf-8"))
            except OSError:
                pass
            restart = False
        return restart, str(applied.get("version") or "") if restart else ""

    def _app_current_version(self, installed: str, applied: dict[str, Any] | None = None) -> str:
        if self.component != "app":
            return installed
        binding = self._app_binding()
        if binding and binding.get("runtime_running") and isinstance(binding.get("started_version"), str):
            return binding["started_version"]
        if applied is None:
            try:
                applied = _json_object((self.state_dir / "applied-app.json").read_bytes())
            except (OSError, UpdateError):
                applied = None
        restart, _target = self._app_restart_state(applied)
        if restart:
            baseline = applied.get("from_version", "") if isinstance(applied, dict) else ""
            try:
                _semver(baseline)
            except UpdateError:
                return ""
            return baseline
        if binding and isinstance(binding.get("started_version"), str):
            return binding["started_version"]
        return "" if self.app_binding_required else installed

    def _app_restart_cleared(self, applied: dict[str, Any], binding: dict[str, Any] | None = None) -> bool:
        binding = binding or self._app_binding()
        if not binding or not binding.get("runtime_running"):
            return False
        new_process = (binding.get("pid") != applied.get("pid")
                       or float(binding.get("process_started_at") or 0) != float(applied.get("process_started_at") or 0))
        return (new_process
                and float(binding.get("process_started_at") or 0) * 1000 > float(applied.get("applied_at") or 0)
                and binding.get("started_version") == applied.get("version"))

    def _plugin_details(self) -> dict[str, Any]:
        if not (self.dsh_home / "profiles" / self.profile / "node_modules" / "tether-dsh-client").is_dir():
            resolved = select_profile(self.dsh_home, self.profile)
            if resolved:
                self.profile = resolved
        packages = self.dsh_home / "profiles" / self.profile / "node_modules"
        found: dict[str, str] = {}
        missing: list[str] = []
        for package_name in PLUGIN_PACKAGE_MAP.values():
            try:
                manifest = _json_object((packages / package_name / "package.json").read_bytes())
            except (OSError, UpdateError):
                missing.append(package_name)
                continue
            value = manifest.get("version")
            try:
                _semver(value)
            except UpdateError:
                missing.append(package_name)
                continue
            found[package_name] = value
        client = packages / "tether-dsh-client" / "lib" / "client.js"
        try:
            source = client.read_text(encoding="utf-8")
        except OSError:
            source = ""
        match = re.search(r"\bPLUGIN_VERSION\s*=\s*['\"]([^'\"]+)['\"]", source)
        if match:
            try:
                _semver(match.group(1))
                found["tether-dsh-client#runtime"] = match.group(1)
            except UpdateError:
                missing.append("tether-dsh-client#runtime")
        if "tether-dsh-client" not in found and "tether-dsh-client#runtime" not in found and "tether-dsh-surface" not in found:
            raise UpdateError("plugin_package_missing")
        profile_versions = [value for key, value in found.items() if "#" not in key]
        profile_version = min(profile_versions, key=_semver) if profile_versions else ""
        source_versions: list[str] = []
        warnings: list[str] = []
        try:
            sources = self._plugin_source_packages()
        except UpdateError as exc:
            sources = {}
            warnings.append(exc.code)
        for package_name, source_root in sources.items():
            try:
                source_package = _json_object((source_root / "package.json").read_bytes())
                value = source_package.get("version")
                _semver(value)
                source_versions.append(value)
                if package_name == "tether-dsh-client":
                    source_client = (source_root / "lib" / "client.js").read_text(encoding="utf-8")
                    source_match = re.search(r"\bPLUGIN_VERSION\s*=\s*['\"]([^'\"]+)['\"]", source_client)
                    if source_match:
                        _semver(source_match.group(1))
                        source_versions.append(source_match.group(1))
            except (OSError, UpdateError):
                warnings.append("plugin_source_unreadable")
        source_version = max(source_versions, key=_semver) if source_versions else ""
        candidates = list(found.values()) + source_versions
        if not candidates:
            raise UpdateError("local_version_unknown")
        # The installed profile is the update basis. A source checkout reached through
        # a file: dependency is diagnostic only; letting it win hides the fact that
        # the running profile still needs the release package.
        version = profile_version or source_version
        return {
            "version": version,
            "profile_version": profile_version,
            "source_version": source_version,
            "profile": self.profile,
            "missing_packages": sorted(set(missing)),
            "warnings": sorted(set(warnings)),
            "versions": dict(sorted(found.items())),
        }

    def plugin_health(self) -> dict[str, Any]:
        try:
            return {"ok": True, **self._plugin_details()}
        except UpdateError as exc:
            return {"ok": False, "error_code": exc.code, "error": ERROR_MESSAGES.get(exc.code, "插件版本读取失败。")}

    def _installed_plugin_version(self) -> str:
        return str(self._plugin_details()["version"])

    @staticmethod
    def _file_dependency_path(spec: Any, package_dir: Path) -> Path | None:
        if not isinstance(spec, str) or not spec.startswith("file:"):
            return None
        raw = urllib.parse.unquote(spec[5:])
        if raw.startswith("//"):
            parsed = urllib.parse.urlsplit("file:" + raw)
            if parsed.netloc not in ("", "localhost"):
                raise UpdateError("plugin_source_unavailable")
            raw = parsed.path
            if os.name == "nt" and re.match(r"^/[A-Za-z]:/", raw):
                raw = raw[1:]
        candidate = Path(raw)
        # Normalize traversal without following links so the caller can reject
        # symlinks in every component before reading or writing package files.
        # DSH/pnpm can save a short-path file: spec; expand 8.3 names so the
        # package-name and layout checks see the real directory name.
        return _long_path(Path(os.path.abspath(candidate if candidate.is_absolute() else package_dir / candidate)))

    def _plugin_source_packages(self) -> dict[str, Path]:
        """Resolve explicitly configured workspace file dependencies for this DSH profile."""
        profile_dir = self.dsh_home / "profiles" / self.profile
        try:
            profile = _json_object((profile_dir / "package.json").read_bytes())
        except FileNotFoundError:
            return {}
        except (OSError, UpdateError):
            raise UpdateError("plugin_source_unavailable") from None
        dependencies = profile.get("dependencies", {})
        if not isinstance(dependencies, dict):
            raise UpdateError("plugin_source_unavailable")
        plugin_root = self._file_dependency_path(dependencies.get("tether-dsh-plugin"), profile_dir)
        if plugin_root is None:
            return {}
        expected = {"tether-dsh-plugin": plugin_root}
        pending = [("tether-dsh-plugin", plugin_root)]
        while pending:
            package_name, package_dir = pending.pop()
            if package_dir.name != {"tether-dsh-plugin": "dsh-plugin-tether",
                                    "tether-dsh-client": "dsh-plugin-tether-client",
                                    "tether-dsh-native-ui": "tether-dsh-native-ui",
                                    "tether-dsh-surface": "tether-dsh-surface"}[package_name]:
                raise UpdateError("plugin_source_unavailable")
            packages_dir = package_dir.parent
            if packages_dir.name != "packages" or package_dir.is_symlink():
                raise UpdateError("plugin_source_unavailable")
            cursor = packages_dir
            while True:
                if cursor.is_symlink():
                    raise UpdateError("plugin_source_unavailable")
                if cursor.parent == cursor:
                    break
                cursor = cursor.parent
            try:
                manifest = _json_object((package_dir / "package.json").read_bytes())
            except (OSError, UpdateError):
                raise UpdateError("plugin_source_unavailable") from None
            if manifest.get("name") != package_name:
                raise UpdateError("plugin_source_unavailable")
            package_dependencies = manifest.get("dependencies", {})
            if not isinstance(package_dependencies, dict):
                raise UpdateError("plugin_source_unavailable")
            for dependency_name in ("tether-dsh-client", "tether-dsh-native-ui", "tether-dsh-surface"):
                spec = package_dependencies.get(dependency_name)
                if not isinstance(spec, str) or not spec.startswith("file:"):
                    continue
                dependency_path = self._file_dependency_path(spec, package_dir)
                if dependency_path is None or dependency_path.parent != packages_dir:
                    raise UpdateError("plugin_source_unavailable")
                try:
                    dependency_manifest = _json_object((dependency_path / "package.json").read_bytes())
                except (OSError, UpdateError):
                    raise UpdateError("plugin_source_unavailable") from None
                if dependency_manifest.get("name") != dependency_name:
                    raise UpdateError("plugin_source_unavailable")
                if dependency_name not in expected:
                    expected[dependency_name] = dependency_path
                    pending.append((dependency_name, dependency_path))
        return expected

    def check(self, force: bool = False) -> dict[str, Any]:
        try:
            if self.component == "app" and self.app_binding_required and self._app_binding() is None:
                return self._error("app_not_installed")
            installed = self._versions()[self.component]
            current = self._app_current_version(installed)
            manifest = self._load_manifest(use_check_cache=True, force=force)
            remote = manifest["components"][self.component]
            debian_package = None
            if self.component == "node" and os.environ.get("TETHER_NODE_UPDATE_OWNER", "").strip().lower() == "deb_package_manager":
                debian_package = self._node_debian_artifact(remote)
            version = remote["version"]
            restart_required, applied_target = self._app_restart_state()
            newer = _is_newer(version, installed)
            if self.component == "app" and restart_required and version == installed == applied_target:
                newer = True
            allowed = _rollout_allows(remote, self.component, version, self.device)
            withdrawn = _is_withdrawn(manifest, self.component, version)
            update_available = newer and allowed and not withdrawn
            checked_at = time.time()
            rollout = _rollout_item(remote)
            self._last_checked_at = checked_at
            # Same pair the failure exit emits, so whichever way check() leaves, a
            # caller reading only update_available can still tell "current" from
            # "refused" without learning a new field on the error path.
            block = self._block_report()
            try:
                self.state_dir.mkdir(parents=True, exist_ok=True)
                self._write_atomic(
                    self.state_dir / f"latest-{self.component}.json",
                    (json.dumps({"schema": 1, "component": self.component, "version": version,
                                 "update_available": update_available, "rollout_paused": newer and not allowed,
                                 "withdrawn": withdrawn, "channel": manifest.get("channel", "stable"),
                                 "checked_at": checked_at, "source": self._last_source,
                                 # Persisted so an operator reading this file after a
                                 # restart still sees that the Hub refused on policy
                                 # rather than being unreachable.
                                 "source_rejections": self._source_rejections,
                                 **block,
                                 "policy_rejected_primary": self._policy_rejected_primary}, indent=2) + "\n").encode("utf-8"),
                )
            except OSError:
                pass
            result = {"ok": True, "component": self.component, "current_version": current,
                      "installed_version": installed if self.component == "app" else None,
                      "latest_version": version, "update_available": update_available,
                      "channel": manifest.get("channel", "stable"), "selected_channel": self.channel,
                      "rollout_paused": newer and not allowed,
                      "withdrawn": withdrawn,
                      "rollout_percent": rollout["percent"] if rollout else 100,
                      "checked_at": checked_at, "stale": self._last_stale,
                      "source_rejections": list(self._source_rejections),
                      **block,
                      "policy_rejected_primary": self._policy_rejected_primary,
                      "manifest_source": self._last_source, "device": self.device,
                      "checkout": self._checkout_info(), "error": ""}
            if debian_package is not None:
                result.update({"update_method": "deb_package_manager",
                               "architecture": debian_package["architecture"],
                               "artifact_sha256": debian_package["sha256"]})
            if self._lock_info() is not None:
                result["in_progress"] = True
                result["status"] = "in_progress"
                result["update_available"] = False
                progress = self._read_progress()
                if progress is not None:
                    result["progress"] = progress
            if self.component == "plugin":
                result["plugin"] = self.plugin_health()
            return result
        except UpdateError as exc:
            return self._error(exc.code)
        except OSError:
            return self._error("local_state_error")

    def activity(self) -> dict[str, Any]:
        """Return a prompt-free, fail-closed snapshot of local active work."""
        try:
            db_paths = set((self.root / "apps" / "tether-app" / "data").glob("node*.db"))
            db_paths.update((self.root / ".runtime").glob("node*.db"))
            for path in db_paths:
                try:
                    uri = path.resolve().as_uri() + "?mode=ro"
                    connection = sqlite3.connect(uri, uri=True, timeout=0.25)
                    try:
                        tables = {row[0] for row in connection.execute(
                            "SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
                        if "runs" not in tables:
                            return {"ok": True, "busy": True, "reason": "activity_unknown"}
                        marks = ",".join("?" for _ in ACTIVE_RUN_STATES)
                        row = connection.execute(
                            f"SELECT 1 FROM runs WHERE state IN ({marks}) LIMIT 1", ACTIVE_RUN_STATES
                        ).fetchone()
                        if row:
                            return {"ok": True, "busy": True, "reason": "node_run_active"}
                    finally:
                        connection.close()
                except (OSError, sqlite3.Error):
                    return {"ok": True, "busy": True, "reason": "activity_unknown"}

            sessions_dir = self.dsh_home / "sessions"
            if sessions_dir.exists():
                if not sessions_dir.is_dir():
                    return {"ok": True, "busy": True, "reason": "activity_unknown"}
                from .node.dsh_sessions import DshSessionStore, build_transcript, zstd

                try:
                    log_files = list(sessions_dir.rglob("session*.jsonl*"))
                except OSError:
                    return {"ok": True, "busy": True, "reason": "activity_unknown"}
                if any(path.suffix == ".zstd" for path in log_files) and zstd is None:
                    return {"ok": True, "busy": True, "reason": "activity_unknown"}
                store = DshSessionStore(self.dsh_home)
                latest: dict[Path, Path] = {}
                try:
                    files = store._files()
                    for path in files:
                        latest.setdefault(path.parent, path)
                except OSError:
                    return {"ok": True, "busy": True, "reason": "activity_unknown"}
                if {path.parent for path in log_files} - latest.keys():
                    return {"ok": True, "busy": True, "reason": "activity_unknown"}
                for path in latest.values():
                    rows = store._rows(path)
                    if not rows:
                        return {"ok": True, "busy": True, "reason": "activity_unknown"}
                    transcript = build_transcript(rows)
                    status = transcript.get("status")
                    if not transcript.get("session_id") or status not in {"running", "completed", "idle"}:
                        return {"ok": True, "busy": True, "reason": "activity_unknown"}
                    if status == "running":
                        return {"ok": True, "busy": True, "reason": "native_session_active"}
            return {"ok": True, "busy": False, "reason": ""}
        except Exception:
            return {"ok": True, "busy": True, "reason": "activity_unknown"}

    def _block_report(self, *, definitive: bool = True) -> dict[str, str]:
        """Build the one pair that says why there is nothing to install, used by
        both exit paths so a caller never has to guess.

        ``update_available: false`` alone reads as "already current", which is
        exactly the lie a refused feed must not be allowed to tell. The pair splits
        the two cases: ``blocked_reason`` carries the refusal's own code and
        ``blocked_by`` the feed that gave it, and both stay empty when nobody
        refused. The preferred source wins over a fallback's noise, because the
        channel policy that blocks this device is the one an operator has to fix.

        Network noise stays out of the pair while some feed still answered, the same
        rule ``policy_rejected_primary`` follows — otherwise the field collects
        timeouts and people stop trusting it. When no feed answered at all
        (``definitive=False``, the ``_error`` path) that noise *is* the whole reason
        there is no answer, so it gets named instead of a bare error code.
        """
        if not self._source_rejections:
            return {"blocked_reason": "", "blocked_by": ""}
        candidates = [item for item in self._source_rejections
                      if item["code"] not in TRANSPORT_REJECTION_CODES]
        if not candidates:
            if definitive:
                return {"blocked_reason": "", "blocked_by": ""}
            candidates = list(self._source_rejections)
        preferred = self._manifest_urls[0] if self._manifest_urls else ""
        pick = next((item for item in candidates if item["source"] == preferred), None)
        pick = pick or candidates[0]
        return {"blocked_reason": str(pick["code"]), "blocked_by": str(pick["source"])}

    def _record_rejections(self) -> None:
        """Persist which feeds refused and why, including when none supplied a version.

        status() never re-fetches, so a Node that restarts after an all-refused check
        would otherwise report a bare manifest_unavailable and lose the only useful
        diagnostic. No version is written here: an refused feed must not turn into an
        advertised update.
        """
        if not self._source_rejections:
            return
        try:
            self.state_dir.mkdir(parents=True, exist_ok=True)
            self._write_atomic(self.state_dir / f"latest-{self.component}.json", (json.dumps({
                "schema": 1, "component": self.component, "update_available": False,
                "checked_at": time.time(), "source": self._last_source,
                "source_rejections": self._source_rejections,
                # The block pair is persisted too: status() never re-fetches, so this
                # file is the only way a restarted Node can still tell "refused" apart
                # from "you are on the latest version".
                **self._block_report(definitive=False),
                "policy_rejected_primary": self._policy_rejected_primary}, indent=2) + "\n").encode("utf-8"))
        except OSError:
            pass

    def _error(self, code: str) -> dict[str, Any]:
        # Every failure leaves through here, so this is where the per-feed reasons
        # become visible: an operator facing "no new version at all" needs more than
        # one error code. The record carries no version, so a refused feed can never
        # be read back as an advertised update.
        self._record_rejections()
        return {"ok": False, "component": self.component, "error_code": code,
                "selected_channel": self.channel, "source_rejections": list(self._source_rejections),
                **self._block_report(definitive=False),
                "policy_rejected_primary": self._policy_rejected_primary,
                "error": ERROR_MESSAGES.get(code, "更新操作失败。")}

    def _progress_path(self) -> Path:
        return self.state_dir / f"progress-{self.component}.json"

    def _write_progress(self, phase: str, percent: int, detail: str = "") -> None:
        record = {"schema": 1, "component": self.component, "phase": phase,
                  "percent": max(0, min(100, int(percent))), "detail": detail,
                  "updated_at": time.time()}
        try:
            self.state_dir.mkdir(parents=True, exist_ok=True)
            self._write_atomic(self._progress_path(),
                               (json.dumps(record, ensure_ascii=False) + "\n").encode("utf-8"))
        except OSError:
            pass

    def _read_progress(self, max_age: float = 600.0) -> dict[str, Any] | None:
        try:
            record = _json_object(self._progress_path().read_bytes())
        except (OSError, UpdateError):
            return None
        updated = record.get("updated_at")
        if type(updated) not in (int, float) or time.time() - float(updated) > max_age:
            return None
        if record.get("component") != self.component or not isinstance(record.get("phase"), str):
            return None
        return record

    def _in_progress_result(self) -> dict[str, Any]:
        result: dict[str, Any] = {"ok": True, "component": self.component,
                                  "status": "in_progress", "in_progress": True,
                                  "restart_required": False, "error": ""}
        progress = self._read_progress()
        if progress is not None:
            result["progress"] = progress
        return result

    def checkout_state(self) -> str:
        """Report the source checkout state without ever blocking an update.

        A packaged install is not a git checkout. A development checkout may be
        dirty; user-initiated updates intentionally keep local work and only
        replace files contained in the signed archive.
        """
        if not (self.root / ".git").exists():
            return "installed"
        import subprocess

        kwargs = {"capture_output": True, "text": True, "timeout": 10, "check": False}
        if os.name == "nt":
            # git.exe is a console program; without this it allocates a visible
            # console even when the updater itself runs under pythonw.exe.
            kwargs["creationflags"] = CREATE_NO_WINDOW
        try:
            result = subprocess.run(
                ["git", "-C", str(self.root), "status", "--porcelain", "--untracked-files=normal"],
                **kwargs,
            )
        except (OSError, subprocess.TimeoutExpired):
            return "unknown"
        if result.returncode != 0:
            return "unknown"
        return "dirty" if result.stdout.strip() else "clean"

    def _checkout_info(self) -> dict[str, Any]:
        now = time.monotonic()
        if self._checkout_cache is not None and now - self._checkout_cache[0] < 30.0:
            return dict(self._checkout_cache[1])
        state = self.checkout_state()
        info = {"kind": "installed", "state": state} if state == "installed" else {"kind": "git", "state": state}
        self._checkout_cache = (now, info)
        return dict(info)

    def _check_plugin_targets(self) -> None:
        packages = self.dsh_home / "profiles" / self.profile / "node_modules"
        for package in ("tether-dsh-client", "tether-dsh-surface"):
            if not (packages / package).is_dir():
                raise UpdateError("plugin_package_missing")

    def _retire_pinned_dsh_ui(self, replaced: list[tuple[Path, Path | None]]) -> bool:
        from .node.dsh_restart import SHADOWED_HOST_UI_PACKAGES

        profile = self.dsh_home / "profiles" / self.profile
        modules = profile / "node_modules"
        scope = modules / "@deepseek-ai"
        manifest = self._safe_target(modules / "tether-dsh-native-ui" / "package.json")
        native = _json_object(manifest.read_bytes()).get("dependencies", {})
        # A repair can move the old copies while the host still has them in
        # memory. Dropping the old pins also needs a fresh host in this case.
        previous = next((old for target, old in replaced if target == manifest), None)
        pins = _json_object(previous.read_bytes()).get("dependencies", {}) if previous else {}
        dropped_pin = any(pins.get("@deepseek-ai/" + name) == "0.2.1-rc.2"
                          and "@deepseek-ai/" + name not in native for name in SHADOWED_HOST_UI_PACKAGES)
        backup = None
        for name in SHADOWED_HOST_UI_PACKAGES:
            package = scope / name
            if not (package / "package.json").is_file() or "@deepseek-ai/" + name in native:
                continue
            metadata = _json_object(self._safe_target(package / "package.json").read_bytes())
            if metadata.get("name") != "@deepseek-ai/" + name or metadata.get("version") != "0.2.1-rc.2":
                continue
            if backup is None:
                backup = Path(tempfile.mkdtemp(prefix=".tether-previous-ui-", dir=profile))
            package.rename(backup / name)
            replaced.append((package, backup / name))
        return dropped_pin or backup is not None

    def _component_targets(self, path: str) -> list[tuple[Path, str]]:
        mapping = self._component_files(path)
        if mapping is None:
            return []
        target, relative_target = mapping
        targets = [(target, relative_target)]
        if self.component != "plugin":
            return targets
        parts = PurePosixPath(path).parts
        if len(parts) < 3 or parts[0] != "packages":
            return targets
        package_name = PLUGIN_PACKAGE_MAP.get(parts[1])
        source_root = self._plugin_source_packages().get(package_name or "")
        if source_root is not None:
            source_target = source_root.joinpath(*parts[2:])
            targets.append((source_target, str(source_target)))
        return targets

    def _source_venv(self) -> Path:
        prefix = Path(sys.prefix).resolve()
        if (getattr(sys, "frozen", False) or prefix == Path(sys.base_prefix).resolve()
                or not (prefix / "pyvenv.cfg").is_file() or self.state_dir.is_relative_to(prefix)):
            raise UpdateError("dependency_change_requires_manual_install")
        return prefix

    def _node_requirements(self, requirements: list, offered: bytes, manifest: dict | None) -> list[str]:
        self._source_venv()
        if not manifest or not manifest.get("signature"):
            raise UpdateError("dependency_change_requires_manual_install")
        item = manifest["components"]["node"]
        artifact = self._cached_artifact(item["sha256"], item["size"])
        if not artifact or _sha256_path(artifact) != item["sha256"]:
            raise UpdateError("prepared_hash_mismatch")
        # prepared.json is local mutable state. Bind pip's exact input back to
        # the verified release archive even when apply runs long after prepare.
        with zipfile.ZipFile(artifact) as archive:
            if archive.read(f"tether-node-{item['version']}/pyproject.toml") != offered:
                raise UpdateError("prepared_hash_mismatch")
        # pip accepts options, paths and direct URLs as well as package names.
        # Permit ordinary index requirements with versions, extras and markers.
        spec = r"[a-zA-Z0-9][a-zA-Z0-9._,;! =<>'\"~()\[\]*+-]*"
        if not isinstance(requirements, list) or any(not isinstance(req, str) or not re.fullmatch(spec, req)
                                                      for req in requirements):
            raise UpdateError("dependency_change_requires_manual_install")
        return requirements

    @staticmethod
    def _install_node_requirements(requirements: list[str]) -> None:
        try:
            with tempfile.TemporaryDirectory() as cwd:
                subprocess.run([sys.executable, "-I", "-m", "pip", "--isolated", "--disable-pip-version-check",
                                "--require-virtualenv", "--no-input", "install", "--only-binary=:all:",
                                "--prefix", sys.prefix, "--", *requirements], cwd=cwd, stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=300, check=True)
        except (OSError, subprocess.SubprocessError):
            raise UpdateError("dependency_install_failed") from None

    def _restore_node_venv(self, backup_dir: Path, recorded_prefix: str | None) -> bool:
        if recorded_prefix is None:
            return True
        try:
            prefix = self._source_venv()
            snapshot = backup_dir / "venv"
            if str(prefix) != recorded_prefix or snapshot.is_symlink() or not (snapshot / "pyvenv.cfg").is_file():
                return False
            self._restore_directory(_tree_path(snapshot), _tree_path(prefix))
            return True
        except (OSError, UpdateError):
            return False

    @classmethod
    def _restore_directory(cls, snapshot: Path, target: Path) -> None:
        # Reconcile in place: the running Python executable and loaded modules
        # can be locked on Windows. Leave identical files and symlinks alone.
        for live in target.iterdir():
            old = snapshot / live.name
            if old.is_symlink() and live.is_symlink() and os.readlink(old) == os.readlink(live):
                continue
            if not old.is_symlink() and not live.is_symlink():
                if old.is_dir() and live.is_dir():
                    cls._restore_directory(old, live)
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

    def _check_dependencies(self, staged: list[tuple[Path, Path, str]], manifest: dict | None) -> list[str]:
        requirements: list[str] = []
        for source, target, relative in staged:
            if self.component == "app" and relative == "apps/tether-app/package.json" and target.is_file():
                current = _json_object(target.read_bytes())
                offered = _json_object(source.read_bytes())
                for field in ("dependencies", "devDependencies"):
                    if current.get(field, {}) != offered.get(field, {}):
                        raise UpdateError("dependency_change_requires_manual_install")
            if self.component == "app" and relative == "apps/tether-app/package-lock.json" and target.is_file():
                current = _json_object(target.read_bytes()).get("packages", {}).get("", {})
                offered = _json_object(source.read_bytes()).get("packages", {}).get("", {})
                for field in ("dependencies", "devDependencies"):
                    if current.get(field, {}) != offered.get(field, {}):
                        raise UpdateError("dependency_change_requires_manual_install")
            if self.component == "node" and relative == "pyproject.toml" and target.is_file():
                old = self._python_dependencies(target.read_bytes())
                offered = source.read_bytes()
                new = self._python_dependencies(offered)
                if old != new:
                    if old[1:] != new[1:]:
                        raise UpdateError("dependency_change_requires_manual_install")
                    requirements = self._node_requirements(new[0], offered, manifest)
        return requirements

    @staticmethod
    def _python_dependencies(raw: bytes) -> tuple:
        # The standalone DSH plugin only ships the plugin updater's Python files.
        try:
            import tomllib
        except ImportError:  # Python 3.10 app/source Node archives include this copy.
            from .node import _tomli as tomllib
        try:
            config = tomllib.loads(raw.decode("utf-8"))
            project = config["project"]
            return (project.get("dependencies", []), project.get("requires-python"), project.get("dynamic"),
                    project.get("optional-dependencies"), config.get("build-system", {}).get("requires"))
        except (AttributeError, KeyError, TypeError, ValueError):
            raise UpdateError("dependency_change_requires_manual_install") from None

    def _check_python_dependencies(self, offered: bytes) -> None:
        target = self.root / "pyproject.toml"
        if not target.is_file() or self._python_dependencies(target.read_bytes()) != self._python_dependencies(offered):
            raise UpdateError("dependency_change_requires_manual_install")

    def _component_files(self, path: str) -> tuple[Path, str] | None:
        raw_parts = path.split("/")
        device_names = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}
        if any(not part or part in {".", ".."} or ":" in part or part.endswith((".", " "))
               or part.split(".", 1)[0].upper() in device_names for part in raw_parts):
            raise UpdateError("unsafe_archive_path")
        pure = PurePosixPath(path)
        if self.component in {"app", "node"}:
            if path == "version.json":
                return None
            if self.component == "app":
                if path in {"pyproject.toml", ".env.example", "README-INSTALL.md"}:
                    return None
                if (path.startswith("tether/")
                        and not path.startswith("tether/updater_core/")
                        and path not in {
                            "tether/__init__.py", "tether/updates.py", "tether/updates_cli.py",
                            "tether/release.py", "tether/ed25519.py"}):
                    return None
                if path.startswith("apps/tether-app/") and pure.name in {"description.md", "backlog.md"}:
                    return None
                if path in {"packages/tether-ui/description.md", "packages/tether-ui/backlog.md"}:
                    return None
                if (path.startswith("packages/tether-ui/scripts/")
                        or path in {"packages/tether-ui/package.json", "packages/tether-ui/package-lock.json"}):
                    return None
                if path.startswith("packages/tether-ui/src/") and pure.name in {"description.md", "backlog.md"}:
                    return None
                if path.startswith("packages/tether-ui/web/") and pure.name in {"description.md", "backlog.md"}:
                    return None
                allowed = any(path.startswith(prefix) for prefix in APP_ALLOWED if prefix.endswith("/")) or path in APP_ALLOWED
                if not allowed:
                    raise UpdateError("file_not_allowed")
            else:
                if path in {"README-INSTALL.md", ".env.example"}:
                    return None
                if path.startswith("tether/") and pure.name in {"description.md", "backlog.md"}:
                    return None
                allowed = any(path.startswith(prefix) for prefix in NODE_ALLOWED if prefix.endswith("/")) or path in NODE_ALLOWED
                if not allowed:
                    raise UpdateError("file_not_allowed")
            if any(part in EXCLUDED_PARTS or part.startswith(".env") for part in pure.parts):
                raise UpdateError("file_not_allowed")
            return self.root.joinpath(*pure.parts), path

        if len(pure.parts) < 3 or pure.parts[0] != "packages":
            if path == "version.json":
                return None
            if path in {"README-INSTALL.md", "desktop/install-plugin.ps1", "scripts/build-native-ui-bridge.mjs"}:
                return None
            raise UpdateError("file_not_allowed")
        package_source = pure.parts[1]
        package_name = PLUGIN_PACKAGE_MAP.get(package_source)
        package_relative = "/".join(pure.parts[2:])
        if package_name and pure.parts[2:] in (('description.md',), ('backlog.md',)):
            return None
        if package_name and pure.parts[2:] in (('README.md',), ('LICENSE',), ('icon.svg',)):
            return None
        if package_name and pure.parts[2:][-1:] in (('description.md',), ('backlog.md',)):
            return None
        if package_name == "tether-dsh-surface" and package_relative in PLUGIN_UPDATER_FILES:
            target_relative = Path("profiles") / self.profile / "node_modules" / package_name / Path(*pure.parts[2:])
            target = self.dsh_home / target_relative
            if not (self.dsh_home / "profiles" / self.profile / "node_modules" / package_name).is_dir():
                raise UpdateError("plugin_package_missing")
            return target, str(target_relative)
        if not package_name or package_relative not in PLUGIN_ALLOWED_FILES[package_source]:
            raise UpdateError("file_not_allowed")
        relative = Path("profiles") / self.profile / "node_modules" / package_name
        target = self.dsh_home / relative / Path(*pure.parts[2:])
        if package_name in {"tether-dsh-client", "tether-dsh-surface"} and not (self.dsh_home / relative).is_dir():
            raise UpdateError("plugin_package_missing")
        return target, str(relative / Path(*pure.parts[2:]))

    def _safe_target(self, target: Path) -> Path:
        bases = [self.dsh_home.resolve()] if self.component == "plugin" else [self.root.resolve()]
        if self.component == "plugin":
            bases.extend(path.resolve() for path in self._plugin_source_packages().values())
        resolved = target.resolve(strict=False)
        base = next((candidate for candidate in sorted(bases, key=lambda item: len(item.parts), reverse=True)
                     if resolved == candidate or candidate in resolved.parents), None)
        if base is None:
            raise UpdateError("unsafe_target") from None
        cursor = base
        for part in target.relative_to(base).parts:
            cursor = cursor / part
            if cursor.is_symlink():
                raise UpdateError("unsafe_target")
        return resolved

    def _validate_archive(self, archive_path: Path, item: dict[str, Any], prepared_root: Path) -> list[tuple[Path, Path, str]]:
        if archive_path.stat().st_size != item["size"]:
            raise UpdateError("hash_mismatch")
        expected_prefix = f"tether-{self.component}-{item['version']}"
        staged: list[tuple[Path, Path, str]] = []
        seen: set[str] = set()
        total_unpacked = 0
        version_found = False
        try:
            archive = zipfile.ZipFile(archive_path)
        except (zipfile.BadZipFile, OSError):
            raise UpdateError("invalid_archive") from None
        with archive:
            infos = archive.infolist()
            if len(infos) > MAX_ARCHIVE_FILES:
                raise UpdateError("archive_too_many_files")
            for info in infos:
                name = info.filename
                if "\\" in name or name.startswith("/") or re.match(r"^[A-Za-z]:", name):
                    raise UpdateError("unsafe_archive_path")
                is_dir = info.is_dir()
                raw_parts = name.split("/")
                if is_dir and raw_parts[-1] == "":
                    raw_parts = raw_parts[:-1]
                if not raw_parts or any(part in {"", ".", ".."} for part in raw_parts):
                    raise UpdateError("unsafe_archive_path")
                device_names = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}
                for part in raw_parts:
                    if ":" in part or part.endswith((".", " ")) or part.split(".", 1)[0].upper() in device_names:
                        raise UpdateError("unsafe_archive_path")
                pure = PurePosixPath(*raw_parts)
                if not pure.parts or pure.parts[0] != expected_prefix:
                    raise UpdateError("invalid_archive_layout")
                mode = info.external_attr >> 16
                file_type = stat.S_IFMT(mode)
                if file_type == stat.S_IFLNK:
                    raise UpdateError("unsafe_archive_entry")
                if file_type not in (0, stat.S_IFREG, stat.S_IFDIR):
                    raise UpdateError("unsafe_archive_entry")
                if is_dir and file_type == stat.S_IFREG or not is_dir and file_type == stat.S_IFDIR:
                    raise UpdateError("unsafe_archive_entry")
                if info.flag_bits & 1:
                    raise UpdateError("encrypted_archive")
                if is_dir:
                    continue
                relative_parts = pure.parts[1:]
                if not relative_parts:
                    raise UpdateError("invalid_archive_layout")
                relative = "/".join(relative_parts)
                if relative.casefold() in seen:
                    raise UpdateError("duplicate_archive_path")
                seen.add(relative.casefold())
                if info.file_size > MAX_FILE_BYTES:
                    raise UpdateError("file_too_large")
                if info.file_size and (not info.compress_size or info.file_size / info.compress_size > MAX_COMPRESSION_RATIO):
                    raise UpdateError("compression_ratio_exceeded")
                mapping = self._component_files(relative)
                if mapping is None:
                    if relative == "version.json":
                        version_doc = _json_object(archive.read(info))
                        offered = version_doc.get("components", {})
                        if not isinstance(offered, dict) or offered.get(self.component) != item["version"]:
                            raise UpdateError("invalid_archive_version")
                        version_found = True
                        continue
                    if relative == "pyproject.toml" and self.component == "app":
                        self._check_python_dependencies(archive.read(info))
                        continue
                    if self._component_files(relative) is None and (
                        self.component == "app" and (relative in {".env.example", "README-INSTALL.md"}
                        or relative.startswith("tether/") or relative.startswith("packages/tether-ui/")
                        or relative.startswith("apps/tether-app/") and PurePosixPath(relative).name in {"description.md", "backlog.md"})
                        or self.component == "plugin" and (relative in {"README-INSTALL.md", "desktop/install-plugin.ps1",
                        "scripts/build-native-ui-bridge.mjs"} or relative.startswith("packages/"))
                        or self.component == "node" and (relative in {"README-INSTALL.md", ".env.example"}
                        or relative.startswith("tether/") and PurePosixPath(relative).name in {"description.md", "backlog.md"})
                    ):
                        continue
                    if relative != "version.json":
                        raise UpdateError("file_not_allowed")
                    raise UpdateError("file_not_allowed")
                target, relative_target = mapping
                staged_path = prepared_root.joinpath(*PurePosixPath(relative).parts)
                staged_path.parent.mkdir(parents=True, exist_ok=True)
                actual_file_size = 0
                with archive.open(info, "r") as src, staged_path.open("xb") as dst:
                    while True:
                        chunk = src.read(64 * 1024)
                        if not chunk:
                            break
                        actual_file_size += len(chunk)
                        total_unpacked += len(chunk)
                        if actual_file_size > MAX_FILE_BYTES or total_unpacked > MAX_UNPACKED_BYTES:
                            raise UpdateError("archive_too_large_unpacked")
                        dst.write(chunk)
                if actual_file_size != info.file_size:
                    raise UpdateError("invalid_archive")
                staged.append((staged_path, target, relative))
            required = {
                "app": {"version.json", "apps/tether-app/main.js", "apps/tether-app/preload.js",
                        "apps/tether-app/package.json", "packages/tether-ui/src/app.js",
                        "tether/__init__.py", "tether/updates.py", "tether/updates_cli.py",
                        "tether/release.py", "tether/ed25519.py"},
                "node": {"version.json", "pyproject.toml", "tether/node/agent.py",
                         "tether/updates.py", "tether/updates_cli.py",
                         "tether/release.py", "tether/ed25519.py"},
                "plugin": {"version.json", "packages/dsh-plugin-tether/package.json",
                           "packages/dsh-plugin-tether-client/lib/client.js",
                           "packages/tether-dsh-native-ui/lib/client.js",
                           "packages/tether-dsh-surface/lib/index.js",
                           "packages/tether-dsh-surface/lib/local-updates.js",
                           *("packages/tether-dsh-surface/" + path for path in PLUGIN_UPDATER_FILES)},
            }[self.component]
            if not version_found or not required.issubset(seen):
                raise UpdateError("incomplete_archive")
            if not staged:
                raise UpdateError("empty_archive")
        return staged

    def _fetch_artifact(self, item: dict[str, Any],
                        progress: Callable[[int, int | None], None] | None = None,
                        *, max_bytes: int = MAX_ARCHIVE_BYTES) -> bytes:
        return self._download_artifact(item, limit=max_bytes, progress=progress)["path"].read_bytes()

    def prepare(self) -> dict[str, Any]:
        prepared_root: Path | None = None
        lock_fd = None
        self._cancel.clear()
        try:
            lock = self._lock()
            if lock is None:
                return self._in_progress_result()
            lock_fd, _lock_file = lock
            if not self.root.is_dir():
                raise UpdateError("target_missing")
            if self.component == "app" and self.app_binding_required and self._app_binding() is None:
                raise UpdateError("app_not_installed")
            if self.component == "plugin":
                self._check_plugin_targets()
            current = self._versions()[self.component]
            manifest = self._load_manifest(force=True)
            item, debian_package = self._selected_artifacts(manifest)
            target_version = item["version"]
            restart_required, applied_target = self._app_restart_state()
            same_version_retry = (self.component == "app" and restart_required
                                  and target_version == current == applied_target)
            if not _is_newer(target_version, current) and not same_version_retry:
                return self._error("no_update")
            if not _rollout_allows(item, self.component, target_version, self.device):
                return self._error("rollout_paused")
            if _is_withdrawn(manifest, self.component, target_version):
                return self._error("update_withdrawn")
            self._write_progress("downloading", 0, target_version)
            last_reported = -1

            def download_progress(received: int, expected: int | None) -> None:
                nonlocal last_reported
                percent = 5 + int(55 * min(received / expected, 1.0)) if expected else 5
                if percent != last_reported:
                    last_reported = percent
                    self._write_progress("downloading", percent,
                                         f"{received}/{expected}" if expected else str(received))

            download_start = time.monotonic()
            if debian_package is None:
                served = self._download_artifact(item, limit=MAX_ARCHIVE_BYTES,
                                                 manifest=manifest, progress=download_progress)
            else:
                served = self._download_artifact(debian_package, limit=MAX_DEB_BYTES,
                                                 manifest=manifest, progress=download_progress)
            download_ms = round((time.monotonic() - download_start) * 1000)
            archive_path = served["path"]
            self._write_progress("preparing", 65, target_version)
            prepared_id = uuid.uuid4().hex
            self.state_dir.mkdir(parents=True, exist_ok=True)
            prepared_root = self._prepared_dir / prepared_id
            prepared_root.mkdir(parents=True, exist_ok=False)
            staged = ([] if debian_package is not None
                      else self._validate_archive(archive_path, item, prepared_root))
            if debian_package is not None:
                self._stage_artifact_copy(archive_path, prepared_root / "tether-node.deb")
            self._check_dependencies(staged, manifest)
            self._write_progress("preparing", 90, target_version)
            record = {
                "id": prepared_id, "component": self.component, "from_version": current,
                "to_version": target_version, "same_version_retry": same_version_retry,
                "channel": manifest.get("channel", "stable"),
                "sha256": item["sha256"], "size": item["size"],
                "debian_package": debian_package,
                "served_by": served["served_by"], "source_attempts": served["attempts"],
                "download": {"source": served["served_by"], "elapsed_ms": download_ms,
                             "package_bytes": (debian_package or item)["size"], "failed_attempts": len(served["attempts"])},
                "profile": self.profile if self.component == "plugin" else None,
                "files": [{"path": entry[2], "sha256": _sha256_path(entry[0]),
                           "size": entry[0].stat().st_size,
                           "targets": [str(target) for target, _relative in self._component_targets(entry[2])]}
                          for entry in staged],
            }
            (prepared_root / "prepared.json").write_text(json.dumps(record, indent=2), encoding="utf-8")
            self._write_progress("prepared", 100, prepared_id)
            return {"ok": True, "prepared_id": prepared_id, "component": self.component,
                    "from_version": current, "to_version": target_version,
                    "size": debian_package["size"] if debian_package else item["size"],
                    "sha256": debian_package["sha256"] if debian_package else item["sha256"],
                    "served_by": served["served_by"],
                    "source_attempts": served["attempts"],
                    **({"update_method": "deb_package_manager",
                       "package": debian_package["package"],
                       "architecture": debian_package["architecture"]}
                      if debian_package else {}),
                    "error": ""}
        except UpdateError as exc:
            if prepared_root is not None:
                shutil.rmtree(prepared_root, ignore_errors=True)
            self._write_progress("failed", 0, exc.code)
            return self._error(exc.code)
        except OSError:
            if prepared_root is not None:
                shutil.rmtree(prepared_root, ignore_errors=True)
            self._write_progress("failed", 0, "local_state_error")
            return self._error("local_state_error")
        except Exception:
            if prepared_root is not None:
                shutil.rmtree(prepared_root, ignore_errors=True)
            # Never dress an internal bug up as a network failure: the page would
            # offer 重试 forever on a defect that retrying cannot clear.
            self._write_progress("failed", 0, "update_internal_error")
            return self._error("update_internal_error")
        finally:
            if lock_fd is not None:
                self._unlock(lock_fd)
                os.close(lock_fd)

    def progress(self) -> dict[str, Any] | None:
        """Return the current progress record, if a fresh run left one."""
        return self._read_progress()

    def _lock_path(self) -> Path:
        if self.component == "plugin":
            return self.dsh_home / "storages" / "tether" / "update.apply.lock"
        return self.root / ".runtime" / "update.apply.lock"

    @staticmethod
    def _try_lock(fd: int) -> bool:
        try:
            if os.name == "nt":
                import msvcrt

                # Windows byte-range locks also block reads of the locked byte.
                # Keep the holder JSON at offset 0 and lock a padding byte so
                # a waiting window can still report who owns the update.
                size = os.fstat(fd).st_size
                if size < LOCK_BYTE_OFFSET + 1:
                    os.lseek(fd, 0, os.SEEK_END)
                    os.write(fd, b"\n" * (LOCK_BYTE_OFFSET + 1 - size))
                os.lseek(fd, LOCK_BYTE_OFFSET, os.SEEK_SET)
                msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except OSError:
            return False

    @staticmethod
    def _unlock(fd: int) -> None:
        try:
            if os.name == "nt":
                import msvcrt

                # Release the exact padding byte acquired by _try_lock. Unlocking
                # offset 0 left the real lock held for the process lifetime, so a
                # node that was not restarted after an apply reported every later
                # update as in_progress until the next process start.
                os.lseek(fd, LOCK_BYTE_OFFSET, os.SEEK_SET)
                msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
            else:
                import fcntl

                fcntl.flock(fd, fcntl.LOCK_UN)
        except OSError:
            pass

    def _lock_holder(self, lock: Path) -> dict[str, Any] | None:
        try:
            # Read only the record prefix: on Windows the locked padding byte
            # makes a whole-file read fail while another updater owns the lock.
            with lock.open("rb", buffering=0) as fh:
                raw = fh.read(LOCK_BYTE_OFFSET)
            data = json.loads(raw.decode("utf-8"))
        except (OSError, ValueError, UnicodeDecodeError):
            return None
        return data if isinstance(data, dict) else None

    def _lock_info(self) -> dict[str, Any] | None:
        """Return the holder of the apply lock, or None when it is free.

        An OS advisory lock survives a crashed process only while its PID is
        alive, so a lock left behind by a dead updater is taken over instead of
        blocking every later attempt.
        """
        lock = self._lock_path()
        try:
            fd = os.open(lock, os.O_RDWR)
        except OSError:
            return None
        try:
            if not self._try_lock(fd):
                return self._lock_holder(lock) or {"pid": None}
            self._unlock(fd)
            return None
        finally:
            os.close(fd)

    def _lock(self) -> tuple[int, Path] | None:
        lock = self._lock_path()
        lock.parent.mkdir(parents=True, exist_ok=True)
        try:
            fd = os.open(lock, os.O_RDWR | os.O_CREAT, 0o600)
        except OSError:
            raise UpdateError("local_state_error") from None
        if not self._try_lock(fd):
            os.close(fd)
            return None
        payload = json.dumps({"pid": os.getpid(), "token": uuid.uuid4().hex,
                              "component": self.component,
                              "acquired_at": time.time()}).encode("utf-8")
        try:
            os.lseek(fd, 0, os.SEEK_SET)
            os.write(fd, payload)
            minimum = LOCK_BYTE_OFFSET + 1 if os.name == "nt" else 0
            os.ftruncate(fd, max(len(payload), minimum))
            os.fsync(fd)
        except OSError:
            self._unlock(fd)
            os.close(fd)
            raise UpdateError("local_state_error") from None
        return fd, lock

    def _load_prepared(self, prepared_id: str) -> tuple[Path, dict[str, Any], list[tuple[Path, Path, str]]]:
        if not re.fullmatch(r"[a-f0-9]{32}", prepared_id):
            raise UpdateError("invalid_prepared_id")
        prepared_root = self._prepared_dir / prepared_id
        try:
            record = _json_object((prepared_root / "prepared.json").read_bytes())
        except OSError:
            raise UpdateError("prepared_not_found") from None
        if record.get("id") != prepared_id or record.get("component") != self.component:
            raise UpdateError("prepared_mismatch")
        if self.component == "plugin" and record.get("profile") != self.profile:
            raise UpdateError("plugin_profile_changed")
        staged: list[tuple[Path, Path, str]] = []
        for item in record.get("files", []):
            if not isinstance(item, dict):
                raise UpdateError("prepared_mismatch")
            relative = item.get("path")
            if not isinstance(relative, str):
                raise UpdateError("prepared_mismatch")
            targets = self._component_targets(relative)
            if not targets:
                continue
            saved_targets = item.get("targets")
            if saved_targets is not None and saved_targets != [str(target) for target, _target_relative in targets]:
                raise UpdateError("prepared_stale")
            staged_path = prepared_root.joinpath(*PurePosixPath(relative).parts)
            if not staged_path.is_file():
                raise UpdateError("prepared_file_missing")
            if staged_path.stat().st_size != item.get("size") or _sha256_path(staged_path) != item.get("sha256"):
                raise UpdateError("prepared_hash_mismatch")
            staged.extend((staged_path, target, relative) for target, _target_relative in targets)
        if not staged:
            raise UpdateError("prepared_empty")
        return prepared_root, record, staged

    def load_debian_prepared(self, prepared_id: str) -> dict[str, Any]:
        """Return a signed-manifest-bound Debian artifact for the package adapter."""
        if (self.component != "node"
                or os.environ.get("TETHER_NODE_UPDATE_OWNER", "").strip().lower() != "deb_package_manager"
                or not re.fullmatch(r"[a-f0-9]{32}", prepared_id)):
            raise UpdateError("debian_package_invalid")
        prepared_root = self._prepared_dir / prepared_id
        try:
            record = _json_object((prepared_root / "prepared.json").read_bytes())
        except (OSError, UpdateError):
            raise UpdateError("prepared_not_found") from None
        package = record.get("debian_package")
        architecture = self._debian_architecture()
        if (record.get("id") != prepared_id or record.get("component") != "node"
                or not isinstance(package, dict) or package.get("format") != "deb"
                or package.get("package") != "tether-node"
                or package.get("architecture") != architecture
                or package.get("version") != record.get("to_version")):
            raise UpdateError("debian_package_invalid")
        cached = self._load_disk_manifest(MANIFEST_DISK_MAX_AGE)
        manifest_item = (cached.get("components") or {}).get("node") if cached else None
        signed_package = self._node_debian_artifact(manifest_item) if isinstance(manifest_item, dict) else None
        if signed_package != package:
            raise UpdateError("prepared_stale")
        artifact = prepared_root / "tether-node.deb"
        try:
            if artifact.is_symlink() or not artifact.is_file():
                raise UpdateError("debian_package_invalid")
            resolved = artifact.resolve(strict=True)
            if resolved.parent != prepared_root.resolve(strict=True):
                raise UpdateError("debian_package_invalid")
            if artifact.stat().st_size != package["size"] or _sha256_path(artifact) != package["sha256"]:
                raise UpdateError("prepared_hash_mismatch")
        except OSError:
            raise UpdateError("debian_package_invalid") from None
        if record.get("from_version") != self._versions()["node"]:
            raise UpdateError("prepared_stale")
        return {"prepared_id": prepared_id, "package": package["package"],
                "architecture": package["architecture"], "version": package["version"],
                "sha256": package["sha256"], "size": package["size"],
                "artifact_path": str(resolved)}

    def _write_atomic(self, target: Path, data: bytes) -> None:
        target.parent.mkdir(parents=True, exist_ok=True)
        fd, temp_name = tempfile.mkstemp(prefix=".tether-update-", dir=target.parent)
        temp = Path(temp_name)
        try:
            with os.fdopen(fd, "wb") as fh:
                fh.write(data)
                fh.flush()
                os.fsync(fh.fileno())
            # A Windows status reader can briefly hold transaction.json without
            # FILE_SHARE_DELETE. Keep the original in place until replace succeeds.
            for attempt in range(6):
                try:
                    os.replace(temp, target)
                    break
                except OSError as exc:
                    if getattr(exc, "winerror", None) not in (5, 32, 33) or attempt == 5:
                        raise
                    time.sleep(0.025 * 2 ** attempt)
        finally:
            if temp.exists():
                temp.unlink()

    def _node_transaction_path(self, prepared_id: str) -> Path:
        if not re.fullmatch(r"[a-f0-9]{32}", prepared_id):
            raise UpdateError("invalid_prepared_id")
        transactions = self.state_dir / "transactions"
        transaction_dir = transactions / prepared_id
        if (transactions.is_symlink() or transaction_dir.is_symlink()
                or transaction_dir.resolve(strict=False).parent != transactions.resolve(strict=False)):
            raise UpdateError("transaction_path_invalid")
        path = transaction_dir / "transaction.json"
        if path.is_symlink():
            raise UpdateError("transaction_path_invalid")
        return path

    def _read_node_transaction(self, prepared_id: str) -> tuple[Path, dict[str, Any]]:
        path = self._node_transaction_path(prepared_id)
        try:
            record = _json_object(path.read_bytes())
        except (OSError, UpdateError):
            raise UpdateError("transaction_not_found") from None
        if record.get("id") != prepared_id or record.get("component") != self.component:
            raise UpdateError("transaction_mismatch")
        if (record.get("state") not in {"applying", "awaiting_acceptance", "committing", "recovery_required"}
                or not isinstance(record.get("from_version"), str)
                or not isinstance(record.get("to_version"), str)
                or not isinstance(record.get("targets"), list)):
            raise UpdateError("transaction_state_invalid")
        _semver(record["from_version"])
        _semver(record["to_version"])
        return path, record

    def _validate_node_transaction_targets(self, record: dict[str, Any]) -> list[tuple[Path, Path | None]]:
        backup_dir = self._backups_dir / "node" / str(record["id"])
        try:
            backup_root = backup_dir.resolve(strict=False)
            backups = self._backups_dir
            node_backups = backups / "node"
            backup_parent = node_backups.resolve(strict=False)
            if (backup_root.parent != backup_parent or backup_dir.is_symlink()
                    or backups.is_symlink() or node_backups.is_symlink()):
                raise ValueError
        except (OSError, ValueError):
            raise UpdateError("transaction_path_invalid") from None
        validated: list[tuple[Path, Path | None]] = []
        seen: set[Path] = set()
        for item in record["targets"]:
            if not isinstance(item, dict) or not isinstance(item.get("target"), str):
                raise UpdateError("transaction_state_invalid")
            raw_target = Path(item["target"])
            try:
                resolved_target = raw_target.resolve(strict=False)
                if self.root == resolved_target or self.root in resolved_target.parents:
                    target = self._safe_target(raw_target)
                elif (resolved_target.parent == self.state_dir
                      and resolved_target.name in {"installed-node.json", "applied-node.json"}
                      and not raw_target.is_symlink()):
                    target = resolved_target
                else:
                    raise ValueError
            except (ValueError, OSError, UpdateError):
                raise UpdateError("transaction_target_invalid") from None
            if target in seen:
                raise UpdateError("transaction_state_invalid")
            seen.add(target)
            backup_value = item.get("backup")
            backup: Path | None = None
            if backup_value is not None:
                if not isinstance(backup_value, str):
                    raise UpdateError("transaction_state_invalid")
                backup = Path(backup_value)
                try:
                    # Older Windows transactions stored ordinary absolute paths.
                    if not backup.is_absolute() or ".." in backup.parts:
                        raise ValueError
                    backup = _tree_path(backup)
                    backup.absolute().relative_to(backup_dir)
                    if backup.is_symlink() or not backup.resolve(strict=False).is_relative_to(backup_root):
                        raise ValueError
                    cursor = backup_dir
                    for part in backup.relative_to(backup_dir).parts:
                        cursor = cursor / part
                        if cursor.is_symlink():
                            raise ValueError
                except (OSError, ValueError):
                    raise UpdateError("transaction_backup_invalid") from None
            validated.append((target, backup))
        return validated

    def _read_completed_transaction(self, prepared_id: str) -> tuple[Path, dict[str, Any]] | None:
        if not re.fullmatch(r"[a-f0-9]{32}", prepared_id):
            return None
        path = self.state_dir / "transactions" / "completed" / f"{prepared_id}.json"
        if not path.is_file() or path.is_symlink():
            return None
        try:
            data = _json_object(path.read_bytes())
        except (OSError, UpdateError):
            return None
        return (path, data) if data.get("id") == prepared_id else None

    def _latest_completed_transaction(self) -> dict[str, Any] | None:
        completed_dir = self.state_dir / "transactions" / "completed"
        if not completed_dir.is_dir() or completed_dir.is_symlink():
            return None
        candidates: list[tuple[float, dict[str, Any]]] = []
        try:
            for item in completed_dir.iterdir():
                if not item.is_file() or item.is_symlink() or not item.name.endswith(".json"):
                    continue
                try:
                    data = _json_object(item.read_bytes())
                    candidates.append((item.stat().st_mtime, data))
                except (OSError, UpdateError):
                    continue
        except OSError:
            return None
        if not candidates:
            return None
        candidates.sort(key=lambda pair: pair[0], reverse=True)
        latest = candidates[0][1]
        return {
            "prepared_id": str(latest.get("id") or ""),
            "state": str(latest.get("state") or ""),
            "from_version": latest.get("from_version"),
            "to_version": latest.get("to_version"),
            "reason": latest.get("reason", ""),
            "reported_to_hub": latest.get("reported_to_hub", True),
        }

    def commit(self, prepared_id: str) -> dict[str, Any]:
        if self.component != "node":
            return self._error("transaction_mismatch")
        lock_fd = None
        try:
            lock = self._lock()
            if lock is None:
                return self._in_progress_result()
            lock_fd, _lock_file = lock
            try:
                path, record = self._read_node_transaction(prepared_id)
            except UpdateError as exc:
                if exc.code == "transaction_not_found":
                    done = self._read_completed_transaction(prepared_id)
                    if done and done[1].get("state") == "rolled_back":
                        done_path, done_record = done
                        done_record["reported_to_hub"] = True
                        self._write_atomic(done_path, (json.dumps(done_record, indent=2) + "\n").encode("utf-8"))
                        raise UpdateError("transaction_already_rolled_back") from None
                raise
            if record["state"] not in {"awaiting_acceptance", "committing"}:
                raise UpdateError("transaction_state_invalid")
            self._validate_node_transaction_targets(record)
            backup_dir = self._backups_dir / "node" / prepared_id
            completed = path.parent.parent / "completed"
            prepared_dir = self._prepared_dir / prepared_id
            if prepared_dir.is_symlink():
                raise UpdateError("transaction_path_invalid")
            if completed.is_symlink():
                raise UpdateError("transaction_path_invalid")
            applied_path = self.state_dir / "applied-node.json"
            applied = _json_object(applied_path.read_bytes())
            if applied.get("component") != "node":
                raise UpdateError("transaction_state_invalid")
            applied["restart_required"] = False
            self._write_atomic(applied_path, (json.dumps(applied, indent=2) + "\n").encode("utf-8"))
            if record["state"] == "awaiting_acceptance":
                record["state"] = "committing"
                self._write_atomic(path, (json.dumps(record, indent=2) + "\n").encode("utf-8"))
            self._write_atomic(completed / f"{prepared_id}.json", json.dumps({
                "id": prepared_id, "component": "node", "from_version": record["from_version"],
                "to_version": record["to_version"], "state": "committed",
            }, indent=2).encode("utf-8"))
            shutil.rmtree(_tree_path(backup_dir))
            shutil.rmtree(prepared_dir, ignore_errors=True)
            shutil.rmtree(path.parent)
            return {"ok": True, "component": "node", "prepared_id": prepared_id,
                    "from_version": record["from_version"], "version": record["to_version"],
                    "status": "committed", "error": ""}
        except UpdateError as exc:
            return self._error(exc.code)
        except OSError:
            return self._error("local_state_error")
        finally:
            if lock_fd is not None:
                self._unlock(lock_fd)
                os.close(lock_fd)

    def rollback(self, prepared_id: str) -> dict[str, Any]:
        if self.component != "node":
            return self._error("transaction_mismatch")
        lock_fd = None
        try:
            lock = self._lock()
            if lock is None:
                return self._in_progress_result()
            lock_fd, _lock_file = lock
            try:
                path, record = self._read_node_transaction(prepared_id)
            except UpdateError as exc:
                if exc.code == "transaction_not_found":
                    done = self._read_completed_transaction(prepared_id)
                    if done and done[1].get("state") == "rolled_back":
                        done_path, done_record = done
                        done_record["reported_to_hub"] = True
                        self._write_atomic(done_path, (json.dumps(done_record, indent=2) + "\n").encode("utf-8"))
                        return {"ok": True, "component": "node", "prepared_id": prepared_id,
                                "from_version": done_record.get("from_version", ""),
                                "version": done_record.get("to_version", ""),
                                "status": "rolled_back", "already_rolled_back": True,
                                "reason": done_record.get("reason", ""), "error": ""}
                raise
            if record["state"] == "committing":
                raise UpdateError("transaction_state_invalid")
            targets = self._validate_node_transaction_targets(record)
            success = self._rollback(targets)
            if not self._restore_node_venv(self._backups_dir / "node" / prepared_id, record.get("python_venv")):
                success = False
            if not success:
                record["state"] = "recovery_required"
                record["recovery_error"] = "rollback_failed"
                self._write_atomic(path, (json.dumps(record, indent=2) + "\n").encode("utf-8"))
                return self._error("rollback_failed")
            completed = path.parent.parent / "completed"
            if completed.is_symlink():
                raise UpdateError("transaction_path_invalid")
            self._write_atomic(completed / f"{prepared_id}.json", json.dumps({
                "id": prepared_id, "component": "node", "from_version": record["from_version"],
                "to_version": record["to_version"], "state": "rolled_back",
            }, indent=2).encode("utf-8"))
            prepared_dir = self._prepared_dir / prepared_id
            if prepared_dir.is_symlink():
                raise UpdateError("transaction_path_invalid")
            shutil.rmtree(prepared_dir, ignore_errors=True)
            shutil.rmtree(self._backups_dir / "node" / prepared_id, ignore_errors=True)
            shutil.rmtree(path.parent)
            return {"ok": True, "component": "node", "prepared_id": prepared_id,
                    "from_version": record["from_version"], "version": record["to_version"],
                    "status": "rolled_back", "error": ""}
        except UpdateError as exc:
            return self._error(exc.code)
        except OSError:
            try:
                if "record" in locals() and "path" in locals():
                    record["state"] = "recovery_required"
                    record["recovery_error"] = "local_state_error"
                    self._write_atomic(path, (json.dumps(record, indent=2) + "\n").encode("utf-8"))
            except OSError:
                pass
            return self._error("local_state_error")
        finally:
            if lock_fd is not None:
                self._unlock(lock_fd)
                os.close(lock_fd)

    def apply(self, prepared_id: str) -> dict[str, Any]:
        lock_fd = None
        applying_file = ""
        replaced: list[tuple[Path, Path | None]] = []
        backup_dir: Path | None = None
        venv_prefix = None
        try:
            lock = self._lock()
            if lock is None:
                # Another live updater owns this install. A second click or a
                # second window attaches to that run instead of failing.
                return self._in_progress_result()
            lock_fd, _lock_file = lock
            self._write_progress("installing", 5)
            prepared_root, record, staged = self._load_prepared(prepared_id)
            if self.component == "plugin":
                self._check_plugin_targets()
            if record.get("channel", "stable") not in ("stable", self.channel):
                raise UpdateError("channel_not_selected")
            expected_version = record["to_version"]
            _semver(expected_version)
            current = self._versions()[self.component]
            restart_required, applied_target = self._app_restart_state()
            same_version_retry = (self.component == "app" and record.get("same_version_retry") is True
                                  and restart_required and expected_version == current == applied_target
                                  and record.get("from_version") == current)
            if (record.get("from_version") != current
                    or (not _is_newer(expected_version, current) and not same_version_retry)):
                raise UpdateError("prepared_stale")
            # A prepare can sit for hours; re-check the held rollout against the
            # cached manifest (no network) so an operator's pause still applies.
            cached = self._load_disk_manifest(MANIFEST_DISK_MAX_AGE)
            cached_item = (cached or {}).get("components", {}).get(self.component, {})
            if cached_item.get("version") == expected_version:
                if not _rollout_allows(cached_item, self.component, expected_version, self.device):
                    raise UpdateError("rollout_paused")
                if _is_withdrawn(cached, self.component, expected_version):
                    raise UpdateError("update_withdrawn")
            if self.component in {"app", "plugin"} and self.activity()["busy"]:
                raise UpdateError("app_busy")
            requirements = self._check_dependencies(staged, cached)
            if requirements and (cached_item.get("version") != expected_version
                                 or cached_item.get("sha256") != record.get("sha256")):
                raise UpdateError("prepared_stale")
            if self.component == "node" and self._node_transaction_path(prepared_id).exists():
                raise UpdateError("update_busy")
            base = self.dsh_home if self.component == "plugin" else self.root
            backup_dir = self._backups_dir / self.component / prepared_id
            if backup_dir.exists():
                # A failed attempt keeps its backups for manual recovery; a
                # retry must not reuse the directory or mkdir(exist_ok=False)
                # turns every retry into apply_failed.
                # Keep the retry suffix short so retained files remain accessible
                # in Explorer on Windows systems with legacy path limits.
                retry = backup_dir.with_name(f"{backup_dir.name}-{int(time.time())}-{uuid.uuid4().hex[:16]}")
                _tree_path(backup_dir).rename(_tree_path(retry))
            backup_dir.mkdir(parents=True, exist_ok=False)
            transaction_path = None
            transaction: dict[str, Any] | None = None
            if self.component == "node":
                transaction_path = self._node_transaction_path(prepared_id)
                transaction_path.parent.mkdir(parents=True, exist_ok=False)
                transaction = {"schema": 1, "id": prepared_id, "component": "node",
                               "from_version": current, "to_version": expected_version,
                               "state": "applying", "stage": "prepared", "targets": []}
                self._write_atomic(transaction_path,
                                   (json.dumps(transaction, indent=2) + "\n").encode("utf-8"))
            if requirements:
                prefix = self._source_venv()
                shutil.copytree(_tree_path(prefix), _tree_path(backup_dir / "venv"), symlinks=True,
                                ignore=shutil.ignore_patterns("__pycache__"))
                transaction["python_venv"] = str(prefix)
                transaction["stage"] = "installing_dependencies"
                self._write_atomic(transaction_path, json.dumps(transaction).encode("utf-8"))
                venv_prefix = str(prefix)
                self._install_node_requirements(requirements)
            total_files = max(1, len(staged))
            verified = {entry["path"]: entry["sha256"] for entry in record["files"]}
            skipped = 0
            for target_index, (source, target, relative) in enumerate(staged):
                applying_file = relative
                safe_target = self._safe_target(target)
                backup: Path | None = None
                if safe_target.exists():
                    if (self.component == "node" and safe_target.stat().st_size == source.stat().st_size
                            and _sha256_path(safe_target) == verified[relative]):
                        skipped += 1
                        continue
                    backup = backup_dir / str(target_index) / Path(*PurePosixPath(relative).parts)
                    backup.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(safe_target, backup)
                if transaction is not None and transaction_path is not None:
                    target_record = {"target": str(safe_target),
                                     "backup": str(backup) if backup else None,
                                     "stage": "prepared"}
                    transaction["targets"].append(target_record)
                    transaction["stage"] = "replacing"
                    self._write_atomic(transaction_path,
                                       (json.dumps(transaction, indent=2) + "\n").encode("utf-8"))
                replaced.append((safe_target, backup))
                self._write_atomic(safe_target, source.read_bytes())
                if transaction is not None and transaction_path is not None:
                    target_record["stage"] = "replaced"
                    self._write_atomic(transaction_path,
                                       (json.dumps(transaction, indent=2) + "\n").encode("utf-8"))
                self._write_progress("installing", 5 + int(85 * (target_index + 1) / total_files),
                                     relative)

            dsh_pid = self._dsh_host_pid() if self.component == "plugin" else None
            retired_ui = self.component == "plugin" and self._retire_pinned_dsh_ui(replaced)
            applying_file = ""
            self._write_progress("installing", 92, expected_version)
            installed_path = self.state_dir / f"installed-{self.component}.json"
            applied_path = self.state_dir / f"applied-{self.component}.json"
            existing_applied: dict[str, Any] | None = None
            if self.component == "app":
                try:
                    existing_applied = _json_object(applied_path.read_bytes())
                except (OSError, UpdateError):
                    pass
            if (same_version_retry and isinstance(existing_applied, dict)
                    and existing_applied.get("restart_required") is True
                    and existing_applied.get("version") == expected_version):
                applied_record = existing_applied
            else:
                applied_record = {"schema": 1, "component": self.component,
                                  "version": expected_version, "restart_required": True,
                                  "applied_at": int(time.time() * 1000), "from_version": current}
                if self.component == "app":
                    binding = self._app_binding()
                    if binding:
                        applied_record["pid"] = binding["pid"]
                        applied_record["process_started_at"] = binding["process_started_at"]
            if record.get("download"):
                applied_record["download"] = record["download"]
            if dsh_pid:
                applied_record["dsh_pid"] = dsh_pid
            elif self.component == "plugin" and not retired_ui:
                # A closed DSH has no old bundle in memory. Do not launch a
                # desktop just to acknowledge files it will load on first use.
                applied_record["restart_required"] = False
            if retired_ui:
                applied_record.update(requires_host_restart=True, dsh_profile=self.profile)
            for path, content in (
                (applied_path, applied_record),
                (installed_path, {"schema": 1, "component": self.component, "version": expected_version}),
            ):
                backup: Path | None = None
                if path.exists():
                    backup = backup_dir / "state" / path.name
                    backup.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(path, backup)
                replaced.append((path, backup))
                if transaction is not None and transaction_path is not None:
                    target_record = {"target": str(path), "backup": str(backup) if backup else None,
                                     "stage": "prepared"}
                    transaction["targets"].append(target_record)
                    transaction["stage"] = "replacing"
                    self._write_atomic(transaction_path,
                                       (json.dumps(transaction, indent=2) + "\n").encode("utf-8"))
                self._write_atomic(path, (json.dumps(content, indent=2) + "\n").encode("utf-8"))
                if transaction is not None and transaction_path is not None:
                    target_record["stage"] = "replaced"
                    self._write_atomic(transaction_path,
                                       (json.dumps(transaction, indent=2) + "\n").encode("utf-8"))

            if self.component == "plugin":
                # The surface's local updater owns this record; mirror the node's
                # apply there so the running page can see the pending reload and
                # load the new bundle through HMR instead of waiting for a restart.
                surface_applied = (self.dsh_home / "storages" / "tether" / "updates"
                                   / "applied-plugin.json")
                surface_applied.parent.mkdir(parents=True, exist_ok=True)
                surface_backup: Path | None = None
                if surface_applied.exists():
                    surface_backup = backup_dir / "surface-state" / surface_applied.name
                    surface_backup.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(surface_applied, surface_backup)
                replaced.append((surface_applied, surface_backup))
                self._write_atomic(surface_applied,
                                   (json.dumps(applied_record, indent=2) + "\n").encode("utf-8"))

            if self.component != "plugin":
                versions = self._versions()
                versions[self.component] = expected_version
                version_bytes = (json.dumps({"schema": 1, "components": versions}, indent=2) + "\n").encode("utf-8")
                version_target = self.root / "version.json"
                safe_version_target = self._safe_target(version_target)
                version_backup: Path | None = None
                if safe_version_target.exists():
                    version_backup = backup_dir / "version.json"
                    version_backup.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(safe_version_target, version_backup)
                replaced.append((safe_version_target, version_backup))
                if transaction is not None and transaction_path is not None:
                    target_record = {"target": str(safe_version_target),
                                     "backup": str(version_backup) if version_backup else None,
                                     "stage": "prepared"}
                    transaction["targets"].append(target_record)
                    transaction["stage"] = "replacing"
                    self._write_atomic(transaction_path,
                                       (json.dumps(transaction, indent=2) + "\n").encode("utf-8"))
                self._write_atomic(safe_version_target, version_bytes)
                if transaction is not None and transaction_path is not None:
                    target_record["stage"] = "replaced"
                    self._write_atomic(transaction_path,
                                       (json.dumps(transaction, indent=2) + "\n").encode("utf-8"))
            sentinel_pid: int | None = None
            if transaction is not None and transaction_path is not None:
                gate = cached_item.get("health_gate") if isinstance(cached_item.get("health_gate"), dict) else {}
                deadline_s = float(gate.get("deadline_s", self._sentinel_deadline_s))
                min_alive_s = float(gate.get("min_uptime_s", DEFAULT_MIN_ALIVE_SECONDS))
                health_port = int(gate.get("health_port", self._health_port))
                transaction["state"] = "awaiting_acceptance"
                transaction["phase"] = "pending_commit"
                transaction["stage"] = "written"
                transaction["deadline_s"] = deadline_s
                transaction["deadline_at"] = time.time() + deadline_s
                transaction["min_alive_s"] = min_alive_s
                transaction["health_port"] = health_port
                if self._enable_sentinel and _HAS_UPDATER_CORE and spawn_detached_sentinel is not None:
                    is_node_process = "tether.node" in sys.modules
                    restart_cmd = None
                    if is_node_process:
                        original = getattr(sys, "orig_argv", None)
                        # The frozen dispatcher accepts -m explicitly, even though it rewrites sys.argv.
                        if not getattr(sys, "frozen", False) and original and len(original) > 1:
                            restart_cmd = [sys.executable, *original[1:]]
                        else:
                            restart_cmd = [sys.executable, "-m", "tether.node.agent", *sys.argv[1:]]
                    sentinel_pid = spawn_detached_sentinel(
                        repo_tether_dir=Path(__file__).resolve().parent,
                        state_dir=self.state_dir,
                        root=self.root,
                        prepared_id=prepared_id,
                        deadline_s=deadline_s,
                        min_alive_s=min_alive_s,
                        health_port=health_port,
                        node_pid=os.getpid() if is_node_process else None,
                        restart_cmd=restart_cmd,
                    )
                    if sentinel_pid is not None:
                        transaction["sentinel_pid"] = sentinel_pid
                self._write_atomic(transaction_path,
                                   (json.dumps(transaction, indent=2) + "\n").encode("utf-8"))
            else:
                try:
                    shutil.rmtree(prepared_root, ignore_errors=True)
                except OSError:
                    pass
            restart_scheduled = False
            if self.component == "plugin" and dsh_pid:
                # Give a hot-reload-capable host a short window to load the new
                # bundle in place; older surfaces keep the immediate restart.
                # A new plugin version alone cannot evict already loaded host UI modules.
                delay = PLUGIN_HOT_RELOAD_GRACE if not retired_ui and self._hot_reload_capable() else 1.5
                restart_scheduled = self._spawn_dsh_restart(
                    delay=delay, expect_plugin_version="" if retired_ui else expected_version, host_pid=dsh_pid)
            self._write_progress("installed", 100, expected_version)
            return {"ok": True, "component": self.component, "version": expected_version,
                    "backup_dir": str(backup_dir), "restart_required": applied_record["restart_required"],
                    "restart_scheduled": restart_scheduled,
                    **({"requires_host_restart": True} if retired_ui else {}),
                    **({"status": "awaiting_acceptance", "prepared_id": prepared_id,
                        **({"sentinel_pid": sentinel_pid} if sentinel_pid is not None else {})}
                       if transaction is not None else {}),
                    "updated_files": len(staged) - skipped, "error": ""}
        except UpdateError as exc:
            rolled_back = self._rollback(replaced)
            if venv_prefix is not None and not self._restore_node_venv(backup_dir, venv_prefix):
                rolled_back = False
            if self.component == "node" and not rolled_back and backup_dir is not None:
                try:
                    path = self._node_transaction_path(prepared_id)
                    transaction = _json_object(path.read_bytes())
                    transaction["state"] = "recovery_required"
                    transaction["recovery_error"] = exc.code
                    self._write_atomic(path, (json.dumps(transaction, indent=2) + "\n").encode("utf-8"))
                except (OSError, UpdateError):
                    pass
            if self.component == "node" and rolled_back and backup_dir is not None:
                try:
                    shutil.rmtree(self._node_transaction_path(prepared_id).parent)
                except OSError:
                    pass
            self._write_progress("failed", 0, exc.code)
            return self._error("rollback_failed" if not rolled_back else exc.code)
        except Exception as exc:
            rolled_back = self._rollback(replaced)
            if venv_prefix is not None and not self._restore_node_venv(backup_dir, venv_prefix):
                rolled_back = False
            if self.component == "node" and not rolled_back and backup_dir is not None:
                try:
                    path = self._node_transaction_path(prepared_id)
                    transaction = _json_object(path.read_bytes())
                    transaction["state"] = "recovery_required"
                    transaction["recovery_error"] = "apply_failed"
                    self._write_atomic(path, (json.dumps(transaction, indent=2) + "\n").encode("utf-8"))
                except (OSError, UpdateError):
                    pass
            if self.component == "node" and rolled_back and backup_dir is not None:
                try:
                    shutil.rmtree(self._node_transaction_path(prepared_id).parent)
                except OSError:
                    pass
            failure = self._error("apply_failed" if rolled_back else "rollback_failed")
            # Keep the release-relative location and OS code, never the raw exception or local path.
            code = getattr(exc, "winerror", None) or getattr(exc, "errno", None)
            if Path(getattr(exc, "filename2", None) or "").name == "transaction.json":
                applying_file = "transaction.json"
            detail = " · ".join(filter(None, (applying_file, type(exc).__name__, str(code or ""))))
            failure["error"] += " " + detail
            self._write_progress("failed", 0, detail)
            return failure
        finally:
            if lock_fd is not None:
                self._unlock(lock_fd)
                os.close(lock_fd)

    def _rollback(self, replaced: list[tuple[Path, Path | None]]) -> bool:
        success = True
        for target, backup in reversed(replaced):
            try:
                if backup is None:
                    if target.exists():
                        target.unlink()
                elif backup.is_dir():
                    backup.rename(target)
                elif backup.exists():
                    self._write_atomic(target, backup.read_bytes())
                else:
                    success = False
            except OSError:
                success = False
        return success

    def _dsh_descriptor(self) -> Path:
        return self.dsh_home / "storages" / "tether" / "native-surface.json"

    def _dsh_host_state(self) -> dict[str, Any]:
        try:
            data = json.loads(self._dsh_descriptor().read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = None
        updated = data.get("updated_at") if isinstance(data, dict) else None
        pid = data.get("pid") if isinstance(data, dict) else None
        host_pid = pid if type(pid) is int and 0 < pid <= 2_147_483_647 else None
        if host_pid is not None:
            try:
                host = _looks_like_dsh_host(psutil.Process(host_pid))
            except psutil.NoSuchProcess:
                host = False
            except (psutil.Error, OSError):
                host = None
            if host is False:
                host_pid = None
        descriptor_pid = host_pid
        if host_pid is None:
            # DSH can rewrite the surface descriptor on another profile while the
            # host keeps running; a stale descriptor must not hide a live host.
            host_pid = _scan_dsh_host_pid(self.dsh_home)
        plugin_version = data.get("plugin_version") if isinstance(data, dict) else None
        started = data.get("pid_started_at") if isinstance(data, dict) else None
        profile = data.get("profile") if isinstance(data, dict) else None
        return {"pid": host_pid, "descriptor_pid": descriptor_pid,
                "updated_at": float(updated) if isinstance(updated, (int, float)) and not isinstance(updated, bool) and updated > 0 else None,
                "started_at": started, "profile": profile,
                "plugin_version": plugin_version if isinstance(plugin_version, str) and 0 < len(plugin_version) <= 64 else None}

    def _dsh_host_pid(self) -> int | None:
        return self._dsh_host_state()["pid"]

    def _hot_reload_capable(self) -> bool:
        """The running surface advertises the version it loaded, so HMR can be confirmed."""
        try:
            data = json.loads(self._dsh_descriptor().read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return False
        version = data.get("plugin_version") if isinstance(data, dict) else None
        return isinstance(version, str) and bool(version)

    def _spawn_dsh_restart(self, delay: float = 1.5, expect_plugin_version: str = "",
                           host_pid: int | None = None) -> bool:
        log = self.state_dir / "dsh-restart.log"
        args = [sys.executable, "-m", "tether.node.dsh_restart",
                "--descriptor", str(self._dsh_descriptor()), "--log", str(log),
                "--delay", str(delay), "--wait", "60", "--dsh-home", str(self.dsh_home)]
        if expect_plugin_version:
            args.extend(["--expect-plugin-version", expect_plugin_version])
        if host_pid:
            args.extend(["--host-pid", str(host_pid)])
        env = dict(os.environ)
        env["PYTHONPATH"] = str(self.root) + ((os.pathsep + env["PYTHONPATH"]) if env.get("PYTHONPATH") else "")
        env["PYTHONIOENCODING"] = "utf-8"
        kwargs: dict[str, Any] = {"cwd": str(self.root), "env": env,
                                  "stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL,
                                  "stderr": subprocess.DEVNULL, "close_fds": True}
        if os.name == "nt":
            kwargs["creationflags"] = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
        else:
            kwargs["start_new_session"] = True
        try:
            subprocess.Popen(args, **kwargs)
            return True
        except Exception:
            return False

    def restart(self) -> dict[str, Any]:
        """Re-run the DSH restart helper after a reload that did not take."""
        if self.component != "plugin":
            return self._error("invalid_component")
        scheduled = self._spawn_dsh_restart()
        return {"ok": scheduled, "component": self.component,
                "restart_scheduled": scheduled,
                "error": "" if scheduled else "restart_failed"}

    def status(self) -> dict[str, Any]:
        try:
            if self.component == "app" and self.app_binding_required and self._app_binding() is None:
                return self._error("app_not_installed")
            installed = self._versions()[self.component]
            current = self._app_current_version(installed)
            app_restart_required, app_restart_target = self._app_restart_state()
            node_transaction = None
            if self.component == "node":
                transactions_dir = self.state_dir / "transactions"
                try:
                    if transactions_dir.is_dir() and not transactions_dir.is_symlink():
                        for transaction_dir in sorted(transactions_dir.iterdir()):
                            if (not re.fullmatch(r"[a-f0-9]{32}", transaction_dir.name)
                                    or not transaction_dir.is_dir() or transaction_dir.is_symlink()):
                                continue
                            transaction_path = transaction_dir / "transaction.json"
                            if transaction_path.is_symlink():
                                continue
                            try:
                                candidate = _json_object(transaction_path.read_bytes())
                            except (OSError, UpdateError):
                                continue
                            if (candidate.get("id") == transaction_dir.name
                                    and candidate.get("component") == "node"
                                    and candidate.get("state") in {
                                        "applying", "awaiting_acceptance", "committing", "recovery_required"}):
                                node_transaction = {
                                    "prepared_id": transaction_dir.name,
                                    "state": candidate["state"],
                                    "from_version": candidate.get("from_version"),
                                    "to_version": candidate.get("to_version"),
                                }
                                if candidate["state"] == "awaiting_acceptance":
                                    break
                except OSError:
                    node_transaction = None
            prepared_dir = self._prepared_dir
            prepared: list[dict[str, str]] = []
            if prepared_dir.is_dir():
                for path in prepared_dir.iterdir():
                    try:
                        record = _json_object((path / "prepared.json").read_bytes())
                    except (OSError, UpdateError):
                        continue
                    if record.get("component") != self.component:
                        continue
                    to_version = record.get("to_version")
                    if not isinstance(to_version, str):
                        continue
                    try:
                        same_version_retry = (self.component == "app" and app_restart_required
                                              and to_version == installed == app_restart_target
                                              and record.get("same_version_retry") is True)
                        if not _is_newer(to_version, installed) and not same_version_retry:
                            continue
                    except UpdateError:
                        continue
                    prepared.append({"prepared_id": str(record.get("id") or ""),
                                     "to_version": to_version,
                                     **({"download": record["download"]} if record.get("download") else {})})
            restart_required = False
            requires_host_restart = False
            last_download = None
            try:
                applied = _json_object((self.state_dir / f"applied-{self.component}.json").read_bytes())
                if applied.get("component") == self.component and applied.get("version") == installed:
                    last_download = applied.get("download")
                restart_required = applied.get("component") == self.component and applied.get("restart_required") is True
                if restart_required and self.component == "app" and self._app_restart_cleared(applied):
                    restart_required = False
                    try:
                        applied["restart_required"] = False
                        self._write_atomic(self.state_dir / "applied-app.json",
                                           (json.dumps(applied, indent=2) + "\n").encode("utf-8"))
                    except OSError:
                        pass
                if restart_required and self.component == "plugin":
                    host = self._dsh_host_state()
                    requires_host_restart = applied.get("requires_host_restart") is True
                    if requires_host_restart:
                        restart_complete = _dsh_host_restarted(applied, host)
                    else:
                        restart_complete = (_restart_cleared(applied, host["descriptor_pid"], host["updated_at"])
                                            or _runtime_loaded(applied, host))
                    if restart_complete:
                        restart_required = False
                        requires_host_restart = False
                        try:
                            applied["restart_required"] = False
                            self._write_atomic(self.state_dir / f"applied-{self.component}.json",
                                               (json.dumps(applied, indent=2) + "\n").encode("utf-8"))
                        except OSError:
                            pass
                if (restart_required and self.component == "node"
                        and node_transaction is not None
                        and node_transaction["state"] == "awaiting_acceptance"):
                    restart_required = False
            except (OSError, UpdateError):
                pass
            installed_latest: bool | None = None
            latest_version = ""
            latest_channel = None
            checked_at = 0.0
            latest_source = ""
            source_rejections: list[dict[str, str]] = []
            policy_rejected_primary = False
            rollout_paused = False
            blocked_reason = ""
            blocked_by = ""
            try:
                latest = _json_object((self.state_dir / f"latest-{self.component}.json").read_bytes())
                if latest.get("component") == self.component and isinstance(latest.get("version"), str):
                    latest_version = latest["version"]
                    latest_channel = latest.get("channel")
                    installed_latest = latest["version"] == current
                    checked_at = float(latest.get("checked_at") or 0)
                    latest_source = str(latest.get("source") or "")
                    rollout_paused = latest.get("rollout_paused") is True
                # Read the refusals regardless of a version: the all-refused record
                # deliberately carries no version, and that is the case where an
                # operator most needs each feed's own reason after a restart.
                if latest.get("component") == self.component:
                    recorded = latest.get("source_rejections")
                    source_rejections = ([{"source": str(item.get("source") or ""),
                                           "code": str(item.get("code") or "")}
                                          for item in recorded if isinstance(item, dict)]
                                         if isinstance(recorded, list) else [])
                    policy_rejected_primary = latest.get("policy_rejected_primary") is True
                    # status() never re-fetches, so the pair it hands back has to come
                    # from the record check()/_error() wrote. Without this a Node that
                    # restarts after an all-refused check is back to looking current.
                    blocked_reason = str(latest.get("blocked_reason") or "")
                    blocked_by = str(latest.get("blocked_by") or "")
                    latest_source = str(latest.get("source") or "") or latest_source
                    checked_at = float(latest.get("checked_at") or 0) or checked_at
            except (OSError, UpdateError, TypeError, ValueError):
                pass
            if latest_channel is not None and latest_channel not in ("stable", self.channel):
                latest_version = ""
                installed_latest = None
                blocked_reason, blocked_by = "channel_not_selected", latest_source
            if prepared:
                installed_latest = False
            try:
                newer = bool(latest_version) and _is_newer(latest_version, current)
            except UpdateError:
                newer = False
            result = {"ok": True, "component": self.component, "current_version": current,
                      "installed_version": installed if self.component == "app" else None,
                      "latest_version": latest_version or None,
                      "channel": latest_channel, "selected_channel": self.channel,
                      "update_available": bool(newer and not rollout_paused),
                      "checked_at": checked_at or None, "manifest_source": latest_source,
                      "source_rejections": source_rejections,
                      "blocked_reason": blocked_reason, "blocked_by": blocked_by,
                      "policy_rejected_primary": policy_rejected_primary,
                      "rollout_paused": rollout_paused, "device": self.device,
                      "prepared": prepared, "restart_required": restart_required,
                      **({"requires_host_restart": True} if requires_host_restart else {}),
                      "installed_latest": installed_latest, "checkout": self._checkout_info(),
                      "error": ""}
            if last_download:
                result["last_download"] = last_download
            if self.component == "node":
                result["transaction"] = node_transaction
                last_terminal = self._latest_completed_transaction()
                if last_terminal is not None:
                    result["last_terminal_transaction"] = last_terminal
            if self._lock_info() is not None:
                result["in_progress"] = True
                result["status"] = "in_progress"
                result["update_available"] = False
                progress = self._read_progress()
                if progress is not None:
                    result["progress"] = progress
            if self.component == "plugin":
                result["plugin"] = self.plugin_health()
            return result
        except UpdateError as exc:
            return self._error(exc.code)
        except OSError:
            return self._error("local_state_error")
