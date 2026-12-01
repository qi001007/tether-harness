import json
import sys
import tempfile
import unittest
from pathlib import Path

from tether.node import project_sync


class ProjectPathTests(unittest.TestCase):
    @unittest.skipUnless(sys.platform == "win32", "Windows drive case folding")
    def test_normalizes_case_and_slashes(self):
        self.assertEqual(
            project_sync.normalize_project_path("D:/TetherWorkSpaces/Demo/"),
            project_sync.normalize_project_path("d:\\tetherworkspaces\\demo")
        )


class DshWorkspacePathsTests(unittest.TestCase):
    def test_reads_workspace_registry(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            storages = home / "storages"
            storages.mkdir(parents=True)
            (storages / "workspace.json").write_text(json.dumps({
                "tables": {"workspaces": {
                    "a": {"path": "D:\\TetherWorkspaces\\demo", "title": "demo"}
                }}
            }), encoding="utf-8")
            has_file, by_key, raw_paths = project_sync._dsh_workspaces(home)
            self.assertTrue(has_file)
            self.assertEqual(len(by_key), 1)
            self.assertEqual(next(iter(by_key.values()))["path"], "D:\\TetherWorkspaces\\demo")
            self.assertEqual(raw_paths, {project_sync._raw_norm_path("D:\\TetherWorkspaces\\demo")})


class CodegFolderTests(unittest.TestCase):
    def test_filters_chat_and_deleted(self):
        original = project_sync._post_codeg
        def post_codeg(port, token, route, body):
            if route == "/list_open_folder_details":
                return [{"path": str(Path(tempfile.gettempdir()) / "codeg-open"), "kind": "regular"}]
            return [
                {"path": str(Path(tempfile.gettempdir()) / "codeg-open"), "kind": "regular"},
                {"path": str(Path(tempfile.gettempdir()) / "codeg-chat"), "kind": "chat"},
                {"path": str(Path(tempfile.gettempdir()) / "codeg-deleted"), "deletedAt": "2026-01-01"},
            ]
        project_sync._post_codeg = post_codeg
        try:
            open_by_key, duplicate_open, valid_all = project_sync._codeg_folders(18899, "t")
        finally:
            project_sync._post_codeg = original
        self.assertEqual(list(open_by_key.values())[0]["path"], str(Path(tempfile.gettempdir()) / "codeg-open"))
        self.assertEqual(duplicate_open, [])
        self.assertEqual([item["path"] for item in valid_all], [str(Path(tempfile.gettempdir()) / "codeg-open")])


if __name__ == "__main__":
    unittest.main()
