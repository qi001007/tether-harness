"""Restart the native DSH desktop host after a plugin update.

The plugin apply schedules this detached helper with the target version. When
the running DSH loads that version in place through HMR within the grace
window, the helper exits without touching the app; otherwise it closes the
desktop app, reopens the same executable, and waits for the new host to rewrite
the surface descriptor. The Tether update status then sees a new host pid or a
matching loaded plugin version and clears restart_required.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import psutil

DETACHED = 0x00000008 | 0x00000200  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP

# Both plugin installation and in-place updates must let DSH 0.2.2+ load its own
# UI. The copies pinned by older Tether profiles break the message composer.
SHADOWED_HOST_UI_PACKAGES = (
    "dsh-client-ui-chat",
    "dsh-client-ui-conversation",
    "dsh-client-ui-sidebar-files",
    "dsh-client-ui-tool",
    "dsh-client-ui-workspace",
)


def _log(path: Path | None, message: str) -> None:
    if path is None:
        return
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as handle:
            handle.write(time.strftime("[%Y-%m-%d %H:%M:%S] ") + message + "\n")
    except OSError:
        pass


def _descriptor(path: Path) -> dict[str, Any] | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _loaded_plugin_version(path: Path) -> str | None:
    data = _descriptor(path) or {}
    version = data.get("plugin_version")
    pid = data.get("pid")
    if not isinstance(version, str) or not version or type(pid) is not int:
        return None
    try:
        if not psutil.pid_exists(pid):
            return None
    except (OSError, ValueError):
        return None
    return version


def _wait_for_loaded_plugin(path: Path, expected: str, seconds: float) -> bool:
    """Wait for the running DSH host to publish the updated plugin version."""
    deadline = time.time() + max(0.0, seconds)
    while time.time() < deadline:
        if _loaded_plugin_version(path) == expected:
            return True
        time.sleep(0.25)
    return False


def _host_pid(path: Path) -> int | None:
    data = _descriptor(path) or {}
    pid = data.get("pid")
    if type(pid) is not int or not 0 < pid <= 2_147_483_647:
        return None
    try:
        if not psutil.pid_exists(pid):
            return None
    except (OSError, ValueError):
        return None
    return pid


def _find_host(home: Path) -> psutil.Process | None:
    from ..updates import _scan_dsh_host_pid

    pid = _scan_dsh_host_pid(home)
    try:
        return psutil.Process(pid) if pid else None
    except (psutil.Error, OSError):
        return None


def _root_of(process: psutil.Process) -> psutil.Process:
    root = process
    seen = set()
    while True:
        try:
            parent = root.parent()
        except (psutil.Error, OSError):
            break
        if parent is None or parent.pid in seen:
            break
        try:
            same_exe = parent.exe() == root.exe()
        except (psutil.Error, OSError):
            same_exe = False
        if not same_exe:
            break
        seen.add(parent.pid)
        root = parent
    return root


def _stop_tree(root: psutil.Process) -> None:
    try:
        children = root.children(recursive=True)
    except (psutil.Error, OSError):
        children = []
    for process in children + [root]:
        try:
            process.kill()
        except (psutil.Error, OSError):
            pass
    try:
        psutil.wait_procs(children + [root], timeout=10)
    except (psutil.Error, OSError):
        pass


def _launch(exe: str, dsh_home: Path | None = None) -> subprocess.Popen[Any]:
    env = dict(os.environ)
    # The helper can inherit this from a Node launcher; Electron then runs as a
    # plain Node process instead of starting the DSH window.
    env.pop("ELECTRON_RUN_AS_NODE", None)
    # The installed DSH may use a non-default profile (for example a bundled
    # D:\DeepSeek Harness\.dsh). Launch it with that exact home, not the
    # per-user default, so the Tether plugin and descriptor stay visible.
    env.pop("TETHER_NATIVE_DSH_HOME", None)
    if dsh_home is not None:
        env["DSH_HOME"] = str(dsh_home)
    else:
        env.pop("DSH_HOME", None)
    kwargs: dict[str, Any] = {
        "cwd": str(Path(exe).parent),
        "env": env,
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "close_fds": True,
    }
    if os.name == "nt":
        kwargs["creationflags"] = DETACHED | getattr(subprocess, "CREATE_NO_WINDOW", 0)
    else:
        kwargs["start_new_session"] = True
    return subprocess.Popen([exe], **kwargs)


def restart(descriptor: Path, log: Path | None, *, delay: float = 1.5, wait: float = 60.0,
            host_pid: int | None = None, dsh_home: Path | None = None,
            expect_plugin_version: str = "") -> int:
    if expect_plugin_version:
        if _wait_for_loaded_plugin(descriptor, expect_plugin_version, delay):
            _log(log, f"plugin {expect_plugin_version} loaded in place; no DSH restart")
            return 0
    else:
        time.sleep(max(0.0, delay))
    before = _host_pid(descriptor)
    if host_pid and before and before != host_pid:
        _log(log, "DSH host changed while waiting; leaving the new host untouched")
        return 0
    host = None
    if before is not None:
        try:
            host = psutil.Process(before)
        except (psutil.Error, OSError):
            host = None
    if host is None and host_pid:
        try:
            host = psutil.Process(host_pid)
        except (psutil.Error, OSError):
            host = None
    if host is None and not host_pid:
        host = _find_host(dsh_home or descriptor.parent.parent.parent)
    if host is None:
        _log(log, "no DSH host process found; leaving the plugin pending")
        return 1
    try:
        root = _root_of(host)
        exe = root.exe()
    except (psutil.Error, OSError):
        _log(log, "could not resolve the DSH executable")
        return 1
    if not exe.lower().endswith("deepseek harness.exe"):
        _log(log, f"refusing to restart unexpected executable: {exe}")
        return 1
    _log(log, f"stopping DSH (host={host.pid} root={root.pid})")
    _stop_tree(root)
    deadline = time.time() + max(5.0, wait)
    launches = 0
    last_launch = 0.0
    while time.time() < deadline:
        if launches < 2 and (launches == 0 or time.time() - last_launch >= 20.0):
            if launches:
                _log(log, "no new descriptor yet; relaunching DSH")
            try:
                _launch(exe, dsh_home)
                launches += 1
                last_launch = time.time()
            except OSError as exc:
                _log(log, f"relaunch failed: {exc}")
        time.sleep(1.0)
        current = _host_pid(descriptor)
        if current is not None and current != before:
            _log(log, f"DSH restarted (host={current})")
            return 0
    _log(log, "timed out waiting for the new DSH host descriptor")
    return 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Restart the native DSH desktop host")
    parser.add_argument("--descriptor", required=True)
    parser.add_argument("--log", default="")
    parser.add_argument("--delay", type=float, default=1.5)
    parser.add_argument("--wait", type=float, default=60.0)
    parser.add_argument("--host-pid", type=int, default=0)
    parser.add_argument("--dsh-home", default="")
    parser.add_argument("--expect-plugin-version", default="")
    args = parser.parse_args(argv)
    return restart(Path(args.descriptor), Path(args.log) if args.log else None,
                   delay=args.delay, wait=args.wait, host_pid=args.host_pid or None,
                   dsh_home=Path(args.dsh_home) if args.dsh_home else None,
                   expect_plugin_version=args.expect_plugin_version)


if __name__ == "__main__":
    sys.exit(main())
