"""Filesystem service for a Tether node.

Policy is enforced here, on the machine that owns the files, and every write is
audited before it happens. The controller only forwards calls; it cannot widen
policy on its own.
"""

from __future__ import annotations

import base64
import binascii
import codecs
import errno
from collections import OrderedDict
from contextvars import ContextVar
import hashlib
import io
import ipaddress
import http.client
import json
import mimetypes
import os
import re
import secrets
import shutil
import stat
import sqlite3
import struct
import sys
import time
import threading
import uuid
import zipfile
import xml.etree.ElementTree as ET
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from .dsh_desktop import DshDesktop, DshError
from .dsh_plugin import DshPluginError, install as install_dsh_plugin
from .agent_installation import cli_launch_environment
from .agent_registry import AgentRegistry
from .agent_accounts import AgentAccounts, CodexCallbackPortBusy
from .antigravity import antigravity_login_arguments
from .qoder_login import QoderLogin
from .web_apps import OpenCodeWeb
from .agents_runtime import AgentsRuntime, HerdrAgentCliUnavailable
from .project_terminals import project_terminal_index
from .codex_accounts import CodexCliMissing, codex_command_override, resolve_codex_command
from .terminal import (RUNTIME_AGENT_CLI_ALIASES, runtime_agent_command_path,
                       runtime_agent_environment)
from .transfer_jobs import RcloneJobs, TransferJobError
from .sftpgo_grants import SftpGoGrants, GrantError
from .sftp_relay import read_offer as read_sftp_relay_offer
from .sftp_relay_managed import ManagedSftpRelay
from .sftp_service_port import SHARED_PORT_VERSION, SftpServicePort
from .mesh_runtime import MeshRelayBusy, MeshRuntimeError
from .service_access import ServiceAccess, ServiceAccessError
from .office_preview import OfficePreviewError, office_pdf
try:
    import openpyxl
except ImportError:  # optional dependency for structured xlsx editing
    openpyxl = None  # type: ignore[assignment]
try:
    from .dsh_web import DshWeb
except Exception:  # an older install may not ship the optional Linux web module
    DshWeb = None  # type: ignore[assignment]
try:
    from PIL import Image as _PILImage
except Exception:  # Pillow is optional; header probing & raw preview still work without it
    _PILImage = None  # type: ignore[assignment]


MAX_READ = 4 * 1024 * 1024
MAX_WRITE_CHUNK = 4 * 1024 * 1024
MAX_TRANSFER_BYTES = 64 * 1024 * 1024 * 1024
TRANSFER_ID_RE = re.compile(r"[a-f0-9]{8,32}")
MAX_PREVIEW_BYTES = 8 * 1024 * 1024
MAX_RAW_IMAGE_BYTES = 32 * 1024 * 1024
IMAGE_PREVIEW_CACHE_MAX_ITEMS = 48
IMAGE_PREVIEW_CACHE_MAX_BYTES = 48 * 1024 * 1024
MAX_PREVIEW_TEXT = 512 * 1024
MAX_XLSX_SHEETS = 20
MAX_XLSX_ROWS = 1000
MAX_XLSX_COLS = 60
XLSX_NUMBER_RE = re.compile(r"^-?(?:0|[1-9]\d*)(?:\.\d+)?$")
XLSX_INVALID_SHEET_RE = re.compile(r"[:\\/?*\[\]]")
TRANSFER_PRIVATE_OPS = {
    "transfer_job_prepare", "transfer_job_start", "transfer_job_status", "transfer_job_list",
    "transfer_job_cancel", "transfer_job_retry", "transfer_grant_issue", "transfer_grant_revoke",
    "transfer_grant_renew", "transfer_move_finalize",
}
SERVICE_PRIVATE_OPS = {"service_grant_issue", "service_grant_renew", "service_grant_revoke"}
MESH_PRIVATE_OPS = {"mesh_apply", "mesh_status", "mesh_remove", "mesh_restore"}
SFTP_RELAY_PRIVATE_OPS = {"sftp_relay_offer_enable", "sftp_relay_offer_disable", "sftp_relay_offer_release"}
MESH_WORK_START_OPS = {"transfer_job_start", "transfer_job_retry", "transfer_grant_issue", "service_grant_issue"}
HUB_FILE_SCOPE_OPS = {
    "list", "stat", "read", "preview", "destination_fingerprint",
    "write", "write_chunk", "mkdir", "rename", "copy", "delete",
}
HUB_FILE_READ_OPS = {"list", "stat", "read", "preview", "destination_fingerprint", "copy"}
HUB_FILE_WRITE_OPS = {"destination_fingerprint", "write", "write_chunk", "mkdir", "rename", "copy", "delete"}
LOCKED_BUSINESS_OPS = {
    "terminal_start", "terminal_write", "acp_start", "acp_prompt", "acp_reply", "acp_set_model",
    "agents_runtime_start", "agents_restore_linked_sessions", "agents_test", "agents_install",
    "agents_save", "agents_delete", "agents_cli_path", "agents_antigravity_cli_path",
    "agents_account_save", "agents_account_switch", "agents_account_delete",
    "agents_account_login_start", "agents_account_login_callback", "agents_account_logout",
    "agents_gemini_key_save", "opencode_start", "magpie_start",
    "dsh_start", "dsh_repair_auth", "dsh_restart", "dsh_install", "dsh_upgrade",
    "dsh_web_install", "dsh_web_start", "dsh_web_repair", "dsh_install_plugin", "dsh_account_login",
    "workspace_create", "workspace_delete", "workspace_rename",
    "transfer_receive", "transfer_finish", "transfer_job_start", "transfer_job_retry",
    "transfer_grant_issue", "transfer_grant_renew", "transfer_move_finalize",
}
AUDITED_BUSINESS_OPS = {
    "terminal_start", "terminal_stop", "acp_start", "acp_prompt", "acp_cancel", "acp_stop",
    "agents_cli_path", "agents_antigravity_cli_path", "agents_restore_linked_sessions",
    "agents_gemini_key_save", "transfer_send", "transfer_receive", "transfer_finish", "transfer_cancel",
    "transfer_job_start", "transfer_job_retry", "transfer_job_cancel", "transfer_grant_issue",
    "transfer_grant_revoke", "service_grant_issue", "service_grant_revoke",
}
NATIVE_DSH_MUTATIONS = {"native_dsh_create", "native_dsh_prepare", "native_dsh_prompt",
                        "native_dsh_archive", "native_dsh_fork", "native_work_mode_connect"}
PREVIEW_CACHE_MAX_FILES = 96
PREVIEW_CACHE_MAX_BYTES = 256 * 1024 * 1024
TEXT_SUFFIXES = {
    ".txt", ".md", ".py", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".json", ".yml", ".yaml",
    ".toml", ".ini", ".cfg", ".csv", ".log", ".xml", ".html", ".css", ".scss", ".sh", ".ps1",
    ".bat", ".cmd", ".c", ".h", ".cpp", ".hpp", ".cc", ".m", ".mm", ".pr", ".java", ".go", ".rs",
    ".sql", ".env", ".gitignore", ".cs", ".php", ".rb", ".swift", ".kt", ".lua", ".r", ".pl", ".tex",
    ".vue", ".svelte", ".dart", ".gradle", ".dockerfile", ".cmake", ".makefile",
}
LINUX_SYSTEM_ROOTS = ("/etc", "/boot", "/usr", "/bin", "/sbin", "/lib", "/lib64", "/root",
                      "/sys", "/proc", "/dev", "/run")
MARKDOWN_SUFFIXES = {".md", ".markdown"}
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"}
OFFICE_KINDS = {".doc": "word", ".docx": "word", ".ppt": "powerpoint", ".pptx": "powerpoint"}


def _norm(path: Path | str) -> str:
    return os.path.normcase(os.path.abspath(str(path)))


def _inside(candidate: Path, root: Path) -> bool:
    try:
        return os.path.commonpath([_norm(candidate), _norm(root)]) == _norm(root)
    except ValueError:
        return False


def _mesh_uuid_hex(value: Any) -> str:
    raw = str(value or "")
    try:
        parsed = uuid.UUID(raw)
    except (ValueError, TypeError, AttributeError) as exc:
        raise FsError("invalid EasyTier UUID", "bad_network_id") from exc
    if raw not in {parsed.hex, str(parsed)}:
        raise FsError("invalid EasyTier UUID", "bad_network_id")
    return parsed.hex


def _mesh_uuid_matches(value: Any, expected_hex: str) -> bool:
    try:
        return _mesh_uuid_hex(value) == expected_hex
    except FsError:
        return False


def _transfer_grant_expiry(args: dict[str, Any]) -> int:
    expires_at = args.pop("grant_expires_at", None)
    now = int(time.time())
    if type(expires_at) is not int or expires_at <= now or expires_at > now + 3600:
        raise FsError("source grant lease must expire within one hour", "bad_grant_expiry")
    return expires_at


def _content_version(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _path_version(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while True:
            chunk = stream.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def _croc_file_version(path: Path) -> str:
    before = path.lstat()
    if not stat.S_ISREG(before.st_mode):
        raise ValueError("expected a regular file")
    digest = _path_version(path)
    after = path.lstat()
    if ((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) !=
            (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns)):
        raise ValueError("file changed while computing SHA-256")
    return digest


def _publish_croc_file(source: Path, target: Path, expected_sha256: str) -> None:
    # POSIX rename replaces existing files. A hard link makes the publication no-overwrite.
    publish = os.rename if os.name == "nt" else os.link
    try:
        publish(source, target)
        return
    except OSError as exc:
        if exc.errno != errno.EXDEV and getattr(exc, "winerror", None) != 17:
            raise
    temporary = target.with_name(f".tether-croc-{secrets.token_hex(8)}.part")
    try:
        shutil.copy2(source, temporary)
        if _croc_file_version(temporary) != expected_sha256:
            raise FsError("received file does not match the source SHA-256", "croc_integrity_mismatch")
        publish(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)


def _newline_name(text: str) -> str:
    crlf = text.count("\r\n")
    bare_lf = text.count("\n") - crlf
    bare_cr = text.count("\r") - crlf
    if crlf >= bare_lf and crlf >= bare_cr and crlf:
        return "crlf"
    if bare_cr > bare_lf:
        return "cr"
    return "lf"


def _decode_text(data: bytes) -> tuple[str, str, str] | None:
    if data.startswith(codecs.BOM_UTF8):
        text = data.decode("utf-8-sig")
        encoding = "utf-8-bom"
    elif data.startswith(codecs.BOM_UTF16_LE):
        text = data[len(codecs.BOM_UTF16_LE):].decode("utf-16-le")
        encoding = "utf-16-le"
    elif data.startswith(codecs.BOM_UTF16_BE):
        text = data[len(codecs.BOM_UTF16_BE):].decode("utf-16-be")
        encoding = "utf-16-be"
    else:
        if b"\x00" in data:
            return None
        try:
            text = data.decode("utf-8")
            encoding = "utf-8"
        except UnicodeDecodeError:
            try:
                text = data.decode("gb18030")
                encoding = "gb18030"
            except UnicodeDecodeError:
                return None
    if text:
        controls = sum(ord(char) < 32 and char not in "\t\n\r\f\b" for char in text)
        if controls / len(text) > 0.02:
            return None
    return text, encoding, _newline_name(text)


def _encode_text(text: str, encoding: str, newline: str) -> bytes:
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    separator = {"lf": "\n", "crlf": "\r\n", "cr": "\r"}.get(newline)
    if separator is None:
        raise FsError("unsupported newline mode", "bad_args")
    normalized = normalized.replace("\n", separator)
    if encoding == "utf-8":
        return normalized.encode("utf-8")
    if encoding == "utf-8-bom":
        return codecs.BOM_UTF8 + normalized.encode("utf-8")
    if encoding == "utf-16-le":
        return codecs.BOM_UTF16_LE + normalized.encode("utf-16-le")
    if encoding == "utf-16-be":
        return codecs.BOM_UTF16_BE + normalized.encode("utf-16-be")
    if encoding == "gb18030":
        return normalized.encode("gb18030")
    raise FsError("unsupported text encoding", "bad_args")


class FsError(Exception):
    def __init__(self, message: str, code: str = "fs_error") -> None:
        super().__init__(message)
        self.code = code


class Policy:
    def __init__(self, path: Path, *, device: str, node_workspace: Path, workspaces_root: Path,
                 dsh_home: Path | None = None, deleted_keys_provider: Any = None) -> None:
        self.path = path
        self.device = device
        self.node_workspace = node_workspace.resolve()
        self.workspaces_root = workspaces_root
        self.dsh_home = (Path(dsh_home).expanduser() if dsh_home is not None else (Path.home() / ".dsh")).resolve()
        self.private_data = path.parent.resolve()
        self.deleted_keys_provider = deleted_keys_provider
        self.data = self._load()
        self.data.setdefault("allowed_roots", [str(self.workspaces_root), str(self.node_workspace)])
        self.data.setdefault("mode", "default")
        self._save()

    def _load(self) -> dict[str, Any]:
        try:
            return json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.path)

    def public(self) -> dict[str, Any]:
        return {**self.data, "workspaces_root": str(self.workspaces_root),
                "node_workspace": str(self.node_workspace),
                "management_scope": "target_local",
                "writable_roots": [str(p) for p in self.writable_roots()]}

    def update(self, body: dict[str, Any]) -> dict[str, Any]:
        mode = body.get("mode")
        if mode not in (None, "default", "custom", "readonly", "locked", "full"):
            raise FsError("mode must be default, custom, readonly, locked or full", "bad_policy")
        roots = body.get("allowed_roots")
        if roots is not None:
            if not isinstance(roots, list) or not all(isinstance(r, str) and r.strip() for r in roots):
                raise FsError("allowed_roots must be a list of paths", "bad_policy")
            roots = [str(Path(r).expanduser().resolve()) for r in roots]
        if mode:
            self.data["mode"] = mode
        if roots is not None:
            self.data["allowed_roots"] = roots
        self.data["updated_at"] = time.time()
        self.data["updated_by"] = "desktop-settings"
        self._save()
        return self.public()

    @staticmethod
    def _canonical_ws_key(raw_path: str | Path) -> str:
        try:
            resolved = os.path.realpath(str(raw_path))
        except OSError:
            resolved = str(raw_path)
        return _norm(Path(resolved))

    def _deleted_keys(self) -> set[str]:
        provider = self.deleted_keys_provider
        if callable(provider):
            try:
                return {_norm(Path(k)) for k in (provider() or set()) if k}
            except Exception:
                return set()
        return set()

    def dsh_workspaces(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        registry = self.dsh_home / "storages" / "workspace.json"
        registry_loaded = False
        try:
            if registry.is_file():
                raw = json.loads(registry.read_text(encoding="utf-8"))
                workspaces_map = (raw.get("tables") or {}).get("workspaces")
                if isinstance(workspaces_map, dict):
                    registry_loaded = True
                    order = list((raw.get("global") or {}).get("workspaceIds") or [])
                    ordered_ids = [wid for wid in order if wid in workspaces_map] + [
                        wid for wid in workspaces_map if wid not in order
                    ]
                    for wid in ordered_ids:
                        item = workspaces_map.get(wid) or {}
                        p = item.get("path")
                        if p:
                            out.append({"id": wid, "name": item.get("title") or Path(p).name,
                                        "path": str(Path(p)), "kind": "dsh", "exists": Path(p).exists()})
        except (OSError, ValueError):
            pass
        if not registry_loaded:
            docs = self.dsh_home.parent / "Documents" / "deepseek-harness"
            deleted = self._deleted_keys()
            try:
                for child in docs.iterdir():
                    ckey = self._canonical_ws_key(child)
                    if child.is_dir() and ckey not in deleted and not any(self._canonical_ws_key(w["path"]) == ckey for w in out):
                        out.append({"id": "dir:" + child.name, "name": child.name,
                                    "path": str(child), "kind": "dsh", "exists": True})
            except OSError:
                pass
        return out

    def tether_workspaces(self) -> list[dict[str, Any]]:
        out = []
        deleted = self._deleted_keys()
        try:
            for child in sorted(self.workspaces_root.iterdir(), key=lambda p: p.name.lower()):
                if child.is_dir() and not child.name.startswith("."):
                    if self._canonical_ws_key(child) in deleted:
                        continue
                    out.append({"id": "tether:" + child.name, "name": child.name,
                                "path": str(child), "kind": "tether", "exists": True})
        except OSError:
            pass
        return out

    def workspaces(self) -> list[dict[str, Any]]:
        seen: set[str] = set()
        result = []
        items = self.dsh_workspaces() + self.tether_workspaces()
        node_key = self._canonical_ws_key(self.node_workspace)
        if not any(self._canonical_ws_key(w["path"]) == node_key for w in items):
            items.append({"id": "node", "name": "Tether 工作目录", "path": str(self.node_workspace),
                          "kind": "node", "exists": True})
        for w in items:
            key = self._canonical_ws_key(w["path"])
            if key in seen:
                continue
            seen.add(key)
            w["writable"] = self.can_write(Path(w["path"]), op="write")[0]
            result.append(w)
        return result

    def writable_roots(self) -> list[Path]:
        roots = [Path(r) for r in self.data.get("allowed_roots", [])]
        roots += [Path(w["path"]) for w in self.dsh_workspaces()]
        return roots

    def _system_deny_write(self, p: Path, *, moving: bool = False) -> str | None:
        home = Path.home()
        denied = [
            Path(os.environ.get("SystemRoot", r"C:\Windows")),
            Path(os.environ.get("ProgramFiles", r"C:\Program Files")),
            Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")),
            Path(os.environ.get("ProgramData", r"C:\ProgramData")),
            home / ".ssh",
            home / ".dsh",
            home / ".aws",
            home / ".config",
            home / "AppData",
            self.dsh_home,
            self.private_data,
        ]
        if sys.platform.startswith("linux"):
            denied.extend(Path(root) for root in LINUX_SYSTEM_ROOTS)
            if p == Path("/"):
                return "protected system path: /"
        for root in denied:
            if _inside(p, root) or (moving and _inside(root, p)):
                return f"protected system path: {root}"
        return None

    def can_write(self, p: Path, *, op: str) -> tuple[bool, str]:
        try:
            p = p.resolve()
        except OSError:
            pass
        reason = self._system_deny_write(p, moving=op in {"delete", "rename", "workspace_delete", "workspace_rename"})
        if reason:
            return False, reason
        mode = self.data.get("mode") or "default"
        if mode == "locked":
            return False, "writes disabled (locked policy)"
        if mode == "full":
            return True, "full-disk mode"
        if mode == "default" and sys.platform.startswith("win"):
            system = os.environ.get("SystemDrive", "C:").rstrip("\\/").upper()
            drive = (getattr(p, "drive", "") or "").rstrip("\\/").upper()
            if drive and drive != system:
                return True, "default policy: non-system drive is writable"
        for root in self.writable_roots():
            try:
                root = root.resolve()
            except OSError:
                pass
            if _inside(p, root):
                return True, f"allowed root: {root}"
        return False, "read-only: path outside allowed roots (enable full-disk mode in settings)"

    def can_read(self, p: Path) -> tuple[bool, str]:
        home = Path.home().resolve()
        protected = (self.private_data, home / ".ssh", home / ".aws",
                     self.dsh_home / ".credentials.yaml", home / ".dsh" / ".credentials.yaml",
                     home / ".codex" / "auth.json", home / ".gemini" / ".env",
                     home / ".gemini" / "oauth_creds.json")
        for secret in protected:
            if _inside(p, secret):
                return False, "credential or service data is protected"
        return True, ""


class Audit:
    """Append-only audit in SQLite; memory stays constant and old rows age out."""

    MAX_ROWS = 100_000
    BASE_KEYS = {"ts", "device", "op", "path", "mode", "phase", "result", "reason"}

    def __init__(self, path: Path, *, device: str, max_rows: int | None = None,
                 context_provider: Any = None) -> None:
        self.path = Path(path)
        self.db_path = self.path.with_suffix(".db")
        self.device = device
        self.max_rows = max_rows or self.MAX_ROWS
        self.context_provider = context_provider
        self._inserts = 0
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        with self._connect() as conn:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS audit (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    ts REAL NOT NULL,
                    device TEXT,
                    op TEXT,
                    path TEXT,
                    mode TEXT,
                    phase TEXT,
                    result TEXT,
                    reason TEXT,
                    extra TEXT
                )
            """)
            conn.execute("CREATE INDEX IF NOT EXISTS idx_audit_event_time ON audit(ts DESC, id DESC)")
        self._migrate_legacy()

    @contextmanager
    def _connect(self):
        conn = sqlite3.connect(str(self.db_path), timeout=10)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
            yield conn
            conn.commit()
        finally:
            conn.close()

    def _migrate_legacy(self) -> None:
        if not self.path.is_file():
            return
        with self._connect() as conn:
            if conn.execute("SELECT COUNT(*) FROM audit").fetchone()[0]:
                return
            try:
                lines = self.path.read_text(encoding="utf-8", errors="replace").splitlines()
            except OSError:
                return
            for line in lines:
                try:
                    item = json.loads(line)
                except ValueError:
                    continue
                if isinstance(item, dict):
                    self._insert(conn, item)
            self._prune(conn)
        try:
            self.path.rename(self.path.with_name(self.path.name + ".migrated"))
        except OSError:
            pass

    def _insert(self, conn: sqlite3.Connection, item: dict[str, Any]) -> None:
        extra = {key: value for key, value in item.items() if key not in self.BASE_KEYS}
        conn.execute(
            "INSERT INTO audit(ts, device, op, path, mode, phase, result, reason, extra) "
            "VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (float(item.get("ts") or time.time()), item.get("device") or self.device,
             item.get("op"), item.get("path"), item.get("mode"), item.get("phase"),
             item.get("result"), item.get("reason"),
             json.dumps(extra, ensure_ascii=False) if extra else None),
        )

    def _prune(self, conn: sqlite3.Connection) -> None:
        row = conn.execute(
            "SELECT ts, id FROM audit ORDER BY ts DESC, id DESC LIMIT 1 OFFSET ?", (self.max_rows,)
        ).fetchone()
        if row is not None:
            conn.execute("DELETE FROM audit WHERE (ts, id) <= (?, ?)", (row["ts"], row["id"]))

    def add(self, **entry: Any) -> dict[str, Any]:
        if self.context_provider is not None:
            try:
                scope = self.context_provider()
            except Exception:
                scope = None
            if isinstance(scope, dict):
                for key in ("actor_id", "grant_id", "operation_id"):
                    if scope.get(key) and key not in entry:
                        entry[key] = scope[key]
        item = {"ts": time.time(), "device": self.device, **entry}
        with self._connect() as conn:
            self._insert(conn, item)
            self._inserts += 1
            if self._inserts % 256 == 0:
                self._prune(conn)
        return item

    def page(self, limit: int = 100, offset: int = 0, *, activity_only: bool = False) -> dict[str, Any]:
        limit = max(1, min(int(limit or 100), 5000))
        offset = max(0, int(offset or 0))
        scope = (" WHERE (phase IS NULL OR phase != 'intent' OR result = 'denied')"
                 " AND op != 'dsh_account_status'" if activity_only else "")
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM audit" + scope + " ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?", (limit, offset)
            ).fetchall()
            total = conn.execute("SELECT COUNT(*) FROM audit" + scope).fetchone()[0]
        entries: list[dict[str, Any]] = []
        for row in rows:
            item = {key: row[key] for key in ("ts", "device", "op", "path", "mode", "phase", "result", "reason")
                    if row[key] is not None}
            if row["extra"]:
                try:
                    item.update(json.loads(row["extra"]))
                except ValueError:
                    pass
            entries.append(item)
        return {"entries": entries, "count": total, "retained": self.max_rows}

    def list(self, limit: int = 100, offset: int = 0) -> list[dict[str, Any]]:
        return self.page(limit, offset)["entries"]


class _StreamWriter:
    def __init__(self, service: "FsService", path: Path, part: Path,
                 handle: Any, total: int, transfer: str, *, expected_version: str | None = None,
                 discard_on_abort: bool = False) -> None:
        self.service = service
        self.path = path
        self.part = part
        self.handle = handle
        self.total = total
        self.transfer = transfer
        self.expected_version = expected_version
        self.discard_on_abort = discard_on_abort

    def write(self, data: bytes) -> None:
        self.service._write_guard(self.path, "write", record_allowed=False, bytes=self.total)
        self.handle.write(data)

    def abort(self) -> None:
        try:
            self.handle.close()
        except OSError:
            pass
        if self.discard_on_abort:
            try:
                self.part.unlink(missing_ok=True)
            except OSError:
                pass

    def finish(self) -> dict[str, Any]:
        self.handle.flush()
        os.fsync(self.handle.fileno())
        self.handle.close()
        if self.part.stat().st_size != self.total:
            raise FsError("stream is incomplete", "offset_mismatch")
        self.service._write_guard(self.path, "write", bytes=self.total)
        if self.expected_version == "absent":
            if self.path.exists():
                raise FsError("file appeared during upload", "conflict")
        elif self.expected_version is not None:
            current_version = _path_version(self.path) if self.path.exists() else ""
            if current_version != self.expected_version:
                raise FsError("file changed during upload", "conflict")
        os.replace(self.part, self.path)
        st = self.path.stat()
        version = _path_version(self.path)
        self.service.audit.add(op="transfer", path=str(self.path),
                               mode=self.service.policy.data.get("mode"),
                               phase="result", result="ok", bytes=self.total, version=version)
        return {"path": str(self.path), "transfer_id": self.transfer,
                "offset": self.total, "total": self.total, "size": st.st_size,
                "mtime": st.st_mtime, "version": version, "complete": True}


class FsService:
    def __init__(self, *, device: str, workspace: Path, data_dir: Path, workspaces_root: Path,
                 dsh_home: Path | None = None) -> None:
        self.device = device
        self.workspace = workspace
        self.data_dir = data_dir
        self.workspaces_root = workspaces_root
        self.workspaces_root.mkdir(parents=True, exist_ok=True)
        self.dsh_desktop = DshDesktop(data_dir, dsh_home=dsh_home)
        self.project_sync = None
        self.policy = Policy(data_dir / "policy.json", device=device,
                             node_workspace=workspace, workspaces_root=workspaces_root,
                             dsh_home=self.dsh_desktop.dsh_home,
                             deleted_keys_provider=lambda: self.project_sync.deleted_keys() if self.project_sync else set())
        self._hub_file_scope: ContextVar[dict[str, Any] | None] = ContextVar(
            f"hub-file-scope-{device}", default=None)
        self.audit = Audit(data_dir / "audit.jsonl", device=device,
                           context_provider=self._hub_file_scope.get)
        self.dsh_web = DshWeb(data_dir, workspace=workspace) if DshWeb is not None else None
        self.preview_cache_dir = data_dir / "preview-cache"
        self.preview_cache_dir.mkdir(parents=True, exist_ok=True)
        self._office_lock = threading.Lock()
        self._image_preview_lock = threading.Lock()
        self._image_preview_cache: OrderedDict[tuple[str, int, int, int], tuple[int, dict[str, Any]]] = OrderedDict()
        self._image_preview_cache_bytes = 0
        self._croc_lock = threading.Lock()
        self.croc = None
        self._croc_context: dict[str, Any] = {}
        self.agents = AgentRegistry(data_dir)
        self.accounts = AgentAccounts(data_dir)
        self.opencode = OpenCodeWeb(data_dir, workspace)
        self.agents_runtime = AgentsRuntime(data_dir, workspace)
        self.qoder_login = QoderLogin(self.agents_runtime, workspace)
        from .project_sync import get_coordinator
        self.project_sync = get_coordinator(self.agents_runtime, fs_service=self)
        self.transfer_jobs = RcloneJobs(data_dir, target_id=device, resolver=self._resolve,
                                        read_guard=self._read_guard, write_guard=self._write_guard,
                                        audit_result=self._audit_transfer_job_result)
        self.sftpgo_grants = SftpGoGrants(data_dir, device_id=device, resolve=self._resolve,
                                          read_guard=self._read_guard, write_guard=self._write_guard,
                                          shared_port=SftpServicePort())
        self.sftpgo_grants.transfer_jobs = self.transfer_jobs
        self.sftpgo_grants.restore_service_port()
        self.mesh_runtime = None
        self.mesh_supervisor = None
        self.sftp_relay = ManagedSftpRelay(data_dir, device)
        self._sftp_relay_maintenance = threading.RLock()
        mesh_core = os.environ.get("TETHER_EASYTIER_CORE", "")
        mesh_cli = os.environ.get("TETHER_EASYTIER_CLI", "")
        if mesh_core and mesh_cli:
            from .mesh_runtime import EasyTierRuntime
            mesh_data_root = data_dir / "managed-mesh"
            record_root = None
            if os.name != "nt" and hasattr(os, "geteuid") and os.geteuid() == 0:
                mesh_data_root = Path("/var/lib/tether-easytier")
                record_root = data_dir / "managed-mesh"
            self.mesh_runtime = EasyTierRuntime(mesh_core, mesh_cli, mesh_data_root,
                                                record_root=record_root)
            self.transfer_jobs.socks_proxy_resolver = self._network_socks_proxy
            from .mesh_supervisor import MeshSupervisor
            self.mesh_supervisor = MeshSupervisor(
                self.mesh_runtime, busy=lambda network_id: bool(self._mesh_busy_reasons(network_id)))
        self.service_access = ServiceAccess(data_dir, target_id=device, agents_runtime=self.agents_runtime,
                                            dsh_web=self.dsh_web, network_address=self._network_address)
        try:
            from .files_http import FilesHttpService
            self.files_http = FilesHttpService(self, self.service_access)
        except Exception:
            self.files_http = None
        self.service_access.files_http = self.files_http
        self._sftp_relay_recovering = set(self.mesh_runtime.stale_sftp_relay_networks()) if self.mesh_runtime else set()
        if self._sftp_relay_recovering:
            threading.Thread(target=self._recover_sftp_relay_mappings, name="tether-sftp-relay-recover",
                             daemon=True).start()

    def start_mesh_supervisor(self) -> None:
        """Begin self-managing recorded managed networks; safe to call more than once."""
        supervisor = self.mesh_supervisor
        if supervisor is None:
            return
        try:
            supervisor.start()
        except Exception as exc:  # noqa: BLE001 - mesh recovery must not block node startup
            print(f"[mesh] supervisor did not start: {exc}", file=sys.stderr)

    def stop_mesh_supervisor(self) -> None:
        supervisor = self.mesh_supervisor
        if supervisor is not None:
            supervisor.stop()

    def mesh_summary(self, network_id: str | None = None) -> dict[str, Any]:
        """Report what the Node last read itself; unknown stays unknown."""
        supervisor = self.mesh_supervisor
        if supervisor is None:
            return {"available": False, "reason": "mesh_runtime_missing", "running": False, "networks": []}
        summary = {"available": True, **supervisor.summary()}
        if network_id is not None:
            entry = supervisor.network(str(network_id))
            summary["network"] = entry
            if entry is None:
                summary["network"] = {"network_id": str(network_id), "state": "unknown",
                                      "peer_connectivity": "unknown", "peers": None,
                                      "last_error": "network_not_supervised"}
        return summary

    def _network_address(self, network_id: str) -> str:
        runtime = self.mesh_runtime
        if runtime is None:
            raise FsError("target is not connected to the selected EasyTier network", "network_not_connected")
        try:
            expected_network_id = _mesh_uuid_hex(network_id)
            status = runtime.status_for_network(str(network_id))
            if status.get("state") == "stopped":
                status = runtime.restore_stopped_network(expected_network_id)
        except Exception as exc:
            raise FsError("selected EasyTier network status is unavailable", "network_not_connected") from exc
        if (status.get("state") != "ready" or
                not _mesh_uuid_matches(status.get("network_id"), expected_network_id)):
            raise FsError("target is not connected to the selected EasyTier network", "network_not_connected")
        raw_address = status.get("service_ip")
        try:
            address = ipaddress.IPv4Address(str(raw_address).split("/", 1)[0])
        except ipaddress.AddressValueError as exc:
            raise FsError("selected EasyTier instance has no valid service address", "network_not_connected") from exc
        if address not in ipaddress.IPv4Network("10.224.0.0/12"):
            raise FsError("selected EasyTier instance has an invalid service address", "network_not_connected")
        return str(address)

    def _network_socks_proxy(self, network_id: str) -> dict[str, Any]:
        runtime = self.mesh_runtime
        if runtime is None:
            raise FsError("source network SOCKS route is unavailable", "network_not_connected")
        try:
            expected_network_id = _mesh_uuid_hex(network_id)
            status = runtime.status_for_network(str(network_id))
            if status.get("state") == "stopped":
                status = runtime.restore_stopped_network(expected_network_id)
        except Exception as exc:
            raise FsError("source network SOCKS route is unavailable", "network_not_connected") from exc
        route = status.get("socks_proxy") if isinstance(status, dict) else None
        if (status.get("state") != "ready" or
                not _mesh_uuid_matches(status.get("network_id"), expected_network_id) or
                not isinstance(route, dict) or route.get("host") != "127.0.0.1" or
                type(route.get("port")) is not int or not 1 <= route["port"] <= 65535):
            raise FsError("source network SOCKS route is not ready", "network_not_connected")
        return {"host": route["host"], "port": route["port"]}

    def _resolve(self, raw: str | None) -> Path:
        if not raw:
            raise FsError("path is required", "bad_path")
        text = str(raw)
        if len(text) == 2 and text[1] == ":" and text[0].isalpha():
            text += "\\"
        p = Path(text).expanduser()
        if not p.is_absolute():
            raise FsError("path must be absolute", "bad_path")
        return p.resolve()

    def _read_guard(self, p: Path, *, record_denied: bool = True) -> None:
        p = p.resolve()
        self._require_scope_path(p, "read_roots", self._hub_file_scope.get())
        ok, why = self.policy.can_read(p)
        if not ok:
            if record_denied:
                self.audit.add(op="read", path=str(p), mode=self.policy.data.get("mode"),
                               result="denied", reason=why)
            raise FsError(why, "denied")

    def _read_tree_guard(self, p: Path) -> None:
        for root, directories, files in os.walk(p):
            for name in directories + files:
                self._read_guard(Path(root) / name)

    def _write_guard(self, p: Path, op: str, *, record_allowed: bool = True, **extra: Any) -> None:
        self._require_scope_path(p, "write_roots", self._hub_file_scope.get())
        ok, why = self.policy.can_write(p, op=op)
        if record_allowed or not ok:
            self.audit.add(op=op, path=str(p), mode=self.policy.data.get("mode"),
                           phase="intent", result="allowed" if ok else "denied", reason=why, **extra)
        if not ok:
            raise FsError(why, "denied")

    @staticmethod
    def _scope_roots(scope: dict[str, Any], field: str, *, required: bool = True) -> list[Path]:
        raw = scope.get(field)
        if not isinstance(raw, list) or (required and not raw) or any(not isinstance(item, str) or not item.strip() for item in raw):
            raise FsError("shared path authority has no usable roots", "shared_scope_denied")
        roots = []
        for item in raw:
            root = Path(item).expanduser()
            if not root.is_absolute():
                raise FsError("shared path authority contains a non-absolute root", "shared_scope_denied")
            try:
                roots.append(root.resolve())
            except (OSError, RuntimeError) as exc:
                raise FsError("shared path authority contains an invalid root", "shared_scope_denied") from exc
        return roots

    @classmethod
    def _require_scope_path(cls, path: Path, field: str, scope: dict[str, Any] | None) -> None:
        if scope is None:
            return
        grant_check = scope.get("_grant_check")
        if callable(grant_check):
            grant_check()
        if scope.get("_owner_policy") is True:
            return
        roots = cls._scope_roots(scope, field)
        try:
            resolved = path.resolve()
        except (OSError, RuntimeError) as exc:
            raise FsError("could not resolve shared path", "shared_scope_denied") from exc
        if not any(_inside(resolved, root) for root in roots):
            raise FsError("resolved path is outside this Hub share", "shared_scope_denied")

    def audit_business(self, op: str, result: str, *, source: str = "local", service: str = "",
                       operation_id: str = "") -> None:
        try:
            self.audit.add(op=op, path="", mode=self.policy.data.get("mode"), phase="result",
                           result=result, source=source, **({"service": service} if service else {}),
                           **({"operation_id": operation_id} if operation_id else {}))
        except (OSError, sqlite3.Error):
            print("[audit] business event could not be stored", file=sys.stderr)

    def _audit_transfer_job_result(self, operation_id: str, state: str) -> None:
        self.audit_business("transfer_finish", "ok" if state == "completed" else "failed",
                            source="hub", service="files", operation_id=operation_id)

    def require_unlocked(self, op: str, *, source: str = "local", service: str = "") -> None:
        if self.policy.data.get("mode") == "locked":
            self.audit_business(op, "denied", source=source, service=service)
            raise FsError("目标设备已锁定，禁止执行此操作。", "policy_locked")

    def dispatch(self, op: str, args: dict[str, Any], *, trusted_hub: bool = False) -> Any:
        if (op in TRANSFER_PRIVATE_OPS or op in SERVICE_PRIVATE_OPS or op in MESH_PRIVATE_OPS
                or op in SFTP_RELAY_PRIVATE_OPS) and not trusted_hub:
            raise FsError("this operation is only accepted on the authenticated Hub control channel", "trusted_hub_required")
        handler = getattr(self, "_op_" + op, None)
        if handler is None:
            raise FsError(f"unknown fs op: {op}", "bad_op")
        source = "hub" if trusted_hub else "node"
        authority = args.get("_hub_authority") if trusted_hub else None
        service = authority.get("service_id") if isinstance(authority, dict) else ""
        if service not in ("codeg", "dsh", "herdr", "files", "desktop"):
            service = ""
        dsh_action = args.get("command") if op == "agents_native_dsh" else None
        qoder_start = op == "agents_qoder_auth" and args.get("action") == "start"
        service_access = op in {"service_grant_issue", "service_grant_renew"} and service in {"codeg", "dsh", "herdr"}
        if (op in LOCKED_BUSINESS_OPS or qoder_start or service_access
                or (isinstance(dsh_action, str) and dsh_action in NATIVE_DSH_MUTATIONS)):
            self.require_unlocked(dsh_action or op, source=source, service=service)
        elif trusted_hub and op == "policy_set":
            self.audit_business(op, "denied", source=source)
            raise FsError("权限策略只能从目标设备的本机管理入口修改。", "policy_owner_required")
        recorded = (op in AUDITED_BUSINESS_OPS or qoder_start
                    or (isinstance(dsh_action, str) and dsh_action in NATIVE_DSH_MUTATIONS))
        try:
            if op in {"transfer_send", "transfer_receive", "transfer_status", "transfer_cancel", "transfer_finish"}:
                # Hub and direct API requests share this receiver and its staging directory.
                with self._croc_lock:
                    result = handler(args)
            else:
                result = handler(args)
        except DshError as exc:
            if recorded:
                self.audit_business(dsh_action or op, "failed", source=source, service=service)
            raise FsError(str(exc), exc.code) from exc
        except Exception:
            if recorded:
                self.audit_business(dsh_action or op, "failed", source=source, service=service)
            raise
        if recorded:
            self.audit_business(dsh_action or op, "ok", source=source, service=service)
        if isinstance(result, dict):
            result.setdefault("device_id", self.policy.device)
        return result

    def dispatch_hub(self, op: str, args: dict[str, Any], authority: dict[str, Any] | None = None) -> Any:
        if op in MESH_WORK_START_OPS:
            with self._sftp_relay_maintenance:
                return self._dispatch_hub_authorized(op, args, authority)
        return self._dispatch_hub_authorized(op, args, authority)

    def _dispatch_hub_authorized(self, op: str, args: dict[str, Any], authority: dict[str, Any] | None) -> Any:
        if op in MESH_PRIVATE_OPS:
            return self._dispatch_hub_mesh(op, args, authority)
        if op in SFTP_RELAY_PRIVATE_OPS:
            return self._dispatch_hub_sftp_relay(op, args, authority)
        if isinstance(authority, dict) and authority.get("kind") == "hub_files" and op not in HUB_FILE_SCOPE_OPS:
            raise FsError("Hub file authority cannot authorize this operation", "trusted_hub_required")
        if op == "hardware_info":
            if authority is not None:
                raise FsError("device owner permission required", "device_owner_required")
            return self.owner_hardware_info(args)
        if op in HUB_FILE_SCOPE_OPS and isinstance(authority, dict) and authority.get("kind") == "hub_files":
            required = ("actor_id", "target_id", "operation_id", "issued_at", "expires_at")
            now = int(time.time())
            try:
                issued, expires = int(authority.get("issued_at") or 0), int(authority.get("expires_at") or 0)
            except (TypeError, ValueError):
                issued = expires = 0
            if (any(not authority.get(key) for key in required) or str(authority.get("target_id")) != self.device or
                    issued > now + 5 or expires <= now or expires > issued + 60):
                raise FsError("invalid or expired Hub file authority", "trusted_hub_required")
            if (args.get("operation_id") is not None and str(args.get("operation_id")) != str(authority["operation_id"])):
                raise FsError("operation_id does not match Hub file authority", "trusted_hub_required")
            if any(key in args for key in ("actor_id", "target_id", "issued_at", "expires_at",
                                           "read_roots", "write_roots", "kind", "_hub_authority")):
                raise FsError("Hub file authority must be sent outside args", "trusted_hub_required")
            if any(key not in authority or not isinstance(authority[key], list) for key in ("read_roots", "write_roots")):
                raise FsError("Hub file authority must include read_roots and write_roots arrays", "trusted_hub_required")
            self._scope_roots(authority, "read_roots", required=False)
            self._scope_roots(authority, "write_roots", required=False)
            if op in HUB_FILE_READ_OPS:
                self._scope_roots(authority, "read_roots")
            if op in HUB_FILE_WRITE_OPS:
                self._scope_roots(authority, "write_roots")
            token = self._hub_file_scope.set(authority)
            try:
                return self.dispatch(op, args, trusted_hub=True)
            finally:
                self._hub_file_scope.reset(token)
        if (op in HUB_FILE_SCOPE_OPS and authority is not None and
                (not isinstance(authority, dict) or authority.get("kind") != "hub_files")):
            raise FsError("invalid Hub file authority", "trusted_hub_required")
        if op in SERVICE_PRIVATE_OPS:
            if not isinstance(authority, dict) or authority.get("kind") != "hub_service":
                raise FsError("missing Hub service authority", "trusted_hub_required")
            if (not authority.get("actor_id") or not authority.get("target_id") or
                    not authority.get("service_id") or not authority.get("grant_id") or
                    not authority.get("operation_id") or not authority.get("authorization_revision") or
                    not authority.get("network_id") or not authority.get("service_ip")):
                raise FsError("invalid Hub service authority", "trusted_hub_required")
            if str(authority.get("target_id")) != self.device:
                raise FsError("service authority targets another device", "wrong_target")
            if (op in {"service_grant_issue", "service_grant_renew"} and
                    authority.get("service_ip") != self._network_address(str(authority["network_id"]))):
                raise FsError("service address does not match selected network", "mesh_service_ip_mismatch")
            reserved = {"actor_id", "target_id", "service_id", "grant_id", "operation_id", "authorization_revision",
                        "network_id", "service_ip", "issued_at", "expires_at", "kind"}
            if any(key in args for key in reserved):
                raise FsError("service authority fields must be sent outside args", "trusted_hub_required")
            args = {**args, "_hub_authority": authority}
            return self.dispatch(op, args, trusted_hub=True)
        if op in TRANSFER_PRIVATE_OPS:
            if not isinstance(authority, dict) or authority.get("kind") != "hub_transfer":
                raise FsError("missing Hub transfer authority", "trusted_hub_required")
            if (not authority.get("actor_id") or not authority.get("operation_id") or
                    not authority.get("authorization_revision") or not authority.get("network_id") or
                    not authority.get("service_ip")):
                raise FsError("invalid Hub transfer authority", "trusted_hub_required")
            try:
                service_ip = str(ipaddress.IPv4Address(str(authority["service_ip"])))
            except ipaddress.AddressValueError as exc:
                raise FsError("invalid trusted mesh service address", "trusted_hub_required") from exc
            now = int(time.time())
            try:
                issued_at = int(authority["issued_at"]) if authority.get("issued_at") is not None else None
                expires_at = int(authority.get("expires_at") or 0)
            except (TypeError, ValueError):
                issued_at, expires_at = 0, 0
            if (issued_at is None or expires_at <= now or expires_at > now + 60 or
                    issued_at > now + 5 or expires_at > issued_at + 60):
                raise FsError("Hub transfer authority expired", "authorization_expired")
            if op in {"transfer_job_prepare", "transfer_job_start", "transfer_job_retry",
                      "transfer_grant_issue"} and service_ip != self._network_address(str(authority["network_id"])):
                raise FsError("transfer service address does not match selected network", "mesh_service_ip_mismatch")
            expected_device = authority.get("source_device_id") if op in {"transfer_grant_issue", "transfer_grant_revoke", "transfer_grant_renew", "transfer_move_finalize"} else authority.get("executor_device_id")
            if str(expected_device or "") != self.device:
                raise FsError("transfer authority targets another device", "wrong_target")
            requested_id = str(args.get("operation_id") or authority.get("operation_id") or "")
            if requested_id != str(authority.get("operation_id")):
                raise FsError("operation_id does not match Hub authority", "trusted_hub_required")
            root_fields = ("source_read_roots", "source_write_roots", "destination_write_roots")
            if any(field in args for field in root_fields):
                raise FsError("transfer roots must be sent in Hub authority", "trusted_hub_required")
            present = [field in authority for field in root_fields]
            scope = None
            if any(present):
                if not all(present) or any(not isinstance(authority[field], list) for field in root_fields):
                    raise FsError("shared transfer authority must include all operation root arrays", "trusted_hub_required")
                for field in root_fields:
                    self._scope_roots(authority, field, required=False)
                if expected_device == self.device:
                    if op in {"transfer_grant_issue", "transfer_move_finalize"}:
                        self._scope_roots(authority, "source_read_roots")
                        scope = {"read_roots": list(authority["source_read_roots"])}
                    if op == "transfer_move_finalize":
                        self._scope_roots(authority, "source_write_roots")
                        scope["write_roots"] = list(authority["source_write_roots"])
                    elif op in {"transfer_job_prepare", "transfer_job_start", "transfer_job_retry"}:
                        self._scope_roots(authority, "destination_write_roots")
                        scope = {"write_roots": list(authority["destination_write_roots"])}
                if scope is not None:
                    scope.update({"actor_id": authority.get("actor_id"),
                                  "operation_id": authority.get("operation_id")})
                    token = self._hub_file_scope.set(scope)
                    try:
                        args = {**args, "_hub_authority": authority}
                        return self.dispatch(op, args, trusted_hub=True)
                    finally:
                        self._hub_file_scope.reset(token)
            args = {**args, "_hub_authority": authority}
        return self.dispatch(op, args, trusted_hub=True)

    def _dispatch_hub_mesh(self, op: str, args: dict[str, Any], authority: dict[str, Any] | None) -> dict[str, Any]:
        if not isinstance(authority, dict) or authority.get("kind") != "hub_mesh":
            raise FsError("missing trusted Hub mesh authority", "trusted_hub_required")
        required = ("actor_id", "target_id", "network_id", "instance_id", "operation_id", "service_ip",
                    "authorization_revision", "config_revision", "issued_at", "expires_at")
        if any(not authority.get(field) for field in required) or str(authority["target_id"]) != self.device:
            raise FsError("invalid Hub mesh authority", "trusted_hub_required")
        try:
            now = int(time.time())
            issued_at, expires_at = int(authority["issued_at"]), int(authority["expires_at"])
            config_revision = authority["config_revision"]
        except (TypeError, ValueError):
            raise FsError("invalid Hub mesh authority", "trusted_hub_required") from None
        if (issued_at > now + 5 or expires_at <= now or expires_at > now + 45 or
                expires_at > issued_at + 45 or type(config_revision) is not int or config_revision < 1):
            raise FsError("Hub mesh authority expired or malformed", "authorization_expired")
        if args or not isinstance(args, dict):
            raise FsError("mesh configuration must be sent only in trusted authority", "trusted_hub_required")
        if self.mesh_runtime is None:
            raise FsError("EasyTier runtime is not installed", "mesh_runtime_missing")
        network_id, instance_id = str(authority["network_id"]), str(authority["instance_id"])
        try:
            normalized_network_id = _mesh_uuid_hex(network_id)
            normalized_instance_id = _mesh_uuid_hex(instance_id)
        except FsError as exc:
            raise FsError("invalid Hub mesh UUID", "trusted_hub_required") from exc
        if op == "mesh_apply":
            config = authority.get("mesh_config")
            if (not isinstance(config, dict) or config.get("network_id") != network_id or
                    config.get("instance_id") != instance_id or config.get("revision") != config_revision):
                raise FsError("trusted mesh configuration does not match its authority", "trusted_hub_required")
            if config.get("service_ip") not in (None, authority["service_ip"]):
                raise FsError("mesh service address does not match trusted authority", "trusted_hub_required")
            if set(authority) - set(required) - {"kind", "mesh_config"}:
                raise FsError("unexpected fields in Hub mesh authority", "trusted_hub_required")
            config = {**config, "service_ip": authority["service_ip"]}
            try:
                current = self.mesh_runtime.status(instance_id)
            except Exception as exc:
                raise FsError(str(exc), getattr(exc, "code", "mesh_runtime_error")) from exc
            if ((current.get("network_id") is not None and
                 not _mesh_uuid_matches(current.get("network_id"), normalized_network_id)) or
                    (current.get("instance_id") is not None and
                     not _mesh_uuid_matches(current.get("instance_id"), normalized_instance_id))):
                raise FsError("mesh instance identity changed", "mesh_network_mismatch")
            if current.get("state") == "ready" and current.get("revision") != config_revision:
                if self._mesh_instance_busy(network_id):
                    raise FsError("EasyTier instance has active service or file operations", "mesh_busy")
            try:
                result = self.mesh_runtime.apply(config)
            except Exception as exc:
                raise FsError(str(exc), getattr(exc, "code", "mesh_runtime_error")) from exc
        else:
            if "mesh_config" in authority or set(authority) - set(required) - {"kind"}:
                raise FsError("unexpected fields in Hub mesh authority", "trusted_hub_required")
            try:
                if op == "mesh_restore":
                    result = self.mesh_runtime.restore_stopped_network(
                        normalized_network_id, expected_instance=normalized_instance_id,
                        expected_revision=config_revision, expected_service_ip=authority["service_ip"])
                else:
                    result = (self.mesh_runtime.status_for_network(network_id) if op == "mesh_status"
                              else self.mesh_runtime.status(instance_id))
            except Exception as exc:
                raise FsError(str(exc), getattr(exc, "code", "mesh_runtime_error")) from exc
            if (op == "mesh_status" and result.get("instance_id") is not None and
                    not _mesh_uuid_matches(result.get("instance_id"), normalized_instance_id)):
                raise FsError("selected network maps to another mesh instance", "mesh_instance_mismatch")
            if (result.get("network_id") is not None and
                    not _mesh_uuid_matches(result.get("network_id"), normalized_network_id)):
                raise FsError("mesh instance belongs to another network", "mesh_network_mismatch")
            if result.get("revision") is not None and result.get("revision") != config_revision:
                raise FsError("mesh operation revision is stale", "stale_revision")
            if result.get("state") == "ready" and result.get("service_ip") != authority["service_ip"]:
                raise FsError("mesh service address does not match trusted authority", "mesh_service_ip_mismatch")
            if op == "mesh_remove":
                reasons = self._mesh_busy_reasons(network_id)
                if reasons:
                    raise FsError("EasyTier instance has active service or file operations", "mesh_busy")
                if result.get("state") == "unverified":
                    raise FsError("mesh process identity cannot be verified for removal", "mesh_process_unverified")
                pre_stop = result
                try:
                    result = self.mesh_runtime.stop(instance_id)
                except Exception as exc:
                    raise FsError(str(exc), getattr(exc, "code", "mesh_runtime_error")) from exc
                pre_stop_matches = (
                    _mesh_uuid_matches(pre_stop.get("instance_id"), normalized_instance_id) and
                    ((pre_stop.get("state") == "stopped" and
                      pre_stop.get("network_id") is None and pre_stop.get("revision") is None) or
                     (pre_stop.get("state") in {"ready", "stopped"} and
                      _mesh_uuid_matches(pre_stop.get("network_id"), normalized_network_id) and
                      pre_stop.get("revision") == config_revision))
                )
                if (pre_stop_matches and result.get("state") == "stopped" and
                        _mesh_uuid_matches(result.get("instance_id"), normalized_instance_id)):
                    result = {**result, "network_id": network_id, "revision": config_revision}
        if (result.get("network_id") is not None and
                not _mesh_uuid_matches(result.get("network_id"), normalized_network_id)):
            raise FsError("mesh runtime returned another network", "mesh_network_mismatch")
        if (result.get("instance_id") is not None and
                not _mesh_uuid_matches(result.get("instance_id"), normalized_instance_id)):
            raise FsError("mesh runtime returned another instance", "mesh_instance_mismatch")
        if result.get("revision") not in (None, config_revision):
            raise FsError("mesh runtime did not apply the requested revision", "stale_revision")
        if op in {"mesh_apply", "mesh_restore"} and result.get("state") != "ready":
            raise FsError("EasyTier did not confirm the requested configuration", "mesh_apply_unconfirmed")
        response = {"protocol": 1, "target_id": self.device, "network_id": network_id,
                "instance_id": instance_id, "state": result.get("state", "unverified"),
                "revision": result.get("revision"), "node": result.get("node"),
                "service_ip": result.get("service_ip"),
                "peers": result.get("peers")}
        if op == "mesh_status":
            reasons = self._mesh_busy_reasons(network_id)
            response.update({"busy": bool(reasons), "busy_reasons": reasons})
        return response

    def _mesh_busy_reasons(self, network_id: str) -> list[str]:
        now = time.time()
        reasons: list[str] = []
        access = getattr(self, "service_access", None)
        if access is not None:
            with access._lock:
                if any(worker.network_id == network_id and worker.lease_expires_at > now and
                       access._worker_alive(worker) for worker in access.workers.values()):
                    reasons.append("service_lease")
        jobs = getattr(self, "transfer_jobs", None)
        if jobs is not None and jobs.has_active_jobs(network_id=network_id):
            reasons.append("transfer_job")
        grants = getattr(self, "sftpgo_grants", None)
        if grants is not None and grants.has_active_grants(network_id=network_id):
            reasons.append("transfer_grant")
        desktop = getattr(access, "remote_desktop", None) if access is not None else None
        if desktop is not None:
            try:
                shares = desktop._load_shares()
                if any(int(item.get("expires_at") or 0) > int(now) and
                       item.get("target_id") == self.device for item in shares.values()
                       if isinstance(item, dict)):
                    reasons.append("remote_desktop_lease")
            except Exception:
                reasons.append("remote_desktop_state_unknown")
        return reasons

    def _mesh_instance_busy(self, network_id: str) -> bool:
        return bool(self._mesh_busy_reasons(network_id))

    def owner_hardware_info(self, args: dict[str, Any]) -> dict[str, Any]:
        """Used by authenticated local console and owner-only Hub forwarding."""
        if args and (set(args) != {"refresh"} or not isinstance(args["refresh"], bool)):
            raise FsError("invalid hardware refresh option", "bad_args")
        from .hardware_info import HARDWARE_INFO_PROTOCOL, hardware_info
        return {"device_id": self.device, "hardware_info_protocol": HARDWARE_INFO_PROTOCOL,
                "hardware": hardware_info(refresh=True) if args.get("refresh") else hardware_info()}

    def _op_service_catalog(self, _args: dict[str, Any]) -> dict[str, Any]:
        catalog = self.service_access.catalog()
        if self.policy.data.get("mode") == "locked":
            for entry in catalog["services"]:
                if entry["id"] in {"codeg", "dsh", "herdr"}:
                    entry.update(state="failed", reason="policy_locked")
        return catalog

    def _op_service_grant_issue(self, args: dict[str, Any]) -> dict[str, Any]:
        authority = args.pop("_hub_authority", {})
        try:
            return self.service_access.issue(authority, args.get("lease_expires_at"))
        except ServiceAccessError as exc:
            raise FsError(str(exc), exc.code) from exc

    def _op_service_grant_renew(self, args: dict[str, Any]) -> dict[str, Any]:
        authority = args.pop("_hub_authority", {})
        try:
            return self.service_access.renew(authority, args.get("lease_expires_at"))
        except ServiceAccessError as exc:
            raise FsError(str(exc), exc.code) from exc

    def _op_service_grant_revoke(self, args: dict[str, Any]) -> dict[str, Any]:
        authority = args.pop("_hub_authority", {})
        try:
            return self.service_access.revoke(authority, str(args.get("reason") or ""))
        except ServiceAccessError as exc:
            raise FsError(str(exc), exc.code) from exc

    def _op_list(self, args: dict[str, Any]) -> dict[str, Any]:
        p = self._resolve(args.get("path"))
        self._read_guard(p)
        if not p.is_dir():
            raise FsError("not a directory", "not_dir")
        items = []
        try:
            children = list(p.iterdir())
        except PermissionError as exc:
            raise FsError(f"permission denied: {exc}", "denied") from exc
        scope = self._hub_file_scope.get()
        for child in sorted(children, key=lambda c: (not c.is_dir(), c.name.lower())):
            try:
                self._read_guard(child, record_denied=False)
                st = child.stat()
                item = {"name": child.name, "path": str(child), "dir": child.is_dir(),
                        "size": st.st_size, "mtime": st.st_mtime,
                        "hidden": child.name.startswith(".")}
                if not child.is_dir() and not child.suffix:
                    item.update(self._file_format(child))
                items.append(item)
            except (OSError, FsError):
                continue
        writable = self.policy.can_write(p, op="write")[0]
        if scope is not None and scope.get("_owner_policy") is not True:
            try:
                self._require_scope_path(p, "write_roots", scope)
            except FsError:
                writable = False
        return {"path": str(p), "entries": items, "writable": writable}

    def _op_stat(self, args: dict[str, Any]) -> dict[str, Any]:
        p = self._resolve(args.get("path"))
        self._read_guard(p)
        try:
            st = p.stat()
        except FileNotFoundError as exc:
            raise FsError("not found", "not_found") from exc
        writable = self.policy.can_write(p, op="write")[0]
        scope = self._hub_file_scope.get()
        if scope is not None and scope.get("_owner_policy") is not True:
            try:
                self._require_scope_path(p, "write_roots", scope)
            except FsError:
                writable = False
        return {"path": str(p), "dir": p.is_dir(), "size": st.st_size, "mtime": st.st_mtime,
                "version": _path_version(p) if p.is_file() else "",
                "writable": writable}

    def _op_direct_info(self, args: dict[str, Any]) -> dict[str, Any]:
        direct = getattr(self, "direct", None)
        if direct is None:
            raise FsError("direct api unavailable", "unavailable")
        return direct.info()

    def _croc_engine(self):
        croc = getattr(self, "croc", None)
        if croc is None or not croc.available():
            raise FsError("croc transfer engine is not available", "croc_missing")
        return croc

    def _croc_status(self) -> dict[str, Any]:
        croc = getattr(self, "croc", None)
        if croc is None:
            return {"engine": "croc", "state": "idle"}
        status = {**croc.status(), "engine": "croc"}
        context = self._croc_context
        if context:
            status.update({"transfer_id": context.get("transfer_id"),
                           "direction": context.get("direction"),
                           "staging": context.get("staging", ""),
                           "destination": context.get("destination", "")})
        return status

    def _op_transfer_send(self, args: dict[str, Any]) -> dict[str, Any]:
        croc = self._croc_engine()
        source = self._resolve(args.get("path"))
        self._read_guard(source)
        if source.is_dir():
            self._read_tree_guard(source)
        sha256 = None
        if args.get("verify_sha256") is True:
            try:
                sha256 = _croc_file_version(source)
            except (ValueError, FileNotFoundError) as exc:
                raise FsError("could not verify a stable source file", "source_changed") from exc
        try:
            job = croc.send(str(source), str(args.get("code") or ""),
                            transfers=int(args.get("transfers") or 4))
        except Exception as exc:
            raise FsError(str(exc), getattr(exc, "code", "croc_error")) from exc
        self._croc_context = {"transfer_id": secrets.token_hex(8), "direction": "send",
                              "source": str(source), "job": job}
        status = self._croc_status()
        if sha256 is not None:
            status["sha256"] = sha256
        return status

    def _op_transfer_receive(self, args: dict[str, Any]) -> dict[str, Any]:
        croc = self._croc_engine()
        destination = self._resolve(args.get("path"))
        if destination.exists() and not destination.is_dir():
            destination = destination.parent
        self._write_guard(destination, "write")
        destination.mkdir(parents=True, exist_ok=True)
        transfer_id = str(args.get("transfer_id") or secrets.token_hex(8))
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", transfer_id):
            raise FsError("invalid transfer id", "bad_args")
        staging = self.workspace / ".tether-incoming" / transfer_id
        staging.mkdir(parents=True, exist_ok=True)
        try:
            job = croc.receive(str(args.get("code") or ""), str(staging))
        except Exception as exc:
            raise FsError(str(exc), getattr(exc, "code", "croc_error")) from exc
        self._croc_context = {"transfer_id": transfer_id, "direction": "receive",
                              "staging": str(staging), "destination": str(destination), "job": job,
                              "verify_sha256": args.get("verify_sha256") is True}
        return self._croc_status()

    def _op_transfer_info(self, args: dict[str, Any]) -> dict[str, Any]:
        croc = getattr(self, "croc", None)
        if croc is None:
            result = {"engine": "croc", "legacy": True, "default_engine": "rclone-sftpgo",
                      "available": False, "version": "", "relay": False, "finish_by_transfer_id": True,
                      "verify_sha256_before_finish": True}
        else:
            result = {"engine": "croc", "legacy": True, "default_engine": "rclone-sftpgo",
                      **croc.info(), "cancel_by_transfer_id": True, "finish_by_transfer_id": True,
                      "verify_sha256_before_finish": True}
        engines = self._native_transfer_engines()
        # The legacy branch always advertises directional engines. A Croc-capable
        # peer only adds the optional key once it actually has a native engine, so
        # older peers keep their previous response shape.
        if croc is None or engines["native_source"] or engines["native_target"]:
            result["transfer_engines"] = engines
        return result

    def _native_transfer_engines(self) -> dict[str, Any]:
        """Static directional engine readiness; never launches sftpgo or rclone."""
        grants = getattr(self, "sftpgo_grants", None)
        grants_binary = getattr(grants, "binary", None)
        native_source = bool(grants is not None and (
            getattr(grants, "admin_url", "") or
            (grants_binary is not None and Path(grants_binary).is_file())))
        jobs = getattr(self, "transfer_jobs", None)
        rclone_path = str(getattr(jobs, "_binary", "") or "")
        native_target = bool(rclone_path and Path(rclone_path).is_file())
        return {"native_source": native_source, "native_target": native_target,
                "fallback_safe_marker": True}

    def local_sftp_relay_status(self, network_id: str) -> dict[str, Any]:
        try:
            return self.sftp_relay.persistent_status(network_id)
        except (TypeError, ValueError) as exc:
            raise FsError("invalid local SFTP relay network", "invalid_sftp_relay") from exc

    def local_sftp_relay_consent(self, args: dict[str, Any]) -> dict[str, Any]:
        if self.mesh_runtime is None and not (args.get("persistent") is True and args.get("enabled") is False):
            raise FsError("the managed device network is unavailable", "network_not_connected")
        try:
            return self.sftp_relay.consent(args)
        except (TypeError, ValueError) as exc:
            raise FsError("invalid local SFTP relay consent", "invalid_sftp_relay") from exc
        except (OSError, RuntimeError) as exc:
            raise FsError("could not save the local SFTP relay consent", "sftp_relay_unavailable") from exc

    def _set_sftp_relay_mapping(self, network_id, enabled):
        def busy():
            return (self.transfer_jobs.has_active_jobs(network_id=network_id)
                    or self.sftpgo_grants.has_active_grants(network_id=network_id)
                    or self.service_access.has_active_workers())

        with self._sftp_relay_maintenance:
            self.mesh_runtime.set_sftp_relay_mapping(network_id, enabled, busy)

    def _recover_sftp_relay_mappings(self):
        for network_id in tuple(self._sftp_relay_recovering):
            while True:
                try:
                    self._set_sftp_relay_mapping(network_id, False)
                    break
                except MeshRelayBusy:
                    time.sleep(3)
                except (MeshRuntimeError, OSError):
                    break
            self._sftp_relay_recovering.discard(network_id)

    def _dispatch_hub_sftp_relay(self, op, args, authority):
        if self.mesh_runtime is None:
            raise FsError("the managed device network is unavailable", "network_not_connected")
        expected_args = {"client_cert_pem"} if op == "sftp_relay_offer_enable" else set()
        if set(args) != expected_args:
            raise FsError("invalid SFTP relay request", "invalid_sftp_relay")
        if (op == "sftp_relay_offer_enable" and isinstance(authority, dict)
                and authority.get("network_id") in self._sftp_relay_recovering
                and authority.get("relay_shared_port_version") is None):
            raise FsError("the previous relay mapping is being recovered", "sftp_relay_unavailable")

        try:
            return self.sftp_relay.control(op, authority, args.get("client_cert_pem"),
                                           self.mesh_runtime.status_for_network, self._set_sftp_relay_mapping,
                                           shared_relay=self.sftpgo_grants.prepare_shared_relay,
                                           single_network=self.mesh_runtime.has_single_sftp_network)
        except (TypeError, ValueError) as exc:
            raise FsError(str(exc), "invalid_sftp_relay") from exc
        except MeshRelayBusy as exc:
            raise FsError("wait for active transfers and services on the device", "sftp_relay_busy") from exc
        except (OSError, RuntimeError) as exc:
            raise FsError("the managed relay network or listener is unavailable", "sftp_relay_unavailable") from exc

    def _sftp_relay_offer(self) -> dict[str, Any] | None:
        if self.mesh_runtime is None:
            return None
        owned_offer = self.sftp_relay.offer()
        offer = owned_offer or read_sftp_relay_offer(self.data_dir, self.device)
        if offer is None:
            return None
        try:
            status = self.mesh_runtime.status_for_network(offer["network_id"])
        except (OSError, RuntimeError, ValueError):
            return None
        if status.get("state") != "ready" or status.get("network_id") != offer["network_id"]:
            return None
        if (owned_offer and offer.get("relay_shared_port_version") != SHARED_PORT_VERSION
                and status.get("sftp_relay_port") != offer["port"]):
            return None
        return offer

    def _sftp_relay_heartbeat_fields(self) -> dict[str, Any]:
        return {
            "sftp_relay": self._sftp_relay_offer(),
            "sftp_relay_networks": self.sftp_relay.persistent_networks(),
            "sftp_relay_client_cert_pem": self._sftp_relay_client_certificate(),
        }

    def _sftp_relay_client_certificate(self) -> str | None:
        if self.mesh_runtime is not None and self.transfer_jobs:
            try:
                from .sftp_relay_client import relay_client_cert_pem

                return relay_client_cert_pem(self.data_dir)
            except (ImportError, OSError, ValueError, RuntimeError):
                pass
        return None

    def _transfer_capabilities(self) -> dict[str, Any]:
        rclone_path = str(getattr(self.transfer_jobs, "_binary", "") or "")
        rclone_ready = bool(rclone_path and Path(rclone_path).is_file())
        sftpgo_ready = bool(self.sftpgo_grants and self.sftpgo_grants.available())
        croc = getattr(self, "croc", None)
        croc_info = croc.info() if croc is not None else {"available": False}
        relay_offer = self._sftp_relay_offer()
        transfer = {}
        client_certificate = self._sftp_relay_client_certificate()
        if client_certificate is not None:
            transfer["relay_client_cert_pem"] = client_certificate
            if getattr(self.transfer_jobs, "shared_port_version", None) == SHARED_PORT_VERSION:
                transfer["sftp_relay_shared_port_version"] = SHARED_PORT_VERSION
        if (self.mesh_runtime is not None and hasattr(self.mesh_runtime, "has_single_sftp_network")
                and getattr(self.sftp_relay, "shared_port_version", None) == SHARED_PORT_VERSION
                and self.sftpgo_grants.supports_shared_relay()):
            transfer["sftp_relay_shared_port_provider_version"] = SHARED_PORT_VERSION
        if relay_offer is not None:
            transfer["sftp_relay"] = relay_offer
        return {
            "transfer_engine": "rclone-sftpgo",
            "transfer_engines": {
                "rclone-sftpgo": {"state": "ready" if rclone_ready and sftpgo_ready else "unavailable",
                                  "rclone_available": rclone_ready, "sftpgo_available": sftpgo_ready},
                "croc": {"state": "legacy" if croc_info.get("available") else "unavailable",
                         "available": bool(croc_info.get("available")), "legacy": True},
            },
            **({"transfer": transfer} if transfer else {}),
        }

    def _op_transfer_status(self, args: dict[str, Any]) -> dict[str, Any]:
        if not self._croc_context and args.get("path"):
            p, part, transfer = self._transfer_part(args)
            return {"path": str(p), "transfer_id": transfer,
                    "offset": part.stat().st_size if part.exists() else 0,
                    "partial": part.exists(), "exists": p.exists()}
        return self._croc_status()

    def _op_transfer_cancel(self, args: dict[str, Any]) -> dict[str, Any]:
        if not self._croc_context and args.get("path"):
            p, part, transfer = self._transfer_part(args)
            self._write_guard(p, "delete")
            try:
                part.unlink(missing_ok=True)
            except OSError:
                raise FsError("could not remove the partial transfer", "write_failed") from None
            return {"path": str(p), "transfer_id": transfer, "cancelled": True}
        croc = getattr(self, "croc", None)
        if croc is None:
            return {"engine": "croc", "state": "idle"}
        context = self._croc_context
        requested_id = str(args.get("transfer_id") or "")
        if requested_id:
            if not context or context.get("transfer_id") != requested_id:
                return {"engine": "croc", "state": "unchanged", "cancelled": False}
            job = context.get("job")
        else:
            job = croc.job
        status = job.cancel() if job else {"state": "idle"}
        staging = context.get("staging")
        if staging:
            shutil.rmtree(staging, ignore_errors=True)
        self._croc_context = {}
        return {**status, "engine": "croc"}

    def _op_transfer_finish(self, args: dict[str, Any]) -> dict[str, Any]:
        context = self._croc_context
        if not context or context.get("direction") != "receive":
            raise FsError("no receive transfer", "croc_no_transfer")
        if "transfer_id" in args and args["transfer_id"] != context["transfer_id"]:
            raise FsError("no matching receive transfer", "croc_no_transfer")
        verify_sha256 = context.get("verify_sha256") or "expected_sha256" in args
        expected_sha256 = args.get("expected_sha256")
        if verify_sha256:
            if (args.get("transfer_id") != context["transfer_id"] or args.get("overwrite") is True
                    or not isinstance(expected_sha256, str) or not re.fullmatch(r"[a-fA-F0-9]{64}", expected_sha256)):
                raise FsError("verified finish requires a transfer ID, SHA-256 and no overwrite", "bad_args")
            expected_sha256 = expected_sha256.lower()
        if context["job"].status().get("state") != "completed":
            raise FsError("transfer is not complete", "croc_not_complete")
        staging = Path(context["staging"])
        entries = [entry for entry in staging.iterdir() if not entry.name.startswith(".")]
        if len(entries) != 1:
            raise FsError("expected exactly one received item", "croc_result_ambiguous")
        source = entries[0]
        destination = Path(context["destination"])
        self._write_guard(destination, "write")
        name = str(args.get("name") or source.name)
        if name != Path(name).name or name in (".", ".."):
            raise FsError("invalid destination name", "bad_args")
        target = destination / name
        self._write_guard(target, "write")
        if target.exists():
            if args.get("overwrite") is not True:
                raise FsError("destination already exists", "exists")
            if target.is_dir() or source.is_dir():
                raise FsError("cannot overwrite a directory", "exists")
            target.unlink()
        if verify_sha256:
            try:
                received_sha256 = _croc_file_version(source)
            except (ValueError, FileNotFoundError) as exc:
                raise FsError("could not verify a stable received file", "croc_integrity_mismatch") from exc
            if received_sha256 != expected_sha256:
                raise FsError("received file does not match the source SHA-256", "croc_integrity_mismatch")
            try:
                _publish_croc_file(source, target, expected_sha256)
            except FileExistsError as exc:
                raise FsError("destination already exists", "exists") from exc
        else:
            shutil.move(str(source), str(target))
        shutil.rmtree(staging, ignore_errors=True)
        self._croc_context = {}
        return {"path": str(target), "bytes": target.stat().st_size, "engine": "croc"}

    def _op_transfer_job_prepare(self, args: dict[str, Any]) -> dict[str, Any]:
        try:
            authority = args.pop("_hub_authority", {})
            grant_expires_at = _transfer_grant_expiry(args)
            prepared = {**args, **authority,
                        "executor_device_id": authority.get("executor_device_id"),
                        "expires_at": grant_expires_at}
            return self.transfer_jobs.prepare(prepared)
        except TransferJobError as exc:
            raise FsError(str(exc), exc.code) from exc

    def _op_transfer_job_start(self, args: dict[str, Any]) -> dict[str, Any]:
        try:
            authority = args.pop("_hub_authority", {})
            args["_hub_authority"] = authority
            return self.transfer_jobs.start(args)
        except TransferJobError as exc:
            raise FsError(str(exc), exc.code) from exc

    def _op_transfer_job_status(self, args: dict[str, Any]) -> dict[str, Any]:
        try:
            return self.transfer_jobs.status(str(args.get("operation_id") or ""))
        except TransferJobError as exc:
            raise FsError(str(exc), exc.code) from exc

    def _op_transfer_job_list(self, args: dict[str, Any]) -> dict[str, Any]:
        return self.transfer_jobs.list()

    def _op_transfer_job_cancel(self, args: dict[str, Any]) -> dict[str, Any]:
        try:
            return self.transfer_jobs.cancel(str(args.get("operation_id") or ""))
        except TransferJobError as exc:
            raise FsError(str(exc), exc.code) from exc

    def _op_transfer_job_retry(self, args: dict[str, Any]) -> dict[str, Any]:
        try:
            return self.transfer_jobs.retry(args)
        except TransferJobError as exc:
            raise FsError(str(exc), exc.code) from exc

    def _op_destination_fingerprint(self, args: dict[str, Any]) -> dict[str, Any]:
        try:
            return self.transfer_jobs.destination_fingerprint(str(args.get("path") or ""))
        except TransferJobError as exc:
            raise FsError(str(exc), exc.code) from exc

    def _op_transfer_grant_issue(self, args: dict[str, Any]) -> dict[str, Any]:
        try:
            authority = args.pop("_hub_authority", {})
            grant_expires_at = _transfer_grant_expiry(args)
            args["expires_at"] = grant_expires_at
            args["actor_id"] = authority.get("actor_id")
            args["source_device_id"] = authority.get("source_device_id")
            args["executor_device_id"] = authority.get("executor_device_id")
            args["authorization_revision"] = authority.get("authorization_revision")
            args["network_id"] = authority.get("network_id")
            args["mesh_host"] = self._network_address(str(authority.get("network_id") or ""))
            if args["mesh_host"] != str(authority.get("service_ip") or ""):
                raise FsError("transfer service address does not match selected network", "mesh_service_ip_mismatch")
            return self.sftpgo_grants.issue(args)
        except GrantError as exc:
            raise FsError(str(exc), exc.code) from exc

    def _op_transfer_grant_revoke(self, args: dict[str, Any]) -> dict[str, Any]:
        try:
            args.pop("_hub_authority", None)
            return self.sftpgo_grants.revoke(args)
        except GrantError as exc:
            raise FsError(str(exc), exc.code) from exc

    def _op_transfer_grant_renew(self, args: dict[str, Any]) -> dict[str, Any]:
        try:
            authority = args.pop("_hub_authority", {})
            grant_expires_at = _transfer_grant_expiry(args)
            args["expires_at"] = grant_expires_at
            args["actor_id"] = authority.get("actor_id")
            args["source_device_id"] = authority.get("source_device_id")
            args["executor_device_id"] = authority.get("executor_device_id")
            args["authorization_revision"] = authority.get("authorization_revision")
            args["network_id"] = authority.get("network_id")
            return self.sftpgo_grants.renew(args)
        except GrantError as exc:
            raise FsError(str(exc), exc.code) from exc

    def _op_transfer_move_finalize(self, args: dict[str, Any]) -> dict[str, Any]:
        try:
            authority = args.pop("_hub_authority", {})
            args["authorization_revision"] = authority.get("authorization_revision")
            result = self.sftpgo_grants.finalize_move(args)
            for path in result.get("deleted", []):
                self.audit.add(op="transfer_move_finalize", path=str(path), mode=self.policy.data.get("mode"),
                               phase="result", result="deleted", operation_id=str(args.get("operation_id") or ""))
            for item in result.get("errors", []):
                self.audit.add(op="transfer_move_finalize", path=str(item.get("path") or ""), mode=self.policy.data.get("mode"),
                               phase="result", result="retained", reason=str(item.get("message") or "delete failed"),
                               operation_id=str(args.get("operation_id") or ""))
            return result
        except GrantError as exc:
            raise FsError(str(exc), exc.code) from exc

    def _terminal_dispatch(self, action: str, args: dict[str, Any]) -> Any:
        terminal = getattr(self, "terminal", None)
        if terminal is None:
            raise FsError("terminal unavailable", "unavailable")
        try:
            return terminal.dispatch(action, args)
        except ValueError as exc:
            raise FsError(str(exc), "terminal_error") from None

    def _op_terminal_start(self, args: dict[str, Any]) -> Any:
        agent_login = "agent_login" in args
        if agent_login and (args["agent_login"] not in ("google", "google-local")
                            or args.get("agent") != "antigravity"
                            or set(args) - {"agent_login", "agent", "cols", "rows"}):
            raise FsError("invalid Antigravity CLI login request", "bad_args")
        if "herdr_agent_type" in args or "herdr_codeg" in args:
            if set(args) - {"herdr_codeg", "herdr_agent_type", "herdr_session_id", "pending_pane_id",
                           "cwd", "cols", "rows", "herdr_theme", "herdr_work_mode"}:
                # Legacy structured callers included shell/project selectors.
                if (args.get("shell") == "herdr" and args.get("herdr_project") is True
                        and set(args) <= {"shell", "herdr_project", "herdr_agent_type", "cwd", "cols", "rows"}):
                    raise FsError("Update Tether to use CodeG-managed Herdr panes.", "upgrade_required")
                raise FsError("invalid Herdr agent start request", "bad_args")
            if args.get("herdr_codeg") != 1:
                raise FsError("Update Tether to use CodeG-managed Herdr panes.", "upgrade_required")
            agent_type, project = args.get("herdr_agent_type"), args.get("cwd")
            parent = args.get("herdr_session_id")
            pane = args.get("pending_pane_id")
            work_mode = args.get("herdr_work_mode")
            if (not isinstance(project, str) or not project
                    or ("herdr_agent_type" in args and (not isinstance(agent_type, str) or not agent_type))
                    or (parent is not None and not agent_type)
                    or (parent is not None and (not isinstance(parent, str) or not parent))
                    or ("pending_pane_id" in args and (not parent or not isinstance(pane, str) or not pane))):
                raise FsError("invalid Herdr agent start request", "bad_args")
            if "herdr_work_mode" in args and (
                not agent_type or parent is not None or not isinstance(work_mode, str)
                or len(work_mode) > 65536 or "\0" in work_mode
            ):
                raise FsError("invalid Herdr work mode", "bad_args")
            cwd = Path(project)
            if not cwd.is_absolute() or not cwd.is_dir():
                raise FsError("Herdr project directory is unavailable", "bad_args")
            cwd = cwd.resolve()
            prepare = None
            if agent_type is not None:
                runtime = getattr(self, "agents_runtime", None)
                if runtime is None:
                    raise FsError("Update the target CodeG runtime to use Herdr.", "upgrade_required")
                def prepare():
                    node_env = self._terminal_node_env()
                    mode = {"work_mode": work_mode} if work_mode is not None else {}
                    try:
                        return runtime.prepare_herdr_launch(agent_type, cwd, node_env, **mode)
                    except HerdrAgentCliUnavailable:
                        records = self._terminal_agent_catalog()
                        if not records:
                            raise
                        return runtime.prepare_herdr_launch(agent_type, cwd, node_env, records, **mode)
            try:
                return self.terminal.start_herdr(args, cwd, prepare, self.data_dir)
            except ValueError as exc:
                raise FsError(str(exc), "terminal_error") from None
        if "runtime_agent_type" in args:
            agent_type = args.get("runtime_agent_type")
            if (not isinstance(agent_type, str) or agent_type not in RUNTIME_AGENT_CLI_ALIASES
                    or any(key in args for key in (
                        "command", "env", "agent", "herdr_agent_type", "herdr_project",
                        "_runtime_agent_env", "_herdr_agent_env", "shell"))):
                raise FsError("invalid runtime agent start request", "bad_args")
            cwd = args.get("cwd")
            if not isinstance(cwd, str) or not cwd or not Path(cwd).expanduser().is_dir():
                raise FsError("Agent project directory is unavailable", "bad_args")
            runtime = getattr(self, "agents_runtime", None)
            if runtime is None:
                raise FsError("Agents Runtime is unavailable", "unavailable")
            try:
                record = runtime.agent_record(agent_type)
            except ValueError as exc:
                raise FsError(str(exc), "terminal_error") from None
            node_env = self._terminal_node_env()
            agent_env = runtime_agent_environment(agent_type, record["env"], node_env)
            command = runtime_agent_command_path(agent_type, agent_env or {}, [])
            if not command:
                records = self._terminal_agent_catalog()
                agent_env = runtime_agent_environment(agent_type, record["env"], node_env, records)
                command = runtime_agent_command_path(agent_type, agent_env or {}, records)
            if agent_env is None or not command:
                raise FsError("The selected agent CLI is not installed on this node.",
                              "agent_unavailable")
            args = {**args, "shell": "agent", "command": [command],
                    "_runtime_agent_env": agent_env}
        agent_id = str(args.get("agent") or "").strip()
        if agent_id:
            record = self.agents.get(agent_id)
            if record and record.get("enabled") is False:
                raise FsError("agent is disabled on this node", "agent_unavailable")
            if not record or not record.get("available") or not record.get("command"):
                raise FsError("agent is not installed on this node", "agent_unavailable")
            if agent_id == "antigravity" and not record.get("antigravity", {}).get("cli_path"):
                raise FsError("The target needs Antigravity CLI (agy) for a project terminal.", "agent_unavailable")
            installation = record.get("installation")
            if installation is not None and not installation.get("cli_path"):
                raise FsError("The target has no Agent CLI for a project terminal.", "agent_unavailable")
            executable = str(record["command"])
            node_env = self._terminal_node_env()
            launch_env = cli_launch_environment(executable, node_env, record.get("env") or {})
            terminal_args = record.get("terminal_args", record.get("args")) or []
            if agent_login:
                try:
                    terminal_args = antigravity_login_arguments(
                        executable, {**node_env, **launch_env},
                        allow_local_browser=args["agent_login"] == "google-local",
                    )
                except ValueError as exc:
                    raise FsError(str(exc), "agent_login_unavailable") from None
            command = [executable] + [str(item) for item in terminal_args]
            args = {**args, "command": command, "shell": "agent"}
            if not agent_login and record.get("cwd"):
                args["cwd"] = record["cwd"]
            if launch_env:
                args["env"] = launch_env
        session = self._terminal_dispatch("start", args)
        if agent_login:
            return {**session, "browser_mode": "local_cli" if args["agent_login"] == "google-local" and terminal_args[0] == "acp" else "manual"}
        return session

    def _terminal_node_env(self) -> dict[str, str]:
        env = getattr(self.terminal, "env", None)
        return env if isinstance(env, dict) else dict(os.environ)

    def _terminal_agent_catalog(self) -> list[dict[str, Any]]:
        catalog = self.agents.catalog() if getattr(self, "agents", None) is not None else {}
        records = catalog.get("agents") if isinstance(catalog, dict) else None
        return records if isinstance(records, list) else []

    def _op_terminal_shells(self, args: dict[str, Any]) -> Any:
        return {**self._terminal_dispatch("shells", args),
                "project_terminal_index": 1, "project_terminal_node_pty": 1, "antigravity_terminal_login": 1}

    def _op_terminal_project_index(self, args: dict[str, Any]) -> Any:
        try:
            def stop_node_terminal(terminal_id: str) -> None:
                request = {"session_id": terminal_id}
                try:
                    session = self.terminal._find(request)
                except ValueError:
                    return
                if session.herdr is not None:
                    raise ValueError("terminal is not a project Node CLI session")
                self.terminal.stop(request)

            if args.get("action") == "put" and args.get("kind") == "node-pty":
                session = self.terminal._find({"session_id": args.get("terminal_id")})
                if session.herdr is not None or session.closed:
                    raise ValueError("terminal is not a project Node CLI session")
            return project_terminal_index(self.data_dir, args, stop_node_terminal)
        except ValueError as exc:
            raise FsError(str(exc), "bad_args") from None

    def _op_terminal_write(self, args: dict[str, Any]) -> Any:
        return self._terminal_dispatch("write", args)

    def _op_terminal_poll(self, args: dict[str, Any]) -> Any:
        return self._terminal_dispatch("poll", args)

    def _op_terminal_resize(self, args: dict[str, Any]) -> Any:
        return self._terminal_dispatch("resize", args)

    def _op_terminal_theme(self, args: dict[str, Any]) -> Any:
        if args.keys() - {"herdr_only"} != {"session_id", "herdr_theme"}:
            raise FsError("invalid Herdr theme request", "bad_args")
        return self._terminal_dispatch("theme", args)

    def _op_terminal_stop(self, args: dict[str, Any]) -> Any:
        return self._terminal_dispatch("stop", args)

    def _apps_dispatch(self, action: str, args: dict[str, Any]) -> Any:
        apps = getattr(self, "apps", None)
        if apps is None:
            raise FsError("apps unavailable", "unavailable")
        try:
            return apps.dispatch(action, args)
        except ValueError as exc:
            raise FsError(str(exc), "apps_error") from None

    def _op_apps_list(self, args: dict[str, Any]) -> Any:
        return self._apps_dispatch("list", args)

    def _acp_dispatch(self, action: str, args: dict[str, Any]) -> Any:
        acp = getattr(self, "acp", None)
        if acp is None:
            raise FsError("acp unavailable", "unavailable")
        try:
            return acp.dispatch(action, args)
        except ValueError as exc:
            raise FsError(str(exc), "acp_error") from None

    def _opencode_surface(self, result: dict[str, Any]) -> dict[str, Any]:
        if not result.get("running"):
            return result
        apps = getattr(self, "apps", None)
        if apps is None:
            return result
        try:
            listing = apps.list({})
        except Exception:
            return result
        for item in listing.get("apps") or []:
            if item.get("name") != "OpenCode":
                continue
            base = str(item.get("url") or "").rstrip("/")
            path = str(item.get("path") or "/")
            if base:
                result["url"] = base + (path if path.startswith("/") else "/" + path)
            break
        return result

    def _op_opencode_status(self, _args: dict[str, Any]) -> Any:
        return self._opencode_surface(self.opencode.status())

    def _op_opencode_start(self, _args: dict[str, Any]) -> Any:
        try:
            result = self.opencode.start()
        except ValueError as exc:
            raise FsError(str(exc), "opencode_error") from None
        result = self._opencode_surface(result)
        self.audit.add(op="opencode_start", path=str(self.opencode.workspace), mode=self.policy.data.get("mode"),
                       phase="result", result="ok" if result.get("running") else "failed")
        return result

    def _op_opencode_stop(self, _args: dict[str, Any]) -> Any:
        result = self.opencode.stop()
        self.audit.add(op="opencode_stop", path=str(self.opencode.workspace), mode=self.policy.data.get("mode"),
                       phase="result", result="ok")
        return result

    def _agents_runtime_surface(self, result: dict[str, Any], *, loopback_only: bool = False) -> dict[str, Any]:
        if self.policy.data.get("mode") == "locked":
            return {**{key: value for key, value in result.items() if key not in {"token", "url", "loopback_url"}},
                    "policy_blocked": True}
        if not result.get("running"):
            return result
        apps = getattr(self, "apps", None)
        base = ""
        if apps is not None and not loopback_only:
            listing = None
            for attempt in range(6):
                try:
                    listing = apps.list({})
                except Exception:
                    listing = None
                # Registration can lag behind a start, but a node with no mesh
                # address cannot publish a route by retrying app registration.
                if listing and listing.get("reason") == "mesh_unavailable":
                    break
                if listing and any(isinstance(item, dict) and item.get("name") == "Agents"
                                   for item in listing.get("apps") or []):
                    break
                if attempt < 5:
                    time.sleep(0.25)
            for item in (listing or {}).get("apps") or []:
                if isinstance(item, dict) and item.get("name") == "Agents":
                    base = str(item.get("url") or "").rstrip("/")
                    break
        # This URL is consumed by the APP viewer. A node-local loopback URL
        # points at the viewer's machine for remote nodes, so fail closed when
        # the app gateway has not published the node route yet.
        port = int(result.get("port") or getattr(self.agents_runtime, "port", 0) or 0)
        result["loopback_url"] = (self.agents_runtime.surface_url("http://127.0.0.1:%d" % port)
                                  if result.get("running") and port else "")
        result["url"] = self.agents_runtime.surface_url(base) if base else ""
        result.pop("token", None)
        return result

    def _op_agents_runtime_status(self, args: dict[str, Any]) -> Any:
        result = self.agents_runtime.status(connection_only=args.get("connection_only") is True)
        return self._agents_runtime_surface(result, loopback_only=args.get("loopback_only") is True)

    def _op_agents_terminal_preferences(self, _args: dict[str, Any]) -> Any:
        try:
            return self.agents_runtime.terminal_preferences()
        except (OSError, ValueError):
            raise FsError("目标 CodeG 的终端设置暂不可读", "terminal_preferences_unavailable") from None

    def _op_agents_native_dsh(self, request: dict[str, Any]) -> Any:
        from .dsh_rpc import DshRpcError
        try:
            return self.project_sync.native_session(request.get("command"), request.get("args"))
        except DshRpcError as exc:
            raise FsError(str(exc), exc.code) from exc
        except (ValueError, OSError, sqlite3.Error) as exc:
            raise FsError("Native conversation service unavailable", "native_session_unavailable") from exc

    def _op_agents_restore_linked_sessions(self, args: dict[str, Any]) -> Any:
        from .dsh_rpc import DshRpcError
        try:
            restored = self.project_sync.restore_linked_sessions(args.get("sessionIds"))
        except (ValueError, OSError, sqlite3.Error, DshRpcError) as exc:
            raise FsError("Could not restore the selected project sessions", "session_restore_failed") from exc
        return {"restored": restored}

    def _op_agents_runtime_start(self, args: dict[str, Any]) -> Any:
        try:
            result = self.agents_runtime.start(
                str(args.get("agent") or ""), connection_only=args.get("connection_only") is True)
        except ValueError as exc:
            raise FsError(str(exc), "agents_runtime_error") from None
        result = self._agents_runtime_surface(result, loopback_only=args.get("loopback_only") is True)
        self.audit.add(op="agents_runtime_start", path=str(self.agents_runtime.workspace),
                       mode=self.policy.data.get("mode"),
                       phase="result", result="ok" if result.get("running") or result.get("installing") else "failed")
        return result

    def _op_agents_runtime_stop(self, _args: dict[str, Any]) -> Any:
        result = self.agents_runtime.stop()
        self.audit.add(op="agents_runtime_stop", path=str(self.agents_runtime.workspace),
                       mode=self.policy.data.get("mode"), phase="result", result="ok")
        return result

    def _op_magpie_status(self, _args: dict[str, Any]) -> Any:
        from .magpie_gateway import magpie_status

        return magpie_status(use_cache=False)

    def _op_magpie_start(self, _args: dict[str, Any]) -> Any:
        from .magpie_gateway import start_magpie

        try:
            result = start_magpie()
        except ValueError as exc:
            raise FsError(str(exc), "magpie_error") from None
        self.audit.add(op="magpie_start", path="",
                       mode=self.policy.data.get("mode"), phase="result",
                       result="ok" if result.get("gateway_detected") or result.get("verified") else "started")
        return result

    def _op_magpie_stop(self, _args: dict[str, Any]) -> Any:
        from .magpie_gateway import stop_magpie

        result = stop_magpie()
        self.audit.add(op="magpie_stop", path="",
                       mode=self.policy.data.get("mode"), phase="result", result="ok")
        return result

    def _op_agents_catalog(self, args: dict[str, Any]) -> Any:
        payload = self.agents.catalog(force=args.get("fresh") is True)
        if args.get("sync_runtime") is True:
            self.require_unlocked("agents_cli_path")
            record = next((row for row in payload["agents"] if row["id"] == "codex"), None)
            if record and record.get("enabled"):
                try:
                    command, = resolve_codex_command(codex_command_override(record))
                    installation = {**record.get("installation", {}), "cli_path": command}
                    if command != record.get("command"):
                        installation["on_path"] = False
                    selected = {**record, "command": command, "installation": installation, "available": True}
                    payload = {**payload, "agents": [selected if row is record else row for row in payload["agents"]]}
                    if self.agents_runtime.sync_codex_cli(command):
                        self.audit.add(op="agents_cli_path", path="codex", mode=self.policy.data.get("mode"),
                                       phase="result", result="ok")
                except (CodexCliMissing, OSError, ValueError):
                    # Absence of the optional Codex integration must not hide other agents.
                    pass
        for item in payload.get("agents") or []:
            item["accounts"] = self.accounts.supports(str(item.get("id") or ""))
        dsh = next((item for item in payload.get("agents") or [] if item.get("id") == "dsh"), None)
        if dsh is not None and self.dsh_web is not None:
            status = self.dsh_web.status()
            if status.get("running"):
                dsh.update({"available": True, "kind": "web", "transports": ["workbench"],
                            "version": dsh.get("version") or "DSH", "source": "service"})
        return payload

    def _op_agents_save(self, args: dict[str, Any]) -> Any:
        try:
            result = self.agents.save(args)
        except ValueError as exc:
            raise FsError(str(exc), "bad_args") from None
        self.audit.add(op="agents_save", path=str(self.agents.path), mode=self.policy.data.get("mode"),
                       phase="result", result="ok", agent=str(args.get("id") or args.get("name") or ""))
        return result

    def _op_agents_cli_path(self, args: dict[str, Any]) -> Any:
        agent_id, requested = args.get("id"), args.get("path")
        if args.keys() == {"id", "reset"} and args["reset"] is True and isinstance(agent_id, str):
            try:
                return self.agents.clear_cli_binding(agent_id)
            except ValueError as exc:
                raise FsError(str(exc), "bad_args") from None
        if (args.keys() != {"id", "path"} or not isinstance(agent_id, str)
                or not isinstance(requested, str) or not requested or len(requested) > 4096
                or "\0" in requested or not Path(requested).is_absolute()):
            raise FsError("Choose an installed Agent executable on the target.", "bad_args")
        self._read_guard(self._resolve(requested))
        try:
            return self.agents.bind_cli(agent_id, Path(requested))
        except ValueError as exc:
            raise FsError(str(exc), "bad_args") from None

    def _op_agents_antigravity_cli_path(self, args: dict[str, Any]) -> Any:
        if args.keys() != {"path"}:
            raise FsError("Choose an Antigravity CLI executable on the target.", "bad_args")
        return self._op_agents_cli_path({"id": "antigravity", "path": args["path"]})

    def _op_agents_qoder_auth(self, args: dict[str, Any]) -> dict[str, Any]:
        try:
            return {**self.qoder_login.dispatch(args), "device_id": self.device}
        except (OSError, ValueError):
            raise FsError("目标设备未能完成 Qoder 登录操作", "qoder_auth") from None

    def _op_agents_gemini_key_save(self, args: dict[str, Any]) -> dict[str, Any]:
        from .gemini_credentials import GeminiCredentialError, save_gemini_key
        try:
            save_gemini_key(self.agents_runtime, args.get("key"))
        except GeminiCredentialError as exc:
            raise FsError("目标设备未保存 Gemini API Key", exc.code) from None
        except (OSError, ValueError, AttributeError):
            raise FsError("目标设备未保存 Gemini API Key", "gemini_profile_unavailable") from None
        return {"state": "configured"}

    def _op_agents_accounts(self, args: dict[str, Any]) -> Any:
        try:
            agent_id = str(args.get("id") or "")
            result = self.accounts.list(agent_id, fresh=args.get("fresh") is True)
            if agent_id == "codex":
                record = self.agents.get(agent_id) or {}
                try:
                    resolve_codex_command(codex_command_override(record))
                    result["loginAvailable"] = True
                except CodexCliMissing:
                    result["loginAvailable"] = False
            return result
        except ValueError as exc:
            raise FsError(str(exc), "accounts_error") from None

    def _op_agents_account_status(self, args: dict[str, Any]) -> dict[str, Any]:
        from .agent_account_state import read_agent_account
        try:
            return {**read_agent_account(self, args.get("id")), "device_id": self.policy.device}
        except (OSError, ValueError):
            raise FsError("目标 Agent 账号状态不可用", "account_status_unavailable") from None

    def _op_agents_account_save(self, args: dict[str, Any]) -> Any:
        try:
            result = self.accounts.save(str(args.get("id") or ""), str(args.get("name") or ""))
        except ValueError as exc:
            raise FsError(str(exc), "accounts_error") from None
        self.audit.add(op="agents_account_save", path=str(self.accounts.root), mode=self.policy.data.get("mode"),
                       phase="result", result="ok", agent=str(args.get("id") or ""))
        return result

    def _op_agents_account_switch(self, args: dict[str, Any]) -> Any:
        try:
            agent_id = str(args.get("id") or "")
            profile_id = str(args.get("profile") or "")
            result = self.accounts.switch(agent_id, profile_id)
            if agent_id == "codex":
                result["liveAccount"] = self.accounts.read_switched_codex(profile_id)
        except ValueError as exc:
            raise FsError(str(exc), "accounts_error") from None
        self.audit.add(op="agents_account_switch", path=str(self.accounts.root), mode=self.policy.data.get("mode"),
                       phase="result", result="ok", agent=str(args.get("id") or ""),
                       profile=str(args.get("profile") or ""))
        return result

    def _op_agents_account_delete(self, args: dict[str, Any]) -> Any:
        try:
            result = self.accounts.delete(str(args.get("id") or ""), str(args.get("profile") or ""))
        except ValueError as exc:
            raise FsError(str(exc), "accounts_error") from None
        self.audit.add(op="agents_account_delete", path=str(self.accounts.root), mode=self.policy.data.get("mode"),
                       phase="result", result="ok", agent=str(args.get("id") or ""),
                       profile=str(args.get("profile") or ""))
        return result

    def _op_agents_account_login_start(self, args: dict[str, Any]) -> Any:
        try:
            agent_id = str(args.get("id") or "")
            record = self.agents.get(agent_id) or {}
            executable = codex_command_override(record) if agent_id == "codex" else str(record.get("command") or "")
            result = self.accounts.login_start(agent_id, str(args.get("profile") or ""),
                                               executable, loopback=args.get("mode") == "loopback")
        except CodexCallbackPortBusy:
            raise FsError("目标 Codex 回调端口正在使用", "codex_callback_busy") from None
        except CodexCliMissing:
            raise FsError("目标设备未安装 Codex CLI，请按安装指南在该设备上安装。", "codex_cli_missing") from None
        except ValueError as exc:
            raise FsError(str(exc), "accounts_error") from None
        except RuntimeError:
            raise FsError("目标 Codex 未能发起设备码登录，请检查版本和登录策略", "accounts_login") from None
        self.audit.add(op="agents_account_login_start", path=str(self.accounts.root),
                       mode=self.policy.data.get("mode"), phase="result", result="ok",
                       agent=str(args.get("id") or ""), profile=str(args.get("profile") or ""))
        return result

    def _op_agents_account_login_status(self, args: dict[str, Any]) -> Any:
        return self.accounts.login_status(str(args.get("login_id") or ""))

    def _op_agents_account_login_cancel(self, args: dict[str, Any]) -> Any:
        return self.accounts.login_cancel(str(args.get("login_id") or ""))

    def _op_agents_account_login_callback(self, args: dict[str, Any]) -> Any:
        try:
            return self.accounts.login_callback(str(args.get("login_id") or ""),
                                                str(args.get("code") or ""), str(args.get("state") or ""))
        except (ValueError, RuntimeError, OSError, http.client.HTTPException):
            raise FsError("目标 Codex 未确认浏览器授权", "accounts_login") from None

    def _op_agents_account_logout(self, args: dict[str, Any]) -> Any:
        try:
            result = self.accounts.logout(str(args.get("id") or ""))
        except ValueError as exc:
            raise FsError(str(exc), "accounts_error") from None
        except RuntimeError as exc:
            raise FsError(str(exc), "accounts_logout") from None
        self.audit.add(op="agents_account_logout", path=str(self.accounts.root),
                       mode=self.policy.data.get("mode"), phase="result", result="ok",
                       agent=str(args.get("id") or ""))
        return result

    def _op_agents_account_probe(self, args: dict[str, Any]) -> Any:
        try:
            return self.accounts.probe(str(args.get("id") or ""), str(args.get("profile") or ""))
        except ValueError as exc:
            raise FsError(str(exc), "accounts_error") from None

    def _op_agents_test(self, args: dict[str, Any]) -> Any:
        try:
            result = self.agents.test(str(args.get("id") or ""))
        except ValueError as exc:
            raise FsError(str(exc), "agent_test") from None
        return result

    def _op_agents_install(self, args: dict[str, Any]) -> Any:
        try:
            result = self.agents.install(str(args.get("id") or ""))
        except ValueError as exc:
            raise FsError(str(exc), "agent_install") from None
        self.audit.add(op="agents_install", path=str(self.agents.path), mode=self.policy.data.get("mode"),
                       phase="result", result="ok" if result.get("installed") else "manual",
                       agent=str(args.get("id") or ""))
        return result

    def _op_acp_detect(self, args: dict[str, Any]) -> Any:
        return self._acp_dispatch("detect", args)

    def _op_acp_start(self, args: dict[str, Any]) -> Any:
        return self._acp_dispatch("start", args)

    def _op_acp_prompt(self, args: dict[str, Any]) -> Any:
        return self._acp_dispatch("prompt", args)

    def _op_acp_poll(self, args: dict[str, Any]) -> Any:
        return self._acp_dispatch("poll", args)

    def _op_acp_reply(self, args: dict[str, Any]) -> Any:
        return self._acp_dispatch("reply", args)

    def _op_acp_cancel(self, args: dict[str, Any]) -> Any:
        return self._acp_dispatch("cancel", args)

    def _op_acp_stop(self, args: dict[str, Any]) -> Any:
        return self._acp_dispatch("stop", args)

    def _op_acp_set_model(self, args: dict[str, Any]) -> Any:
        return self._acp_dispatch("set_model", args)

    def _op_read(self, args: dict[str, Any]) -> dict[str, Any]:
        p = self._resolve(args.get("path"))
        self._read_guard(p)
        if not p.is_file():
            raise FsError("not a file", "not_file")
        size = p.stat().st_size
        offset = max(0, int(args.get("offset") or 0))
        limit = min(MAX_READ, max(1, int(args.get("limit") or MAX_READ)))
        with p.open("rb") as fh:
            fh.seek(offset)
            chunk = fh.read(limit)
        binary = b"\x00" in chunk or (p.suffix.lower() not in TEXT_SUFFIXES and b"\x00" in chunk[:1024])
        exact = str(args.get("encoding") or "").lower() in {"base64", "binary"}
        result = {"path": str(p), "size": size, "offset": offset, "truncated": offset + len(chunk) < size,
                  "mtime": p.stat().st_mtime}
        if binary or exact:
            result.update({"binary": True, "base64": base64.b64encode(chunk).decode("ascii")})
        else:
            result.update({"binary": False, "text": chunk.decode("utf-8", errors="replace")})
        if offset == 0:
            self.audit.add(op="read", path=str(p), mode=self.policy.data.get("mode"),
                           phase="result", result="ok")
        return result

    def _file_format(self, path: Path) -> dict[str, Any]:
        try:
            with path.open("rb") as stream:
                head = stream.read(512)
        except OSError:
            return {}
        checks = (
            (b"\x7fELF", "ELF 可执行", "application/x-elf"),
            (b"\x89PNG\r\n\x1a\n", "PNG 图片", "image/png"),
            (b"\xff\xd8\xff", "JPEG 图片", "image/jpeg"),
            (b"GIF87a", "GIF 图片", "image/gif"),
            (b"GIF89a", "GIF 图片", "image/gif"),
            (b"%PDF", "PDF 文档", "application/pdf"),
            (b"PK\x03\x04", "ZIP 压缩包", "application/zip"),
            (b"\x1f\x8b", "GZIP 压缩包", "application/gzip"),
        )
        for magic, label, mime in checks:
            if head.startswith(magic):
                return {"format": label, "mime": mime, "binary": True}
        if head.startswith(b"#!"):
            return {"format": "脚本", "mime": "text/x-script", "binary": False}
        if b"\x00" not in head:
            try:
                head.decode("utf-8")
                return {"format": "文本", "mime": "text/plain", "binary": False}
            except UnicodeDecodeError:
                pass
        return {"format": "二进制", "mime": "application/octet-stream", "binary": True}

    def _op_preview(self, args: dict[str, Any]) -> dict[str, Any]:
        p = self._resolve(args.get("path"))
        self._read_guard(p)
        if not p.is_file():
            raise FsError("not a file", "not_file")
        suffix = p.suffix.lower()
        st = p.stat()
        size = st.st_size
        writable = self.policy.can_write(p, op="write")[0]
        scope = self._hub_file_scope.get()
        if scope is not None and scope.get("_owner_policy") is not True:
            try:
                self._require_scope_path(p, "write_roots", scope)
            except FsError:
                writable = False
        result: dict[str, Any] = {
            "path": str(p), "size": size, "writable": writable,
            "version": _path_version(p), "mtime": st.st_mtime,
            "editable": False,
        }
        if suffix in TEXT_SUFFIXES or suffix in MARKDOWN_SUFFIXES:
            with p.open("rb") as stream:
                chunk = stream.read(MAX_PREVIEW_TEXT)
            decoded = _decode_text(chunk)
            if decoded is None:
                result.update({"kind": "unsupported", "mime": mimetypes.guess_type(str(p))[0] or ""})
                return result
            text, encoding, newline = decoded
            truncated = size > MAX_PREVIEW_TEXT
            result.update({
                "kind": "markdown" if suffix in MARKDOWN_SUFFIXES else "text",
                "text": text, "encoding": encoding, "newline": newline,
                "truncated": truncated, "editable": writable and not truncated,
            })
            return result
        if suffix in IMAGE_SUFFIXES:
            if size > MAX_PREVIEW_BYTES:
                raise FsError("file too large to preview", "too_large")
            mime = mimetypes.guess_type(str(p))[0] or "application/octet-stream"
            meta_only = bool(args.get("meta_only"))
            raw_max_dim = args.get("max_dim")
            max_dim = 0
            if isinstance(raw_max_dim, int) and not isinstance(raw_max_dim, bool) and raw_max_dim > 0:
                max_dim = max(64, min(4096, raw_max_dim))
            if meta_only:
                with p.open("rb") as stream:
                    head = stream.read(65536)
                dims = self._probe_image_dimensions(head, suffix)
                result.update({"kind": "image", "mime": mime})
                if dims is not None:
                    result["width"], result["height"] = dims
                return result
            cache_key = (str(p), st.st_mtime_ns, size, max_dim)
            cached = self._image_preview_cache_get(cache_key)
            if cached is not None:
                result.update(cached)
                return result
            raw = p.read_bytes()
            dims = self._probe_image_dimensions(raw, suffix)
            payload = raw
            out_mime = mime
            scaled = False
            if max_dim and _PILImage is not None and suffix not in {".svg", ".gif"}:
                try:
                    with _PILImage.open(io.BytesIO(raw)) as img:
                        orig_w, orig_h = img.size
                        if dims is None and orig_w > 0 and orig_h > 0:
                            dims = (orig_w, orig_h)
                        if max(orig_w, orig_h) > max_dim:
                            resized = img.copy()
                            resized.thumbnail((max_dim, max_dim))
                            buf = io.BytesIO()
                            has_alpha = resized.mode in {"RGBA", "LA", "PA"} or (
                                resized.mode == "P" and "transparency" in resized.info
                            )
                            if has_alpha:
                                resized.save(buf, format="WEBP", quality=86)
                                out_mime = "image/webp"
                            else:
                                if resized.mode != "RGB":
                                    resized = resized.convert("RGB")
                                resized.save(buf, format="JPEG", quality=86, optimize=True)
                                out_mime = "image/jpeg"
                            candidate = buf.getvalue()
                            if len(candidate) < len(raw):
                                payload = candidate
                                scaled = True
                except Exception:
                    pass
            entry_payload: dict[str, Any] = {
                "kind": "image",
                "mime": out_mime,
                "base64": base64.b64encode(payload).decode("ascii"),
            }
            if dims is not None:
                entry_payload["width"], entry_payload["height"] = dims
            if scaled:
                entry_payload["scaled"] = True
            self._image_preview_cache_put(cache_key, entry_payload)
            result.update(entry_payload)
            return result
        if suffix == ".pdf":
            if size > MAX_PREVIEW_BYTES:
                raise FsError("file too large to preview", "too_large")
            result.update({"kind": "pdf", "mime": "application/pdf",
                           "base64": base64.b64encode(p.read_bytes()).decode("ascii")})
            return result
        if suffix == ".zip":
            try:
                with zipfile.ZipFile(p) as archive:
                    infos = archive.infolist()[:500]
                    text = "\n".join(f"{item.filename}\t{item.file_size}" for item in infos)
                result.update({"kind": "text", "text": text, "truncated": len(infos) >= 500,
                               "editable": False})
                return result
            except (OSError, zipfile.BadZipFile) as exc:
                raise FsError(f"invalid zip archive: {exc}", "preview_unavailable") from exc
        if suffix in (".xlsx", ".xlsm"):
            if size > MAX_PREVIEW_BYTES:
                raise FsError("file too large to preview", "too_large")
            try:
                workbook, rows = self._xlsx_workbook(p, suffix)
                editable = bool(writable and suffix == ".xlsx"
                                and not workbook.get("truncated")
                                and not workbook.get("read_only_reason"))
                result.update({
                    "kind": "text",
                    "text": "\n".join(rows),
                    "truncated": bool(workbook.get("truncated")),
                    "editable": editable,
                    "workbook": workbook,
                })
                return result
            except (OSError, KeyError, ValueError, zipfile.BadZipFile) as exc:
                raise FsError(f"xlsx preview failed: {exc}", "preview_unavailable") from exc
        if suffix in OFFICE_KINDS:
            data, from_cache = self._office_pdf_cached(p, OFFICE_KINDS[suffix])
            if len(data) > MAX_PREVIEW_BYTES:
                raise FsError("converted preview too large", "too_large")
            self.audit.add(op="preview", path=str(p), mode=self.policy.data.get("mode"),
                           result="ok", converted=OFFICE_KINDS[suffix], from_cache=from_cache)
            result.update({"kind": "pdf", "mime": "application/pdf",
                           "base64": base64.b64encode(data).decode("ascii"), "converted": True})
            return result
        if size <= MAX_PREVIEW_BYTES:
            with p.open("rb") as stream:
                chunk = stream.read(MAX_PREVIEW_TEXT)
            decoded = _decode_text(chunk)
            if decoded is not None:
                text, encoding, newline = decoded
                truncated = size > MAX_PREVIEW_TEXT
                result.update({"kind": "text", "text": text, "encoding": encoding,
                               "newline": newline, "truncated": truncated,
                               "editable": writable and not truncated})
                return result
        detected = self._file_format(p)
        result.update({"kind": "unsupported", "mime": mimetypes.guess_type(str(p))[0] or "",
                       "format": detected.get("format") or "二进制"})
        return result

    @staticmethod
    def _xlsx_cell_to_str(value: Any) -> str:
        if value is None:
            return ""
        if isinstance(value, bool):
            return "TRUE" if value else "FALSE"
        if hasattr(value, "isoformat"):
            try:
                return str(value.isoformat(sep=" ") if hasattr(value, "hour") and getattr(value, "year", None) else value.isoformat())
            except TypeError:
                return str(value.isoformat())
        return str(value)

    @staticmethod
    def _coerce_xlsx_cell(raw: Any) -> Any:
        if raw is None:
            return None
        if isinstance(raw, bool):
            return raw
        if isinstance(raw, (int, float)):
            return raw
        text = str(raw)
        if text == "":
            return None
        if text.startswith("="):
            return text
        trimmed = text.strip()
        if XLSX_NUMBER_RE.fullmatch(trimmed):
            return float(trimmed) if "." in trimmed else int(trimmed)
        return text

    @staticmethod
    def _workbook_has_rich_objects(wb: Any) -> bool:
        for ws in getattr(wb, "worksheets", []):
            if (getattr(ws, "_charts", None) or getattr(ws, "_images", None)
                    or getattr(ws, "_pivots", None)):
                return True
        return False

    def _xlsx_workbook(self, source: Path, suffix: str) -> tuple[dict[str, Any], list[str]]:
        if openpyxl is None:
            rows = self._xlsx_rows(source)
            grid = [line.split("\t") for line in rows]
            return ({
                "format": "xlsx",
                "sheets": [{"name": "Sheet1", "rows": grid}],
                "truncated": len(rows) >= 2000,
                "read_only_reason": "当前节点缺少 openpyxl，仅支持只读预览",
            }, rows)
        wb = openpyxl.load_workbook(source, data_only=False)
        try:
            has_macros = suffix == ".xlsm" or bool(getattr(wb, "vba_archive", None))
            has_rich = self._workbook_has_rich_objects(wb)
            sheet_names = list(wb.sheetnames)
            truncated = len(sheet_names) > MAX_XLSX_SHEETS
            sheets: list[dict[str, Any]] = []
            for name in sheet_names[:MAX_XLSX_SHEETS]:
                ws = wb[name]
                max_row = ws.max_row or 0
                max_col = ws.max_column or 0
                if max_row > MAX_XLSX_ROWS or max_col > MAX_XLSX_COLS:
                    truncated = True
                row_cap = min(max_row, MAX_XLSX_ROWS)
                col_cap = min(max_col, MAX_XLSX_COLS)
                grid: list[list[str]] = []
                if row_cap > 0 and col_cap > 0:
                    for row_vals in ws.iter_rows(
                        min_row=1, max_row=row_cap, min_col=1, max_col=col_cap, values_only=True
                    ):
                        cells = [self._xlsx_cell_to_str(val) for val in row_vals]
                        while cells and cells[-1] == "":
                            cells.pop()
                        grid.append(cells)
                    while grid and not grid[-1]:
                        grid.pop()
                sheets.append({"name": ws.title, "rows": grid})
            if not sheets:
                sheets.append({"name": "Sheet1", "rows": []})
            reason = ""
            if suffix == ".xlsm" or has_macros:
                reason = "含宏工作簿仅支持只读预览"
            elif has_rich:
                reason = "含图表、图片或透视表，已锁定只读以防损坏原格式"
            elif truncated:
                reason = "表格超出在线编辑上限，已切换只读"
            first_rows = ["\t".join(r) for r in sheets[0]["rows"][:2000]]
            return ({
                "format": "xlsx",
                "sheets": sheets,
                "truncated": truncated,
                "read_only_reason": reason,
            }, first_rows)
        finally:
            wb.close()

    def _xlsx_rows(self, source: Path) -> list[str]:
        namespace = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
        with zipfile.ZipFile(source) as archive:
            names = set(archive.namelist())
            shared: list[str] = []
            if "xl/sharedStrings.xml" in names:
                root = ET.fromstring(archive.read("xl/sharedStrings.xml"))
                for item in root.findall(namespace + "si"):
                    shared.append("".join(node.text or "" for node in item.iter(namespace + "t")))
            sheets = sorted(name for name in names if name.startswith("xl/worksheets/sheet") and name.endswith(".xml"))
            if not sheets:
                raise ValueError("no worksheet")
            root = ET.fromstring(archive.read(sheets[0]))
        rows: list[str] = []
        for row in root.iter(namespace + "row"):
            values: list[str] = []
            for cell in row.findall(namespace + "c"):
                kind = cell.get("t")
                value_node = cell.find(namespace + "v")
                if kind == "s" and value_node is not None and value_node.text is not None:
                    index = int(value_node.text)
                    values.append(shared[index] if 0 <= index < len(shared) else "")
                elif kind == "inlineStr":
                    values.append("".join(node.text or "" for node in cell.iter(namespace + "t")))
                else:
                    values.append((value_node.text or "") if value_node is not None else "")
            rows.append("\t".join(values))
            if len(rows) >= 2000:
                break
        return rows

    @staticmethod
    def _probe_image_dimensions(raw: bytes, suffix: str) -> tuple[int, int] | None:
        try:
            if suffix == ".png" and len(raw) >= 24 and raw[:8] == b"\x89PNG\r\n\x1a\n" and raw[12:16] == b"IHDR":
                w, h = struct.unpack(">II", raw[16:24])
                return (w, h) if w > 0 and h > 0 else None
            if suffix == ".gif" and len(raw) >= 10 and raw[:6] in {b"GIF87a", b"GIF89a"}:
                w, h = struct.unpack("<HH", raw[6:10])
                return (w, h) if w > 0 and h > 0 else None
            if suffix == ".bmp" and len(raw) >= 26 and raw[:2] == b"BM":
                w, h = struct.unpack("<ii", raw[18:26])
                return (w, abs(h)) if w > 0 and abs(h) > 0 else None
            if suffix in {".jpg", ".jpeg"} and len(raw) >= 4 and raw[:2] == b"\xff\xd8":
                i = 2
                n = len(raw)
                while i + 4 <= n:
                    if raw[i] != 0xFF:
                        i += 1
                        continue
                    while i < n and raw[i] == 0xFF:
                        i += 1
                    if i >= n:
                        break
                    marker = raw[i]
                    i += 1
                    if marker in {0xD8, 0xD9} or (0xD0 <= marker <= 0xD7):
                        continue
                    if i + 2 > n:
                        break
                    seg_len = struct.unpack(">H", raw[i:i + 2])[0]
                    if seg_len < 2 or i + seg_len > n:
                        break
                    if (0xC0 <= marker <= 0xCF) and marker not in {0xC4, 0xC8, 0xCC}:
                        if i + 7 <= n:
                            h, w = struct.unpack(">HH", raw[i + 3:i + 7])
                            return (w, h) if w > 0 and h > 0 else None
                        break
                    i += seg_len
            if suffix == ".webp" and len(raw) >= 30 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
                chunk = raw[12:16]
                if chunk == b"VP8X" and len(raw) >= 30:
                    w = 1 + int.from_bytes(raw[24:27], "little")
                    h = 1 + int.from_bytes(raw[27:30], "little")
                    return (w, h) if w > 0 and h > 0 else None
                if chunk == b"VP8L" and len(raw) >= 25:
                    bits = int.from_bytes(raw[21:25], "little")
                    w = (bits & 0x3FFF) + 1
                    h = ((bits >> 14) & 0x3FFF) + 1
                    return (w, h) if w > 0 and h > 0 else None
                if chunk == b"VP8 " and len(raw) >= 30 and raw[23:26] == b"\x9d\x01\x2a":
                    w, h = struct.unpack("<HH", raw[26:30])
                    return (w & 0x3FFF, h & 0x3FFF)
            if suffix == ".svg":
                snippet = raw[:4096].decode("utf-8", errors="ignore")
                m = re.search(r'viewBox\s*=\s*["\']\s*[-+]?\d*\.?\d+\s+[-+]?\d*\.?\d+\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)', snippet)
                if m:
                    return (max(1, int(float(m.group(1)))), max(1, int(float(m.group(2)))))
        except Exception:
            return None
        return None

    def _image_preview_cache_get(self, key: tuple[str, int, int, int]) -> dict[str, Any] | None:
        with self._image_preview_lock:
            entry = self._image_preview_cache.get(key)
            if entry is None:
                return None
            self._image_preview_cache.move_to_end(key)
            return dict(entry[1])

    def _image_preview_cache_put(self, key: tuple[str, int, int, int], payload: dict[str, Any]) -> None:
        approx_bytes = len(str(payload.get("base64") or ""))
        if approx_bytes > IMAGE_PREVIEW_CACHE_MAX_BYTES // 2:
            return
        with self._image_preview_lock:
            existing = self._image_preview_cache.pop(key, None)
            if existing is not None:
                self._image_preview_cache_bytes -= existing[0]
            self._image_preview_cache[key] = (approx_bytes, dict(payload))
            self._image_preview_cache_bytes += approx_bytes
            while self._image_preview_cache and (
                len(self._image_preview_cache) > IMAGE_PREVIEW_CACHE_MAX_ITEMS
                or self._image_preview_cache_bytes > IMAGE_PREVIEW_CACHE_MAX_BYTES
            ):
                _old_key, (old_size, _old_val) = self._image_preview_cache.popitem(last=False)
                self._image_preview_cache_bytes = max(0, self._image_preview_cache_bytes - old_size)

    def read_raw_file(self, raw_path: Any, *, max_bytes: int = MAX_RAW_IMAGE_BYTES) -> tuple[Path, str, str, int, tuple[int, int] | None]:
        p = self._resolve(raw_path)
        self._read_guard(p)
        if not p.is_file():
            raise FsError("not a file", "not_file")
        st = p.stat()
        if st.st_size > max_bytes:
            raise FsError("file too large to preview", "too_large")
        mime = mimetypes.guess_type(str(p))[0] or "application/octet-stream"
        dims: tuple[int, int] | None = None
        if p.suffix.lower() in IMAGE_SUFFIXES:
            with p.open("rb") as stream:
                dims = self._probe_image_dimensions(stream.read(65536), p.suffix.lower())
        return p, mime, _path_version(p), st.st_size, dims

    def _office_cache_path(self, source: Path, kind: str) -> Path:
        st = source.stat()
        seed = f"{_norm(source)}|{st.st_mtime_ns}|{st.st_size}|{kind}|v1"
        digest = hashlib.sha256(seed.encode("utf-8")).hexdigest()
        return self.preview_cache_dir / (digest + ".pdf")

    def _office_pdf_cached(self, source: Path, kind: str) -> tuple[bytes, bool]:
        target = self._office_cache_path(source, kind)
        try:
            if target.is_file():
                return target.read_bytes(), True
        except OSError:
            pass
        with self._office_lock:
            try:
                if target.is_file():
                    return target.read_bytes(), True
            except OSError:
                pass
            data = self._office_pdf(source, kind)
            tmp = target.with_name(target.name + f".{os.getpid()}.tmp")
            try:
                tmp.write_bytes(data)
                os.replace(tmp, target)
            finally:
                try:
                    tmp.unlink()
                except OSError:
                    pass
            self._trim_preview_cache()
            return data, False

    def _trim_preview_cache(self) -> None:
        try:
            files = []
            for item in self.preview_cache_dir.iterdir():
                if not item.is_file() or item.suffix != ".pdf":
                    continue
                try:
                    st = item.stat()
                except OSError:
                    continue
                files.append((st.st_mtime, st.st_size, item))
        except OSError:
            return
        total = sum(size for _, size, _ in files)
        files.sort()
        while files and (len(files) > PREVIEW_CACHE_MAX_FILES or total > PREVIEW_CACHE_MAX_BYTES):
            _, size, item = files.pop(0)
            try:
                item.unlink()
                total -= size
            except OSError:
                pass

    def _office_pdf(self, source: Path, kind: str) -> bytes:
        try:
            return office_pdf(source, kind)
        except OfficePreviewError as exc:
            raise FsError(str(exc), exc.code) from exc

    def _check_expected_version(self, p: Path, expected_version: Any, *, phase: str = "before") -> None:
        if expected_version is None:
            return
        if expected_version == "absent":
            if p.exists():
                msg = "file appeared while saving" if phase == "after" else "file exists"
                raise FsError(msg, "conflict")
            return
        if not isinstance(expected_version, str) or len(expected_version) != 64:
            raise FsError("expected_version must be a SHA-256 digest", "bad_args")
        current_version = _path_version(p) if p.exists() else ""
        if current_version != expected_version:
            raise FsError("file changed on target device", "conflict")

    def _write_xlsx(self, p: Path, args: dict[str, Any]) -> dict[str, Any]:
        if openpyxl is None:
            raise FsError("openpyxl is required to save xlsx workbooks", "xlsx_unsupported")
        workbook = args.get("workbook")
        raw_sheets = workbook.get("sheets") if isinstance(workbook, dict) else None
        if not isinstance(raw_sheets, list) or not raw_sheets:
            raise FsError("workbook.sheets must be a non-empty list", "bad_args")
        if len(raw_sheets) > MAX_XLSX_SHEETS:
            raise FsError(f"too many sheets (max {MAX_XLSX_SHEETS})", "bad_args")
        seen_names: set[str] = set()
        normalized_sheets: list[tuple[str, list[list[Any]]]] = []
        for entry in raw_sheets:
            if not isinstance(entry, dict):
                raise FsError("each sheet must be an object", "bad_args")
            name = str(entry.get("name") or "").strip()
            if not name or len(name) > 31 or XLSX_INVALID_SHEET_RE.search(name):
                raise FsError("invalid worksheet name", "bad_args")
            key = name.lower()
            if key in seen_names:
                raise FsError(f"duplicate worksheet name: {name}", "bad_args")
            seen_names.add(key)
            raw_rows = entry.get("rows")
            if not isinstance(raw_rows, list) or len(raw_rows) > MAX_XLSX_ROWS:
                raise FsError("invalid sheet rows", "bad_args")
            rows: list[list[Any]] = []
            for raw_row in raw_rows:
                if not isinstance(raw_row, list) or len(raw_row) > MAX_XLSX_COLS:
                    raise FsError("invalid sheet row", "bad_args")
                rows.append([self._coerce_xlsx_cell(cell) for cell in raw_row])
            normalized_sheets.append((name, rows))

        self._write_guard(p, "write")
        if p.exists() and not args.get("overwrite", True):
            raise FsError("file exists", "exists")
        expected_version = args.get("expected_version")
        self._check_expected_version(p, expected_version, phase="before")

        if p.exists():
            wb = openpyxl.load_workbook(p)
        else:
            wb = openpyxl.Workbook()
            if len(wb.worksheets) == 1 and wb.worksheets[0].max_row == 1 and wb.worksheets[0].cell(1, 1).value is None:
                wb.worksheets[0].title = normalized_sheets[0][0]
        tmp = p.with_name(p.name + ".tether-tmp." + secrets.token_hex(8))
        try:
            if getattr(wb, "vba_archive", None) or self._workbook_has_rich_objects(wb):
                raise FsError("workbook contains macros or charts and is read-only", "read_only_workbook")
            existing_by_name = {ws.title: ws for ws in list(wb.worksheets)}
            ordered_sheets: list[Any] = []
            for name, rows in normalized_sheets:
                ws = existing_by_name.get(name)
                if ws is None:
                    ws = wb.create_sheet(title=name)
                old_max_row = ws.max_row or 0
                old_max_col = ws.max_column or 0
                new_max_row = len(rows)
                new_max_col = max((len(r) for r in rows), default=0)
                for r_idx in range(1, max(old_max_row, new_max_row) + 1):
                    row_vals = rows[r_idx - 1] if r_idx <= new_max_row else []
                    row_width = len(row_vals)
                    for c_idx in range(1, max(old_max_col, row_width) + 1):
                        val = row_vals[c_idx - 1] if c_idx <= row_width else None
                        ws.cell(row=r_idx, column=c_idx).value = val
                ordered_sheets.append(ws)
            for ws in list(wb.worksheets):
                if ws not in ordered_sheets:
                    wb.remove(ws)
            wb._sheets = ordered_sheets
            p.parent.mkdir(parents=True, exist_ok=True)
            wb.save(tmp)
        finally:
            try:
                wb.close()
            except Exception:
                pass
        try:
            data = tmp.read_bytes()
            self._write_guard(p, "write", bytes=len(data))
            self._check_expected_version(p, expected_version, phase="after")
            os.replace(tmp, p)
        except Exception:
            tmp.unlink(missing_ok=True)
            raise
        st = p.stat()
        version = _content_version(data)
        self.audit.add(op="write", path=str(p), mode=self.policy.data.get("mode"),
                       phase="result", result="ok", bytes=len(data), version=version)
        return {"path": str(p), "bytes": len(data), "size": st.st_size,
                "mtime": st.st_mtime, "version": version}

    def _op_write(self, args: dict[str, Any]) -> dict[str, Any]:
        p = self._resolve(args.get("path"))
        if p.suffix.lower() == ".xlsx" and isinstance(args.get("workbook"), dict):
            return self._write_xlsx(p, args)
        content = args.get("text")
        if not isinstance(content, str):
            raise FsError("text is required", "bad_args")
        encoding = str(args.get("encoding") or "utf-8")
        newline = str(args.get("newline") or "lf")
        data = _encode_text(content, encoding, newline)
        self._write_guard(p, "write", bytes=len(data))
        if p.exists() and not args.get("overwrite", True):
            raise FsError("file exists", "exists")
        expected_version = args.get("expected_version")
        if expected_version is not None:
            if expected_version == "absent":
                if p.exists():
                    raise FsError("file exists", "conflict")
            elif not isinstance(expected_version, str) or len(expected_version) != 64:
                raise FsError("expected_version must be a SHA-256 digest", "bad_args")
            else:
                current_version = _path_version(p) if p.exists() else ""
                if current_version != expected_version:
                    raise FsError("file changed on target device", "conflict")
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(p.name + ".tether-tmp." + secrets.token_hex(8))
        tmp.write_bytes(data)
        self._write_guard(p, "write", bytes=len(data))
        if expected_version == "absent":
            if p.exists():
                tmp.unlink(missing_ok=True)
                raise FsError("file appeared while saving", "conflict")
        elif isinstance(expected_version, str):
            current_version = _path_version(p) if p.exists() else ""
            if current_version != expected_version:
                tmp.unlink(missing_ok=True)
                raise FsError("file changed on target device", "conflict")
        os.replace(tmp, p)
        st = p.stat()
        version = _content_version(data)
        self.audit.add(op="write", path=str(p), mode=self.policy.data.get("mode"),
                       phase="result", result="ok", bytes=len(data), version=version)
        return {"path": str(p), "bytes": len(data), "size": st.st_size,
                "mtime": st.st_mtime, "version": version,
                "encoding": encoding, "newline": newline}

    def _transfer_part(self, args: dict[str, Any]) -> tuple[Path, Path, str]:
        p = self._resolve(args.get("path"))
        transfer = str(args.get("transfer_id") or "")
        if not TRANSFER_ID_RE.fullmatch(transfer):
            raise FsError("transfer_id must be 8-32 lowercase hex characters", "bad_args")
        part = p.with_name(p.name + ".tether-part." + transfer)
        if part.is_symlink():
            raise FsError("partial transfer must be a regular file", "bad_path")
        return p, part, transfer

    def _op_write_chunk(self, args: dict[str, Any]) -> dict[str, Any]:
        p, part, transfer = self._transfer_part(args)
        try:
            offset = int(args.get("offset"))
            total = int(args.get("total"))
        except (TypeError, ValueError):
            raise FsError("offset and total are required integers", "bad_args") from None
        encoded = args.get("base64")
        if not isinstance(encoded, str):
            raise FsError("base64 is required", "bad_args")
        try:
            data = base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError):
            raise FsError("base64 is invalid", "bad_args") from None
        if len(data) > MAX_WRITE_CHUNK:
            raise FsError("chunk exceeds 1 MiB", "bad_args")
        if total < 0 or total > MAX_TRANSFER_BYTES:
            raise FsError("total is out of range", "bad_args")
        if offset < 0 or offset + len(data) > total:
            raise FsError("chunk exceeds the declared size", "bad_args")
        final = args.get("final") is True
        if not data and not final and total:
            raise FsError("empty chunk", "bad_args")
        if final and offset + len(data) != total:
            raise FsError("final chunk does not complete the file", "bad_args")
        overwrite = args.get("overwrite") is True
        expected_version = args.get("expected_version")
        if expected_version is not None and expected_version != "absent" and (
                not isinstance(expected_version, str) or len(expected_version) != 64):
            raise FsError("expected_version must be a SHA-256 digest", "bad_args")
        self._write_guard(p, "write", record_allowed=False, bytes=total)
        if offset == 0:
            if p.exists() and not overwrite:
                raise FsError("file exists", "exists")
            if expected_version == "absent" and p.exists():
                raise FsError("file exists", "conflict")
            if isinstance(expected_version, str) and expected_version != "absent":
                current_version = _path_version(p) if p.exists() else ""
                if current_version != expected_version:
                    raise FsError("file changed on target device", "conflict")
            if part.exists() and args.get("resume") is not True:
                part.unlink()
        else:
            if not part.exists() or part.stat().st_size != offset:
                raise FsError("partial transfer offset does not match", "offset_mismatch")
        p.parent.mkdir(parents=True, exist_ok=True)
        with part.open("r+b" if part.exists() else "wb") as handle:
            handle.seek(offset)
            handle.write(data)
            handle.flush()
            if final:
                os.fsync(handle.fileno())
        if not final:
            return {"path": str(p), "transfer_id": transfer, "offset": offset + len(data),
                    "total": total, "complete": False}
        if part.stat().st_size != total:
            raise FsError("partial transfer is incomplete", "offset_mismatch")
        self._write_guard(p, "write", record_allowed=False, bytes=total)
        if expected_version == "absent" and p.exists():
            raise FsError("file appeared during upload", "conflict")
        if isinstance(expected_version, str) and expected_version != "absent":
            current_version = _path_version(p) if p.exists() else ""
            if current_version != expected_version:
                raise FsError("file changed on target device", "conflict")
        if p.exists() and not overwrite:
            raise FsError("file exists", "exists")
        os.replace(part, p)
        st = p.stat()
        version = _path_version(p)
        self.audit.add(op="transfer", path=str(p), mode=self.policy.data.get("mode"),
                       phase="result", result="ok", bytes=total, version=version)
        return {"path": str(p), "transfer_id": transfer, "offset": total, "total": total,
                "size": st.st_size, "mtime": st.st_mtime, "version": version, "complete": True}

    def open_write_stream(self, path: Any, transfer_id: Any, total: int,
                          overwrite: bool, *, expected_version: str | None = None,
                          discard_on_abort: bool = False) -> _StreamWriter:
        p, part, transfer = self._transfer_part({"path": path, "transfer_id": transfer_id})
        if total < 0 or total > MAX_TRANSFER_BYTES:
            raise FsError("total is out of range", "bad_args")
        self._write_guard(p, "write", bytes=total)
        if expected_version == "absent":
            if p.exists():
                raise FsError("file exists", "conflict")
        elif expected_version is not None:
            if not isinstance(expected_version, str) or len(expected_version) != 64:
                raise FsError("expected_version must be a SHA-256 digest", "bad_args")
            current_version = _path_version(p) if p.exists() else ""
            if current_version != expected_version:
                raise FsError("file changed on target device", "conflict")
        elif p.exists() and not overwrite:
            raise FsError("file exists", "exists")
        p.parent.mkdir(parents=True, exist_ok=True)
        if part.exists():
            part.unlink()
        return _StreamWriter(self, p, part, part.open("xb"), total, transfer,
                             expected_version=expected_version, discard_on_abort=discard_on_abort)

    def _op_mkdir(self, args: dict[str, Any]) -> dict[str, Any]:
        p = self._resolve(args.get("path"))
        self._write_guard(p, "mkdir")
        p.mkdir(parents=True, exist_ok=bool(args.get("exist_ok", True)))
        self.audit.add(op="mkdir", path=str(p), mode=self.policy.data.get("mode"),
                       phase="result", result="ok")
        return {"path": str(p)}

    def _op_rename(self, args: dict[str, Any]) -> dict[str, Any]:
        src = self._resolve(args.get("path"))
        dst = self._resolve(args.get("dest"))
        self._write_guard(src, "rename", dest=str(dst))
        self._write_guard(dst, "rename", source=str(src))
        if dst.exists() and not args.get("overwrite", False):
            raise FsError("destination exists", "exists")
        dst.parent.mkdir(parents=True, exist_ok=True)
        os.replace(src, dst)
        st = dst.stat()
        self.audit.add(op="rename", path=str(src), dest=str(dst), mode=self.policy.data.get("mode"),
                       phase="result", result="ok")
        return {"path": str(src), "dest": str(dst), "size": st.st_size,
                "mtime": st.st_mtime,
                "version": _path_version(dst) if dst.is_file() else None}

    def _op_copy(self, args: dict[str, Any]) -> dict[str, Any]:
        src = self._resolve(args.get("path"))
        dst = self._resolve(args.get("dest"))
        self._read_guard(src)
        self._write_guard(dst, "copy", source=str(src))
        if not src.exists():
            raise FsError("not found", "not_found")
        if dst.exists():
            raise FsError("destination already exists", "exists")
        try:
            if src.is_dir():
                self._read_tree_guard(src)
                shutil.copytree(src, dst, symlinks=True)
            else:
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)
        except OSError as exc:
            raise FsError(f"copy failed: {exc}", "copy_failed") from exc
        self.audit.add(op="copy", path=str(src), dest=str(dst), mode=self.policy.data.get("mode"),
                       phase="result", result="ok")
        return {"path": str(src), "dest": str(dst)}

    def _op_delete(self, args: dict[str, Any]) -> dict[str, Any]:
        p = self._resolve(args.get("path"))
        self._write_guard(p, "delete")
        if not p.exists():
            raise FsError("not found", "not_found")
        trash = self.workspaces_root / ".tether-trash"
        reason = self.policy._system_deny_write(trash.resolve())
        if reason:
            raise FsError(reason, "denied")
        trash.mkdir(parents=True, exist_ok=True)
        target = trash / f"{time.strftime('%Y%m%d-%H%M%S')}-{p.name}"
        if target.exists():
            target = trash / f"{time.strftime('%Y%m%d-%H%M%S')}-{time.time_ns()}-{p.name}"
        shutil.move(str(p), str(target))
        self.audit.add(op="delete", path=str(p), dest=str(target), mode=self.policy.data.get("mode"),
                       phase="result", result="trashed")
        return {"path": str(p), "trash": str(target)}

    def _op_drives(self, _args: dict[str, Any]) -> dict[str, Any]:
        if os.name != "nt":
            return {"drives": [{"name": "根目录", "path": "/"}]}
        import string
        roots = []
        for letter in string.ascii_uppercase:
            path = Path(f"{letter}:\\")
            try:
                if path.exists():
                    roots.append({"name": f"{letter}:", "path": str(path)})
            except OSError:
                continue
        return {"drives": roots}

    def _op_workspaces(self, _args: dict[str, Any]) -> dict[str, Any]:
        if self.project_sync is not None:
            try:
                self.project_sync.sync_if_stale()
            except Exception:
                pass
        return {"root": str(self.workspaces_root), "node_workspace": str(self.workspace),
                "workspaces": self.policy.workspaces()}

    def _op_workspace_sync(self, _args: dict[str, Any]) -> dict[str, Any]:
        if self.project_sync is not None:
            self.project_sync.sync_once(force=True)
        return self._op_workspaces({})

    def _op_workspace_create(self, args: dict[str, Any]) -> dict[str, Any]:
        raw_path = str(args.get("path") or "").strip()
        raw_name = str(args.get("name") or args.get("title") or "").strip()
        if raw_path:
            target = self._resolve(raw_path)
            if not target.exists():
                self._write_guard(target, "mkdir")
                target.mkdir(parents=True, exist_ok=True)
            else:
                self._read_guard(target)
        elif raw_name:
            if "/" in raw_name or "\\" in raw_name or raw_name in {".", ".."}:
                raise FsError("invalid workspace name", "bad_args")
            target = (self.workspaces_root / raw_name).resolve()
            self._write_guard(target, "mkdir")
            target.mkdir(parents=True, exist_ok=True)
        else:
            raise FsError("workspace path or name is required", "bad_args")
        created = (
            self.project_sync.create_workspace(str(target), raw_name or target.name)
            if self.project_sync is not None
            else {"id": "tether:" + target.name, "name": raw_name or target.name, "path": str(target)}
        )
        self.audit.add(op="workspace_create", path=str(target), mode=self.policy.data.get("mode"),
                       phase="result", result="created")
        return {"workspace": created, **self._op_workspaces({})}

    def _op_workspace_delete(self, args: dict[str, Any]) -> dict[str, Any]:
        target = self._resolve(args.get("path"))
        if _norm(target) == _norm(self.workspace):
            raise FsError("默认节点工作目录不可移除", "denied")
        delete_files = args.get("delete_files")
        if delete_files is True or (self.project_sync is not None and self.project_sync.is_managed_path(str(target))):
            if target.exists():
                self._write_guard(target, "delete")
        wid = str(args.get("workspace_id") or args.get("id") or "")
        info = (
            self.project_sync.delete_workspace(
                str(target),
                workspace_id=wid,
                delete_files=bool(delete_files) if isinstance(delete_files, bool) else None,
            )
            if self.project_sync is not None
            else {"deleted": True, "path": str(target)}
        )
        self.audit.add(op="workspace_delete", path=str(target), mode=self.policy.data.get("mode"),
                       phase="result", result="deleted", trash=info.get("trash") or "")
        return {**info, **self._op_workspaces({})}

    def _op_workspace_rename(self, args: dict[str, Any]) -> dict[str, Any]:
        target = self._resolve(args.get("path"))
        new_name = str(args.get("name") or args.get("title") or "").strip()
        if not new_name:
            raise FsError("workspace name is required", "bad_args")
        rename_dir = bool(args.get("rename_dir", True))
        if rename_dir and self.project_sync is not None and self.project_sync.is_managed_path(str(target)):
            self._write_guard(target, "rename")
        updated = (
            self.project_sync.rename_workspace(str(target), new_name, rename_dir=rename_dir)
            if self.project_sync is not None
            else {"name": new_name, "path": str(target)}
        )
        self.audit.add(op="workspace_rename", path=str(target), mode=self.policy.data.get("mode"),
                       phase="result", result="renamed", dest=updated.get("path") or "")
        return {"workspace": updated, **self._op_workspaces({})}

    def _op_policy_get(self, _args: dict[str, Any]) -> dict[str, Any]:
        return self.policy.public()

    def _op_policy_set(self, args: dict[str, Any]) -> dict[str, Any]:
        with self._sftp_relay_maintenance:
            if args.get("mode") == "locked" and self.policy.data.get("mode") != "locked":
                if (self.transfer_jobs.has_active_jobs() or self.sftpgo_grants.has_active_grants()
                        or self.service_access.has_active_workers()):
                    self.audit_business("policy_set", "denied")
                    raise FsError("传输或工作台仍有活动授权。请先结束这些授权再锁定。", "policy_services_active")
            policy = self.policy.update(args)
        self.audit.add(op="policy", path=str(self.policy.path), mode=policy.get("mode"),
                       phase="result", result="updated", source="local")
        return policy

    def _op_audit_list(self, args: dict[str, Any]) -> dict[str, Any]:
        offset = int(args.get("offset") or 0)
        runtime = getattr(self, "agents_runtime", None)
        if offset <= 0 and runtime is not None:
            from .codeg_audit import append_codeg_audit
            append_codeg_audit(runtime.data_dir / "codeg.db", self.audit)
        return self.audit.page(int(args.get("limit") or 100), offset,
                               activity_only=args.get("activity_only") is not False)

    def _op_dsh_status(self, _args: dict[str, Any]) -> dict[str, Any]:
        return self.dsh_desktop.status()

    def _op_dsh_start(self, _args: dict[str, Any]) -> dict[str, Any]:
        result = self.dsh_desktop.start()
        self.audit.add(op="dsh_start", path=result.get("exe") or "", mode=self.policy.data.get("mode"),
                       phase="result", result="started" if result.get("running") else "requested")
        return result

    def _op_dsh_repair_auth(self, _args: dict[str, Any]) -> dict[str, Any]:
        result = self.dsh_desktop.repair_auth()
        self.audit.add(op="dsh_repair_auth", path=result.get("appdata_backup") or "", mode=self.policy.data.get("mode"),
                       phase="result", result="started")
        return result

    def _op_dsh_stop(self, _args: dict[str, Any]) -> dict[str, Any]:
        result = self.dsh_desktop.stop()
        self.audit.add(op="dsh_stop", path=result.get("exe") or "", mode=self.policy.data.get("mode"),
                       phase="result", result="stopped" if not result.get("running") else "still_running")
        return result

    def _op_dsh_restart(self, _args: dict[str, Any]) -> dict[str, Any]:
        result = self.dsh_desktop.restart()
        self.audit.add(op="dsh_restart", path=result.get("exe") or "", mode=self.policy.data.get("mode"),
                       phase="result", result="requested" if result.get("restarting") else "started")
        return result

    def _op_dsh_web_status(self, _args: dict[str, Any]) -> dict[str, Any]:
        if self.dsh_web is None:
            return {"supported": False, "installed": False, "running": False,
                    "installing": False, "url": ""}
        return self.dsh_web.status()

    def _op_dsh_web_install(self, _args: dict[str, Any]) -> dict[str, Any]:
        if self.dsh_web is None:
            raise FsError("DSH Web is unavailable in this node build", "unavailable")
        return self.dsh_web.install()

    def _op_dsh_web_start(self, _args: dict[str, Any]) -> dict[str, Any]:
        if self.dsh_web is None:
            raise FsError("DSH Web is unavailable in this node build", "unavailable")
        return self.dsh_web.start()

    def _op_dsh_web_stop(self, _args: dict[str, Any]) -> dict[str, Any]:
        if self.dsh_web is None:
            raise FsError("DSH Web is unavailable in this node build", "unavailable")
        return self.dsh_web.stop()

    def _op_dsh_web_repair(self, _args: dict[str, Any]) -> dict[str, Any]:
        if self.dsh_web is None:
            raise FsError("DSH Web is unavailable in this node build", "unavailable")
        result = self.dsh_web.repair_plugin()
        self.audit.add(op="dsh_web_repair", path="tether-dsh-plugin", mode=self.policy.data.get("mode"),
                       phase="intent", result="started" if result.get("repairing") else "skipped")
        return result

    def _op_dsh_install(self, _args: dict[str, Any]) -> dict[str, Any]:
        result = self.dsh_desktop.install()
        self.audit.add(op="dsh_install", path=result.get("exe") or "", mode=self.policy.data.get("mode"),
                       phase="intent", result="started" if result.get("installing") else "skipped")
        return result

    def _op_dsh_upgrade(self, args: dict[str, Any]) -> dict[str, Any]:
        from .dsh_rpc import DshRpcError

        action = args.get("action")
        if action not in ("check", "prepare", "apply"):
            raise FsError("无效的 DSH 更新操作", "bad_args")
        surface = getattr(self, "dsh_account_surface", None)
        if surface is None:
            raise FsError("目标 Node 缺少 DSH 版本更新接口", "node_update_required")
        initial = surface.descriptor_info()
        expected_instance = args.get("instance")
        if not isinstance(expected_instance, dict) or not all(
                expected_instance.get(key) and expected_instance[key] == initial.get(key)
                for key in ("profile", "pid", "port")):
            raise FsError("目标 DSH 实例已变化，请重新打开工作区", "host_changed")
        if expected_instance.get("pid_started_at") and initial.get("pid_started_at") != expected_instance["pid_started_at"]:
            raise FsError("目标 DSH 进程已变化，请重新打开工作区", "host_changed")
        if initial.get("instance_kind") == "node-bundled-web":
            if action == "check":
                return {"update_owner": "node", "current_version": self.dsh_web.status()["version"]}
            raise FsError("此 DSH Web 随目标 Node 更新", "node_update_required")

        def check_target(*, require_idle: bool, after_restart: bool = False):
            descriptor = surface.descriptor_info()
            tags = ("profile", "pid", "port", "pid_started_at")
            instance = {key: descriptor.get(key) for key in tags}
            if not after_restart and any(initial.get(key) != instance[key] for key in tags):
                raise DshError("目标 DSH 实例已变化，请重新打开工作区", "host_changed")
            if (descriptor.get("instance_kind") != "desktop" or descriptor.get("profile") != "desktop"
                    or descriptor.get("dsh_home") != str(self.dsh_desktop.dsh_home) or not descriptor.get("pid")):
                raise DshError("无法确认选中的 Desktop DSH，请先打开目标实例", "dsh_host_unverified")
            if require_idle or action == "apply":
                try:
                    sessions = self.dsh_rpc.list_sessions()
                    if require_idle and any(item.get("running") is True or item.get("status") == "running"
                                            for item in sessions):
                        raise DshError("目标 DSH 有运行中的会话，请等待任务结束再升级", "dsh_busy")
                    if require_idle and (busy := self.dsh_upgrade_busy()):
                        raise DshError("目标 DSH 尚未确认空闲，请等待任务结束再升级", "dsh_busy")
                except (AttributeError, DshRpcError) as exc:
                    raise DshError("无法核对目标 DSH 的会话能力或空闲状态", "dsh_host_unverified") from exc
                current = surface.descriptor_info()
                if any(instance[key] != current.get(key) for key in tags):
                    raise DshError("目标 DSH 实例已变化，请重新打开工作区", "host_changed")
            instance["exe"] = self.dsh_desktop.upgrade_executable(instance["pid"])
            return instance

        return self.dsh_desktop.upgrade(action, str(args.get("candidate_version") or ""), check_target)

    def _dsh_account_call(self, args: dict[str, Any], action: str) -> dict[str, Any]:
        from .dsh_rpc import DshRpcClient, DshRpcError

        surface = getattr(self, "dsh_account_surface", None)
        if surface is None:
            raise FsError("目标节点缺少 DSH 账号接口，请更新目标 Node", "account_rpc_unavailable")

        tags = ("profile", "pid", "port", "pid_started_at")
        def identity():
            descriptor = surface.descriptor_info()
            return {key: descriptor[key] for key in tags if key in descriptor}
        before = identity()
        expected = args.get("instance")
        if not isinstance(expected, dict) or not all(expected.get(key) for key in ("profile", "pid", "port")):
            raise FsError("请先打开目标 DSH 工作区以确认实例", "host_unverified")
        if any(before.get(key) != expected[key] for key in tags if key in expected):
            raise FsError("目标 DSH 实例已变化，请重新打开工作区", "host_changed")
        auth_url, instance_token = surface.account_binding()
        if not before or not auth_url:
            raise FsError("目标 DSH Host 未响应，请先启动目标工作区", "host_unreachable")
        if action != "get" and not instance_token:
            raise FsError("目标 DSH 缺少实例绑定，请更新目标工作区插件", "account_login_unavailable")
        client = DshRpcClient(surface_url=lambda: auth_url, timeout=27 if action == "callback" else 6)
        if action == "get":
            result = client.account_status()
        else:
            try:
                origin, auth = client.surface()
                cookie = client._authorized_cookie(origin, auth)
                payload = {key: args.get(key) for key in ("request_id", "callback_origin", "code", "state")}
                payload["instance_token"] = instance_token
                body = json.dumps({"type": "client-request", "rpcId": str(uuid.uuid4()),
                                   "method": action, "payload": payload}).encode("utf-8")
                status, _, response = client._http_transport(
                    "POST", f"{origin}/tether-dsh-account-status/{action}",
                    {"Content-Type": "application/json", "Accept": "application/json", "Cookie": cookie}, body)
                if status != 200:
                    raise DshRpcError("target Host rejected the account request",
                                      "account_rpc_unavailable" if status == 404 else "account_host_rejected")
                result = client._value(response)
            except DshRpcError as exc:
                raise FsError("目标 DSH 未完成官方账号操作", exc.code) from None
        if identity() != before or surface.account_binding() != (auth_url, instance_token):
            raise FsError("目标 DSH 实例已变化，请重新打开工作区", "host_changed")
        if not isinstance(result, dict):
            raise FsError("目标 DSH 账号接口响应无效", "account_rpc_unavailable")
        if action == "get" and result.get("state") == "logged_in" and result.get("reason") == "credential-stored" \
                and result.get("attempt_phase") != "succeeded":
            result = {**result, "state": "unknown", "reason": "credential_unverified"}
        return {**result, "instance": before, "device_id": self.policy.device}

    def _op_dsh_account_login(self, args: dict[str, Any]) -> dict[str, Any]:
        action = args.get("action")
        if action not in ("start", "challenge", "cancel", "callback"):
            raise FsError("无效的 DSH 登录操作", "bad_args")
        return self._dsh_account_call(args, action)

    def _op_dsh_account_status(self, args: dict[str, Any]) -> dict[str, Any]:
        try:
            result = self._dsh_account_call(args, "get")
        except FsError as exc:
            result = {"device_id": self.policy.device, "state": "unknown", "reason": exc.code}
        return result

    def _op_dsh_install_plugin(self, _args: dict[str, Any]) -> dict[str, Any]:
        result = install_dsh_plugin(self.dsh_desktop)
        self.audit.add(op="dsh_install_plugin", path=result.get("profile_path") or "",
                       mode=self.policy.data.get("mode"), phase="result", result="installed")
        return result
