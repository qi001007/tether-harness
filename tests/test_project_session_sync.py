from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from types import SimpleNamespace

import pytest

from tether.node import project_sync
from tether.node.dsh_rpc import DshRpcClient, DshRpcError


class NativeSessions:
    def __init__(self, project):
        self.project = project
        self.sessions = {}
        self.archived = set()
        self.drafts = set()
        self.calls = []
        self.archive_error = False
        self.archive_capability = True

    def workspace_index(self):
        result = {"sessions": [
            {"sessionId": sid, "title": title} for sid, title in self.sessions.items()
            if sid not in self.archived and sid not in self.drafts
        ]}
        if self.archive_capability:
            result["archiveState"] = {
                "archivedSessionIds": list(self.archived),
                "members": [{"sessionId": sid, "projectPath": str(self.project), "draft": sid in self.drafts}
                            for sid in self.sessions],
            }
        return result

    def session_cwd(self, sid):
        return str(self.project)

    def archive_session(self, sid, path):
        assert path == str(self.project)
        self.calls.append(("archive", sid))
        if self.archive_error:
            raise DshRpcError("fixture running turn", "workspace/session-active")
        self.archived.add(sid)

    def restore_session(self, sid, path):
        assert path == str(self.project)
        self.calls.append(("restore", sid))
        self.archived.remove(sid)

    def workspace_registration(self, sid, path, *, attach_to):
        assert path == str(self.project) and attach_to == "test-workspace"
        self.calls.append(("attach", sid))
        if sid != "native-codeg-created":
            raise DshRpcError("fixture session rejected", "session/not-eligible")
        self.sessions[sid] = "CodeG draft"

    @contextmanager
    def project_session(self, sid, path, *, start_host):
        assert not start_host and path == str(self.project)
        assert sid in self.sessions and sid not in self.archived
        yield

    def rename(self, sid, title):
        self.calls.append(("rename", sid, title))
        self.sessions[sid] = title
        return {"title": title}


@pytest.fixture
def bridge(tmp_path, monkeypatch):
    workspace = tmp_path / "project"
    workspace.mkdir()
    dsh_home = tmp_path / "dsh"
    (dsh_home / "storages").mkdir(parents=True)
    (dsh_home / "storages" / "workspace.json").write_text(json.dumps({
        "tables": {"workspaces": {"test-workspace": {"path": str(workspace)}}},
    }), encoding="utf-8")
    runtime = SimpleNamespace(data_dir=tmp_path, status=lambda: {
        "running": True, "port": 18009, "token": "fixture",
    })
    native = NativeSessions(workspace)
    coordinator = project_sync.ProjectSyncCoordinator(
        runtime, data_dir=tmp_path, dsh_home=dsh_home,
        fs_service=SimpleNamespace(dsh_rpc=native),
    )
    with sqlite3.connect(tmp_path / "codeg.db") as db:
        db.executescript("""
            CREATE TABLE folder (id INTEGER PRIMARY KEY, path TEXT, deleted_at TEXT);
            CREATE TABLE conversation (
                id INTEGER PRIMARY KEY, folder_id INTEGER, agent_type TEXT DEFAULT 'deepseek',
                parent_id INTEGER, external_id TEXT UNIQUE, title TEXT, title_locked INTEGER DEFAULT 0,
                deleted_at TEXT, message_count INTEGER DEFAULT 1, status TEXT DEFAULT 'pending_review'
            );
        """)
        db.executemany("INSERT INTO folder VALUES (?, ?, ?)", [
            (1, str(workspace), None), (2, str(tmp_path / "another-project"), None),
            (3, str(workspace), "previously removed alias"),
        ])
        db.executescript("""
            ALTER TABLE folder ADD COLUMN is_open INTEGER DEFAULT 1;
            ALTER TABLE conversation ADD COLUMN source TEXT;
            ALTER TABLE conversation ADD COLUMN created_at TEXT;
            ALTER TABLE conversation ADD COLUMN updated_at TEXT;
            CREATE UNIQUE INDEX native_external_agent ON conversation(external_id, agent_type);
        """)
        calls = []
        fail_import = []

        def post(port, token, route, body, **_options):
            assert port == 18009 and token == "fixture"
            route = "/" + route.lstrip("/")
            calls.append((route, body))
            with db:
                if route == "/list_open_folder_details":
                    return [{"id": 1, "path": str(workspace)}]
                if route == "/delete_conversation":
                    db.execute("UPDATE conversation SET deleted_at = 'now' WHERE id = ?", (body["conversationId"],))
                elif route == "/import_selected_sessions":
                    if fail_import:
                        fail_import.pop()
                        raise OSError("fixture transport failure")
                    for selection in body["selections"]:
                        assert selection["agentType"] == "deepseek"
                        sid = selection["externalId"]
                        assert sid not in native.archived
                        db.execute("""
                            INSERT INTO conversation (folder_id, external_id, title)
                            VALUES (1, ?, 'Imported title') ON CONFLICT(external_id)
                            DO UPDATE SET deleted_at = NULL
                        """, (sid,))
                elif route == "/update_conversation_title":
                    db.execute("UPDATE conversation SET title = ?, title_locked = 1 WHERE id = ?",
                               (body["title"], body["conversationId"]))
                elif route == "/update_conversation_status":
                    assert body["status"] == "pending_review"
                elif route == "/get_conversation":
                    assert body["agentType"] == "deepseek"
                    return {"turns": [{"id": "assistant-turn-1", "role": "assistant",
                                       "agent_message_id": "dsh-message-1"}]}
                else:
                    pytest.fail(f"Unexpected CodeG route {route}")

        monkeypatch.setattr(project_sync, "_post_codeg", post)
        yield SimpleNamespace(
            run=lambda: coordinator.sync_sessions(force=True), restore=coordinator.restore_linked_sessions,
            dispatch=coordinator.native_session,
            native=native, db=db, calls=calls,
            fail_import=fail_import, state_path=coordinator.session_state_path,
        )
    db.close()


def test_codeg_fork_indexes_a_distinct_native_child_in_the_same_project(bridge, monkeypatch):
    bridge.native.sessions["parent-native"] = "Parent"
    with bridge.db:
        bridge.db.execute("INSERT INTO conversation (id, folder_id, external_id) VALUES (10, 1, 'parent-native')")

    def fork(session_id, project, agent_message_id):
        assert (session_id, project, agent_message_id) == ("parent-native", str(bridge.native.project), "dsh-message-1")
        bridge.native.sessions["fork-child"] = "Fork"
        return {"sessionId": "fork-child", "projectPath": project}

    monkeypatch.setattr(bridge.native, "fork_at_message", fork, raising=False)
    args = {"conversationId": 10, "folderId": 1, "turnId": "assistant-turn-1"}
    result = bridge.dispatch("native_dsh_fork", args)
    assert result["conversationId"] != 10 and result["session"]["sessionId"] == "fork-child"
    assert bridge.db.execute("SELECT folder_id, external_id FROM conversation ORDER BY id").fetchall() == [
        (1, "parent-native"), (1, "fork-child"),
    ]
    with pytest.raises(DshRpcError, match="not in this project"):
        bridge.dispatch("native_dsh_fork", {**args, "folderId": 2})
    with pytest.raises(DshRpcError, match="not yet available"):
        bridge.dispatch("native_dsh_fork", {**args, "turnId": "live-unparsed"})


def test_dsh_fork_uses_the_selected_reply_completed_boundary(tmp_path, monkeypatch):
    client = DshRpcClient(tmp_path)

    @contextmanager
    def project_session(sid, project, *, start_host):
        assert (sid, project, start_host) == ("parent", str(tmp_path), False)
        yield

    def record(seq, kind, turn, message=None):
        return {"event": {"seq": seq, "type": kind, "data": {"turn": turn, "message": {"id": message}}}}

    monkeypatch.setattr(client, "project_session", project_session)
    monkeypatch.setattr(client, "_read_changes", lambda *_: {"records": [
        record(4, "assistant/message", 1, "interim"),
        record(6, "assistant/message", 1, "first"),
        record(7, "turn/end", 1),
        record(13, "assistant/message", 2, "second"),
        record(15, "turn/end", 2),
        record(18, "assistant/message", 3, "unfinished"),
    ]})
    monkeypatch.setattr(client, "_workspace_registry", lambda: {"items": [{
        "path": str(tmp_path), "workspaceId": "workspace-1", "sessionIds": ["parent", "child"],
    }]})
    calls = []

    def rpc(*args):
        calls.append(args)
        return {"sessionId": "child"}

    monkeypatch.setattr(client, "rpc", rpc)
    assert client.fork_at_message("parent", str(tmp_path), "first")["sessionId"] == "child"
    assert calls == [("session/fork", {"request": {"sessionId": "parent", "atSeq": 7, "allowMigration": False}})]
    for message in ("unknown", "unfinished", "interim"):
        with pytest.raises(DshRpcError, match="no completed"):
            client.fork_at_message("parent", str(tmp_path), message)
    assert len(calls) == 1


def test_native_panel_binds_new_draft_to_selected_project_and_rejects_cross_project_access(bridge, monkeypatch):
    bridge.native.sessions["old-unused"] = None
    bridge.native.drafts.add("old-unused")

    def create(project):
        assert project == str(bridge.native.project)
        return {"sessionId": "new-native", "projectPath": project}

    monkeypatch.setattr(bridge.native, "create", create, raising=False)
    created = bridge.dispatch("native_dsh_create", {"folderId": 1})
    cid = created["conversationId"]
    assert bridge.db.execute("SELECT folder_id, external_id FROM conversation WHERE id=?", (cid,)).fetchone() == (1, "new-native")
    bridge.native.sessions["new-native"] = "Automatic first title"
    with bridge.db:
        bridge.db.execute("UPDATE conversation SET title='My chosen name', title_locked=1 WHERE id=?", (cid,))
    bridge.run()
    assert bridge.native.sessions["new-native"] == "My chosen name"
    assert bridge.db.execute("SELECT COUNT(*) FROM conversation").fetchone()[0] == 1
    with pytest.raises(DshRpcError, match="not in this project"):
        bridge.dispatch("native_dsh_settings", {"conversationId": cid, "folderId": 2})
    with bridge.db:
        bridge.db.execute("UPDATE conversation SET deleted_at='now' WHERE id=?", (cid,))
    assert bridge.dispatch("native_dsh_history", {"conversationId": cid})["archived"]
    with pytest.raises(DshRpcError, match="archived"):
        bridge.dispatch("native_dsh_prompt", {"conversationId": cid, "text": "test"})


def test_new_native_draft_is_visible_before_send_and_keeps_its_id(bridge):
    bridge.native.sessions["old-unused"] = None
    bridge.native.drafts.add("old-unused")
    bridge.run()
    bridge.native.sessions["new-draft"] = None
    bridge.native.drafts.add("new-draft")
    bridge.run()
    sql = "SELECT id, external_id, folder_id FROM conversation ORDER BY id"
    rows = bridge.db.execute(sql).fetchall()
    assert len(rows) == 1 and rows[0][1:] == ("new-draft", 1)
    bridge.native.drafts.remove("new-draft")
    bridge.native.sessions["new-draft"] = "First message"
    bridge.run()
    assert bridge.db.execute(sql).fetchall() == rows
    assert not any(route == "/import_selected_sessions" for route, _ in bridge.calls)


def test_archived_sessions_are_soft_deleted_but_other_projects_and_agents_are_untouched(bridge):
    bridge.native.sessions.update({"archive": "Old", "alias": "Alias", "different-project": "Other", "codex": "Codex"})
    bridge.native.archived.update(bridge.native.sessions)
    with bridge.db:
        bridge.db.executemany(
            "INSERT INTO conversation (folder_id, external_id, agent_type) VALUES (?, ?, ?)",
            [(1, "archive", "deepseek"), (3, "alias", "deepseek"),
             (2, "different-project", "deepseek"), (1, "codex", "codex")],
        )
    bridge.run()
    bridge.run()
    assert bridge.db.execute("SELECT id FROM conversation WHERE deleted_at IS NOT NULL ORDER BY id").fetchall() == [(1,), (2,)]
    assert bridge.calls == [
        ("/delete_conversation", {"conversationId": 1}),
        ("/delete_conversation", {"conversationId": 2}),
    ]


def test_restore_retries_and_preserves_codeg_id_then_imports_new_session(bridge):
    bridge.native.sessions["restored"] = "Restored title"
    bridge.native.archived.add("restored")
    with bridge.db:
        bridge.db.execute("INSERT INTO conversation (id, folder_id, external_id) VALUES (19, 1, 'restored')")
    bridge.run()
    bridge.native.archived.remove("restored")
    bridge.native.sessions["new"] = "New title"
    bridge.fail_import.append(True)
    bridge.run()
    assert bridge.db.execute("SELECT id FROM conversation WHERE deleted_at IS NOT NULL").fetchall() == [(19,)]
    bridge.run()
    assert bridge.db.execute("SELECT id, title FROM conversation WHERE deleted_at IS NULL ORDER BY id").fetchall() == [
        (19, "Restored title"), (20, "New title"),
    ]
    calls = bridge.calls.copy()
    bridge.run()
    assert bridge.calls == calls


def test_codeg_delete_requires_observed_transition_and_retries_active_native_session(bridge):
    bridge.native.sessions.update({"live": "Live", "old-tombstone": "Old", "removed-folder": "Folder"})
    with bridge.db:
        bridge.db.executemany(
            "INSERT INTO conversation (folder_id, external_id, title, deleted_at) VALUES (?, ?, ?, ?)",
            [(1, "live", "Live", None), (1, "old-tombstone", "Old", "legacy"), (3, "removed-folder", "Folder", None)],
        )
    bridge.run()
    with bridge.db:
        bridge.db.execute("UPDATE conversation SET deleted_at = 'test' WHERE id IN (1, 3)")
    bridge.native.archive_error = True
    bridge.run()
    assert bridge.native.archived == set()
    bridge.native.archive_error = False
    bridge.run()
    bridge.run()
    assert bridge.native.archived == {"live"}
    assert bridge.native.calls == [("archive", "live"), ("archive", "live")]
    assert bridge.calls == []


def test_codeg_manual_restore_of_shared_tombstone_unarchives_native_session(bridge):
    bridge.native.sessions["shared"] = "Restored"
    bridge.native.archived.add("shared")
    with bridge.db:
        bridge.db.execute(
            "INSERT INTO conversation (folder_id, external_id, title, deleted_at) VALUES (1, 'shared', 'Restored', 'old')"
        )
    bridge.run()
    with bridge.db:
        bridge.db.execute("UPDATE conversation SET deleted_at = NULL")
    bridge.run()
    bridge.run()
    assert bridge.native.archived == set()
    assert bridge.native.calls == [("restore", "shared")]
    assert bridge.calls == []


@pytest.mark.parametrize("from_picker", [True, False])
def test_restoring_junction_transcript_keeps_original_project(bridge, monkeypatch, from_picker):
    project = bridge.native.project
    alias = project.parent / "alias"
    from tests.test_codeg_folder_merge import _alias
    _alias(alias, project)
    monkeypatch.setattr(bridge.native, "session_cwd", lambda sid: str(alias))
    bridge.native.sessions["old"] = "Conversation"
    bridge.native.archived.add("old")
    with bridge.db:
        bridge.db.execute("INSERT INTO conversation (id, folder_id, external_id, deleted_at) VALUES (9, 1, 'old', 'time')")
    bridge.run()
    if from_picker:
        assert bridge.restore(["old"]) == [{"externalId": "old", "folderId": 1, "path": str(project)}]
    else:
        bridge.native.archived.remove("old")
    bridge.run()
    assert bridge.native.archived == set()
    assert bridge.db.execute("SELECT id, folder_id, deleted_at FROM conversation").fetchall() == [(9, 1, None)]
    assert not any(route == "/import_selected_sessions" for route, _ in bridge.calls)


def test_dsh_restore_rpc_requires_same_project_and_confirmed_state(tmp_path, monkeypatch):
    rpc = DshRpcClient(tmp_path)

    @contextmanager
    def session_host(start):
        assert not start
        yield

    monkeypatch.setattr(rpc, "_session_host", session_host)
    monkeypatch.setattr(rpc, "_workspace_registry", lambda: {
        "archivedSessionIds": ["native"],
        "items": [{"path": str(tmp_path), "sessionIds": ["native"]}],
    })
    calls = []
    response = {}

    def dispatch(endpoint, body):
        calls.append((endpoint, body))
        return response

    monkeypatch.setattr(rpc, "rpc", dispatch)
    with pytest.raises(DshRpcError, match="different or ambiguous project"):
        rpc.restore_session("native", str(tmp_path / "other"))
    assert not calls
    with pytest.raises(DshRpcError, match="archive state was not confirmed"):
        rpc.restore_session("native", str(tmp_path))
    response["archivedSessionIds"] = ["other"]
    rpc.restore_session("native", str(tmp_path))
    assert calls == [("workspace/unarchiveSession", {"request": {"sessionId": "native"}})] * 2


def test_native_and_explicit_codeg_renames_sync_without_feedback(bridge):
    bridge.native.sessions["renamed"] = "Original"
    with bridge.db:
        bridge.db.execute("INSERT INTO conversation (folder_id, external_id, title) VALUES (1, 'renamed', 'Original')")
    bridge.run()
    bridge.native.sessions["renamed"] = "Native rename"
    bridge.run()
    with bridge.db:
        bridge.db.execute("UPDATE conversation SET title = 'CodeG rename', title_locked = 1")
    bridge.run()
    bridge.run()
    assert bridge.native.sessions["renamed"] == "CodeG rename"
    assert bridge.native.calls == [("rename", "renamed", "CodeG rename")]
    assert bridge.calls == [("/update_conversation_title", {"title": "Native rename", "conversationId": 1})]
    assert "CodeG rename" not in bridge.state_path.read_text(encoding="utf-8")


def test_codeg_creation_only_attaches_a_native_session_through_the_guarded_rpc(bridge):
    with bridge.db:
        bridge.db.executemany(
            "INSERT INTO conversation (folder_id, external_id, message_count) VALUES (?, ?, ?)",
            [(1, "native-codeg-created", 0), (1, "wrong-writer", 1), (1, "blank-draft", 0), (2, "different-project", 1)],
        )
    bridge.run()
    assert bridge.native.calls == [("attach", "native-codeg-created"), ("attach", "wrong-writer"), ("attach", "blank-draft")]
    assert bridge.native.sessions == {"native-codeg-created": "CodeG draft"}
    bridge.run()
    assert bridge.native.calls[-2:] == [("attach", "wrong-writer"), ("attach", "blank-draft")]
    assert bridge.calls == [("/update_conversation_title", {"conversationId": 1, "title": "CodeG draft"})]


def test_legacy_host_without_archive_state_never_reimports_tombstones(bridge):
    bridge.native.sessions["legacy"] = "Legacy"
    bridge.native.archive_capability = False
    with bridge.db:
        bridge.db.execute("INSERT INTO conversation (folder_id, external_id, deleted_at) VALUES (1, 'legacy', 'legacy')")
    bridge.run()
    assert bridge.calls == bridge.native.calls == []
    assert not bridge.state_path.exists()
