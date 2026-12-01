from __future__ import annotations

import json
import logging
import os
import shutil
import threading
import time
from http.cookiejar import CookieJar
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener

from .dsh_sessions import DshSessionStore

LOG = logging.getLogger("tether.project_sync")

_SYNC_TICK_SECONDS = 2.5
_FULL_VERIFY_SECONDS = 20.0
_SYNC_INITIAL_DELAY_SECONDS = 1.5
_HTTP_TIMEOUT_SECONDS = 5.0
_FILE_ATTRIBUTE_REPARSE_POINT = 0x0400
_DSH_DEFAULT_TITLE = "default-workspace"
_DSH_DEFAULT_DISPLAY_TITLE = "默认工作区"


def _dsh_display_title(raw_title: str, path: str) -> str:
    title = str(raw_title or "").strip()
    if title == _DSH_DEFAULT_TITLE:
        return _DSH_DEFAULT_DISPLAY_TITLE
    return title or Path(path).name


def normalize_project_path(path: str) -> str:
    raw = str(path or "").strip()
    if not raw:
        return ""
    try:
        resolved = os.path.realpath(raw)
    except OSError:
        resolved = raw
    norm = os.path.normcase(resolved).replace("/", "\\")
    if len(norm) == 3 and norm[1:3] == ":\\":
        return norm
    return norm.rstrip("\\")


def _raw_norm_path(path: str) -> str:
    raw = str(path or "").strip()
    if not raw:
        return ""
    norm = os.path.normcase(os.path.abspath(raw)).replace("/", "\\")
    if len(norm) == 3 and norm[1:3] == ":\\":
        return norm
    return norm.rstrip("\\")


def _is_reparse_or_link(path: Path) -> bool:
    try:
        if path.is_symlink():
            return True
        if hasattr(path, "is_junction") and path.is_junction():  # type: ignore[attr-defined]
            return True
        st = os.lstat(path)
        attrs = getattr(st, "st_file_attributes", 0)
        return bool(attrs & _FILE_ATTRIBUTE_REPARSE_POINT)
    except OSError:
        return False


def _unlink_reparse_point(path: Path) -> bool:
    if not _is_reparse_or_link(path):
        return False
    try:
        if os.name == "nt":
            try:
                os.rmdir(path)
                return True
            except OSError:
                path.unlink()
                return True
        path.unlink()
        return True
    except OSError:
        return False


def _inside_dir(child: Path, parent: Path) -> bool:
    c_raw = _raw_norm_path(str(child))
    p_raw = _raw_norm_path(str(parent))
    if not c_raw or not p_raw or c_raw == p_raw:
        return False
    prefix = p_raw if p_raw.endswith("\\") else p_raw + "\\"
    return c_raw.startswith(prefix)


def _read_json(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_json_atomic(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def _stat_sig(path: Path) -> tuple[int, int]:
    try:
        st = path.stat()
        return (int(st.st_mtime_ns), int(st.st_size))
    except OSError:
        return (0, 0)


def _post_codeg(port: int, token: str, route: str, body: dict[str, Any] | None) -> Any:
    payload = json.dumps(body if body is not None else {}).encode("utf-8")
    request = Request(
        "http://127.0.0.1:%d/api%s" % (port, route if route.startswith("/") else "/" + route),
        data=payload,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + token,
            "X-Requested-With": "XMLHttpRequest",
        },
    )
    opener = build_opener(ProxyHandler({}))
    with opener.open(request, timeout=_HTTP_TIMEOUT_SECONDS) as response:
        raw = response.read()
    return json.loads(raw.decode("utf-8")) if raw else None


class DshClient:
    """Loopback RPC helper that automatically re-authenticates if DSH restarts."""

    def __init__(self, descriptor: Path) -> None:
        self.descriptor = descriptor
        self.opener: Any = None
        self.origin = ""
        self._auth_url = ""

    def available(self) -> bool:
        data = _read_json(self.descriptor)
        return bool(data.get("authenticated_url") and data.get("origin"))

    def _authenticate(self, *, force: bool = False) -> None:
        data = _read_json(self.descriptor)
        url = str(data.get("authenticated_url") or "")
        origin = str(data.get("origin") or "").rstrip("/")
        if not url or not origin:
            raise RuntimeError("dsh descriptor unavailable")
        if not force and self.opener is not None and url == self._auth_url and origin == self.origin:
            return
        opener = build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))
        with opener.open(Request(url), timeout=_HTTP_TIMEOUT_SECONDS) as response:
            response.read()
        self.opener = opener
        self.origin = origin
        self._auth_url = url

    def call(self, method: str, args: dict[str, Any]) -> Any:
        for attempt in range(2):
            self._authenticate(force=attempt > 0)
            body = json.dumps({
                "type": "client-request",
                "rpcId": "%d-%d" % (int(time.time() * 1000), attempt),
                "method": method,
                "payload": {"args": args},
            }).encode("utf-8")
            request = Request(
                self.origin + "/api/" + method,
                data=body,
                method="POST",
                headers={"Content-Type": "application/json"},
            )
            try:
                with self.opener.open(request, timeout=_HTTP_TIMEOUT_SECONDS) as response:
                    raw = response.read()
                result = (json.loads(raw.decode("utf-8")) or {}).get("result") or {}
                if result.get("ok") is False:
                    raise RuntimeError(str(result.get("error") or "dsh rpc failed"))
                return result.get("value")
            except (HTTPError, URLError, OSError) as exc:
                self.opener = None
                if attempt == 1:
                    raise RuntimeError(f"dsh rpc transport failed: {exc}") from exc
        raise RuntimeError("dsh rpc unreachable")


def _dsh_workspaces(dsh_home: Path) -> tuple[bool, dict[str, dict[str, Any]], set[str]]:
    registry_path = dsh_home / "storages" / "workspace.json"
    if not registry_path.is_file():
        return False, {}, set()
    raw = _read_json(registry_path)
    workspaces_table = (raw.get("tables") or {}).get("workspaces")
    if not isinstance(workspaces_table, dict):
        return False, {}, set()
    order = list((raw.get("global") or {}).get("workspaceIds") or [])
    ordered_ids = [wid for wid in order if wid in workspaces_table] + [
        wid for wid in workspaces_table if wid not in order
    ]
    by_key: dict[str, dict[str, Any]] = {}
    raw_paths: set[str] = set()
    for wid in ordered_ids:
        item = workspaces_table.get(wid)
        if not isinstance(item, dict):
            continue
        path = str(item.get("path") or "").strip()
        if not path:
            continue
        raw_paths.add(_raw_norm_path(path))
        key = normalize_project_path(path)
        if not key or key in by_key:
            continue
        raw_title = str(item.get("title") or Path(path).name).strip() or Path(path).name
        title = _dsh_display_title(raw_title, path)
        by_key[key] = {
            "key": key,
            "workspace_id": str(wid),
            "path": path,
            "raw_title": raw_title,
            "title": title,
            "updated_at": str(item.get("updatedAt") or ""),
        }
    return True, by_key, raw_paths


def _codeg_folders(port: int, token: str) -> tuple[dict[str, dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    open_rows = _post_codeg(port, token, "/list_open_folder_details", None) or []
    all_rows = _post_codeg(port, token, "/list_all_folder_details", None) or []
    open_by_key: dict[str, dict[str, Any]] = {}
    duplicate_open: list[dict[str, Any]] = []
    valid_all: list[dict[str, Any]] = []
    for item in all_rows:
        if not isinstance(item, dict) or item.get("kind") == "chat":
            continue
        if item.get("deletedAt") or item.get("deleted_at"):
            continue
        path = str(item.get("path") or "").strip()
        if not path:
            continue
        valid_all.append(item)
    for item in open_rows:
        if not isinstance(item, dict) or item.get("kind") == "chat":
            continue
        if item.get("deletedAt") or item.get("deleted_at"):
            continue
        path = str(item.get("path") or "").strip()
        if not path:
            continue
        key = normalize_project_path(path)
        if not key:
            continue
        existing = open_by_key.get(key)
        if existing is not None:
            # Prefer non-reparse canonical path over a junction alias
            if _is_reparse_or_link(Path(existing["path"])) and not _is_reparse_or_link(Path(path)):
                duplicate_open.append(existing)
                open_by_key[key] = item
            else:
                duplicate_open.append(item)
        else:
            open_by_key[key] = item
    return open_by_key, duplicate_open, valid_all


class ProjectSyncCoordinator:
    """Stateful bidirectional workspace synchronizer across DSH, CodeG, and File Explorer."""

    def __init__(
        self,
        runtime: Any,
        *,
        data_dir: Path | None = None,
        dsh_home: Path | None = None,
        workspaces_root: Path | None = None,
        node_workspace: Path | None = None,
    ) -> None:
        self.runtime = runtime
        resolved_data = Path(data_dir) if data_dir is not None else Path(runtime.data_dir).parent
        self.data_dir = resolved_data.resolve()
        self.dsh_home = (
            Path(dsh_home).expanduser()
            if dsh_home is not None
            else Path(os.environ.get("TETHER_NATIVE_DSH_HOME") or (Path.home() / ".dsh")).expanduser()
        )
        self.workspaces_root = Path(workspaces_root).expanduser() if workspaces_root is not None else None
        self.node_workspace = (
            Path(node_workspace).expanduser().resolve()
            if node_workspace is not None
            else Path(getattr(runtime, "workspace", self.data_dir)).resolve()
        )
        self.state_path = self.data_dir / "workspace-sync-state.json"
        self.dsh_store = DshSessionStore(self.dsh_home)
        self.dsh_client = DshClient(self.dsh_home / "storages" / "tether" / "native-surface.json")
        self._lock = threading.RLock()
        self._last_sig: tuple[Any, ...] | None = None
        self._last_sync_mono = 0.0

    def _load_state(self) -> dict[str, Any]:
        data = _read_json(self.state_path)
        projects = data.get("projects")
        if not isinstance(projects, dict):
            projects = {}
        pending_codeg = [str(k) for k in (data.get("pending_codeg_remove") or []) if isinstance(k, str)]
        pending_dsh = [str(k) for k in (data.get("pending_dsh_remove") or []) if isinstance(k, str)]
        deleted = [str(k) for k in (data.get("deleted_keys") or []) if isinstance(k, str)]
        return {
            "version": 1,
            "initialized": bool(data.get("initialized")),
            "projects": projects,
            "pending_codeg_remove": pending_codeg,
            "pending_dsh_remove": pending_dsh,
            "deleted_keys": deleted[-128:],
        }

    def _save_state(self, state: dict[str, Any]) -> None:
        state["updated_at"] = time.time()
        _write_json_atomic(self.state_path, state)

    def deleted_keys(self) -> set[str]:
        return set(self._load_state().get("deleted_keys") or [])

    def _codeg_endpoint(self) -> tuple[int, str]:
        try:
            st = self.runtime.status()
            if st.get("running") and st.get("port") and st.get("token"):
                return int(st["port"]), str(st["token"])
        except Exception:
            pass
        try:
            state = self.runtime._read_state()
            port = int(state.get("port") or 0)
            token = str(state.get("token") or "")
            pid = int(state.get("pid") or 0)
            if port and token and pid and self.runtime._pid_matches(pid):
                return port, token
        except Exception:
            pass
        return 0, ""

    def _disk_watch_signature(self) -> tuple[Any, ...]:
        ws_json = self.dsh_home / "storages" / "workspace.json"
        codeg_db = Path(self.runtime.data_dir) / "codeg.db"
        codeg_wal = Path(self.runtime.data_dir) / "codeg.db-wal"
        port, _ = self._codeg_endpoint()
        return (_stat_sig(ws_json), _stat_sig(codeg_db), _stat_sig(codeg_wal), bool(port))

    def _is_managed_workspace_dir(self, target: Path) -> bool:
        raw_target = _raw_norm_path(str(target))
        if not raw_target:
            return False
        # Never treat node_workspace itself, dsh_home, or workspaces_root itself as disposable
        for protected in filter(None, [self.node_workspace, self.dsh_home, self.workspaces_root]):
            p_norm = _raw_norm_path(str(protected))
            if raw_target == p_norm or _inside_dir(protected, target):
                return False
        docs_root = self.dsh_home.parent / "Documents" / "deepseek-harness"
        if _inside_dir(target, docs_root):
            return True
        if self.workspaces_root is not None and _inside_dir(target, self.workspaces_root):
            if not target.name.startswith("."):
                return True
        return False

    def is_managed_path(self, raw_path: str) -> bool:
        if not raw_path:
            return False
        p = Path(raw_path)
        return _is_reparse_or_link(p) and (
            _inside_dir(p, self.dsh_home.parent / "Documents" / "deepseek-harness")
            or (self.workspaces_root is not None and _inside_dir(p, self.workspaces_root))
        ) or self._is_managed_workspace_dir(p)

    def _cleanup_workspace_path(
        self,
        raw_path: str,
        *,
        active_keys: set[str],
        force_trash: bool = False,
    ) -> dict[str, Any]:
        """Safely unlink managed junction or move managed workspace directory to .tether-trash."""
        info: dict[str, Any] = {"cleaned": False, "unlinked": False, "trash": ""}
        if not raw_path:
            return info
        p = Path(raw_path)
        # Never touch node_workspace itself or any ancestor of node_workspace
        for protected in filter(None, [self.node_workspace, self.dsh_home, self.workspaces_root]):
            p_norm = _raw_norm_path(str(protected))
            t_norm = _raw_norm_path(str(p))
            if t_norm == p_norm or _inside_dir(protected, p):
                return info

        if _is_reparse_or_link(p):
            if _unlink_reparse_point(p):
                info["cleaned"] = True
                info["unlinked"] = True
            # Never trash the backing target directory when merely removing a reparse link.
            return info

        if p.exists() and normalize_project_path(str(p)) not in active_keys:
            if force_trash or self._is_managed_workspace_dir(p):
                trashed = self._move_to_trash(p)
                if trashed:
                    info["cleaned"] = True
                    info["trash"] = trashed
        return info

    def _move_to_trash(self, p: Path) -> str:
        trash_base = (self.workspaces_root or (self.data_dir / "workspaces")) / ".tether-trash"
        try:
            trash_base.mkdir(parents=True, exist_ok=True)
            stamp = time.strftime("%Y%m%d-%H%M%S")
            dest = trash_base / f"{stamp}-{p.name}"
            if dest.exists():
                dest = trash_base / f"{stamp}-{time.time_ns()}-{p.name}"
            shutil.move(str(p), str(dest))
            return str(dest)
        except OSError as exc:
            LOG.info("project sync: failed moving %s to trash: %s", p, exc)
            return ""

    def _dsh_create(self, path: str, title: str | None = None) -> str:
        wid = ""
        if self.dsh_client.available():
            try:
                res = self.dsh_client.call("workspace/create", {"request": {"path": path}})
                ws = (res or {}).get("workspace") if isinstance(res, dict) else None
                wid = str((ws or {}).get("workspaceId") or "")
                if wid and title and title != Path(path).name:
                    self.dsh_client.call("workspace/rename", {"request": {"workspaceId": wid, "title": title}})
                if wid:
                    return wid
            except Exception as exc:
                LOG.info("project sync: live dsh workspace/create fallback (%s): %s", path, exc)
        reg = self.dsh_store.register_workspace(path, title or Path(path).name)
        return str(reg.get("id") or "")

    def _dsh_delete(self, workspace_id: str, path: str) -> bool:
        deleted = False
        if workspace_id and self.dsh_client.available():
            try:
                res = self.dsh_client.call("workspace/delete", {"request": {"workspaceId": workspace_id}})
                if isinstance(res, dict) and res.get("deleted") is True:
                    deleted = True
            except Exception as exc:
                LOG.info("project sync: live dsh workspace/delete fallback (%s): %s", workspace_id, exc)
        if not deleted:
            deleted = self.dsh_store.delete_workspace(workspace_id or path)
        return deleted

    def _dsh_rename(self, workspace_id: str, path: str, title: str) -> bool:
        if workspace_id and self.dsh_client.available():
            try:
                self.dsh_client.call("workspace/rename", {"request": {"workspaceId": workspace_id, "title": title}})
                return True
            except Exception as exc:
                LOG.info("project sync: live dsh workspace/rename fallback (%s): %s", workspace_id, exc)
        return self.dsh_store.rename_workspace(workspace_id or path, title)

    def _codeg_remove_by_key(
        self, port: int, token: str, key: str, all_rows: list[dict[str, Any]]
    ) -> int:
        removed = 0
        for row in all_rows:
            r_path = str(row.get("path") or "")
            if not r_path or normalize_project_path(r_path) != key:
                continue
            fid = int(row.get("id") or 0)
            if fid and row.get("is_open"):
                try:
                    _post_codeg(port, token, "/remove_folder_from_workspace", {"folderId": fid})
                    removed += 1
                except Exception as exc:
                    LOG.info("project sync: codeg remove_folder_from_workspace failed (%s): %s", r_path, exc)
            try:
                _post_codeg(port, token, "/remove_folder_from_history", {"path": r_path})
            except Exception:
                pass
        return removed

    def _codeg_open(
        self, port: int, token: str, path: str, title: str | None, all_rows: list[dict[str, Any]]
    ) -> int:
        key = normalize_project_path(path)
        raw_wanted = _raw_norm_path(path)
        # Clear closed history rows that used an older junction alias for the same realpath
        for row in all_rows:
            r_path = str(row.get("path") or "")
            if not r_path or normalize_project_path(r_path) != key:
                continue
            if not row.get("is_open") and _raw_norm_path(r_path) != raw_wanted:
                try:
                    _post_codeg(port, token, "/remove_folder_from_history", {"path": r_path})
                except Exception:
                    pass
        folder = _post_codeg(port, token, "/open_folder", {"path": path}) or {}
        fid = int(folder.get("id") or 0)
        if fid and title:
            base = Path(str(folder.get("path") or path)).name
            desired_alias = None if title == base else title
            current_alias = folder.get("alias") or None
            if desired_alias != current_alias:
                try:
                    _post_codeg(port, token, "/update_folder_alias", {"folderId": fid, "alias": desired_alias})
                except Exception as exc:
                    LOG.info("project sync: codeg update_folder_alias failed (%s): %s", path, exc)
        return fid

    def _clean_orphan_dsh_docs_entries(self, dsh_by_key: dict[str, dict[str, Any]], raw_dsh_paths: set[str]) -> None:
        if not dsh_by_key and not raw_dsh_paths:
            return
        docs_dir = self.dsh_home.parent / "Documents" / "deepseek-harness"
        if not docs_dir.is_dir():
            return
        active_keys = set(dsh_by_key.keys())
        try:
            children = list(docs_dir.iterdir())
        except OSError:
            return
        for child in children:
            raw_child = _raw_norm_path(str(child))
            if raw_child in raw_dsh_paths:
                continue
            if _is_reparse_or_link(child):
                # Orphan junction not referenced by raw path in workspace.json -> unlink link only
                _unlink_reparse_point(child)
            elif child.is_dir() and normalize_project_path(str(child)) not in active_keys:
                self._move_to_trash(child)

    def sync_if_stale(self, max_age: float = 1.2) -> None:
        now = time.monotonic()
        sig = self._disk_watch_signature()
        if sig == self._last_sig and (now - self._last_sync_mono) < max_age:
            return
        self.sync_once(force=False)

    def sync_once(self, *, force: bool = True) -> tuple[int, int]:
        with self._lock:
            now = time.monotonic()
            sig = self._disk_watch_signature()
            if not force and sig == self._last_sig and (now - self._last_sync_mono) < _FULL_VERIFY_SECONDS:
                return 0, 0

            state = self._load_state()
            initialized = bool(state.get("initialized"))
            known: dict[str, dict[str, Any]] = dict(state.get("projects") or {})
            pending_codeg_remove = set(state.get("pending_codeg_remove") or [])
            pending_dsh_remove = set(state.get("pending_dsh_remove") or [])
            deleted_keys = list(state.get("deleted_keys") or [])

            dsh_ready, current_dsh, raw_dsh_paths = _dsh_workspaces(self.dsh_home)
            port, token = self._codeg_endpoint()
            codeg_ready = False
            current_codeg_open: dict[str, dict[str, Any]] = {}
            duplicate_codeg_open: list[dict[str, Any]] = []
            current_codeg_all: list[dict[str, Any]] = []

            if port and token:
                try:
                    current_codeg_open, duplicate_codeg_open, current_codeg_all = _codeg_folders(port, token)
                    codeg_ready = True
                except Exception as exc:
                    LOG.info("project sync: codeg folders unavailable: %s", exc)

            added_dsh = 0
            added_codeg = 0

            # 0. Clean duplicate canonical-key open folders in CodeG (e.g. junction + real path both open)
            if codeg_ready and duplicate_codeg_open:
                for dup in duplicate_codeg_open:
                    dup_id = int(dup.get("id") or 0)
                    dup_path = str(dup.get("path") or "")
                    if dup_id:
                        try:
                            _post_codeg(port, token, "/remove_folder_from_workspace", {"folderId": dup_id})
                        except Exception:
                            pass
                    if dup_path:
                        try:
                            _post_codeg(port, token, "/remove_folder_from_history", {"path": dup_path})
                        except Exception:
                            pass
                        if _is_reparse_or_link(Path(dup_path)) and _raw_norm_path(dup_path) not in raw_dsh_paths:
                            _unlink_reparse_point(Path(dup_path))

            # 1. Flush pending removals queued while the peer runtime was offline
            if dsh_ready and pending_dsh_remove:
                for key in list(pending_dsh_remove):
                    item = current_dsh.pop(key, None)
                    if item:
                        self._dsh_delete(item["workspace_id"], item["path"])
                    pending_dsh_remove.discard(key)

            if codeg_ready and pending_codeg_remove:
                for key in list(pending_codeg_remove):
                    current_codeg_open.pop(key, None)
                    self._codeg_remove_by_key(port, token, key, current_codeg_all)
                    pending_codeg_remove.discard(key)

            # 2. Clean orphan junctions/dirs in ~/Documents/deepseek-harness when DSH registry is authoritative
            if dsh_ready:
                self._clean_orphan_dsh_docs_entries(current_dsh, raw_dsh_paths)

            # 3. Handle deletions of previously synced projects
            if initialized:
                for key in list(known.keys()):
                    prev = known[key]
                    in_dsh = key in current_dsh
                    in_codeg = key in current_codeg_open

                    if dsh_ready and not in_dsh:
                        # Deleted in DSH -> remove from CodeG + clean managed files
                        if codeg_ready:
                            current_codeg_open.pop(key, None)
                            self._codeg_remove_by_key(port, token, key, current_codeg_all)
                        else:
                            pending_codeg_remove.add(key)
                        active_after = set(current_dsh.keys())
                        self._cleanup_workspace_path(str(prev.get("path") or ""), active_keys=active_after)
                        if key not in deleted_keys:
                            deleted_keys.append(key)
                        known.pop(key, None)
                        continue

                    # Guard against a freshly wiped/reset codeg.db wiping out DSH workspaces
                    if codeg_ready and prev.get("synced_codeg") and not in_codeg and (bool(current_codeg_all) or not current_dsh):
                        # Removed/closed in CodeG -> remove from DSH + clean managed files
                        dsh_item = current_dsh.pop(key, None)
                        target_path = str((dsh_item or prev).get("path") or "")
                        if dsh_ready and dsh_item:
                            self._dsh_delete(dsh_item["workspace_id"], dsh_item["path"])
                        elif not dsh_ready:
                            pending_dsh_remove.add(key)
                        self._codeg_remove_by_key(port, token, key, current_codeg_all)
                        active_after = set(current_dsh.keys())
                        self._cleanup_workspace_path(target_path, active_keys=active_after)
                        if key not in deleted_keys:
                            deleted_keys.append(key)
                        known.pop(key, None)
                        continue

            # 4. Additions from DSH -> CodeG
            if dsh_ready:
                for key, dsh_item in list(current_dsh.items()):
                    path = dsh_item["path"]
                    title = dsh_item["title"]
                    if not os.path.isdir(path):
                        continue
                    if key in deleted_keys:
                        deleted_keys.remove(key)
                    synced_codeg = bool(known.get(key, {}).get("synced_codeg"))
                    codeg_id = int(known.get(key, {}).get("codeg_id") or 0)
                    if codeg_ready:
                        if key not in current_codeg_open:
                            try:
                                codeg_id = self._codeg_open(port, token, path, title, current_codeg_all)
                                current_codeg_open[key] = {
                                    "id": codeg_id,
                                    "path": path,
                                    "name": Path(path).name,
                                    "alias": None if title == Path(path).name else title,
                                    "is_open": True,
                                }
                                added_codeg += 1
                                synced_codeg = True
                            except Exception as exc:
                                LOG.info("project sync: codeg open failed for %s: %s", path, exc)
                        else:
                            codeg_id = int(current_codeg_open[key].get("id") or codeg_id)
                            synced_codeg = True
                    known[key] = {
                        "path": path,
                        "title": known.get(key, {}).get("title") or title,
                        "dsh_id": dsh_item["workspace_id"],
                        "codeg_id": codeg_id,
                        "synced_codeg": synced_codeg,
                    }

            # 5. Additions from CodeG (open folders only!) -> DSH
            if codeg_ready:
                for key, cg_item in list(current_codeg_open.items()):
                    if key in current_dsh or key in pending_codeg_remove:
                        continue
                    path = str(cg_item.get("path") or "")
                    if not path or not os.path.isdir(path):
                        if key in deleted_keys:
                            current_codeg_open.pop(key, None)
                            self._codeg_remove_by_key(port, token, key, current_codeg_all)
                        continue
                    # Resolve junctions to realpath when registering into DSH so paths stay canonical
                    try:
                        canonical_path = os.path.realpath(path) if _is_reparse_or_link(Path(path)) else path
                    except OSError:
                        canonical_path = path
                    cg_title = str(cg_item.get("alias") or cg_item.get("name") or Path(canonical_path).name)
                    try:
                        wid = self._dsh_create(canonical_path, cg_title)
                        dsh_title = _dsh_display_title(cg_title, canonical_path)
                        added_dsh += 1
                        if key in deleted_keys:
                            deleted_keys.remove(key)
                        current_dsh[key] = {
                            "key": key,
                            "workspace_id": wid,
                            "path": canonical_path,
                            "raw_title": cg_title,
                            "title": dsh_title,
                        }
                        known[key] = {
                            "path": canonical_path,
                            "title": dsh_title,
                            "dsh_id": wid,
                            "codeg_id": int(cg_item.get("id") or 0),
                            "synced_codeg": True,
                        }
                    except Exception as exc:
                        LOG.info("project sync: dsh create failed for %s: %s", canonical_path, exc)

            # 6. Bidirectional Rename / Title Sync (DSH title <-> CodeG alias)
            if dsh_ready and codeg_ready:
                for key, meta in list(known.items()):
                    dsh_item = current_dsh.get(key)
                    cg_item = current_codeg_open.get(key)
                    if not dsh_item or not cg_item:
                        continue
                    dsh_title = str(dsh_item.get("title") or Path(dsh_item["path"]).name)
                    cg_base = Path(str(cg_item.get("path") or dsh_item["path"])).name
                    cg_title = str(cg_item.get("alias") or cg_item.get("name") or cg_base)
                    prev_title = str(meta.get("title") or dsh_title)

                    dsh_wins_initial = not initialized and dsh_title != cg_title and (
                        not cg_item.get("alias") or cg_title == _DSH_DEFAULT_TITLE
                    )
                    legacy_default_alias = (
                        dsh_item.get("raw_title") == _DSH_DEFAULT_TITLE
                        and cg_title == _DSH_DEFAULT_TITLE
                        and dsh_title == _DSH_DEFAULT_DISPLAY_TITLE
                    )
                    if dsh_wins_initial or legacy_default_alias or (dsh_title != prev_title and dsh_title != cg_title):
                        fid = int(cg_item.get("id") or 0)
                        if fid:
                            try:
                                desired_alias = None if dsh_title == cg_base else dsh_title
                                _post_codeg(port, token, "/update_folder_alias", {"folderId": fid, "alias": desired_alias})
                                meta["title"] = dsh_title
                            except Exception as exc:
                                LOG.info("project sync: propagate dsh rename -> codeg failed: %s", exc)
                    elif initialized and cg_title != prev_title and cg_title != dsh_title:
                        if self._dsh_rename(dsh_item["workspace_id"], dsh_item["path"], cg_title):
                            meta["title"] = cg_title
                    else:
                        meta["title"] = dsh_title

            state["initialized"] = True
            state["projects"] = known
            state["pending_codeg_remove"] = sorted(pending_codeg_remove)
            state["pending_dsh_remove"] = sorted(pending_dsh_remove)
            state["deleted_keys"] = deleted_keys[-128:]
            self._save_state(state)

            if dsh_ready and (not (port and token) or codeg_ready):
                self._last_sig = self._disk_watch_signature()
                self._last_sync_mono = time.monotonic()
            if added_dsh or added_codeg:
                LOG.info("project sync: dsh+%d codeg+%d", added_dsh, added_codeg)
            return added_dsh, added_codeg

    def create_workspace(self, path: str, title: str | None = None) -> dict[str, Any]:
        with self._lock:
            target = Path(path).expanduser().resolve()
            target.mkdir(parents=True, exist_ok=True)
            effective_title = (title or target.name).strip() or target.name
            key = normalize_project_path(str(target))

            wid = self._dsh_create(str(target), effective_title)
            port, token = self._codeg_endpoint()
            codeg_id = 0
            synced_codeg = False
            if port and token:
                try:
                    _, _, all_rows = _codeg_folders(port, token)
                    codeg_id = self._codeg_open(port, token, str(target), effective_title, all_rows)
                    synced_codeg = True
                except Exception as exc:
                    LOG.info("project sync: create_workspace codeg open failed: %s", exc)

            state = self._load_state()
            state["initialized"] = True
            projects = dict(state.get("projects") or {})
            projects[key] = {
                "path": str(target),
                "title": effective_title,
                "dsh_id": wid,
                "codeg_id": codeg_id,
                "synced_codeg": synced_codeg,
            }
            deleted = [k for k in (state.get("deleted_keys") or []) if k != key]
            pending_cg = [k for k in (state.get("pending_codeg_remove") or []) if k != key]
            pending_dsh = [k for k in (state.get("pending_dsh_remove") or []) if k != key]
            state["projects"] = projects
            state["deleted_keys"] = deleted
            state["pending_codeg_remove"] = pending_cg
            state["pending_dsh_remove"] = pending_dsh
            self._save_state(state)
            self._last_sig = self._disk_watch_signature()
            self._last_sync_mono = time.monotonic()
            return {"id": wid or f"tether:{target.name}", "name": effective_title, "path": str(target)}

    def delete_workspace(
        self, path: str, *, workspace_id: str = "", delete_files: bool | None = None
    ) -> dict[str, Any]:
        with self._lock:
            key = normalize_project_path(path)
            state = self._load_state()
            projects = dict(state.get("projects") or {})
            prev = projects.pop(key, None) or {}

            _, current_dsh, _ = _dsh_workspaces(self.dsh_home)
            dsh_item = current_dsh.get(key)
            wid = workspace_id or str((dsh_item or {}).get("workspace_id") or prev.get("dsh_id") or "")
            if wid.startswith(("tether:", "dir:")):
                wid = str((dsh_item or {}).get("workspace_id") or "")
            target_path = str(path or (dsh_item or {}).get("path") or prev.get("path") or "")

            self._dsh_delete(wid, target_path)

            port, token = self._codeg_endpoint()
            pending_cg = set(state.get("pending_codeg_remove") or [])
            if port and token:
                try:
                    _, _, all_rows = _codeg_folders(port, token)
                    self._codeg_remove_by_key(port, token, key, all_rows)
                    pending_cg.discard(key)
                except Exception:
                    pending_cg.add(key)
            else:
                pending_cg.add(key)

            _, remaining_dsh, _ = _dsh_workspaces(self.dsh_home)
            active_after = set(remaining_dsh.keys())
            cleanup = self._cleanup_workspace_path(
                target_path,
                active_keys=active_after,
                force_trash=bool(delete_files) if delete_files is not None else False,
            )

            deleted = list(state.get("deleted_keys") or [])
            if key and key not in deleted:
                deleted.append(key)
            state["initialized"] = True
            state["projects"] = projects
            state["pending_codeg_remove"] = sorted(pending_cg)
            state["deleted_keys"] = deleted[-128:]
            self._save_state(state)
            self._last_sig = self._disk_watch_signature()
            self._last_sync_mono = time.monotonic()
            return {"deleted": True, "path": target_path, **cleanup}

    def rename_workspace(self, path: str, new_name: str, *, rename_dir: bool = False) -> dict[str, Any]:
        with self._lock:
            title = str(new_name or "").strip()
            if not title:
                raise ValueError("workspace name is required")
            old_key = normalize_project_path(path)
            state = self._load_state()
            projects = dict(state.get("projects") or {})
            prev = projects.get(old_key) or {}
            _, current_dsh, _ = _dsh_workspaces(self.dsh_home)
            dsh_item = current_dsh.get(old_key)
            wid = str((dsh_item or {}).get("workspace_id") or prev.get("dsh_id") or "")
            current_path = Path(str((dsh_item or {}).get("path") or path))

            final_path = current_path
            invalid_win_chars = any(ch in '<>:"/\\|?*' for ch in title)
            if (
                rename_dir
                and self._is_managed_workspace_dir(current_path)
                and not _is_reparse_or_link(current_path)
                and not invalid_win_chars
                and title not in (".", "..")
                and title != current_path.name
            ):
                candidate = current_path.parent / title
                if not candidate.exists():
                    try:
                        os.replace(str(current_path), str(candidate))
                        final_path = candidate
                    except OSError as exc:
                        LOG.info("project sync: rename_dir fallback to alias only (%s -> %s): %s", current_path, candidate, exc)

            new_key = normalize_project_path(str(final_path))
            port, token = self._codeg_endpoint()

            if new_key != old_key:
                # Directory path changed -> replace registration cleanly in DSH & CodeG
                self._dsh_delete(wid, str(current_path))
                wid = self._dsh_create(str(final_path), title)
                codeg_id = 0
                synced_codeg = False
                if port and token:
                    try:
                        _, _, all_rows = _codeg_folders(port, token)
                        self._codeg_remove_by_key(port, token, old_key, all_rows)
                        codeg_id = self._codeg_open(port, token, str(final_path), title, all_rows)
                        synced_codeg = True
                    except Exception:
                        pass
                projects.pop(old_key, None)
                projects[new_key] = {
                    "path": str(final_path),
                    "title": title,
                    "dsh_id": wid,
                    "codeg_id": codeg_id,
                    "synced_codeg": synced_codeg,
                }
            else:
                self._dsh_rename(wid, str(final_path), title)
                if port and token:
                    try:
                        open_by_key, _, all_rows = _codeg_folders(port, token)
                        cg = open_by_key.get(old_key)
                        if cg and cg.get("id"):
                            base = Path(str(cg.get("path") or final_path)).name
                            _post_codeg(
                                port,
                                token,
                                "/update_folder_alias",
                                {"folderId": int(cg["id"]), "alias": None if title == base else title},
                            )
                        elif final_path.is_dir():
                            self._codeg_open(port, token, str(final_path), title, all_rows)
                    except Exception:
                        pass
                projects[old_key] = {
                    **prev,
                    "path": str(final_path),
                    "title": title,
                    "dsh_id": wid,
                }

            state["initialized"] = True
            state["projects"] = projects
            self._save_state(state)
            self._last_sig = self._disk_watch_signature()
            self._last_sync_mono = time.monotonic()
            return {"id": wid, "name": title, "path": str(final_path)}


_coordinators: dict[int, ProjectSyncCoordinator] = {}
_started_keys: set[int] = set()
_registry_lock = threading.Lock()


def get_coordinator(
    runtime: Any,
    *,
    fs_service: Any = None,
    dsh_home: Path | None = None,
) -> ProjectSyncCoordinator:
    key = id(runtime)
    with _registry_lock:
        coord = _coordinators.get(key)
        if coord is None:
            coord = ProjectSyncCoordinator(
                runtime,
                data_dir=getattr(fs_service, "data_dir", None),
                dsh_home=dsh_home or getattr(getattr(fs_service, "dsh_desktop", None), "dsh_home", None),
                workspaces_root=getattr(fs_service, "workspaces_root", None),
                node_workspace=getattr(fs_service, "workspace", None),
            )
            _coordinators[key] = coord
        return coord


def sync_once(runtime: Any, dsh_home: Path | None = None) -> tuple[int, int]:
    coord = get_coordinator(runtime, dsh_home=dsh_home)
    return coord.sync_once(force=True)


def start(runtime: Any, interval: float = _SYNC_TICK_SECONDS, *, fs_service: Any = None) -> ProjectSyncCoordinator:
    coord = get_coordinator(runtime, fs_service=fs_service)
    key = id(runtime)
    with _registry_lock:
        if key in _started_keys:
            return coord
        _started_keys.add(key)

    def loop() -> None:
        time.sleep(_SYNC_INITIAL_DELAY_SECONDS)
        while True:
            try:
                coord.sync_once(force=False)
            except Exception as exc:
                LOG.info("project sync tick failed: %s", exc)
            time.sleep(interval)

    threading.Thread(target=loop, name="tether-project-sync", daemon=True).start()
    return coord
