"""Regression checks ensuring Windows Node processes never pop console windows."""

from __future__ import annotations

import ast
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parent.parent
NODE_DIR = ROOT / "tether" / "node"

# Files that only run on POSIX / Linux or Linux-only management paths.
LINUX_ONLY_FILES = {
    "debian_package_update.py",
    "dsh_web_run.py",
    "memory_guard.py",
}


def _function_assigns_creationflags(func_node: ast.AST) -> bool:
    for node in ast.walk(func_node):
        if isinstance(node, ast.Subscript):
            sl = node.slice
            if isinstance(sl, ast.Constant) and sl.value == "creationflags":
                return True
    return False


def _is_subprocess_call(node: ast.Call) -> bool:
    func = node.func
    return (
        isinstance(func, ast.Attribute)
        and isinstance(func.value, ast.Name)
        and func.value.id == "subprocess"
        and func.attr in {"run", "Popen"}
    )


class TestWindowsNoConsole(unittest.TestCase):
    def test_windows_subprocess_calls_specify_creationflags(self) -> None:
        violations: list[str] = []
        for path in sorted(NODE_DIR.glob("*.py")):
            if path.name in LINUX_ONLY_FILES:
                continue
            tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
            for func in ast.walk(tree):
                if not isinstance(func, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    continue
                func_sets_flag = _function_assigns_creationflags(func)
                for node in ast.walk(func):
                    if not isinstance(node, ast.Call) or not _is_subprocess_call(node):
                        continue
                    # terminal.py line ~509 sits inside POSIX openpty/termios branch.
                    if path.name == "terminal.py" and func.name == "_start_pty":
                        if any(
                            isinstance(kw.value, ast.Name) and kw.value.id == "pty_command"
                            for kw in [ast.keyword(arg=None, value=a) for a in node.args]
                        ) or (
                            node.args
                            and isinstance(node.args[0], ast.Name)
                            and node.args[0].id == "pty_command"
                        ):
                            continue
                    has_kw = any(kw.arg == "creationflags" for kw in node.keywords)
                    has_kwargs_unpack = any(kw.arg is None for kw in node.keywords)
                    if not has_kw and not (has_kwargs_unpack and func_sets_flag):
                        violations.append(f"{path.name}:{node.lineno} in {func.name}()")
        self.assertEqual(violations, [], f"Missing CREATE_NO_WINDOW flags: {violations}")

    def test_windows_release_workflows_build_gui_subsystem_tether_python(self) -> None:
        for rel in (
            ".github/workflows/release-matrix.yml",
            ".github/workflows/tether-desktop-candidate.yml",
        ):
            text = (ROOT / rel).read_text(encoding="utf-8")
            self.assertIn("--collect-all winpty --noconsole", text, rel)


if __name__ == "__main__":
    unittest.main()
