from __future__ import annotations

import os
import sqlite3
import subprocess
from contextlib import closing
from pathlib import Path

from tether.node.codeg_folder_merge import _exclusive_runtime, merge_duplicate_codeg_folders


def _alias(link: Path, target: Path) -> None:
    if os.name == "nt":
        subprocess.run(
            ["cmd.exe", "/d", "/c", "mklink", "/j", str(link), str(target)],
            check=True,
            capture_output=True,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
    else:
        link.symlink_to(target, target_is_directory=True)


def _create_database(database: Path, *, modern: bool = True) -> None:
    with closing(sqlite3.connect(database)) as db, db:
        db.executescript(
            """
            CREATE TABLE folder (
                id INTEGER PRIMARY KEY, path TEXT UNIQUE NOT NULL,
                deleted_at TEXT, is_open INTEGER NOT NULL
            );
            CREATE TABLE conversation (
                id INTEGER PRIMARY KEY, folder_id INTEGER NOT NULL REFERENCES folder(id) ON DELETE CASCADE,
                external_id TEXT, deleted_at TEXT
            );
            """
        )
        if modern:
            db.executescript(
                """
                ALTER TABLE folder ADD COLUMN kind TEXT NOT NULL DEFAULT 'regular';
                ALTER TABLE folder ADD COLUMN alias TEXT;
                ALTER TABLE folder ADD COLUMN parent_id INTEGER;
                CREATE TABLE opened_tab (
                    id INTEGER PRIMARY KEY, folder_id INTEGER REFERENCES folder(id) ON DELETE CASCADE,
                    conversation_id INTEGER REFERENCES conversation(id) ON DELETE CASCADE
                );
                CREATE TABLE automation (id INTEGER PRIMARY KEY, root_folder_id INTEGER);
                CREATE TABLE work_task (
                    id INTEGER PRIMARY KEY, folder_id INTEGER, worktree_folder_id INTEGER
                );
                CREATE TABLE work_task_settings (id INTEGER PRIMARY KEY, folder_id INTEGER UNIQUE, config TEXT);
                CREATE TABLE canvas_node (id INTEGER PRIMARY KEY, owner INTEGER REFERENCES folder(id) ON DELETE CASCADE);
                CREATE TABLE message (id INTEGER PRIMARY KEY, conversation_id INTEGER REFERENCES conversation(id) ON DELETE CASCADE);
                """
            )


def test_merge_live_closed_and_deleted_aliases_under_parent_junction(tmp_path):
    root = tmp_path / "data"
    root.mkdir()
    project = root / "project"
    project.mkdir()
    (project / "keep.py").write_text("keep\n", encoding="utf-8")
    parent_alias = tmp_path / "junction"
    _alias(parent_alias, root)
    direct_alias = tmp_path / "old"
    _alias(direct_alias, project)
    worktree = root / "worktree"
    worktree.mkdir()

    database = tmp_path / "codeg.db"
    _create_database(database)
    with closing(sqlite3.connect(database)) as db, db:
        db.executemany(
            "INSERT INTO folder VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
                (1, str(project), None, 0, "regular", "Assigned name", None),
                (2, str(parent_alias / "project"), None, 1, "regular", None, None),
                (3, str(direct_alias), "old deletion", 0, "regular", "Old alias", None),
                (4, str(worktree), None, 1, "regular", None, 3),
                (5, str(tmp_path / "gone"), "other deletion", 1, "regular", None, None),
                (6, str(project) + os.path.sep, None, 0, "chat", None, None),
            ],
        )
        db.execute("ALTER TABLE folder ADD COLUMN name TEXT")
        db.execute("UPDATE folder SET name = 'old display path' WHERE id = 2")
        db.executemany(
            "INSERT INTO conversation VALUES (?, ?, ?, ?)",
            [(1, 1, "direct", None), (2, 2, "current", None), (3, 3, "deleted-alias", "conversation deleted"),
             (4, 5, "unrelated", None), (5, 6, "chat", None)],
        )
        db.executescript(
            """
            INSERT INTO message VALUES (1, 1), (2, 2), (3, 3);
            INSERT INTO opened_tab VALUES (1, 1, 1), (2, 3, 3);
            INSERT INTO automation VALUES (1, 1);
            INSERT INTO work_task VALUES (1, 1, 3);
            INSERT INTO canvas_node VALUES (1, 3);
            """
        )

    assert merge_duplicate_codeg_folders(database) == 2
    assert merge_duplicate_codeg_folders(database) == 0
    with closing(sqlite3.connect(database)) as db:
        assert db.execute("SELECT id, is_open, deleted_at FROM folder ORDER BY id").fetchall() == [
            (2, 1, None), (4, 1, None), (5, 1, "other deletion"), (6, 0, None)
        ]
        assert db.execute("SELECT path, name, alias FROM folder WHERE id = 2").fetchone() == (
            str(project), project.name, "Assigned name"
        )
        assert db.execute("SELECT parent_id FROM folder WHERE id = 4").fetchone() == (2,)
        assert db.execute("SELECT * FROM conversation ORDER BY id").fetchall() == [
            (1, 2, "direct", None), (2, 2, "current", None), (3, 2, "deleted-alias", "conversation deleted"),
            (4, 5, "unrelated", None), (5, 6, "chat", None),
        ]
        assert db.execute("SELECT * FROM message ORDER BY id").fetchall() == [(1, 1), (2, 2), (3, 3)]
        assert db.execute("SELECT * FROM opened_tab ORDER BY id").fetchall() == [(1, 2, 1), (2, 2, 3)]
        assert db.execute("SELECT * FROM automation").fetchone() == (1, 2)
        assert db.execute("SELECT * FROM work_task").fetchone() == (1, 2, 2)
        assert db.execute("SELECT * FROM canvas_node").fetchone() == (1, 2)
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
    assert parent_alias.is_dir() and direct_alias.is_dir()
    assert (project / "keep.py").read_text(encoding="utf-8") == "keep\n"


def test_merge_does_not_open_closed_folder_or_revive_deleted_project(tmp_path):
    project = tmp_path / "closed"
    project.mkdir()
    deleted = tmp_path / "deleted"
    deleted.mkdir()
    database = tmp_path / "codeg.db"
    _create_database(database, modern=False)
    with closing(sqlite3.connect(database)) as db, db:
        db.executemany(
            "INSERT INTO folder VALUES (?, ?, ?, ?)",
            [
                (1, str(project), None, 0),
                (2, str(project) + os.path.sep, "obsolete", 1),
                (3, str(deleted), "removed", 0),
                (4, str(deleted) + os.path.sep, "removed again", 1),
            ],
        )
        db.execute("INSERT INTO conversation VALUES (1, 2, 'history', NULL)")

    assert merge_duplicate_codeg_folders(database) == 1
    with closing(sqlite3.connect(database)) as db:
        assert db.execute("SELECT id, deleted_at, is_open FROM folder ORDER BY id").fetchall() == [
            (1, None, 0), (3, "removed", 0), (4, "removed again", 1)
        ]
        assert db.execute("SELECT folder_id FROM conversation").fetchone() == (1,)


def test_conflicting_records_preserve_entire_duplicate_group(tmp_path):
    project = tmp_path / "project"
    project.mkdir()
    database = tmp_path / "codeg.db"
    _create_database(database)
    with closing(sqlite3.connect(database)) as db, db:
        db.executemany(
            "INSERT INTO folder (id, path, is_open) VALUES (?, ?, 1)",
            [(1, str(project)), (2, str(project) + os.path.sep)],
        )
        db.executescript(
            """
            INSERT INTO conversation VALUES (7, 2, 'history', NULL);
            INSERT INTO work_task_settings VALUES (1, 1, 'first'), (2, 2, 'second');
            """
        )

    assert merge_duplicate_codeg_folders(database) == 0
    with closing(sqlite3.connect(database)) as db:
        assert db.execute("SELECT id FROM folder ORDER BY id").fetchall() == [(1,), (2,)]
        assert db.execute("SELECT folder_id FROM conversation").fetchone() == (2,)
        assert db.execute("SELECT folder_id, config FROM work_task_settings ORDER BY id").fetchall() == [
            (1, "first"), (2, "second")
        ]


def test_busy_runtime_lock_blocks_merge_until_released(tmp_path):
    project = tmp_path / "project"
    project.mkdir()
    database = tmp_path / "codeg.db"
    _create_database(database)
    with closing(sqlite3.connect(database)) as db, db:
        db.executemany(
            "INSERT INTO folder (id, path, is_open) VALUES (?, ?, 1)",
            [(1, str(project)), (2, str(project) + os.path.sep)],
        )
    with _exclusive_runtime(database) as acquired:
        assert acquired
        assert merge_duplicate_codeg_folders(database) == 0
    assert merge_duplicate_codeg_folders(database) == 1


def test_worktree_merge_uses_parent_ids_already_reassigned_in_transaction(tmp_path):
    project = tmp_path / "project"
    project.mkdir()
    worktree = tmp_path / "worktree"
    worktree.mkdir()
    database = tmp_path / "codeg.db"
    _create_database(database)
    with closing(sqlite3.connect(database)) as db, db:
        db.executemany(
            "INSERT INTO folder (id, path, is_open, parent_id) VALUES (?, ?, 1, ?)",
            [(1, str(project), None), (2, str(project) + os.path.sep, None),
             (3, str(worktree), 2), (4, str(worktree) + os.path.sep, 1)],
        )

    assert merge_duplicate_codeg_folders(database) == 2
    with closing(sqlite3.connect(database)) as db:
        assert db.execute("SELECT id, parent_id FROM folder ORDER BY id").fetchall() == [(1, None), (3, 1)]


def test_no_database_does_not_create_files(tmp_path):
    assert merge_duplicate_codeg_folders(tmp_path / "codeg.db") == 0
    assert list(tmp_path.iterdir()) == []
