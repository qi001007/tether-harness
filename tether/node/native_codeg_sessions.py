"""Present native DSH sessions through the embedded CodeG conversation panel."""
from __future__ import annotations

import sqlite3
import time
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from .dsh_rpc import DshRpcError


def index_draft(db_path: Path, folder_id: int, project: str, sid: str, notify) -> int:
    # The stock importer cannot discover an empty transcript. Only index its
    # identity here. DSH owns both the session and every message in it.
    now = datetime.now(timezone.utc).isoformat()
    with closing(sqlite3.connect(db_path.as_uri() + "?mode=rw", uri=True)) as db, db:
        db.execute("""
            INSERT INTO conversation
                (folder_id, agent_type, external_id, source, status, created_at, updated_at)
            SELECT id, 'deepseek', ?, 'dsh-native', 'pending_review', ?, ?
            FROM folder WHERE id = ? AND path = ? AND deleted_at IS NULL AND is_open = 1
            ON CONFLICT(external_id, agent_type) DO NOTHING
        """, (sid, now, now, folder_id, project))
        row = db.execute("""
            SELECT id, status FROM conversation WHERE folder_id = ? AND external_id = ?
            AND agent_type = 'deepseek' AND parent_id IS NULL AND deleted_at IS NULL
        """, (folder_id, sid)).fetchone()
    if not row:
        raise DshRpcError("Native draft project changed", "session/not-found")
    try:
        notify("update_conversation_status", {"conversationId": row[0], "status": row[1]})
    except OSError:
        # The durable link is already committed. A subsequent sidebar refresh
        # can recover a missed notification without creating another session.
        pass
    return row[0]


def _prepare_structured_session(rpc, codeg, project: str):
    workspace = rpc.rpc("workspace/create", {"request": {"path": project}})["workspace"]
    connection = codeg("acp_connect", {"agentType": "deepseek", "workingDir": project})
    try:
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            snapshot = codeg("acp_get_session_snapshot", {"connectionId": connection}) or {}
            if snapshot.get("status") in ("disconnected", "error"):
                break
            sid = snapshot.get("external_id")
            if sid and snapshot.get("status") == "connected":
                rpc.workspace_registration(sid, project, attach_to=workspace["workspaceId"], allow_draft=True)
                return {"sessionId": sid, "projectPath": project, "workspaceId": workspace["workspaceId"]}
            time.sleep(0.15)
        raise DshRpcError("DeepSeek 未能建立结构化会话", "session/not-ready")
    finally:
        codeg("acp_disconnect", {"connectionId": connection})


def dispatch_native_dsh(rpc, db_path: Path, codeg, command: str, args: dict):
    if command == "native_dsh_capabilities":
        return rpc.native_capabilities()
    create = command in {"native_dsh_create", "native_dsh_prepare"}
    if not create and command not in {"native_dsh_history", "native_dsh_prompt",
                       "native_dsh_archive", "native_dsh_settings", "native_dsh_fork"}:
        raise DshRpcError("Unknown native conversation action", "bad_args")
    cid, fid = args.get("conversationId"), args.get("folderId")
    with closing(sqlite3.connect(db_path.as_uri() + "?mode=ro", uri=True)) as db:
        if cid is None and (create or command == "native_dsh_settings") and type(fid) is int:
            folder = db.execute("SELECT path FROM folder WHERE id=? AND deleted_at IS NULL AND is_open=1",
                                (fid,)).fetchone()
            if not folder:
                raise DshRpcError("Project is no longer open", "session/not-found")
            project = folder[0]
        else:
            if type(cid) is not int or create:
                raise DshRpcError("Expected a conversation ID", "bad_args")
            row = db.execute("""
                SELECT c.external_id, f.path, c.deleted_at, f.id FROM conversation c
                JOIN folder f ON c.folder_id=f.id WHERE c.id=? AND c.parent_id IS NULL
                AND c.agent_type='deepseek' AND f.deleted_at IS NULL AND f.is_open=1
            """, (cid,)).fetchone()
            if not row or not row[0] or (fid is not None and (type(fid) is not int or fid != row[3])):
                raise DshRpcError("Native session is not in this project", "session/not-found")
            sid, project, deleted, source_folder_id = row
            if deleted:
                if command == "native_dsh_history":
                    return {"sessionId": sid, "cursor": args.get("afterSeq", -1), "turns": None, "archived": True}
                raise DshRpcError("Native DSH session is archived", "session/archived")

    if create:
        session = (_prepare_structured_session(rpc, codeg, project)
                   if command == "native_dsh_prepare" else rpc.create(project))
        cid = index_draft(db_path, fid, project, session["sessionId"], codeg)
        return {"session": session, "conversationId": cid, "warning": None}
    if command == "native_dsh_history":
        cursor = args.get("afterSeq", -1)
        changes = rpc.changes(sid, project, cursor)
        turns = None
        if not changes.get("archived") and (cursor == -1 or changes["cursor"] != cursor):
            history = codeg("get_conversation", {"agentType": "deepseek", "conversationId": sid})
            turns = history["turns"]
        plan = (changes.get("projections") or {}).get("values", {}).get("plan")
        return {"sessionId": sid, "cursor": changes["cursor"], "turns": turns,
                "planActive": plan.get("active") if isinstance(plan, dict) else None,
                "archived": bool(changes.get("archived"))}
    if command == "native_dsh_archive":
        rpc.archive_session(sid, project)
        return {"sessionId": sid}
    if command == "native_dsh_fork":
        turn_id = args.get("turnId")
        if not isinstance(turn_id, str) or not turn_id.strip() or len(turn_id) > 256:
            raise DshRpcError("Expected a persisted CodeG reply", "bad_args")
        history = codeg("get_conversation", {"agentType": "deepseek", "conversationId": sid})
        turns = history.get("turns") if isinstance(history, dict) else None
        if not isinstance(turns, list):
            raise DshRpcError("CodeG conversation history is unavailable", "bad_response")
        turn = next((item for item in turns if item.get("id") == turn_id and item.get("role") == "assistant"), {})
        message_id = turn.get("agent_message_id")
        if not message_id:
            raise DshRpcError("The selected reply is not yet available in DSH history", "session/fork-unavailable")
        session = rpc.fork_at_message(sid, project, message_id)
        child_id = index_draft(db_path, source_folder_id, project, session["sessionId"], codeg)
        return {"session": session, "conversationId": child_id}
    if cid is None:
        return rpc.model_catalog(project)
    with rpc.project_session(sid, project):
        if command == "native_dsh_prompt":
            return rpc.prompt(sid, args.get("text"), request_id=args.get("requestId"))
        if "selection" in args:
            return rpc.select_session_model(sid, args["selection"])
        if "planActive" in args:
            return rpc.set_session_plan(sid, args["planActive"])
        return rpc.session_settings(sid)
