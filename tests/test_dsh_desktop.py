from __future__ import annotations

import sys
import base64
import hashlib
import json
import struct
from pathlib import Path
from types import SimpleNamespace

import pytest

from tether.node import dsh_desktop
from tether.node.dsh_desktop import DshDesktop, DshError, _parse_feed
from tether.node.fs_service import FsService


FEED = """version: 0.2.1-rc.5
files:
  - url: >-
      https://download.deepseek.com/dsh-desk/bin/win-x64/deepseek-harness-0.2.1-rc.5-win-x64.exe
    sha512: >-
      gu2dH+aTr678c0P8DGAH/h4B1GaWfQIjpsPrLjl/ukLrQIh6DLVq/MhX4FZvJ8o1GCMocOhix6XbLa6KmtjXXg==
    size: 289408544
path: >-
  https://download.deepseek.com/dsh-desk/bin/win-x64/deepseek-harness-0.2.1-rc.5-win-x64.exe
sha512: >-
  gu2dH+aTr678c0P8DGAH/h4B1GaWfQIjpsPrLjl/ukLrQIh6DLVq/MhX4FZvJ8o1GCMocOhix6XbLa6KmtjXXg==
"""


def test_electron_nightly_feed_is_parsed():
    feed = _parse_feed(FEED)
    assert feed["version"] == "0.2.1-rc.5"
    assert feed["url"].endswith("deepseek-harness-0.2.1-rc.5-win-x64.exe")
    assert feed["size"] == 289408544


def test_status_reports_an_installed_app_from_the_env_override(tmp_path, monkeypatch):
    exe = tmp_path / "DeepSeek Harness.exe"
    exe.write_bytes(b"MZ")
    monkeypatch.setenv("TETHER_DSH_EXE", str(exe))
    monkeypatch.setattr(dsh_desktop, "_registry_info", lambda: {})
    monkeypatch.setattr(DshDesktop, "_running", lambda self, path: (False, 0))
    desktop = DshDesktop(tmp_path / "data", dsh_home=tmp_path / "home")
    status = desktop.status()
    assert status["installed"] is True
    assert status["running"] is False
    assert status["exe"] == str(exe)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows detached process flags")
def test_start_uses_a_windowless_detached_process(tmp_path, monkeypatch):
    exe = tmp_path / "DeepSeek Harness.exe"
    exe.write_bytes(b"MZ")
    monkeypatch.setenv("TETHER_DSH_EXE", str(exe))
    monkeypatch.setenv("DSH_HOME", str(tmp_path / "test-home"))
    monkeypatch.setenv("TETHER_NATIVE_DSH_HOME", str(tmp_path / "test-home"))
    monkeypatch.setenv("ELECTRON_RUN_AS_NODE", "1")
    monkeypatch.setattr(dsh_desktop, "_registry_info", lambda: {})
    monkeypatch.setattr(DshDesktop, "_running", lambda self, path: (False, 0))
    captured = []

    class FakeProcess:
        pass

    def popen(args, **kwargs):
        captured.append((args, kwargs))
        return FakeProcess()

    monkeypatch.setattr(dsh_desktop.subprocess, "Popen", popen)
    desktop = DshDesktop(tmp_path / "data", dsh_home=tmp_path / "home")
    result = desktop.start()
    assert captured and captured[0][0] == [str(exe)]
    flags = captured[0][1]["creationflags"]
    assert flags & dsh_desktop.DETACHED_PROCESS
    assert flags & dsh_desktop.CREATE_NEW_PROCESS_GROUP
    assert flags & dsh_desktop.CREATE_NO_WINDOW
    assert captured[0][1]["env"]["DSH_HOME"] == str(tmp_path / "home")
    assert "TETHER_NATIVE_DSH_HOME" not in captured[0][1]["env"]
    assert "ELECTRON_RUN_AS_NODE" not in captured[0][1]["env"]
    assert result["started"] is True


def test_status_observes_surface_after_the_start_snapshot_cache_expires(tmp_path, monkeypatch):
    exe = tmp_path / "DeepSeek Harness.exe"
    exe.write_bytes(b"MZ")
    monkeypatch.setenv("TETHER_DSH_EXE", str(exe))
    monkeypatch.setattr(dsh_desktop, "_registry_info", lambda: {})
    monkeypatch.setattr(dsh_desktop.psutil, "process_iter", lambda *_: [])
    monkeypatch.setattr(dsh_desktop.psutil, "pid_exists", lambda pid: pid == 4242)
    clock = [10.0]
    monkeypatch.setattr(dsh_desktop.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(dsh_desktop.subprocess, "Popen", lambda *_args, **_kwargs: SimpleNamespace(poll=lambda: None))
    desktop = DshDesktop(tmp_path / "data", dsh_home=tmp_path / "home")

    started = desktop.start()
    assert started["running"] is True
    assert started["surface"] is False

    desktop.descriptor.parent.mkdir(parents=True)
    desktop.descriptor.write_text('{"pid": 4242}', encoding="utf-8")
    clock[0] += 3.9
    assert desktop.status()["surface"] is False, "the short post-spawn snapshot avoids duplicate process scans"
    clock[0] += 0.2
    status = desktop.status()
    assert status["surface"] is True
    assert status["pid"] == 4242


def test_status_refreshes_a_running_cache_when_the_process_exits(tmp_path, monkeypatch):
    desktop = DshDesktop(tmp_path, dsh_home=tmp_path / "home")
    alive = True
    monkeypatch.setattr(desktop, "_find_exe", lambda: (tmp_path / "desktop.exe", "test"))
    monkeypatch.setattr(desktop, "_running", lambda _: (alive, 4242 if alive else 0))
    monkeypatch.setattr(dsh_desktop.psutil, "pid_exists", lambda pid: alive and pid == 4242)

    assert desktop.status()["running"] is True
    alive = False
    assert desktop.status()["running"] is False


def test_feed_rejects_a_non_https_override(tmp_path, monkeypatch):
    monkeypatch.setenv("TETHER_DSH_FEED_URL", "http://download.deepseek.com/dsh-desk/feeds/win-x64/nightly.yml")
    desktop = DshDesktop(tmp_path / "data", dsh_home=tmp_path / "home")
    with pytest.raises(DshError) as error:
        desktop._feed()
    assert error.value.code == "dsh_feed_invalid"


def test_fs_service_exposes_dsh_status(tmp_path, monkeypatch):
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    service = FsService(device="UNIT", workspace=workspace, data_dir=tmp_path / "data",
                        workspaces_root=tmp_path / "workspaces", dsh_home=tmp_path / "home")
    monkeypatch.setattr(service.dsh_desktop, "status",
                        lambda: {"installed": True, "running": False, "version": "0.2.1-rc.3"})
    result = service.dispatch("dsh_status", {})
    assert result["device_id"] == "UNIT"
    assert result["installed"] is True
    assert result["version"] == "0.2.1-rc.3"

@pytest.mark.skipif(sys.platform != "win32", reason="Windows CREATE_NO_WINDOW flag")
def test_restart_schedules_a_windowless_dsh_restart_helper(tmp_path, monkeypatch):
    exe = tmp_path / "DeepSeek Harness.exe"
    exe.write_bytes(b"MZ")
    monkeypatch.setenv("TETHER_DSH_EXE", str(exe))
    monkeypatch.setattr(dsh_desktop, "_registry_info", lambda: {})
    monkeypatch.setattr(DshDesktop, "_running", lambda self, path: (True, 4242))
    captured = []

    class FakeProcess:
        pass

    def popen(args, **kwargs):
        captured.append((args, kwargs))
        return FakeProcess()

    monkeypatch.setattr(dsh_desktop.subprocess, "Popen", popen)
    desktop = DshDesktop(tmp_path / "data", dsh_home=tmp_path / "home")
    result = desktop.restart()
    assert result["restarting"] is True
    assert captured
    args, kwargs = captured[0]
    assert "tether.node.dsh_restart" in args
    assert str(desktop.descriptor) in args
    assert "--host-pid" in args
    assert "--dsh-home" in args
    assert kwargs["creationflags"] & dsh_desktop.CREATE_NO_WINDOW


def write_desktop_install(exe, version, *, product="@deepseek-ai/dsh-desktop", channel="nightly"):
    resources = exe.parent / "resources"
    resources.mkdir(parents=True, exist_ok=True)
    exe.write_bytes(b"MZ")
    package = json.dumps({"name": product, "version": version}).encode()
    tree = json.dumps({"files": {"package.json": {"offset": "0", "size": len(package)}}}).encode()
    (resources / "app.asar").write_bytes(struct.pack("<IIII", 4, 8 + len(tree), 0, len(tree)) + tree + package)
    (resources / "app-update.yml").write_text(
        f"provider: generic\nurl: https://download.deepseek.com/dsh-desk/feeds/win-x64/\nchannel: {channel}\n",
        encoding="utf-8",
    )


def test_upgrade_uses_running_install_and_its_channel(tmp_path, monkeypatch):
    exe = tmp_path / "actual" / dsh_desktop.EXE_NAME
    write_desktop_install(exe, "0.2.1-rc.5", channel="stable")
    desktop = DshDesktop(tmp_path / "data", dsh_home=tmp_path / "home")
    requested_channels = []
    def feed(channel):
        requested_channels.append(channel)
        return {"version": "0.2.1-rc.3"}
    monkeypatch.setattr(desktop, "_feed", feed)
    check = lambda **_: {"exe": str(exe)}
    assert desktop.upgrade("check", "", check) == {
        "current_version": "0.2.1-rc.5", "candidate_version": "0.2.1-rc.3", "available": False, "channel": "stable",
    }
    assert requested_channels == ["stable"]
    with pytest.raises(DshError, match="没有匹配的 DSH 更新"):
        desktop.upgrade("prepare", "0.2.1-rc.3", check)
    write_desktop_install(exe, "0.4.2", product="another-package")
    with pytest.raises(DshError, match="无法确定 DSH"):
        desktop.upgrade("check", "", check)


@pytest.mark.parametrize("partial", [False, True])
def test_stopped_upgrade_failure_recovers_original_host_or_requests_repair(tmp_path, monkeypatch, partial):
    exe = tmp_path / "selected install" / dsh_desktop.EXE_NAME
    write_desktop_install(exe, "0.2.1-rc.5")
    desktop = DshDesktop(tmp_path / "data", dsh_home=tmp_path / "selected profile")
    installation = dsh_desktop.DesktopInstall.read(exe)
    original = {"pid": 3, "profile": "desktop", "exe": str(exe)}
    installer = tmp_path / "installer.exe"
    installer.write_bytes(b"QA fixture")
    feed = {"version": "0.2.2-rc.5", "size": installer.stat().st_size,
            "sha512": base64.b64encode(hashlib.sha512(installer.read_bytes()).digest())}
    calls = []
    def check_target(*, require_idle, after_restart=False):
        if require_idle:
            return original
        assert after_restart
        if "spawn" not in calls:
            raise DshError("stopped")
        calls.append("session/list")
        return {**original, "pid": 4}
    def fail_install(_installer, directory):
        assert directory == exe.parent
        if partial:
            (directory / "resources" / "app.asar").write_bytes(b"incomplete")
        raise DshError("installer failed")
    def spawn(current):
        assert current["exe"] == str(exe)
        calls.append("spawn")
    monkeypatch.setattr(desktop, "_stop_upgrade_instance", lambda *_: calls.append("stop"))
    monkeypatch.setattr(desktop, "_run_installer", fail_install)
    monkeypatch.setattr(desktop, "_spawn", spawn)
    desktop._apply_upgrade(feed, installer, installation, original, check_target)
    assert not desktop._state["installing"]
    if partial:
        assert calls == ["stop"]
        assert desktop._state["stage"] == "repair_required"
        assert "0.2.1-rc.5" in desktop._state["error"] and str(desktop.dsh_home) in desktop._state["error"]
    else:
        assert calls == ["stop", "spawn", "session/list"]
        assert desktop._state["stage"] == "error" and "原版本已在原工作区重新启动" in desktop._state["error"]


def test_slow_installer_remains_owned_until_exit(tmp_path, monkeypatch):
    desktop = DshDesktop(tmp_path / "data", dsh_home=tmp_path / "home")
    desktop._write_state(installing=True)
    installer = tmp_path / "test installer.exe"
    directory = tmp_path / "selected install"
    class SlowInstaller:
        def wait(self, timeout=None):
            if timeout is not None:
                raise dsh_desktop.subprocess.TimeoutExpired(str(installer), timeout)
            assert desktop._state["stage"] == "installer_wait" and desktop._state["installing"]
            return 1
    def popen(command, **kwargs):
        assert command == f'"{installer}" /S /D={directory}'
        return SlowInstaller()
    monkeypatch.setattr(dsh_desktop.subprocess, "Popen", popen)
    with pytest.raises(DshError, match="退出码为 1"):
        desktop._run_installer(installer, directory)


def test_cross_channel_upgrade_injects_plugin_before_reopen(tmp_path, monkeypatch):
    from tether.node import dsh_plugin

    exe = tmp_path / "selected install" / dsh_desktop.EXE_NAME
    write_desktop_install(exe, "0.2.1-rc.5", channel="nightly")
    desktop = DshDesktop(tmp_path / "data", dsh_home=tmp_path / "selected profile")
    installation = dsh_desktop.DesktopInstall.read(exe)
    original = {"pid": 3, "profile": "desktop", "exe": str(exe)}
    installer = tmp_path / "installer.exe"
    installer.write_bytes(b"QA fixture")
    feed = {
        "version": "0.2.2-rc.5",
        "size": installer.stat().st_size,
        "sha512": base64.b64encode(hashlib.sha512(installer.read_bytes()).digest()),
    }
    calls = []

    def check_target(*, require_idle, after_restart=False):
        if require_idle:
            return original
        assert after_restart
        if "spawn" not in calls:
            raise DshError("stopped")
        calls.append("session/list")
        return {**original, "pid": 4}

    def run_installer(_installer, directory):
        assert directory == exe.parent
        write_desktop_install(exe, "0.2.2-rc.5", channel="stable")
        calls.append("installer")

    def fake_install_plugin(d, *, restart=True):
        assert d is desktop
        assert restart is False
        calls.append("plugin_install")
        return {"ok": True}

    def spawn(current):
        assert current["exe"] == str(exe)
        calls.append("spawn")

    monkeypatch.setattr(desktop, "_stop_upgrade_instance", lambda *_: calls.append("stop"))
    monkeypatch.setattr(desktop, "_run_installer", run_installer)
    monkeypatch.setattr(dsh_plugin, "install", fake_install_plugin)
    monkeypatch.setattr(desktop, "_spawn", spawn)

    desktop._apply_upgrade(feed, installer, installation, original, check_target)

    assert calls == ["stop", "installer", "plugin_install", "spawn", "session/list"]
    assert desktop._state["installing"] is False
    assert desktop._state["stage"] == "done"
    assert desktop._state["current_version"] == "0.2.2-rc.5"
    assert desktop._state["channel"] == "stable"
    assert desktop._state["error"] == ""


def test_status_self_heals_stale_repair_required_when_disk_has_valid_new_version(tmp_path, monkeypatch):
    exe = tmp_path / "DeepSeek Harness.exe"
    write_desktop_install(exe, "0.2.2-rc.5", channel="stable")
    monkeypatch.setenv("TETHER_DSH_EXE", str(exe))
    monkeypatch.setattr(dsh_desktop, "_registry_info", lambda: {})
    monkeypatch.setattr(DshDesktop, "_running", lambda self, path: (False, 0))

    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True)
    state_path = data_dir / "dsh-desktop-state.json"
    state_path.write_text(json.dumps({
        "installing": False,
        "stage": "repair_required",
        "progress": 98,
        "candidate_version": "0.2.2-rc.5",
        "current_version": "0.2.1-rc.5",
        "channel": "nightly",
        "error": "原安装路径中的产品、版本或渠道与候选不符",
    }), encoding="utf-8")

    desktop = DshDesktop(data_dir, dsh_home=tmp_path / "home")
    status = desktop.status()
    assert status["stage"] == ""
    assert status["error"] == ""
    assert status["current_version"] == "0.2.2-rc.5"
    assert status["channel"] == "stable"

    persisted = json.loads(state_path.read_text(encoding="utf-8"))
    assert persisted["stage"] == ""
    assert persisted["error"] == ""
    assert persisted["current_version"] == "0.2.2-rc.5"
    assert persisted["channel"] == "stable"


def test_start_and_restart_repair_broken_plugin_before_launch(tmp_path, monkeypatch):
    from tether.node import dsh_plugin

    exe = tmp_path / "DeepSeek Harness.exe"
    write_desktop_install(exe, "0.2.2-rc.5", channel="stable")
    dsh_home = tmp_path / "home"
    profile = dsh_home / "profiles" / "desktop"
    profile.mkdir(parents=True)
    (profile / "package.json").write_text(json.dumps({"name": "dsh-profile-desktop"}), encoding="utf-8")

    monkeypatch.setenv("TETHER_DSH_EXE", str(exe))
    monkeypatch.setattr(dsh_desktop, "_registry_info", lambda: {})

    events = []
    running = [False]
    monkeypatch.setattr(DshDesktop, "_running", lambda self, path: (running[0], 4242 if running[0] else 0))

    def fake_install_plugin(d, *, restart=True):
        assert d.dsh_home == dsh_home
        assert restart is False
        events.append(("plugin_repair", running[0]))
        if running[0]:
            running[0] = False
        return {"ok": True}

    def fake_spawn(self, current):
        events.append(("spawn", current["exe"]))
        running[0] = True

    monkeypatch.setattr(dsh_plugin, "install", fake_install_plugin)
    monkeypatch.setattr(DshDesktop, "_spawn", fake_spawn)

    desktop = DshDesktop(tmp_path / "data", dsh_home=dsh_home)
    started = desktop.start()
    assert started["started"] is True
    assert events == [("plugin_repair", False), ("spawn", str(exe))]

    events.clear()
    desktop._status = None
    restarted = desktop.restart()
    assert restarted["started"] is True
    assert events == [("plugin_repair", True), ("spawn", str(exe))]


def test_ensure_plugin_ready_syncs_stale_plugin_even_when_verify_passes(tmp_path, monkeypatch):
    from tether.node import dsh_plugin

    exe = tmp_path / "DeepSeek Harness.exe"
    write_desktop_install(exe, "0.2.2-rc.5", channel="stable")
    dsh_home = tmp_path / "home"
    profile = dsh_home / "profiles" / "desktop"
    profile.mkdir(parents=True)
    (profile / "package.json").write_text(json.dumps({"name": "dsh-profile-desktop"}), encoding="utf-8")

    monkeypatch.setenv("TETHER_DSH_EXE", str(exe))
    monkeypatch.setattr(dsh_desktop, "_registry_info", lambda: {})
    monkeypatch.setattr(dsh_plugin, "_verify_profile", lambda _p: {"versions": {"tether-dsh-surface": "0.4.2"}})
    monkeypatch.setattr(dsh_plugin, "profile_needs_sync", lambda _p: True)

    calls = []

    def fake_install(d, *, restart=True):
        assert d.dsh_home == dsh_home
        assert restart is False
        calls.append("synced")
        return {"ok": True}

    monkeypatch.setattr(dsh_plugin, "install", fake_install)
    desktop = DshDesktop(tmp_path / "data", dsh_home=dsh_home)
    assert desktop._ensure_plugin_ready() is True
    assert calls == ["synced"]
