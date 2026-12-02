"""Project locations for terminal sessions owned by this Node and CodeG."""

from contextlib import closing
from pathlib import Path
import re
import sqlite3
from typing import Any, Callable


def project_terminal_index(
    data_dir: Path, args: dict[str, Any], stop_node_terminal: Callable[[str], None],
) -> dict[str, Any]:
    action = args.get("action")
    terminal_id = args.get("terminal_id")
    if action == "list" and args.keys() == {"action"}:
        pass
    elif action in ("put", "remove", "stop") and isinstance(terminal_id, str) and (
        re.fullmatch(r"tether-tab-[A-Za-z0-9_-]{1,100}|[0-9a-f]{24}", terminal_id)
    ):
        if action in ("remove", "stop") and args.keys() != {"action", "terminal_id"}:
            raise ValueError("invalid terminal index removal")
        if action == "put":
            folder_id, title, kind = args.get("folder_id"), args.get("title"), args.get("kind")
            if (args.keys() != {"action", "terminal_id", "folder_id", "title", "kind"}
                    or type(folder_id) is not int or not 0 < folder_id <= 2**53 - 1
                    or not isinstance(title, str) or not 0 < len(title) <= 240 or not title.isprintable()
                    or kind not in (("pty",) if terminal_id.startswith("tether-tab-") else ("herdr", "node-pty"))):
                raise ValueError("invalid project terminal")
    else:
        raise ValueError("invalid terminal index request")

    with closing(sqlite3.connect(data_dir / "project-terminals.sqlite3", timeout=5)) as db, db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS project_terminal (
                terminal_id TEXT PRIMARY KEY,
                folder_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                kind TEXT NOT NULL
            )
        """)
        if action == "list":
            db.row_factory = sqlite3.Row
            rows = db.execute("""
                SELECT terminal_id, folder_id, title, kind
                FROM project_terminal ORDER BY rowid DESC
            """)
            return {"terminals": [dict(row) for row in rows]}
        if action == "stop":
            row = db.execute("SELECT kind FROM project_terminal WHERE terminal_id = ?", (terminal_id,)).fetchone()
            if row is not None:
                if row[0] != "node-pty":
                    raise ValueError("terminal is not a project Node CLI session")
                stop_node_terminal(terminal_id)
                db.execute("DELETE FROM project_terminal WHERE terminal_id = ?", (terminal_id,))
        elif action == "remove":
            db.execute("DELETE FROM project_terminal WHERE terminal_id = ?", (terminal_id,))
        else:
            saved = db.execute("""
                INSERT INTO project_terminal (terminal_id, folder_id, title, kind)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(terminal_id) DO UPDATE SET title = excluded.title
                  WHERE project_terminal.folder_id = excluded.folder_id
                    AND project_terminal.kind = excluded.kind
            """, (terminal_id, folder_id, title, kind))
            if not saved.rowcount:
                raise ValueError("terminal already belongs to another project")
        return {"terminal_id": terminal_id}
