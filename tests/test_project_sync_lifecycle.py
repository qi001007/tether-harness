from __future__ import annotations

import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from tether.node import dsh_desktop, dsh_plugin
from tether.node.dsh_desktop import DshDesktop
from tether.node.fs_service import FsService
from tether.node.project_sync import ProjectSyncCoordinator, normalize_project_path


class FakeDshAndCodegServer:
    """In-memory mock of both DSH loopback Host and CodeG loopback HTTP API."""

    def __init__(self, dsh_home: Path) -> None:
        self.dsh_home = dsh_home
        self.workspaces: dict[str, dict[str, Any]] = {}
        self.workspace_order: list[str] = []
        self.codeg_folders: list[dict[str, Any]] = []
        self._next_wid = 1
        self._next_fid = 1
        self.token = "test-codeg-token-123456"
        self.dsh_calls: list[tuple[str, dict[str, Any]]] = []
        self.codeg_calls: list[tuple[str, dict[str, Any]]] = []

        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, _fmt: str, *_args: Any) -> None:
                pass

            def _send_json(self, code: int, payload: Any, headers: dict[str, str] | None = None) -> None:
                raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                for k, v in (headers or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self) -> None:  # noqa: N802
                if self.path.startswith("/auth"):
                    self.send_response(200)
                    self.send_header("Set-Cookie", "dsh-auth-test=ok; Path=/; HttpOnly")
                    self.send_header("Content-Length", "2")
                    self.end_headers()
                    self.wfile.write(b"ok")
                    return
                self._send_json(404, {"error": "not found"})

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}

                if self.path.startswith("/api/workspace/"):
                    method = body.get("method")
                    args = (body.get("payload") or {}).get("args") or {}
                    outer.dsh_calls.append((method, args))
                    req = args.get("request") or {}
                    if method == "workspace/create":
                        p = str(req["path"])
                        for wid, item in outer.workspaces.items():
                            if normalize_project_path(item["path"]) == normalize_project_path(p):
                                self._send_json(
                                    200, {"result": {"ok": True, "value": {"workspace": {"workspaceId": wid, **item}}}}
                                )
                                return
                        wid = f"ws-{outer._next_wid}"
                        outer._next_wid += 1
                        entry = {"path": p, "title": Path(p).name, "sessionIds": []}
                        outer.workspaces[wid] = entry
                        outer.workspace_order.append(wid)
                        outer.flush_dsh_json()
                        self._send_json(
                            200, {"result": {"ok": True, "value": {"workspace": {"workspaceId": wid, **entry}}}}
                        )
                        return
                    if method == "workspace/delete":
                        wid = str(req["workspaceId"])
                        existed = outer.workspaces.pop(wid, None) is not None
                        if wid in outer.workspace_order:
                            outer.workspace_order.remove(wid)
                        outer.flush_dsh_json()
                        self._send_json(200, {"result": {"ok": True, "value": {"deleted": existed}}})
                        return
                    if method == "workspace/rename":
                        wid = str(req["workspaceId"])
                        if wid in outer.workspaces:
                            outer.workspaces[wid]["title"] = str(req["title"])
                            outer.flush_dsh_json()
                        self._send_json(200, {"result": {"ok": True, "value": {"workspace": outer.workspaces.get(wid)}}})
                        return

                # CodeG endpoints
                route = self.path[len("/api"):]
                outer.codeg_calls.append((route, body))
                if route == "/list_open_folder_details":
                    self._send_json(200, [f for f in outer.codeg_folders if f.get("is_open")])
                    return
                if route == "/list_all_folder_details":
                    self._send_json(200, list(outer.codeg_folders))
                    return
                if route == "/open_folder":
                    p = str(body["path"])
                    for f in outer.codeg_folders:
                        if os.path.normcase(f["path"]) == os.path.normcase(p):
                            f["is_open"] = True
                            self._send_json(200, f)
                            return
                    rec = {
                        "id": outer._next_fid,
                        "name": Path(p).name,
                        "path": p,
                        "alias": None,
                        "is_open": True,
                        "kind": "regular",
                    }
                    outer._next_fid += 1
                    outer.codeg_folders.append(rec)
                    self._send_json(200, rec)
                    return
                if route == "/remove_folder_from_workspace":
                    fid = int(body["folderId"])
                    for f in outer.codeg_folders:
                        if f["id"] == fid:
                            f["is_open"] = False
                    self._send_json(200, {"ok": True})
                    return
                if route == "/remove_folder_from_history":
                    p = str(body["path"])
                    outer.codeg_folders = [
                        f for f in outer.codeg_folders if os.path.normcase(f["path"]) != os.path.normcase(p)
                    ]
                    self._send_json(200, {"ok": True})
                    return
                if route == "/update_folder_alias":
                    fid = int(body["folderId"])
                    for f in outer.codeg_folders:
                        if f["id"] == fid:
                            f["alias"] = body.get("alias")
                    self._send_json(200, {"ok": True})
                    return
                self._send_json(404, {"error": f"unknown route {route}"})

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.write_descriptor()
        self.flush_dsh_json()

    def write_descriptor(self) -> None:
        desc = self.dsh_home / "storages" / "tether" / "native-surface.json"
        desc.parent.mkdir(parents=True, exist_ok=True)
        origin = f"http://127.0.0.1:{self.port}"
        desc.write_text(
            json.dumps({"version": 1, "origin": origin, "authenticated_url": f"{origin}/auth?token=abc"}),
            encoding="utf-8",
        )

    def flush_dsh_json(self) -> None:
        reg = self.dsh_home / "storages" / "workspace.json"
        reg.parent.mkdir(parents=True, exist_ok=True)
        reg.write_text(
            json.dumps(
                {
                    "unit": {"name": "workspace", "version": 2},
                    "global": {
                        "initialized": True,
                        "workspaceIds": list(self.workspace_order),
                        "archivedSessionIds": [],
                        "pinnedSessionIds": [],
                        "defaultWorkspaceId": self.workspace_order[0] if self.workspace_order else None,
                    },
                    "tables": {"workspaces": self.workspaces},
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


class FakeAgentsRuntime:
    def __init__(self, data_dir: Path, workspace: Path, port: int, token: str) -> None:
        self.data_dir = data_dir / "agents-runtime"
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.workspace = workspace
        self._port = port
        self._token = token

    def status(self) -> dict[str, Any]:
        return {"running": True, "port": self._port, "token": self._token}


def test_full_lifecycle_tri_surface_sync(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    fake_user = tmp_path / "user"
    fake_user.mkdir()
    monkeypatch.setenv("USERPROFILE", str(fake_user))
    monkeypatch.setenv("HOME", str(fake_user))
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: fake_user))

    dsh_home = fake_user / ".dsh"
    docs_dsh = fake_user / "Documents" / "deepseek-harness"
    docs_dsh.mkdir(parents=True)
    node_ws = tmp_path / "node_work"
    node_ws.mkdir()
    ws_root = tmp_path / "TetherWorkspaces"
    ws_root.mkdir()
    data_dir = tmp_path / "data"

    alpha_dir = ws_root / "alpha"
    alpha_dir.mkdir()
    (alpha_dir / "readme.md").write_text("hello", encoding="utf-8")

    closed_dir = tmp_path / "old-closed"
    closed_dir.mkdir()

    orphan_docs = docs_dsh / "deleted-before"
    orphan_docs.mkdir()

    srv = FakeDshAndCodegServer(dsh_home)
    try:
        srv.workspaces["ws-alpha"] = {"path": str(alpha_dir), "title": "alpha", "sessionIds": []}
        srv.workspace_order.append("ws-alpha")
        srv.flush_dsh_json()

        srv.codeg_folders.append(
            {"id": 99, "name": "old-closed", "path": str(closed_dir), "alias": None, "is_open": False, "kind": "regular"}
        )

        fs = FsService(device="TEST", workspace=node_ws, data_dir=data_dir, workspaces_root=ws_root, dsh_home=dsh_home)
        fake_rt = FakeAgentsRuntime(data_dir, node_ws, srv.port, srv.token)
        coord = ProjectSyncCoordinator(
            fake_rt, data_dir=data_dir, dsh_home=dsh_home, workspaces_root=ws_root, node_workspace=node_ws
        )
        fs.project_sync = coord

        # 1. Initial sync
        coord.sync_once(force=True)
        open_paths = [normalize_project_path(f["path"]) for f in srv.codeg_folders if f["is_open"]]
        assert normalize_project_path(str(alpha_dir)) in open_paths
        assert all(
            normalize_project_path(w["path"]) != normalize_project_path(str(closed_dir))
            for w in srv.workspaces.values()
        )
        assert not orphan_docs.exists()
        ws_list = [w for w in fs.dispatch("workspaces", {})["workspaces"] if w["kind"] != "node"]
        assert [w["name"] for w in ws_list] == ["alpha"]

        # 2. Create project 'beta' in CodeG -> appears in DSH and File Explorer!
        beta_dir = ws_root / "beta"
        beta_dir.mkdir()
        srv.codeg_folders.append(
            {"id": 100, "name": "beta", "path": str(beta_dir), "alias": "Beta Proj", "is_open": True, "kind": "regular"}
        )
        coord.sync_once(force=True)
        assert any(
            normalize_project_path(w["path"]) == normalize_project_path(str(beta_dir)) and w["title"] == "Beta Proj"
            for w in srv.workspaces.values()
        )
        assert "Beta Proj" in [w["name"] for w in fs.dispatch("workspaces", {})["workspaces"] if w["kind"] != "node"]

        # 3. Delete 'alpha' in DSH -> disappears from CodeG & File Explorer, moves alpha_dir to .tether-trash!
        srv.workspaces.pop("ws-alpha")
        srv.workspace_order.remove("ws-alpha")
        srv.flush_dsh_json()
        coord.sync_once(force=True)

        assert not any(
            normalize_project_path(f["path"]) == normalize_project_path(str(alpha_dir)) and f["is_open"]
            for f in srv.codeg_folders
        )
        assert not alpha_dir.exists()
        assert len(list((ws_root / ".tether-trash").glob("*alpha"))) == 1
        assert "alpha" not in [w["name"] for w in fs.dispatch("workspaces", {})["workspaces"] if w["kind"] != "node"]

        # Next tick must NOT resurrect 'alpha'
        coord.sync_once(force=True)
        assert "ws-alpha" not in srv.workspaces

        # 4. Rename 'Beta Proj' -> 'Beta Renamed' in DSH -> updates CodeG alias!
        beta_wid = next(
            wid for wid, w in srv.workspaces.items()
            if normalize_project_path(w["path"]) == normalize_project_path(str(beta_dir))
        )
        srv.workspaces[beta_wid]["title"] = "Beta Renamed"
        srv.flush_dsh_json()
        coord.sync_once(force=True)
        beta_cg = next(
            f for f in srv.codeg_folders if normalize_project_path(f["path"]) == normalize_project_path(str(beta_dir))
        )
        assert beta_cg["alias"] == "Beta Renamed"

        # 5. Close/remove 'beta' in CodeG -> deletes from DSH & moves beta_dir to .tether-trash!
        beta_cg["is_open"] = False
        coord.sync_once(force=True)
        assert beta_wid not in srv.workspaces
        assert not beta_dir.exists()
        assert len(list((ws_root / ".tether-trash").glob("*beta"))) == 1

        # 6. File Explorer operations (/fs/workspace_create, workspace_rename, workspace_delete)
        created_res = fs.dispatch("workspace_create", {"name": "gamma"})
        gamma_dir = ws_root / "gamma"
        assert gamma_dir.is_dir()
        assert any(w["name"] == "gamma" for w in created_res["workspaces"])
        assert any(normalize_project_path(w["path"]) == normalize_project_path(str(gamma_dir)) for w in srv.workspaces.values())
        assert any(
            normalize_project_path(f["path"]) == normalize_project_path(str(gamma_dir)) and f["is_open"]
            for f in srv.codeg_folders
        )

        ren_res = fs.dispatch("workspace_rename", {"path": str(gamma_dir), "name": "gamma-v2"})
        gamma_v2 = ws_root / "gamma-v2"
        assert gamma_v2.is_dir()
        assert any(w["name"] == "gamma-v2" for w in ren_res["workspaces"])

        del_res = fs.dispatch("workspace_delete", {"path": str(gamma_v2)})
        assert not gamma_v2.exists()
        assert not any(w["name"] == "gamma-v2" for w in del_res["workspaces"])
        assert not any(
            normalize_project_path(w["path"]) == normalize_project_path(str(gamma_v2))
            for w in srv.workspaces.values()
        )
    finally:
        srv.close()


@pytest.mark.parametrize("profile", ["desktop", "web"])
def test_fresh_dsh_install_auto_installs_tether_plugin(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, profile) -> None:
    exe = tmp_path / "DeepSeek Harness.exe"
    exe.write_bytes(b"MZ")
    desktop = DshDesktop(tmp_path / "data", dsh_home=tmp_path / "home")
    monkeypatch.setattr(desktop, "_run_installer", lambda *_a, **_kw: None)
    monkeypatch.setattr(desktop, "_find_exe", lambda: (exe, "test"))
    monkeypatch.setattr(dsh_desktop.psutil, "process_iter", lambda *_: [])
    monkeypatch.setattr(dsh_desktop.psutil, "pid_exists", lambda pid: pid == 444)
    plugin_installed = []

    def install(d, *, restart):
        assert not restart
        plugin_installed.append(d.dsh_home)
        return {"packages": {"tether-dsh-surface": "1.0.4"}}

    def spawn(current):
        assert current["exe"] == str(exe)
        desktop.descriptor.parent.mkdir(parents=True)
        desktop.descriptor.write_text(json.dumps({
            "pid": 444, "profile": profile, "plugin_version": "1.0.4",
        }), encoding="utf-8")

    monkeypatch.setattr(dsh_plugin, "install", install)
    monkeypatch.setattr(desktop, "_spawn", spawn)
    if profile == "desktop":
        desktop._apply_installer(tmp_path / "setup.exe")
    else:
        with pytest.raises(dsh_desktop.DshError, match="插件"):
            desktop._apply_installer(tmp_path / "setup.exe")
    assert plugin_installed == [desktop.dsh_home]


def test_clean_orphan_dsh_docs_skips_empty_registry(tmp_path: Path) -> None:
    fake_user = tmp_path / "user"
    docs_dsh = fake_user / "Documents" / "deepseek-harness"
    kept = docs_dsh / "existing-proj"
    kept.mkdir(parents=True)
    dsh_home = fake_user / ".dsh"
    dsh_home.mkdir()
    coord = ProjectSyncCoordinator(None, data_dir=tmp_path / "data", dsh_home=dsh_home, workspaces_root=tmp_path / "ws")
    coord._clean_orphan_dsh_docs_entries({}, set())
    assert kept.is_dir()


def test_cleanup_workspace_path_unlink_never_trashes_backing_target(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    real_dir = tmp_path / "ws" / "real-proj"
    real_dir.mkdir(parents=True)
    link_dir = tmp_path / "docs" / "real-proj"
    link_dir.parent.mkdir(parents=True)
    link_dir.mkdir()
    coord = ProjectSyncCoordinator(None, data_dir=tmp_path / "data", dsh_home=tmp_path / ".dsh", workspaces_root=tmp_path / "ws")
    unlinked: list[Path] = []
    monkeypatch.setattr("tether.node.project_sync._is_reparse_or_link", lambda p: Path(p) == link_dir)
    monkeypatch.setattr("tether.node.project_sync._unlink_reparse_point", lambda p: unlinked.append(Path(p)) or True)
    monkeypatch.setattr(os.path, "realpath", lambda p: str(real_dir) if Path(p) == link_dir else p)
    res = coord._cleanup_workspace_path(str(link_dir), active_keys=set(), force_trash=True)
    assert res.get("unlinked") is True
    assert not res.get("trash")
    assert real_dir.is_dir()
    assert unlinked == [link_dir]


def test_rename_workspace_invalid_win_chars_falls_back_to_alias(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    fake_user = tmp_path / "user"
    fake_user.mkdir()
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: fake_user))
    dsh_home = fake_user / ".dsh"
    ws_root = tmp_path / "TetherWorkspaces"
    ws_root.mkdir()
    proj = ws_root / "orig"
    proj.mkdir()
    srv = FakeDshAndCodegServer(dsh_home)
    try:
        srv.workspaces["ws-1"] = {"path": str(proj), "title": "orig", "sessionIds": []}
        srv.workspace_order.append("ws-1")
        srv.flush_dsh_json()
        coord = ProjectSyncCoordinator(
            FakeAgentsRuntime(tmp_path / "data", tmp_path / "ws_node", srv.port, srv.token),
            data_dir=tmp_path / "data", dsh_home=dsh_home, workspaces_root=ws_root,
        )
        res = coord.rename_workspace(str(proj), "bad:name*?", rename_dir=True)
        assert proj.is_dir()
        assert res["name"] == "bad:name*?"
        assert srv.workspaces["ws-1"]["title"] == "bad:name*?"
    finally:
        srv.close()


def test_sync_skips_deletion_when_codeg_db_reset_empty(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    fake_user = tmp_path / "user"
    fake_user.mkdir()
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: fake_user))
    dsh_home = fake_user / ".dsh"
    ws_root = tmp_path / "TetherWorkspaces"
    ws_root.mkdir()
    proj = ws_root / "kept-proj"
    proj.mkdir()
    srv = FakeDshAndCodegServer(dsh_home)
    try:
        srv.workspaces["ws-1"] = {"path": str(proj), "title": "kept-proj", "sessionIds": []}
        srv.workspace_order.append("ws-1")
        srv.flush_dsh_json()
        coord = ProjectSyncCoordinator(
            FakeAgentsRuntime(tmp_path / "data", tmp_path / "ws_node", srv.port, srv.token),
            data_dir=tmp_path / "data", dsh_home=dsh_home, workspaces_root=ws_root,
        )
        coord.sync_once(force=True)
        # Simulate wiped codeg.db: list_all_folder_details returns []
        srv.codeg_folders.clear()
        coord.sync_once(force=True)
        assert "ws-1" in srv.workspaces
        assert proj.is_dir()
        assert any(normalize_project_path(f["path"]) == normalize_project_path(str(proj)) and f["is_open"] for f in srv.codeg_folders)
    finally:
        srv.close()


def test_default_workspace_syncs_localized_title_and_legacy_alias(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_user = tmp_path / "user"
    fake_user.mkdir()
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: fake_user))
    dsh_home = fake_user / ".dsh"
    ws_root = tmp_path / "TetherWorkspaces"
    ws_root.mkdir()
    default_dir = tmp_path / "DeepSeek harness" / "workspace"
    default_dir.mkdir(parents=True)

    srv = FakeDshAndCodegServer(dsh_home)
    try:
        srv.workspaces["ws-default"] = {
            "path": str(default_dir),
            "title": "default-workspace",
            "sessionIds": [],
        }
        srv.workspace_order.append("ws-default")
        srv.flush_dsh_json()

        # Simulate legacy state where CodeG had alias="default-workspace" and sync state stored "default-workspace"
        srv.codeg_folders.append(
            {
                "id": 5,
                "name": "workspace",
                "path": str(default_dir),
                "alias": "default-workspace",
                "is_open": True,
                "kind": "regular",
            }
        )
        data_dir = tmp_path / "data"
        data_dir.mkdir(parents=True)
        (data_dir / "workspace-sync-state.json").write_text(
            json.dumps(
                {
                    "version": 1,
                    "initialized": True,
                    "projects": {
                        normalize_project_path(str(default_dir)): {
                            "path": str(default_dir),
                            "title": "default-workspace",
                            "dsh_id": "ws-default",
                            "codeg_id": 5,
                            "synced_codeg": True,
                        }
                    },
                    "pending_codeg_remove": [],
                    "pending_dsh_remove": [],
                    "deleted_keys": [],
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )

        coord = ProjectSyncCoordinator(
            FakeAgentsRuntime(data_dir, tmp_path / "ws_node", srv.port, srv.token),
            data_dir=data_dir,
            dsh_home=dsh_home,
            workspaces_root=ws_root,
        )
        coord.sync_once(force=True)
        assert srv.codeg_folders[0]["alias"] == "默认工作区"
        assert srv.workspaces["ws-default"]["title"] == "default-workspace"

        # Stable on subsequent sync ticks (no ping-pong)
        coord.sync_once(force=True)
        assert srv.codeg_folders[0]["alias"] == "默认工作区"
        assert srv.workspaces["ws-default"]["title"] == "default-workspace"

        # User renames in CodeG -> updates DSH
        srv.codeg_folders[0]["alias"] = "主工作区"
        coord.sync_once(force=True)
        assert srv.workspaces["ws-default"]["title"] == "主工作区"

        # User renames in DSH -> updates CodeG
        srv.workspaces["ws-default"]["title"] = "研究工作区"
        srv.flush_dsh_json()
        coord.sync_once(force=True)
        assert srv.codeg_folders[0]["alias"] == "研究工作区"
    finally:
        srv.close()
