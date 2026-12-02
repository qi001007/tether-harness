from __future__ import annotations

import errno
import logging
import os
import sqlite3
import stat
from collections import defaultdict
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Iterator

LOG = logging.getLogger(__name__)


@contextmanager
def _exclusive_runtime(database: Path) -> Iterator[bool]:
    # CodeG v0.42.0 holds a shared lock on this file for its entire lifetime.
    # Rust locks the entire file on Windows; byte zero conflicts with that lock.
    lock_path = database.with_name(database.name + ".runtime.lock")
    with lock_path.open("a+b") as handle:
        try:
            if os.name == "nt":
                import msvcrt

                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            if exc.errno not in {errno.EACCES, errno.EAGAIN, errno.EDEADLK}:
                raise
            yield False
        else:
            yield True


def _identifier(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def _folder_references(db: sqlite3.Connection) -> set[tuple[str, str]] | None:
    references: set[tuple[str, str]] = set()
    tables = db.execute(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    )
    for (table,) in tables:
        quoted_table = _identifier(table)
        for column in db.execute(f"PRAGMA table_info({quoted_table})"):
            name = column["name"]
            if name == "folder_id" or name.endswith("_folder_id") or (table, name) == ("folder", "parent_id"):
                references.add((table, name))

        foreign_keys = db.execute(f"PRAGMA foreign_key_list({quoted_table})").fetchall()
        for key in foreign_keys:
            if key["table"].lower() != "folder":
                continue
            if key["to"] not in {None, "id"} or sum(other["id"] == key["id"] for other in foreign_keys) != 1:
                return None
            references.add((table, key["from"]))

    affected = {table for table, _ in references} | {"folder"}
    # A new trigger can mutate records outside these references on update/delete.
    if any(table in affected for (table,) in db.execute("SELECT tbl_name FROM sqlite_schema WHERE type = 'trigger'")):
        return None
    return references


def _physical_path(path: str) -> tuple[tuple[str, int, int], bool] | None:
    if not os.path.isabs(path):
        return None
    try:
        resolved = os.path.realpath(path, strict=True)
        metadata = os.stat(resolved)
        if stat.S_ISDIR(metadata.st_mode):
            normalized = os.path.normcase(resolved)
            key = normalized, metadata.st_dev, metadata.st_ino
            return key, os.path.normcase(os.path.normpath(path)) == normalized
    except OSError:
        pass
    return None


def _merge_group(
    db: sqlite3.Connection,
    aliases: dict[int, bool],
    references: set[tuple[str, str]],
    columns: set[str],
) -> int:
    # A previous group in the same transaction might have updated our parent IDs.
    placeholders = ", ".join("?" for _ in aliases)
    folders = list(db.execute(f"SELECT * FROM folder WHERE id IN ({placeholders})", tuple(aliases)))
    if not any(row["deleted_at"] is None for row in folders):
        return 0

    # Keep the ID of an already-open project when possible.
    folders.sort(
        key=lambda row: (row["deleted_at"] is not None, not row["is_open"], not aliases[row["id"]], row["id"])
    )
    survivor = folders[0]
    survivor_id = survivor["id"]
    duplicate_ids = tuple(row["id"] for row in folders[1:])
    placeholders = ", ".join("?" for _ in duplicate_ids)

    changes = {}
    canonical_path = os.path.realpath(survivor["path"], strict=True)
    if survivor["path"] != canonical_path:
        changes["path"] = canonical_path
        if "name" in columns:
            # Match CodeG's add_folder naming convention.
            changes["name"] = Path(canonical_path).name or canonical_path
    for column in ("alias", "default_agent_type", "git_branch", "group_id", "color"):
        if column not in columns:
            continue
        empty = (None, "", "inherit") if column == "color" else (None, "")
        if survivor[column] in empty:
            for row in folders[1:]:
                if row[column] not in empty:
                    changes[column] = row[column]
                    break

    if "parent_id" in columns:
        group_ids = {survivor_id, *duplicate_ids}
        parents = {
            row["parent_id"] for row in folders
            if row["parent_id"] is not None and row["parent_id"] not in group_ids
        }
        if len(parents) > 1:
            LOG.warning("CodeG folder merge skipped conflicting parent references for folder %d", survivor_id)
            return 0
        parent = next(iter(parents), None)
        if parent is not None:
            parent_chain = db.execute(
                """
                WITH RECURSIVE ancestors(id) AS (
                    SELECT ? UNION SELECT folder.parent_id
                    FROM folder JOIN ancestors ON folder.id = ancestors.id
                    WHERE folder.parent_id IS NOT NULL
                )
                SELECT id FROM ancestors
                """,
                (parent,),
            )
            if any(ancestor in group_ids for (ancestor,) in parent_chain):
                LOG.warning("CodeG folder merge skipped a parent cycle for folder %d", survivor_id)
                return 0
        if survivor["parent_id"] != parent:
            changes["parent_id"] = parent

    db.execute("SAVEPOINT codeg_folder_group")
    try:
        for table, column in sorted(references):
            table_sql, column_sql = _identifier(table), _identifier(column)
            db.execute(
                f"UPDATE {table_sql} SET {column_sql} = ? WHERE {column_sql} IN ({placeholders})",
                (survivor_id, *duplicate_ids),
            )
        # A duplicate row may still own the canonical path's unique key.
        db.execute(f"DELETE FROM folder WHERE id IN ({placeholders})", duplicate_ids)
        if changes:
            assignments = ", ".join(f"{_identifier(column)} = ?" for column in changes)
            db.execute(f"UPDATE folder SET {assignments} WHERE id = ?", (*changes.values(), survivor_id))
    except sqlite3.IntegrityError:
        # For example, two different per-folder settings rows have the same
        # unique folder key. Keep the original folders and their settings.
        db.execute("ROLLBACK TO codeg_folder_group")
        LOG.warning("CodeG folder merge skipped conflicting records for folder %d", survivor_id)
        return 0
    finally:
        db.execute("RELEASE codeg_folder_group")
    return len(duplicate_ids)


def merge_duplicate_codeg_folders(database: Path) -> int:
    """Consolidate equivalent regular project paths before starting CodeG.

    Return the number of duplicate database records merged. Leave a running
    runtime, a missing database, or an unsupported schema alone.
    """
    if not database.is_file():
        return 0
    with _exclusive_runtime(database) as acquired:
        if not acquired:
            return 0
        uri = database.absolute().as_uri() + "?mode=rw"
        with closing(sqlite3.connect(uri, uri=True, timeout=1.0)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys = ON")
            db.execute("BEGIN IMMEDIATE")
            columns = {row["name"] for row in db.execute('PRAGMA table_info("folder")')}
            if not {"id", "path", "is_open", "deleted_at"} <= columns:
                return 0
            references = _folder_references(db)
            if references is None or ("conversation", "folder_id") not in references:
                return 0
            where = "WHERE kind = 'regular'" if "kind" in columns else ""
            groups: dict[tuple[str, int, int], dict[int, bool]] = defaultdict(dict)
            for row in db.execute(f"SELECT id, path FROM folder {where} ORDER BY id"):
                physical = _physical_path(row["path"])
                if physical is not None:
                    key, direct = physical
                    groups[key][row["id"]] = direct
            return sum(
                _merge_group(db, group, references, columns)
                for group in groups.values()
                if len(group) > 1
            )
