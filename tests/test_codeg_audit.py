from __future__ import annotations

from datetime import datetime
from pathlib import Path
import sqlite3
from types import SimpleNamespace

from tether.node.codeg_audit import append_codeg_audit
from tether.node.fs_service import Audit, FsService


_CREATED = "2026-05-12T10:11:12+00:00"
_TURN_TIME = "2026-05-12T10:12:13+00:00"


def test_codeg_observations_are_incremental_source_timed_and_unattributed(tmp_path: Path) -> None:
    codeg = tmp_path / "codeg.db"
    with sqlite3.connect(codeg) as db:
        db.executescript("""
            CREATE TABLE conversation (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                agent_type TEXT, source TEXT, external_id TEXT, created_at TEXT, title TEXT
            );
            CREATE TABLE token_usage_turn (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                conversation_id INTEGER, occurred_at TEXT, turn_key TEXT
            );
            CREATE TABLE tool_approval (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                conversation_id INTEGER, option_kind TEXT, origin TEXT, decided_at TEXT, secret_detail TEXT
            );
        """)
        db.executemany("INSERT INTO conversation VALUES(null,?,?,?,?,?)", [
            ("codex", None, "internal-session-id", _CREATED, "not for audit"),
            ("codex", "cli", "cli-session-id", _CREATED, "not for audit"),
            ("codex", None, None, _CREATED, "empty unlinked draft"),
            ("qoder", None, "qoder-session", _CREATED, "not for audit"),
        ])
        db.executemany("INSERT INTO token_usage_turn VALUES(null,?,?,?)", [
            (1, _TURN_TIME, "not for audit"), (2, _TURN_TIME, "not for audit"),
        ])
        db.executemany("INSERT INTO tool_approval VALUES(null,?,?,?,?,?)", [
            (4, "allow_once", "user", _TURN_TIME, "not for audit"),
            (2, "reject_once", "user", _TURN_TIME, "external CLI"),
            (4, "arbitrary text", "user", _TURN_TIME, "not an enum"),
        ])
    audit = Audit(tmp_path / "audit.jsonl", device="original-node",
                  context_provider=lambda: {"actor_id": "unrelated-viewer", "grant_id": "viewer-grant"})
    fs = FsService.__new__(FsService)
    fs.agents_runtime = SimpleNamespace(data_dir=tmp_path)
    fs.audit = audit
    fs.policy = SimpleNamespace(data={"mode": "readonly"})

    audit.add(op="read_today", path="", result="ok")
    assert fs._op_audit_list({"offset": 1})["count"] == 1
    first = fs._op_audit_list({})
    assert first["count"] == 5
    assert first["entries"][0]["op"] == "read_today"
    assert [(row["op"], row["agent"], row["result"], row["ts"]) for row in first["entries"][1:]] == [
        ("codeg_tool_permission_observed", "qoder", "allowed", datetime.fromisoformat(_TURN_TIME).timestamp()),
        ("codeg_turn_observed", "codex", "observed", datetime.fromisoformat(_TURN_TIME).timestamp()),
        ("codeg_session_observed", "qoder", "observed", datetime.fromisoformat(_CREATED).timestamp()),
        ("codeg_session_observed", "codex", "observed", datetime.fromisoformat(_CREATED).timestamp()),
    ]
    for item in first["entries"][1:]:
        assert item["phase"] == "observation" and item["path"] == ""
        assert not ({"actor_id", "grant_id", "title", "external_id", "turn_key", "secret_detail", "mode"} & item.keys())
    assert fs._op_audit_list({}) == first

    with sqlite3.connect(codeg) as db:
        db.execute("INSERT INTO token_usage_turn VALUES(null,?,?,?)", (1, _TURN_TIME, "not for audit"))
    assert fs._op_audit_list({})["count"] == 6
    assert fs._op_audit_list({})["count"] == 6

    limited = Audit(tmp_path / "audit-limited.jsonl", device="original-node", max_rows=2)
    limited.add(op="newer_node_action", path="", result="ok")
    append_codeg_audit(codeg, limited)
    assert limited.page()["count"] == 2
    assert limited.page()["entries"][0]["op"] == "newer_node_action"



def test_missing_older_codeg_schema_does_not_block_normal_audit(tmp_path: Path) -> None:
    db_path = tmp_path / "codeg.db"
    with sqlite3.connect(db_path) as db:
        db.execute("CREATE TABLE conversation (id INTEGER PRIMARY KEY)")
    audit = Audit(tmp_path / "audit.jsonl", device="original-node")
    audit.add(op="read", path="", result="ok")
    append_codeg_audit(db_path, audit)
    assert audit.page()["count"] == 1

