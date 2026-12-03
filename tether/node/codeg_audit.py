"""Project a bounded amount of trusted CodeG history metadata into Node audit."""

from __future__ import annotations

import sqlite3
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .fs_service import Audit

_BATCH = 64
_AGENTS = frozenset({
    "antigravity", "claude_code", "cline", "code_buddy", "codex", "command_code",
    "cursor", "deepseek", "gemini", "grok", "hermes", "kimi_code", "kiro",
    "minimax_code", "open_claw", "open_code", "pi", "qoder", "trae", "zcode",
})
_STREAMS = (
    ("conversation", "codeg_session_observed", """
        SELECT id, agent_type, source, external_id IS NOT NULL AND external_id != '', created_at, 'observed'
        FROM conversation WHERE id > ? ORDER BY id LIMIT ?
    """),
    ("token_usage_turn", "codeg_turn_observed", """
        SELECT t.id, c.agent_type, c.source, c.id IS NOT NULL, t.occurred_at, 'observed'
        FROM token_usage_turn t LEFT JOIN conversation c ON c.id=t.conversation_id
        WHERE t.id > ? ORDER BY t.id LIMIT ?
    """),
    ("tool_approval", "codeg_tool_permission_observed", """
        SELECT a.id, c.agent_type, c.source, a.origin = 'user', a.decided_at,
            CASE
                WHEN a.option_kind IN ('allow_once', 'allow_always') THEN 'allowed'
                WHEN a.option_kind IN ('reject_once', 'reject_always') THEN 'denied'
            END
        FROM tool_approval a LEFT JOIN conversation c ON c.id=a.conversation_id
        WHERE a.id > ? ORDER BY a.id LIMIT ?
    """),
)


def append_codeg_audit(db_path: Path, audit: Audit) -> None:
    """Observe indexed conversations/turn entries, without asserting they succeeded.

    Only the local CodeG-owned database contributes data. Keep the audit cursor
    in the audit transaction and never attribute a history row to its viewer.
    """
    try:
        info = db_path.stat()
        source_id = f"{info.st_dev}:{info.st_ino}"
        with closing(sqlite3.connect(db_path.as_uri() + "?mode=ro", uri=True, timeout=0.2)) as source:
            tables = {row[0] for row in source.execute(
                "SELECT name FROM sqlite_schema WHERE name IN ('conversation','token_usage_turn','tool_approval')"
            )}
            if "conversation" not in tables:
                return
            with audit._connect() as node:
                node.execute("BEGIN IMMEDIATE")
                node.execute("""
                    CREATE TABLE IF NOT EXISTS codeg_audit_cursor (
                        stream TEXT PRIMARY KEY, source_id TEXT NOT NULL, last_id INTEGER NOT NULL
                    )
                """)
                inserted = False
                for table, op, statement in _STREAMS:
                    if table not in tables:
                        continue
                    cursor = node.execute(
                        "SELECT last_id FROM codeg_audit_cursor WHERE stream=? AND source_id=?",
                        (table, source_id),
                    ).fetchone()
                    if cursor is None:
                        latest = source.execute(f"SELECT coalesce(max(id), 0) FROM {table}").fetchone()[0]
                        last_id = max(0, latest - _BATCH)
                    else:
                        last_id = cursor[0]
                    rows = source.execute(statement, (last_id, _BATCH)).fetchall()
                    if not rows:
                        continue
                    for _, agent, origin, observed, happened_at, result in rows:
                        # Old CodeG entries do not fully distinguish imports.
                        # Observe records only, excluding every explicit external source.
                        if agent in _AGENTS and origin is None and observed and result:
                            try:
                                occurred_at = datetime.fromisoformat(happened_at)
                                if occurred_at.tzinfo is None:
                                    continue
                                stamp = occurred_at.timestamp()
                            except (ValueError, TypeError, OverflowError, OSError):
                                continue
                            if stamp <= 0:
                                continue
                            audit._insert(node, {
                                "ts": stamp, "op": op, "path": "", "phase": "observation",
                                "result": result, "agent": agent, "service": "codeg",
                                "source": "codeg_metadata",
                            })
                            inserted = True
                    node.execute("""
                        INSERT INTO codeg_audit_cursor (stream, source_id, last_id) VALUES (?, ?, ?)
                        ON CONFLICT (stream) DO UPDATE SET source_id=excluded.source_id, last_id=excluded.last_id
                    """, (table, source_id, rows[-1][0]))
                if inserted:
                    audit._prune(node)
    except (OSError, sqlite3.Error):
        # A stopped CodeG, locked database, or older schema must not hide the
        # existing Node audit. An incomplete import has no committed cursor.
        return
