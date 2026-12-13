from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import sqlite3
import stat
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace

import pytest

from tether.updates import (DEFAULT_MANIFEST_URL, PLUGIN_HOT_RELOAD_GRACE, UpdateError, UpdateManager, _is_newer,
                             _json_object, _restart_cleared, _resolve_latest_manifest_url,
                             _runtime_loaded, app_installation_path, load_app_installation)


class ArtifactServer:
    def __init__(self) -> None:
        self.files: dict[str, bytes] = {}
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                payload = owner.files.get(self.path)
                if payload is None:
                    self.send_error(404)
                    return
                self.send_response(200)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, _format: str, *_args) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)


@pytest.fixture
def artifact_server():
    server = ArtifactServer()
    yield server
    server.close()


def test_json_object_accepts_utf8_bom():
    assert _json_object(b'\xef\xbb\xbf{"components":{"app":"0.3.1"}}') == {
        "components": {"app": "0.3.1"}
    }


def test_hub_manifest_and_same_origin_artifacts_bypass_system_proxy_by_default(
        tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("https_proxy", "http://proxy.example:8080")
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.example:8080")
    monkeypatch.setenv("no_proxy", "")
    monkeypatch.setenv("NO_PROXY", "")
    monkeypatch.delenv("TETHER_USE_SYSTEM_PROXY", raising=False)

    def proxies(manager: UpdateManager, url: str) -> dict[str, str]:
        handler = next((item for item in manager._opener(url).handlers
                        if isinstance(item, urllib.request.ProxyHandler)), None)
        return handler.proxies if handler is not None else {}

    hub = UpdateManager(tmp_path, "node", manifest_url="https://hub.example/releases/manifest",
                        fallback_manifest_urls=[])
    assert proxies(hub, hub.manifest_url) == {}
    assert proxies(hub, "https://hub.example/releases/artifacts/abc") == {}
    assert proxies(hub, "https://github.com/owner/repo/releases/download/v0.4.7/node.zip")["https"] == \
        "http://proxy.example:8080"

    github = UpdateManager(tmp_path, "node", manifest_url=DEFAULT_MANIFEST_URL,
                           fallback_manifest_urls=[])
    assert proxies(github, DEFAULT_MANIFEST_URL)["https"] == "http://proxy.example:8080"

    monkeypatch.setenv("TETHER_USE_SYSTEM_PROXY", "1")
    assert proxies(hub, hub.manifest_url)["https"] == "http://proxy.example:8080"


def test_app_binding_checks_device_credential_root_and_expired_pid(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    root = tmp_path / "app-install"
    (root / "apps" / "tether-app").mkdir(parents=True)
    (root / "apps" / "tether-app" / "main.js").write_text("", encoding="utf-8")
    seed_version(root)
    origin = "https://hub.example"
    device = "LAPTOP-01"
    credential = "node-credential"
    record_path = app_installation_path("wss://hub.example/ws/node", device)
    assert record_path is not None
    record_path.parent.mkdir(parents=True)
    fingerprint = hashlib.sha256(f"{origin}\n{device}\n{credential}".encode()).hexdigest()
    record_path.write_text(json.dumps({
        "schema": 1, "controller_origin": origin, "device_id": device,
        "root": str(root), "pid": 2_000_000_000, "process_started_at": 1.0,
        "started_version": "0.2.0", "credential_fingerprint": fingerprint,
    }), encoding="utf-8")

    binding = load_app_installation("wss://hub.example/ws/node", device, credential)
    assert binding is not None
    assert binding["runtime_running"] is False
    assert binding["installed_version"] == "0.2.0"
    assert load_app_installation("wss://hub.example/ws/node", device, "wrong-credential") is None
    assert load_app_installation("wss://other.example/ws/node", device, credential) is None
    assert load_app_installation("wss://hub.example/ws/node", "OTHER-DEVICE", credential) is None
    assert load_app_installation("wss://hub.example/ws/node", device, credential, tmp_path / "other") is None

    (root / "apps" / "tether-app" / "main.js").unlink()
    assert load_app_installation("wss://hub.example/ws/node", device, credential) is None


def test_app_status_keeps_old_runtime_version_and_same_version_retry(
        artifact_server: ArtifactServer, tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    root = tmp_path / "app-install"
    app_dir = root / "apps" / "tether-app"
    app_dir.mkdir(parents=True)
    (app_dir / "main.js").write_text("", encoding="utf-8")
    (app_dir / "preload.js").write_text("", encoding="utf-8")
    (app_dir / "package.json").write_text('{"dependencies":{},"devDependencies":{}}', encoding="utf-8")
    seed_version(root)
    (root / "version.json").write_text(json.dumps({
        "schema": 1, "components": {"app": "0.4.6", "node": "0.2.0", "plugin": "0.2.0"}
    }), encoding="utf-8")
    credential = "node-credential"
    device = "LAPTOP-01"
    origin = "https://hub.example"
    record_path = app_installation_path("wss://hub.example/ws/node", device)
    assert record_path is not None
    record_path.parent.mkdir(parents=True)
    record_path.write_text(json.dumps({
        "schema": 1, "controller_origin": origin, "device_id": device,
        "root": str(root), "pid": 2_000_000_000, "process_started_at": 1.0,
        "started_version": "0.2.0",
        "credential_fingerprint": hashlib.sha256(f"{origin}\n{device}\n{credential}".encode()).hexdigest(),
    }), encoding="utf-8")
    state = tmp_path / "updates" / "app"
    state.mkdir(parents=True)
    applied_at = int(time.time() * 1000)
    (state / "applied-app.json").write_text(json.dumps({
        "schema": 1, "component": "app", "version": "0.4.6", "from_version": "0.2.0",
        "restart_required": True, "applied_at": applied_at, "pid": 99999999,
        "process_started_at": 1.0,
    }), encoding="utf-8")
    (state / "latest-app.json").write_text(json.dumps({
        "schema": 1, "component": "app", "version": "0.4.6", "checked_at": time.time(),
    }), encoding="utf-8")
    prepared_root = state / "prepared" / ("a" * 32)
    prepared_root.mkdir(parents=True)
    (prepared_root / "prepared.json").write_text(json.dumps({
        "id": "a" * 32, "component": "app", "from_version": "0.4.6",
        "to_version": "0.4.6", "same_version_retry": True, "files": [],
    }), encoding="utf-8")

    manifest_url = install_manifest(artifact_server, "app", make_zip("app", version="0.4.6"), version="0.4.6")
    manager = UpdateManager(root, "app", state_dir=state, device=device, manifest_url=manifest_url,
                            app_credential=credential, controller_url="wss://hub.example/ws/node",
                            app_binding_required=True)
    status = manager.status()
    assert status["ok"] is True
    assert status["current_version"] == "0.2.0"
    assert status["installed_version"] == "0.4.6"
    assert status["restart_required"] is True
    assert status["update_available"] is True
    assert status["prepared"] == [{"prepared_id": "a" * 32, "to_version": "0.4.6"}]
    prepared = manager.prepare()
    assert prepared["ok"] is True, prepared
    retry_record = _json_object((state / "prepared" / prepared["prepared_id"] / "prepared.json").read_bytes())
    assert retry_record["same_version_retry"] is True
    first_apply_at = applied_at
    applied = manager.apply(prepared["prepared_id"])
    assert applied["ok"] is True, applied
    applied_record = _json_object((state / "applied-app.json").read_bytes())
    assert applied_record["applied_at"] == first_apply_at
    assert applied_record["from_version"] == "0.2.0"
    assert applied_record["pid"] == 99999999
    pending = manager.status()
    assert pending["current_version"] == "0.2.0"
    assert pending["installed_version"] == "0.4.6"
    assert pending["restart_required"] is True

    applied_record.pop("from_version")
    applied_path = state / "applied-app.json"
    applied_path.write_text(json.dumps(applied_record), encoding="utf-8")
    binding = _json_object(record_path.read_bytes())
    binding["started_version"] = "0.4.6"
    record_path.write_text(json.dumps(binding), encoding="utf-8")
    missing_baseline = manager.status()
    assert missing_baseline["current_version"] == ""
    assert missing_baseline["restart_required"] is True


@pytest.mark.skipif(sys.platform != "win32", reason="Windows APP restart process identity")
def test_app_restart_clears_for_new_process_identity_even_when_pid_reused(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    root = tmp_path / "app-install"
    app_dir = root / "apps" / "tether-app"
    electron = app_dir / "node_modules" / "electron" / "dist" / "electron.exe"
    electron.parent.mkdir(parents=True)
    electron.write_bytes(b"electron")
    (app_dir / "main.js").write_text("", encoding="utf-8")
    (root / "version.json").write_text(json.dumps({
        "schema": 1, "components": {"app": "0.4.6", "node": "0.4.4", "plugin": "0.2.93"}
    }), encoding="utf-8")
    device = "LAPTOP-01"
    credential = "node-credential"
    origin = "https://hub.example"
    applied_at = 1_790_000_000_000
    started_at = applied_at / 1000 + 3
    record_path = app_installation_path("wss://hub.example/ws/node", device)
    assert record_path is not None
    record_path.parent.mkdir(parents=True)
    record_path.write_text(json.dumps({
        "schema": 1, "controller_origin": origin, "device_id": device, "root": str(root),
        "pid": 77, "process_started_at": started_at, "started_version": "0.4.6",
        "credential_fingerprint": hashlib.sha256(f"{origin}\n{device}\n{credential}".encode()).hexdigest(),
    }), encoding="utf-8")
    state = tmp_path / "updates" / "app"
    state.mkdir(parents=True)
    applied_path = state / "applied-app.json"
    applied_path.write_text(json.dumps({
        "schema": 1, "component": "app", "version": "0.4.6", "from_version": "0.4.5",
        "restart_required": True, "applied_at": applied_at, "pid": 77,
        "process_started_at": started_at - 10,
    }), encoding="utf-8")
    (state / "latest-app.json").write_text(json.dumps({
        "schema": 1, "component": "app", "version": "0.4.6", "checked_at": time.time(),
    }), encoding="utf-8")

    class LiveAppProcess:
        def __init__(self, pid: int):
            assert pid == 77

        def exe(self) -> str:
            return str(electron)

        def cmdline(self) -> list[str]:
            return [str(electron), str(app_dir)]

        def create_time(self) -> float:
            return started_at

    monkeypatch.setattr("tether.updates.psutil.Process", LiveAppProcess)
    manager = UpdateManager(root, "app", state_dir=state, device=device,
                            app_credential=credential, controller_url="wss://hub.example/ws/node",
                            app_binding_required=True)
    status = manager.status()
    assert status["current_version"] == "0.4.6"
    assert status["installed_version"] == "0.4.6"
    assert status["restart_required"] is False
    assert _json_object(applied_path.read_bytes())["restart_required"] is False


def _use_lockstep_release_fixture(builder, monkeypatch, version: str) -> None:
    monkeypatch.setattr(builder, "validate_versions", lambda frozen=None: {
        "app": version, "plugin": version, "node": version,
    })
    add_tree = builder.add_tree
    add_file = builder.add_file

    class LockstepArchive:
        def __init__(self, archive):
            self.archive = archive

        def write(self, source, archive_name):
            if archive_name.endswith("/package.json"):
                package = json.loads(Path(source).read_text(encoding="utf-8"))
                package["version"] = version
                self.archive.writestr(archive_name, json.dumps(package).encode("utf-8"),
                                     compress_type=zipfile.ZIP_DEFLATED)
            else:
                self.archive.write(source, archive_name)

        def writestr(self, *args, **kwargs):
            return self.archive.writestr(*args, **kwargs)

        def __getattr__(self, name):
            return getattr(self.archive, name)

    def add_tree_with_fixture(archive, source, prefix):
        return add_tree(LockstepArchive(archive), source, prefix)

    def add_file_with_fixture(archive, relative, prefix):
        if relative == "version.json":
            archive.writestr(f"{prefix}/{relative}", json.dumps({"schema": 1, "components": {
                "app": version, "plugin": version, "node": version,
            }}).encode("utf-8"))
        else:
            add_file(archive, relative, prefix)

    monkeypatch.setattr(builder, "add_tree", add_tree_with_fixture)
    monkeypatch.setattr(builder, "add_file", add_file_with_fixture)


def make_zip(component: str, version: str = "0.2.1", extra: dict[str, bytes] | None = None) -> bytes:
    prefix = f"tether-{component}-{version}/"
    if component == "app":
        files = {
            "version.json": json.dumps({"schema": 1, "components": {"app": version}}).encode(),
            "apps/tether-app/main.js": b"new-main",
            "apps/tether-app/preload.js": b"new-preload",
            "apps/tether-app/package.json": b'{"dependencies":{},"devDependencies":{}}',
            "packages/tether-ui/src/app.js": b"new-ui",
            "tether/__init__.py": b"",
            "tether/updates.py": b"update-engine",
            "tether/updates_cli.py": b"update-cli",
            "tether/release.py": b"release",
            "tether/ed25519.py": b"ed25519",
        }
    elif component == "node":
        files = {
            "version.json": json.dumps({"schema": 1, "components": {"node": version}}).encode(),
            "pyproject.toml": b"[project]\nversion='0.2.1'\ndependencies=[]\n",
            "tether/node/agent.py": b"new-node",
            "tether/updates.py": b"update-engine",
            "tether/updates_cli.py": b"update-cli",
            "tether/release.py": b"release",
            "tether/ed25519.py": b"ed25519",
        }
    else:
        files = {
            "version.json": json.dumps({"schema": 1, "components": {"plugin": version}}).encode(),
            "packages/dsh-plugin-tether/package.json": json.dumps({"name": "tether-dsh-plugin", "version": version}).encode(),
            "packages/dsh-plugin-tether-client/package.json": json.dumps({"name": "tether-dsh-client", "version": version}).encode(),
            "packages/tether-dsh-native-ui/package.json": json.dumps({"name": "tether-dsh-native-ui", "version": version}).encode(),
            "packages/tether-dsh-surface/package.json": json.dumps({"name": "tether-dsh-surface", "version": version}).encode(),
            "packages/dsh-plugin-tether-client/lib/client.js": b"const PLUGIN_VERSION = '0.2.1'",
            "packages/tether-dsh-native-ui/lib/client.js": b"native-ui",
            "packages/tether-dsh-surface/lib/index.js": b"surface",
            "packages/tether-dsh-surface/lib/local-updates.js": b"local updates",
            "packages/tether-dsh-surface/updater/tether/__init__.py": b"",
            "packages/tether-dsh-surface/updater/tether/updates.py": b"updater",
            "packages/tether-dsh-surface/updater/tether/updates_cli.py": b"cli",
            "packages/tether-dsh-surface/updater/tether/release.py": b"release",
            "packages/tether-dsh-surface/updater/tether/ed25519.py": b"ed25519",
            "packages/tether-dsh-surface/updater/tether/node/__init__.py": b"",
            "packages/tether-dsh-surface/updater/tether/node/dsh_sessions.py": b"sessions",
            "packages/tether-dsh-surface/updater/tether/node/dsh_restart.py": b"restart",
        }
    files.update(extra or {})
    from io import BytesIO
    output = BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, payload in files.items():
            archive.writestr(prefix + name, payload)
    return output.getvalue()


def install_manifest(server: ArtifactServer, component: str, archive: bytes, *, bad_hash: bool = False,
                     version: str = "0.2.1", min_updater: str = "0.2.1") -> str:
    artifact_path = f"/{component}.zip"
    server.files[artifact_path] = archive
    entry = {
        "version": version, "url": server.base + artifact_path,
        "sha256": "0" * 64 if bad_hash else hashlib.sha256(archive).hexdigest(),
        "size": len(archive), "protocol": 1, "min_updater": min_updater,
    }
    components = {name: dict(entry) for name in ("app", "plugin", "node")}
    components[component]["url"] = server.base + artifact_path
    raw = json.dumps({"schema": 1, "components": components}).encode()
    server.files["/manifest.json"] = raw
    return server.base + "/manifest.json"


def test_check_manifest_cache_singleflights_and_prepare_fetches_fresh_manifest(
        artifact_server: ArtifactServer, tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "install"
    seed_version(root)
    manifest_url = install_manifest(artifact_server, "app", make_zip("app", version="0.2.1"),
                                    version="0.2.1")
    manager = UpdateManager(root, "app", manifest_url=manifest_url, state_dir=tmp_path / "state")
    original_fetch = manager._fetch_manifest
    fetched_manifests: list[str] = []
    fetched_lock = threading.Lock()

    def counted_fetch(url: str, *, timeout: float = 15.0):
        if url == manifest_url:
            with fetched_lock:
                fetched_manifests.append(url)
            time.sleep(0.05)
        return original_fetch(url, timeout=timeout)

    # Seam moved when manifest reads grew a withdrawal header; the invariant being
    # asserted is unchanged: five concurrent checks still cost one fetch.
    monkeypatch.setattr(manager, "_fetch_manifest", counted_fetch)
    with ThreadPoolExecutor(max_workers=5) as pool:
        checked = list(pool.map(lambda _index: manager.check(), range(5)))
    assert all(item["ok"] and item["latest_version"] == "0.2.1" for item in checked)
    assert fetched_manifests == [manifest_url]

    install_manifest(artifact_server, "app", make_zip("app", version="0.2.2"), version="0.2.2")
    assert manager.check()["latest_version"] == "0.2.1"  # check cache is short-lived
    prepared = manager.prepare()
    assert prepared["ok"] is True, prepared
    assert prepared["to_version"] == "0.2.2"
    assert fetched_manifests == [manifest_url, manifest_url]


def test_concurrent_forced_checks_do_not_complete_the_shared_flight_twice(tmp_path, monkeypatch):
    root = tmp_path / "install"
    seed_version(root)
    manager = UpdateManager(root, "app", manifest_url="https://example.invalid/manifest.json",
                            state_dir=tmp_path / "state")
    manifest = {"schema": 1, "channel": "stable",
                "components": {"app": {"version": "0.2.1"}}}
    first_entered = threading.Event()
    second_entered = threading.Event()
    release_first = threading.Event()
    release_second = threading.Event()
    calls: list[str] = []
    calls_lock = threading.Lock()

    def fake_read(url: str, timeout: float) -> dict:
        with calls_lock:
            index = len(calls)
            calls.append(url)
        manager._last_source = url
        if index == 0:
            first_entered.set()
            release_first.wait(5)
        else:
            second_entered.set()
            release_second.wait(5)
        return manifest

    monkeypatch.setattr(manager, "_read_manifest", fake_read)
    results: list[dict] = []
    errors: list[BaseException] = []

    def run() -> None:
        try:
            results.append(manager._load_manifest(use_check_cache=True, force=True))
        except BaseException as exc:  # noqa: BLE001 - the test records any escape
            errors.append(exc)

    first = threading.Thread(target=run)
    first.start()
    assert first_entered.wait(2)
    second = threading.Thread(target=run)
    second.start()
    assert second_entered.wait(2)
    release_first.set()
    first.join(5)
    release_second.set()
    second.join(5)

    assert not errors, errors
    assert len(results) == 2
    assert not first.is_alive() and not second.is_alive()


def seed_version(root: Path) -> None:
    root.mkdir(parents=True, exist_ok=True)
    (root / "version.json").write_text(json.dumps({
        "schema": 1, "components": {"app": "0.2.0", "plugin": "0.2.0", "node": "0.2.0"}
    }), encoding="utf-8")


def test_semver_comparison_is_strict_and_respects_prerelease_precedence() -> None:
    assert _is_newer("1.0.0", "1.0.0-rc.9")
    assert _is_newer("1.0.0-rc.10", "1.0.0-rc.2")
    assert not _is_newer("1.0.0-rc.2", "1.0.0-rc.10")
    assert not _is_newer("1.0.0-rc.1", "1.0.0")
    with pytest.raises(UpdateError):
        _is_newer("01.0.0", "1.0.0")


def test_app_update_preserves_user_data_and_versions_other_components(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    app = root / "apps" / "tether-app"
    app.mkdir(parents=True)
    (app / "main.js").write_bytes(b"old-main")
    (app / "preload.js").write_bytes(b"old-preload")
    (app / "package.json").write_text('{"dependencies":{},"devDependencies":{}}', encoding="utf-8")
    data = app / "data" / "user.db"
    data.parent.mkdir()
    data.write_bytes(b"user-state")
    (root / ".env").write_text("not touched", encoding="utf-8")
    url = install_manifest(artifact_server, "app", make_zip("app"))
    manager = UpdateManager(root, "app", dsh_home=tmp_path / "empty-dsh", manifest_url=url,
                            state_dir=tmp_path / "state")

    prepared = manager.prepare()
    assert prepared["ok"] is True
    applied = manager.apply(prepared["prepared_id"])

    assert applied["ok"] is True
    assert applied["restart_required"] is True
    assert (app / "main.js").read_bytes() == b"new-main"
    assert data.read_bytes() == b"user-state"
    assert (root / ".env").read_text(encoding="utf-8") == "not touched"
    versions = json.loads((root / "version.json").read_text(encoding="utf-8"))["components"]
    assert versions == {"app": "0.2.1", "plugin": "0.2.0", "node": "0.2.0"}
    assert manager.status()["restart_required"] is True


def test_bad_archive_hash_is_rejected_before_staging(artifact_server: ArtifactServer, tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = install_manifest(artifact_server, "app", make_zip("app"), bad_hash=True)
    manager = UpdateManager(root, "app", dsh_home=tmp_path / "empty-dsh", manifest_url=url,
                            state_dir=tmp_path / "state")
    monkeypatch.setattr(manager._cancel, "wait", lambda _delay: False)

    result = manager.prepare()

    assert result["ok"] is False
    assert result["error_code"] == "hash_mismatch"
    assert manager.status()["prepared"] == []


def test_current_updater_can_prepare_next_release_when_protocol_is_unchanged(
    artifact_server: ArtifactServer, tmp_path: Path
) -> None:
    root = tmp_path / "install"
    seed_version(root)
    archive = make_zip("app", version="0.2.2")
    url = install_manifest(artifact_server, "app", archive, version="0.2.2", min_updater="0.2.1")
    manager = UpdateManager(root, "app", dsh_home=tmp_path / "empty-dsh", manifest_url=url,
                            state_dir=tmp_path / "state")

    checked = manager.check()
    prepared = manager.prepare()

    assert checked["ok"] is True
    assert checked["latest_version"] == "0.2.2"
    assert checked["update_available"] is True
    assert prepared["ok"] is True, prepared


def test_node_update_rejects_python_dependency_changes(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    current_pyproject = root / "pyproject.toml"
    current_pyproject.write_text(
        "[project]\ndependencies=[]\n[project.optional-dependencies]\nmedia=['pillow>=10']\n",
        encoding="utf-8",
    )
    archive = make_zip("node", extra={
        "pyproject.toml": b"[project]\ndependencies=[]\n[project.optional-dependencies]\nmedia=['pillow>=11']\n"
    })
    url = install_manifest(artifact_server, "node", archive)
    manager = UpdateManager(root, "node", dsh_home=tmp_path / "empty-dsh", manifest_url=url,
                            state_dir=tmp_path / "state")

    result = manager.prepare()

    assert result["ok"] is False
    assert result["error_code"] == "dependency_change_requires_manual_install"


def test_archive_path_traversal_is_rejected(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    archive = make_zip("node", extra={"../outside.txt": b"escape"})
    url = install_manifest(artifact_server, "node", archive)
    manager = UpdateManager(root, "node", manifest_url=url, state_dir=tmp_path / "state")

    result = manager.prepare()

    assert result["ok"] is False
    assert result["error_code"] == "unsafe_archive_path"
    assert not (tmp_path / "outside.txt").exists()


@pytest.mark.parametrize("extra_path", [
    "apps/tether-app/main.js:stream",
    "C:/outside.txt",
    "/outside.txt",
    "apps/tether-app/MAIN.js",
])
def test_windows_and_duplicate_archive_paths_are_rejected(
    artifact_server: ArtifactServer, tmp_path: Path, extra_path: str
) -> None:
    root = tmp_path / "install"
    seed_version(root)
    archive = make_zip("app", extra={extra_path: b"unsafe"})
    url = install_manifest(artifact_server, "app", archive)
    manager = UpdateManager(root, "app", dsh_home=tmp_path / "empty-dsh", manifest_url=url,
                            state_dir=tmp_path / "state")

    result = manager.prepare()

    assert result["ok"] is False
    assert result["error_code"] in {"unsafe_archive_path", "duplicate_archive_path"}


def test_symlink_archive_entry_is_rejected(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    from io import BytesIO

    root = tmp_path / "install"
    seed_version(root)
    data = BytesIO()
    with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, payload in {
            "version.json": json.dumps({"schema": 1, "components": {"node": "0.2.1"}}).encode(),
            "pyproject.toml": b"[project]\ndependencies=[]\n",
            "tether/node/agent.py": b"node",
            "tether/updates.py": b"updater",
            "tether/updates_cli.py": b"cli",
        }.items():
            archive.writestr("tether-node-0.2.1/" + name, payload)
        link = zipfile.ZipInfo("tether-node-0.2.1/tether/node/link.py")
        link.create_system = 3
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        archive.writestr(link, "../../outside.py")
    payload = data.getvalue()
    url = install_manifest(artifact_server, "node", payload)
    manager = UpdateManager(root, "node", dsh_home=tmp_path / "empty-dsh", manifest_url=url,
                            state_dir=tmp_path / "state")

    result = manager.prepare()

    assert result["ok"] is False
    assert result["error_code"] == "unsafe_archive_entry"


def test_high_compression_ratio_archive_entry_is_rejected(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    archive = make_zip("app", extra={"apps/tether-app/large.txt": b"x" * (1024 * 1024)})
    url = install_manifest(artifact_server, "app", archive)
    manager = UpdateManager(root, "app", dsh_home=tmp_path / "empty-dsh", manifest_url=url,
                            state_dir=tmp_path / "state")

    result = manager.prepare()

    assert result["ok"] is False
    assert result["error_code"] == "compression_ratio_exceeded"


def test_prepared_stage_hash_is_rechecked_before_apply(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    archive = make_zip("app")
    url = install_manifest(artifact_server, "app", archive)
    manager = UpdateManager(root, "app", dsh_home=tmp_path / "empty-dsh", manifest_url=url,
                            state_dir=tmp_path / "state")
    prepared = manager.prepare()
    staged = manager.state_dir / "prepared" / prepared["prepared_id"] / "apps/tether-app/main.js"
    staged.write_bytes(b"tampered")

    result = manager.apply(prepared["prepared_id"])

    assert result["ok"] is False
    assert result["error_code"] == "prepared_hash_mismatch"


def test_prepared_update_is_stale_after_installed_version_changes(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = install_manifest(artifact_server, "app", make_zip("app"))
    manager = UpdateManager(root, "app", dsh_home=tmp_path / "empty-dsh", manifest_url=url,
                            state_dir=tmp_path / "state")
    prepared = manager.prepare()
    (root / "version.json").write_text(json.dumps({
        "schema": 1, "components": {"app": "0.2.1", "node": "0.2.0", "plugin": "0.2.0"}
    }), encoding="utf-8")

    result = manager.apply(prepared["prepared_id"])

    assert result["ok"] is False
    assert result["error_code"] == "prepared_stale"


def test_components_share_apply_lock_even_with_different_state_dirs(tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    first = UpdateManager(root, "app", state_dir=tmp_path / "state-a")
    second = UpdateManager(root, "node", state_dir=tmp_path / "state-b")
    acquired = first._lock()
    assert acquired is not None
    fd, lock = acquired
    try:
        assert second._lock() is None
        holder = second._lock_info()
        assert holder is not None
        assert holder["pid"] == os.getpid()
        assert holder["component"] == "app"
        attached = second.prepare()
        assert attached["ok"] is True
        assert attached["in_progress"] is True
        assert attached["status"] == "in_progress"
    finally:
        first._unlock(fd)
        os.close(fd)
    # A completed run releases the advisory lock but leaves the file behind.
    again = second._lock()
    assert again is not None
    second._unlock(again[0])
    os.close(again[0])
    assert lock.exists()


def test_unlock_releases_the_shared_lock_before_the_holder_fd_closes(tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    holder = UpdateManager(root, "app", state_dir=tmp_path / "state-a")
    waiter = UpdateManager(root, "node", state_dir=tmp_path / "state-b")
    acquired = holder._lock()
    assert acquired is not None
    fd, _lock = acquired
    try:
        holder._unlock(fd)
        again = waiter._lock()
        assert again is not None
        waiter._unlock(again[0])
        os.close(again[0])
    finally:
        os.close(fd)


def test_lock_left_by_a_dead_process_is_taken_over(tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    manager = UpdateManager(root, "app", state_dir=tmp_path / "state")
    lock = manager._lock_path()
    lock.parent.mkdir(parents=True, exist_ok=True)
    lock.write_text(json.dumps({"pid": 2_147_483_647, "token": "dead", "component": "app",
                                "acquired_at": 1}), encoding="utf-8")

    assert manager._lock_info() is None
    acquired = manager._lock()
    assert acquired is not None
    holder = manager._lock_info()
    assert holder is not None
    assert holder["pid"] == os.getpid()
    manager._unlock(acquired[0])
    os.close(acquired[0])


def test_second_apply_attaches_to_the_live_run_instead_of_failing(
    artifact_server: ArtifactServer, tmp_path: Path
) -> None:
    root = tmp_path / "install"
    seed_version(root)
    app = root / "apps" / "tether-app"
    app.mkdir(parents=True)
    (app / "main.js").write_bytes(b"old-main")
    (app / "preload.js").write_bytes(b"old-preload")
    (app / "package.json").write_text('{"dependencies":{},"devDependencies":{}}', encoding="utf-8")
    url = install_manifest(artifact_server, "app", make_zip("app"))
    holder = UpdateManager(root, "app", dsh_home=tmp_path / "empty-dsh", manifest_url=url,
                           state_dir=tmp_path / "state")
    worker = UpdateManager(root, "app", dsh_home=tmp_path / "empty-dsh", manifest_url=url,
                           state_dir=tmp_path / "state")
    prepared = worker.prepare()
    assert prepared["ok"] is True, prepared
    acquired = holder._lock()
    assert acquired is not None
    try:
        attached = worker.apply(prepared["prepared_id"])
        assert attached["ok"] is True
        assert attached["status"] == "in_progress"
        assert attached["in_progress"] is True
        assert attached["error"] == ""
        assert (app / "main.js").read_bytes() == b"old-main"
    finally:
        holder._unlock(acquired[0])
        os.close(acquired[0])

    applied = worker.apply(prepared["prepared_id"])
    assert applied["ok"] is True, applied
    assert (app / "main.js").read_bytes() == b"new-main"
    assert worker.progress()["phase"] == "installed"
    assert worker.progress()["percent"] == 100


def test_dirty_development_checkout_accepts_an_explicit_update(
    artifact_server: ArtifactServer, tmp_path: Path
) -> None:
    root = tmp_path / "checkout"
    seed_version(root)
    subprocess.run(["git", "init", str(root)], capture_output=True, check=True)
    (root / "user-edit.py").write_text("keep", encoding="utf-8")
    url = install_manifest(artifact_server, "node", make_zip("node"))
    manager = UpdateManager(root, "node", dsh_home=tmp_path / "empty-dsh", manifest_url=url,
                            state_dir=tmp_path / "state")

    checked = manager.check()
    assert checked["checkout"] == {"kind": "git", "state": "dirty"}
    assert checked["update_available"] is True
    prepared = manager.prepare()
    assert prepared["ok"] is True, prepared
    applied = manager.apply(prepared["prepared_id"])

    assert applied["ok"] is True, applied
    assert (root / "user-edit.py").read_text(encoding="utf-8") == "keep"
    assert (root / "tether" / "node" / "agent.py").read_bytes() == b"new-node"
    assert json.loads((root / "version.json").read_text(encoding="utf-8"))["components"]["node"] == "0.2.1"


def test_node_update_waits_for_acceptance_then_commits(
        artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    target = root / "tether" / "node" / "agent.py"
    target.parent.mkdir(parents=True)
    target.write_bytes(b"old-node")
    state = tmp_path / "state"
    url = install_manifest(artifact_server, "node", make_zip("node"), version="0.2.1")
    manager = UpdateManager(root, "node", manifest_url=url, state_dir=state)

    prepared = manager.prepare()
    applied = manager.apply(prepared["prepared_id"])

    assert applied["ok"] is True
    assert applied["status"] == "awaiting_acceptance"
    transaction = state / "transactions" / prepared["prepared_id"] / "transaction.json"
    assert json.loads(transaction.read_text(encoding="utf-8"))["state"] == "awaiting_acceptance"
    pending_status = manager.status()
    assert pending_status["restart_required"] is False
    assert pending_status["transaction"] == {
        "prepared_id": prepared["prepared_id"], "state": "awaiting_acceptance",
        "from_version": "0.2.0", "to_version": "0.2.1",
    }
    backup = state / "backups" / "node" / prepared["prepared_id"]
    prepared_dir = state / "prepared" / prepared["prepared_id"]
    assert backup.is_dir() and prepared_dir.is_dir()

    committed = manager.commit(prepared["prepared_id"])

    assert committed["ok"] is True, committed
    assert committed["status"] == "committed"
    assert manager.status()["last_download"]["source"] == "origin"
    assert target.read_bytes() == b"new-node"
    assert _json_object((state / "applied-node.json").read_bytes())["restart_required"] is False
    assert not backup.exists() and not prepared_dir.exists() and not transaction.exists()


@pytest.mark.parametrize(("frozen", "original", "expected_flags"), [
    (False, ["-X", "utf8", "-m", "tether.node.agent"], ["-X", "utf8"]),
    (False, None, []),
    (True, ["frozen-dispatcher"], []),
], ids=["module-invocation", "no-orig-argv", "frozen-dispatcher"])
def test_node_watchdog_uses_a_module_command(artifact_server, tmp_path, monkeypatch, frozen, original,
                                            expected_flags):
    from tether import node, updates

    root = tmp_path / "install"
    seed_version(root)
    url = install_manifest(artifact_server, "node", make_zip("node"))
    manager = UpdateManager(root, "node", manifest_url=url, state_dir=tmp_path / "state", enable_sentinel=True)
    prepared = manager.prepare()
    assert prepared["ok"] is True, prepared
    args = ["--device", "test-node"]
    monkeypatch.setattr(sys, "argv", [str(root / "tether/node/agent.py"), *args])
    monkeypatch.setattr(sys, "orig_argv", [sys.executable, *original, *args] if original else None, raising=False)
    monkeypatch.setattr(sys, "frozen", frozen, raising=False)
    commands = []
    monkeypatch.setattr(updates, "spawn_detached_sentinel", lambda **kwargs: commands.append(kwargs["restart_cmd"]))

    applied = manager.apply(prepared["prepared_id"])

    assert applied["ok"] is True, applied
    assert commands == [[sys.executable, *expected_flags, "-m", f"{node.__name__}.agent", *args]]


def test_deep_update_state_keeps_long_assets_through_restart_and_rollback(artifact_server, tmp_path):
    root = tmp_path / "node"
    seed_version(root)
    relative = "tether/node/bin/agents-runtime/web/_next/static/media/font-cyrillic-ext-v1.woff2"
    target = root / relative
    target.parent.mkdir(parents=True)
    target.write_bytes(b"old-font")
    state = tmp_path / ("s" * max(1, 159 - len(str(tmp_path))))
    archive = make_zip("node", extra={relative: b"new-font"})
    url = install_manifest(artifact_server, "node", archive)
    manager = UpdateManager(root, "node", manifest_url=url, state_dir=state)
    prepared = manager.prepare()
    assert prepared["ok"], prepared.get("error_code")
    pid = prepared["prepared_id"]
    assert len(str(state / "prepared" / pid / relative)) > 260
    assert manager.apply(pid)["status"] == "awaiting_acceptance"
    assert target.read_bytes() == b"new-font"
    restarted = UpdateManager(root, "node", manifest_url=url, state_dir=state)
    assert restarted.rollback(pid)["ok"]
    assert target.read_bytes() == b"old-font"
    assert not (state / "prepared" / pid).exists()


def test_node_transaction_rolls_back_after_manager_recreation(
        artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    target = root / "tether" / "node" / "agent.py"
    target.parent.mkdir(parents=True)
    target.write_bytes(b"old-node")
    state = tmp_path / "state"
    url = install_manifest(artifact_server, "node", make_zip("node"), version="0.2.1")
    manager = UpdateManager(root, "node", manifest_url=url, state_dir=state)
    prepared = manager.prepare()
    assert manager.apply(prepared["prepared_id"])["status"] == "awaiting_acceptance"

    restarted = UpdateManager(root, "node", manifest_url=url, state_dir=state)
    rolled_back = restarted.rollback(prepared["prepared_id"])

    assert rolled_back["ok"] is True, rolled_back
    assert rolled_back["status"] == "rolled_back"
    assert target.read_bytes() == b"old-node"
    assert json.loads((root / "version.json").read_text(encoding="utf-8"))["components"]["node"] == "0.2.0"
    assert not (root / "pyproject.toml").exists()


def test_node_transaction_rejects_invalid_id_and_wrong_component(
        artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = install_manifest(artifact_server, "node", make_zip("node"), version="0.2.1")
    node = UpdateManager(root, "node", manifest_url=url, state_dir=tmp_path / "state")
    prepared = node.prepare()
    assert node.apply(prepared["prepared_id"])["status"] == "awaiting_acceptance"

    assert node.commit("../" + prepared["prepared_id"])["error_code"] == "invalid_prepared_id"
    app = UpdateManager(root, "app", state_dir=tmp_path / "state")
    assert app.rollback(prepared["prepared_id"])["error_code"] == "transaction_mismatch"


def test_node_transaction_rejects_target_outside_install_root(
        artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = install_manifest(artifact_server, "node", make_zip("node"), version="0.2.1")
    manager = UpdateManager(root, "node", manifest_url=url, state_dir=tmp_path / "state")
    prepared = manager.prepare()
    assert manager.apply(prepared["prepared_id"])["status"] == "awaiting_acceptance"
    transaction_path = (manager.state_dir / "transactions" / prepared["prepared_id"]
                        / "transaction.json")
    transaction = json.loads(transaction_path.read_text(encoding="utf-8"))
    transaction["targets"][0]["target"] = str(tmp_path / "outside.txt")
    transaction_path.write_text(json.dumps(transaction), encoding="utf-8")

    result = manager.rollback(prepared["prepared_id"])

    assert result["ok"] is False
    assert result["error_code"] == "transaction_target_invalid"
    assert (tmp_path / "outside.txt").exists() is False


def test_node_rollback_failure_keeps_recovery_transaction(
        artifact_server: ArtifactServer, tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = install_manifest(artifact_server, "node", make_zip("node"), version="0.2.1")
    manager = UpdateManager(root, "node", manifest_url=url, state_dir=tmp_path / "state")
    prepared = manager.prepare()
    assert manager.apply(prepared["prepared_id"])["status"] == "awaiting_acceptance"
    monkeypatch.setattr(manager, "_rollback", lambda _targets: False)

    result = manager.rollback(prepared["prepared_id"])

    transaction_path = (manager.state_dir / "transactions" / prepared["prepared_id"]
                        / "transaction.json")
    assert result["ok"] is False and result["error_code"] == "rollback_failed"
    assert json.loads(transaction_path.read_text(encoding="utf-8"))["state"] == "recovery_required"
    assert (manager.state_dir / "backups" / "node" / prepared["prepared_id"]).is_dir()


@pytest.mark.parametrize("action", ["commit", "rollback"])
def test_updates_cli_dispatches_node_transaction_actions(tmp_path: Path, monkeypatch, capsys, action: str) -> None:
    from tether import updates_cli

    calls = []

    class Manager:
        def __init__(self, **_kwargs):
            pass

        def commit(self, prepared_id):
            calls.append(("commit", prepared_id))
            return {"ok": True, "status": "committed"}

        def rollback(self, prepared_id):
            calls.append(("rollback", prepared_id))
            return {"ok": True, "status": "rolled_back"}

    monkeypatch.setattr(updates_cli, "UpdateManager", Manager)
    assert updates_cli.main([action, "--component", "node", "--prepared-id", "a" * 32,
                             "--root", str(tmp_path), "--state-dir", str(tmp_path / "state")]) == 0
    assert calls == [(action, "a" * 32)]
    assert json.loads(capsys.readouterr().out)["ok"] is True


@pytest.mark.skipif(os.name != "nt", reason="Windows denies replacement while a reader holds the file")
def test_atomic_update_waits_for_windows_reader(tmp_path: Path) -> None:
    manager = UpdateManager(tmp_path, "node", state_dir=tmp_path / "state")
    target = tmp_path / "transaction.json"
    target.write_bytes(b"previous")
    with target.open("rb") as reader:
        release = threading.Timer(0.08, reader.close)
        release.start()
        try:
            manager._write_atomic(target, b"next")
        finally:
            release.join()
    assert target.read_bytes() == b"next"


def test_node_skips_unchanged_files(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    target = root / "tether" / "node" / "agent.py"
    target.parent.mkdir(parents=True)
    target.write_bytes(b"new-node")
    url = install_manifest(artifact_server, "node", make_zip("node"), version="0.2.1")
    manager = UpdateManager(root, "node", manifest_url=url, state_dir=tmp_path / "state")
    prepared = manager.prepare()
    with target.open("rb"):
        result = manager.apply(prepared["prepared_id"])
    assert result["ok"]
    assert not list(Path(result["backup_dir"]).rglob("agent.py"))


def test_node_apply_failure_still_restores_replaced_files(
        artifact_server: ArtifactServer, tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "install"
    seed_version(root)
    target = root / "tether" / "node" / "agent.py"
    target.parent.mkdir(parents=True)
    target.write_bytes(b"old-node")
    url = install_manifest(artifact_server, "node", make_zip("node"), version="0.2.1")
    manager = UpdateManager(root, "node", manifest_url=url, state_dir=tmp_path / "state")
    prepared = manager.prepare()
    original = manager._write_atomic
    replacements = 0

    def fail_during_apply(path: Path, data: bytes) -> None:
        nonlocal replacements
        if path == target:
            replacements += 1
            if replacements == 1:
                raise OSError(28, "injected update failure")
        original(path, data)

    monkeypatch.setattr(manager, "_write_atomic", fail_during_apply)
    result = manager.apply(prepared["prepared_id"])

    assert result["ok"] is False
    assert "agent.py" in result["error"] and "28" in result["error"]
    assert "injected" not in result["error"]
    assert target.read_bytes() == b"old-node"


def test_checkout_state_hides_the_git_console_on_windows(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "checkout"
    (root / ".git").mkdir(parents=True)
    manager = UpdateManager(root, "node", dsh_home=tmp_path / "dsh", manifest_url="http://127.0.0.1:1/x",
                            state_dir=tmp_path / "state")
    captured = {}

    def fake_run(args, **kwargs):
        captured.update(kwargs)
        return subprocess.CompletedProcess(args, 0, "", "")

    monkeypatch.setattr("tether.updates.subprocess.run", fake_run)
    assert manager.checkout_state() == "clean"
    if os.name == "nt":
        assert captured["creationflags"] & 0x08000000


def test_dirty_file_dependency_checkout_updates_packaged_files_only(
    artifact_server: ArtifactServer, tmp_path: Path
) -> None:
    root = tmp_path / "app-root"
    seed_version(root)
    dsh_home = tmp_path / "dsh"
    profile_dir = dsh_home / "profiles" / "desktop"
    packages = profile_dir / "node_modules"
    source_packages = tmp_path / "source" / "packages"
    package_names = {
        "dsh-plugin-tether": "tether-dsh-plugin",
        "dsh-plugin-tether-client": "tether-dsh-client",
        "tether-dsh-native-ui": "tether-dsh-native-ui",
        "tether-dsh-surface": "tether-dsh-surface",
    }
    source_dependencies = {
        "tether-dsh-plugin": {
            "tether-dsh-client": "file:../dsh-plugin-tether-client",
            "tether-dsh-native-ui": "file:../tether-dsh-native-ui",
            "tether-dsh-surface": "file:../tether-dsh-surface",
        },
        "tether-dsh-client": {"tether-dsh-native-ui": "file:../tether-dsh-native-ui"},
    }
    profile_dir.mkdir(parents=True)
    (profile_dir / "package.json").write_text(json.dumps({
        "dependencies": {"tether-dsh-plugin": "file:" + os.path.relpath(
            source_packages / "dsh-plugin-tether", profile_dir)},
    }), encoding="utf-8")
    for source_name, package_name in package_names.items():
        profile_package = packages / package_name
        profile_package.mkdir(parents=True)
        (profile_package / "package.json").write_text(
            json.dumps({"name": package_name, "version": "0.2.5"}), encoding="utf-8")
        source_package = source_packages / source_name
        (source_package / "lib").mkdir(parents=True)
        (source_package / "package.json").write_text(json.dumps({
            "name": package_name,
            "version": "0.2.1",
            "dependencies": source_dependencies.get(package_name, {}),
        }), encoding="utf-8")
        (source_package / "lib" / ("client.js" if source_name == "dsh-plugin-tether-client" else "index.js")).write_text(
            "const PLUGIN_VERSION = '0.2.1'" if source_name == "dsh-plugin-tether-client" else "old source",
            encoding="utf-8",
        )
    profile_client = packages / "tether-dsh-client"
    (profile_client / "lib").mkdir()
    (profile_client / "lib" / "client.js").write_text("const PLUGIN_VERSION = '0.2.5'", encoding="utf-8")
    subprocess.run(["git", "init", str(tmp_path / "source")], capture_output=True, check=True)
    user_change = source_packages / "dsh-plugin-tether" / "user-edit.txt"
    user_change.write_text("keep", encoding="utf-8")

    newer_packages = {
        "dsh-plugin-tether/package.json": json.dumps({
            "name": "tether-dsh-plugin", "version": "0.2.10",
            "dependencies": source_dependencies["tether-dsh-plugin"],
        }).encode(),
        "dsh-plugin-tether-client/package.json": json.dumps({
            "name": "tether-dsh-client", "version": "0.2.10",
            "dependencies": source_dependencies["tether-dsh-client"],
        }).encode(),
        "tether-dsh-native-ui/package.json": json.dumps(
            {"name": "tether-dsh-native-ui", "version": "0.2.10"}).encode(),
        "tether-dsh-surface/package.json": json.dumps(
            {"name": "tether-dsh-surface", "version": "0.2.10"}).encode(),
    }
    archive = make_zip("plugin", version="0.2.10", extra={
        **{f"packages/{path}": value for path, value in newer_packages.items()},
        "packages/dsh-plugin-tether-client/lib/client.js": b"const PLUGIN_VERSION = '0.2.10'",
    })
    url = install_manifest(artifact_server, "plugin", archive, version="0.2.10")
    manager = UpdateManager(root, "plugin", dsh_home=dsh_home, manifest_url=url,
                            state_dir=tmp_path / "state", profile="desktop")

    prepared = manager.prepare()
    assert prepared["ok"] is True, prepared
    applied = manager.apply(prepared["prepared_id"])

    assert applied["ok"] is True, applied
    assert user_change.read_text(encoding="utf-8") == "keep"
    assert "0.2.10" in (source_packages / "dsh-plugin-tether-client" / "lib" / "client.js").read_text(
        encoding="utf-8")
    assert json.loads((source_packages / "dsh-plugin-tether" / "package.json").read_text(
        encoding="utf-8"))["version"] == "0.2.10"
    status = subprocess.run(
        ["git", "-C", str(tmp_path / "source"), "status", "--porcelain", "--untracked-files=all"],
        capture_output=True, text=True, check=True)
    assert "user-edit.txt" in status.stdout


def test_plugin_apply_failure_restores_previously_replaced_package_file(
    artifact_server: ArtifactServer, tmp_path: Path
) -> None:
    root = tmp_path / "install"
    seed_version(root)
    dsh_home = tmp_path / "dsh"
    packages = dsh_home / "profiles/desktop/node_modules"
    for name in ("tether-dsh-plugin", "tether-dsh-client", "tether-dsh-native-ui", "tether-dsh-surface"):
        package = packages / name
        (package / "lib").mkdir(parents=True)
        (package / "package.json").write_text(json.dumps({"name": name, "version": "0.2.0"}), encoding="utf-8")
    plugin_json = packages / "tether-dsh-plugin/package.json"
    client_js = packages / "tether-dsh-client/lib/client.js"
    plugin_json.write_bytes(b'{"name":"tether-dsh-plugin","version":"0.2.0"}')
    client_js.write_text("const PLUGIN_VERSION = '0.2.0'", encoding="utf-8")
    url = install_manifest(artifact_server, "plugin", make_zip("plugin"))
    manager = UpdateManager(root, "plugin", dsh_home=dsh_home, manifest_url=url,
                            state_dir=tmp_path / "state")
    prepared = manager.prepare()
    write_atomic = manager._write_atomic

    failed = False

    def fail_on_client(target: Path, data: bytes) -> None:
        nonlocal failed
        if target == client_js and not failed:
            failed = True
            raise OSError("injected plugin write failure")
        write_atomic(target, data)

    manager._write_atomic = fail_on_client  # type: ignore[method-assign]
    result = manager.apply(prepared["prepared_id"])

    assert result["ok"] is False
    assert result["error_code"] == "apply_failed"
    assert plugin_json.read_bytes() == b'{"name":"tether-dsh-plugin","version":"0.2.0"}'
    assert client_js.read_text(encoding="utf-8") == "const PLUGIN_VERSION = '0.2.0'"


def test_activity_fails_closed_for_active_local_run_and_unreadable_native_session(tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    database = root / "apps/tether-app/data/node-local.db"
    database.parent.mkdir(parents=True)
    connection = sqlite3.connect(database)
    connection.execute("CREATE TABLE runs (state TEXT)")
    connection.execute("INSERT INTO runs(state) VALUES ('running')")
    connection.commit()
    connection.close()
    dsh_home = tmp_path / "dsh"
    native_log = dsh_home / "sessions/work/session/session.v1.jsonl"
    native_log.parent.mkdir(parents=True)
    native_log.write_bytes(b"not valid utf-8 \\xff")
    manager = UpdateManager(root, "app", dsh_home=dsh_home, state_dir=tmp_path / "state")

    result = manager.activity()

    assert result == {"ok": True, "busy": True, "reason": "node_run_active"}
    connection = sqlite3.connect(database)
    connection.execute("UPDATE runs SET state='completed'")
    connection.commit()
    connection.close()
    result = manager.activity()
    assert result == {"ok": True, "busy": True, "reason": "activity_unknown"}


def test_mid_apply_failure_rolls_back_replaced_files(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    app = root / "apps" / "tether-app"
    app.mkdir(parents=True)
    (app / "main.js").write_bytes(b"old-main")
    (app / "preload.js").write_bytes(b"old-preload")
    (app / "package.json").write_text('{"dependencies":{},"devDependencies":{}}', encoding="utf-8")
    url = install_manifest(artifact_server, "app", make_zip("app"))
    manager = UpdateManager(root, "app", manifest_url=url, state_dir=tmp_path / "state")
    prepared = manager.prepare()
    assert prepared["ok"] is True
    write_atomic = manager._write_atomic
    failed = False

    def fail_once(target: Path, data: bytes) -> None:
        nonlocal failed
        if not failed and target.name == "preload.js":
            failed = True
            raise OSError("injected failure")
        write_atomic(target, data)

    manager._write_atomic = fail_once  # type: ignore[method-assign]
    result = manager.apply(prepared["prepared_id"])

    assert result["ok"] is False
    assert result["error_code"] == "apply_failed"
    assert (app / "main.js").read_bytes() == b"old-main"
    assert (app / "preload.js").read_bytes() == b"old-preload"
    assert json.loads((root / "version.json").read_text(encoding="utf-8"))["components"]["app"] == "0.2.0"


def test_apply_retry_uses_unique_backup_path_and_preserves_collision(
    artifact_server: ArtifactServer, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "install"
    seed_version(root)
    app = root / "apps" / "tether-app"
    app.mkdir(parents=True)
    (app / "main.js").write_bytes(b"old-main")
    (app / "preload.js").write_bytes(b"old-preload")
    (app / "package.json").write_text('{"dependencies":{},"devDependencies":{}}', encoding="utf-8")
    url = install_manifest(artifact_server, "app", make_zip("app"))
    manager = UpdateManager(root, "app", manifest_url=url, state_dir=tmp_path / "state")
    prepared = manager.prepare()
    assert prepared["ok"] is True, prepared
    monkeypatch.setattr(time, "time", lambda: 123.0)
    write_atomic = manager._write_atomic
    failed = False

    def fail_once(target: Path, data: bytes) -> None:
        nonlocal failed
        if not failed and target.name == "preload.js":
            failed = True
            raise OSError("injected failure before retry")
        write_atomic(target, data)

    manager._write_atomic = fail_once  # type: ignore[method-assign]
    first = manager.apply(prepared["prepared_id"])
    assert first["error_code"] == "apply_failed"
    assert (app / "main.js").read_bytes() == b"old-main"

    backups = tmp_path / "state" / "backups" / "app"
    backup_dir = backups / prepared["prepared_id"]
    timestamp_collision = backup_dir.with_name(backup_dir.name + "-123")
    timestamp_collision.mkdir()
    sentinel = timestamp_collision / "keep.txt"
    sentinel.write_text("do not replace", encoding="utf-8")

    second = manager.apply(prepared["prepared_id"])
    assert second["ok"] is True, second
    assert sentinel.read_text(encoding="utf-8") == "do not replace"
    retained = list(backups.glob(prepared["prepared_id"] + "-123-*"))
    assert len(retained) == 1
    assert (retained[0] / "0" / "apps" / "tether-app" / "main.js").read_bytes() == b"old-main"
    assert (backup_dir / "0" / "apps" / "tether-app" / "main.js").read_bytes() == b"old-main"


@pytest.mark.skipif(os.name != "nt", reason="Windows 8.3 aliases only")
def test_file_dependency_expands_windows_short_paths(tmp_path: Path) -> None:
    import ctypes

    package = tmp_path / "tether-dsh-surface"
    package.mkdir()
    buffer = ctypes.create_unicode_buffer(32768)
    assert ctypes.windll.kernel32.GetShortPathNameW(str(package), buffer, 32768)
    if buffer.value == str(package):
        pytest.skip("8.3 names are disabled on this volume")
    expanded = UpdateManager._file_dependency_path("file:" + buffer.value, tmp_path)
    assert expanded == Path(os.path.abspath(package))


def test_plugin_maps_zip_sources_to_existing_profile_packages(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "app-root"
    seed_version(root)
    dsh_home = tmp_path / "dsh"
    packages = dsh_home / "profiles" / "work" / "node_modules"
    for name in ("tether-dsh-plugin", "tether-dsh-client", "tether-dsh-native-ui", "tether-dsh-surface"):
        (packages / name / "lib").mkdir(parents=True)
        (packages / name / "package.json").write_text(json.dumps({"name": name, "version": "0.2.0"}), encoding="utf-8")
    (packages / "tether-dsh-client" / "lib" / "client.js").write_text(
        "const PLUGIN_VERSION = '0.2.0'", encoding="utf-8")
    url = install_manifest(artifact_server, "plugin", make_zip("plugin"))
    manager = UpdateManager(root, "plugin", dsh_home=dsh_home, manifest_url=url, state_dir=tmp_path / "state", profile="work")

    assert manager.check()["current_version"] == "0.2.0"
    prepared = manager.prepare()
    assert prepared["ok"] is True
    result = manager.apply(prepared["prepared_id"])

    assert result["ok"] is True
    assert result["restart_required"] is False
    assert result["restart_scheduled"] is False
    assert manager.status()["restart_required"] is False
    assert json.loads((packages / "tether-dsh-plugin" / "package.json").read_text(encoding="utf-8"))["version"] == "0.2.1"
    assert "0.2.1" in (packages / "tether-dsh-client" / "lib" / "client.js").read_text(encoding="utf-8")
    assert json.loads((root / "version.json").read_text(encoding="utf-8"))["components"]["plugin"] == "0.2.0"
    assert manager.status()["current_version"] == "0.2.1"
    mirrored = json.loads((dsh_home / "storages" / "tether" / "updates" / "applied-plugin.json")
                          .read_text(encoding="utf-8"))
    assert mirrored["version"] == "0.2.1"
    assert mirrored["restart_required"] is False


@pytest.mark.parametrize("fail_source_write", [False, True])
def test_plugin_file_dependencies_update_source_and_profile_transactionally(
    artifact_server: ArtifactServer, tmp_path: Path, fail_source_write: bool
) -> None:
    root = tmp_path / "app-root"
    seed_version(root)
    dsh_home = tmp_path / "dsh"
    profile_dir = dsh_home / "profiles" / "desktop"
    packages = profile_dir / "node_modules"
    source_packages = tmp_path / "plugin" / "packages"
    package_names = {
        "dsh-plugin-tether": "tether-dsh-plugin",
        "dsh-plugin-tether-client": "tether-dsh-client",
        "tether-dsh-native-ui": "tether-dsh-native-ui",
        "tether-dsh-surface": "tether-dsh-surface",
    }
    source_dependencies = {
        "tether-dsh-plugin": {
            "tether-dsh-client": "file:../dsh-plugin-tether-client",
            "tether-dsh-native-ui": "file:../tether-dsh-native-ui",
            "tether-dsh-surface": "file:../tether-dsh-surface",
        },
        "tether-dsh-client": {"tether-dsh-native-ui": "file:../tether-dsh-native-ui"},
    }
    profile_dir.mkdir(parents=True)
    (profile_dir / "package.json").write_text(json.dumps({
        "dependencies": {"tether-dsh-plugin": "file:" + os.path.relpath(
            source_packages / "dsh-plugin-tether", profile_dir)},
    }), encoding="utf-8")
    for source_name, package_name in package_names.items():
        profile_package = packages / package_name
        profile_package.mkdir(parents=True)
        (profile_package / "package.json").write_text(json.dumps({"name": package_name, "version": "0.2.5"}), encoding="utf-8")
        source_package = source_packages / source_name
        (source_package / "lib").mkdir(parents=True)
        (source_package / "package.json").write_text(json.dumps({
            "name": package_name,
            "version": "0.2.1",
            "dependencies": source_dependencies.get(package_name, {}),
        }), encoding="utf-8")
        (source_package / "lib" / ("client.js" if source_name == "dsh-plugin-tether-client" else "index.js")).write_text(
            "const PLUGIN_VERSION = '0.2.1'" if source_name == "dsh-plugin-tether-client" else "old source",
            encoding="utf-8",
        )
    profile_client = packages / "tether-dsh-client"
    (profile_client / "lib").mkdir()
    (profile_client / "lib" / "client.js").write_text("const PLUGIN_VERSION = '0.2.5'", encoding="utf-8")
    retained = source_packages / "dsh-plugin-tether" / "user-note.txt"
    retained.write_text("preserve", encoding="utf-8")

    newer_packages = {
        "dsh-plugin-tether/package.json": json.dumps({
            "name": "tether-dsh-plugin", "version": "0.2.10", "dependencies": source_dependencies["tether-dsh-plugin"]
        }).encode(),
        "dsh-plugin-tether-client/package.json": json.dumps({
            "name": "tether-dsh-client", "version": "0.2.10",
            "dependencies": source_dependencies["tether-dsh-client"],
        }).encode(),
        "tether-dsh-native-ui/package.json": json.dumps({"name": "tether-dsh-native-ui", "version": "0.2.10"}).encode(),
        "tether-dsh-surface/package.json": json.dumps({"name": "tether-dsh-surface", "version": "0.2.10"}).encode(),
    }
    archive = make_zip("plugin", version="0.2.10", extra={
        **{f"packages/{path}": value for path, value in newer_packages.items()},
        "packages/dsh-plugin-tether-client/lib/client.js": b"const PLUGIN_VERSION = '0.2.10'",
    })
    url = install_manifest(artifact_server, "plugin", archive, version="0.2.10")
    manager = UpdateManager(root, "plugin", dsh_home=dsh_home, manifest_url=url, state_dir=tmp_path / "state")

    checked = manager.check()
    prepared = manager.prepare()

    assert checked["current_version"] == "0.2.5"
    assert checked["update_available"] is True
    assert prepared["ok"] is True, prepared
    if fail_source_write:
        write_atomic = manager._write_atomic
        failed = False

        def fail_once(target: Path, data: bytes) -> None:
            nonlocal failed
            if not failed and target == source_packages / "dsh-plugin-tether-client" / "lib" / "client.js":
                failed = True
                raise OSError("injected source package write failure")
            write_atomic(target, data)

        manager._write_atomic = fail_once  # type: ignore[method-assign]

    result = manager.apply(prepared["prepared_id"])

    if fail_source_write:
        assert result["ok"] is False
        assert result["error_code"] == "apply_failed"
        assert "0.2.1" in (source_packages / "dsh-plugin-tether-client" / "lib" / "client.js").read_text(encoding="utf-8")
        assert "0.2.5" in (packages / "tether-dsh-client" / "lib" / "client.js").read_text(encoding="utf-8")
        assert retained.read_text(encoding="utf-8") == "preserve"
        return

    assert result["ok"] is True, result
    assert result["restart_required"] is False
    assert "0.2.10" in (source_packages / "dsh-plugin-tether-client" / "lib" / "client.js").read_text(encoding="utf-8")
    assert "0.2.10" in (packages / "tether-dsh-client" / "lib" / "client.js").read_text(encoding="utf-8")
    for source_name, package_name in package_names.items():
        source_manifest = json.loads((source_packages / source_name / "package.json").read_text(encoding="utf-8"))
        profile_manifest = json.loads((packages / package_name / "package.json").read_text(encoding="utf-8"))
        assert source_manifest["version"] == profile_manifest["version"] == "0.2.10"
    assert retained.read_text(encoding="utf-8") == "preserve"
    assert manager.status()["current_version"] == "0.2.10"


def test_plugin_version_uses_the_oldest_profile_package_manifest(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "app-root"
    seed_version(root)
    dsh_home = tmp_path / "dsh"
    packages = dsh_home / "profiles" / "desktop" / "node_modules"
    for name in ("tether-dsh-plugin", "tether-dsh-client", "tether-dsh-native-ui", "tether-dsh-surface"):
        package = packages / name
        (package / "lib").mkdir(parents=True)
        version = "0.2.5" if name == "tether-dsh-surface" else "0.2.10"
        (package / "package.json").write_text(json.dumps({"name": name, "version": version}), encoding="utf-8")
    (packages / "tether-dsh-client" / "lib" / "client.js").write_text(
        "const PLUGIN_VERSION = '0.2.10'", encoding="utf-8")
    state_dir = tmp_path / "state"
    state_dir.mkdir()
    (state_dir / "installed-plugin.json").write_text(json.dumps({"version": "0.2.10"}), encoding="utf-8")
    url = install_manifest(artifact_server, "plugin", make_zip("plugin", version="0.2.10"), version="0.2.10")
    manager = UpdateManager(root, "plugin", dsh_home=dsh_home, manifest_url=url, state_dir=state_dir)

    status = manager.status()
    checked = manager.check()

    assert status["current_version"] == "0.2.5"
    assert checked["current_version"] == "0.2.5"
    assert checked["update_available"] is True


def test_plugin_version_prefers_the_installed_profile_over_a_newer_source_checkout(
        artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "app-root"
    seed_version(root)
    dsh_home = tmp_path / "dsh"
    profile_dir = dsh_home / "profiles" / "desktop"
    packages = profile_dir / "node_modules"
    source_packages = tmp_path / "plugin" / "packages"
    package_names = {
        "dsh-plugin-tether": "tether-dsh-plugin",
        "dsh-plugin-tether-client": "tether-dsh-client",
        "tether-dsh-native-ui": "tether-dsh-native-ui",
        "tether-dsh-surface": "tether-dsh-surface",
    }
    source_dependencies = {
        "tether-dsh-plugin": {
            "tether-dsh-client": "file:../dsh-plugin-tether-client",
            "tether-dsh-native-ui": "file:../tether-dsh-native-ui",
            "tether-dsh-surface": "file:../tether-dsh-surface",
        },
        "tether-dsh-client": {"tether-dsh-native-ui": "file:../tether-dsh-native-ui"},
    }
    profile_dir.mkdir(parents=True)
    (profile_dir / "package.json").write_text(json.dumps({
        "dependencies": {"tether-dsh-plugin": "file:" + os.path.relpath(
            source_packages / "dsh-plugin-tether", profile_dir)},
    }), encoding="utf-8")
    for source_name, package_name in package_names.items():
        profile_package = packages / package_name
        profile_package.mkdir(parents=True)
        (profile_package / "package.json").write_text(
            json.dumps({"name": package_name, "version": "0.2.24"}), encoding="utf-8")
        source_package = source_packages / source_name
        (source_package / "lib").mkdir(parents=True)
        (source_package / "package.json").write_text(json.dumps({
            "name": package_name,
            "version": "0.2.25",
            "dependencies": source_dependencies.get(package_name, {}),
        }), encoding="utf-8")
        (source_package / "lib" / ("client.js" if source_name == "dsh-plugin-tether-client" else "index.js")).write_text(
            "const PLUGIN_VERSION = '0.2.25'" if source_name == "dsh-plugin-tether-client" else "source",
            encoding="utf-8",
        )
    (packages / "tether-dsh-client" / "lib").mkdir()
    (packages / "tether-dsh-client" / "lib" / "client.js").write_text(
        "const PLUGIN_VERSION = '0.2.24'", encoding="utf-8")
    url = install_manifest(artifact_server, "plugin", make_zip("plugin", version="0.2.25"), version="0.2.25")
    manager = UpdateManager(root, "plugin", dsh_home=dsh_home, manifest_url=url, state_dir=tmp_path / "state")

    health = manager.plugin_health()
    checked = manager.check()

    assert health["ok"] is True
    assert health["version"] == "0.2.24"
    assert health["profile_version"] == "0.2.24"
    assert health["source_version"] == "0.2.25"
    assert checked["current_version"] == "0.2.24"
    assert checked["update_available"] is True


@pytest.mark.parametrize(("legacy_ui", "scheduled"), [(False, True), (True, True), (True, False)])
def test_plugin_apply_reports_a_scheduled_dsh_restart(
        artifact_server: ArtifactServer, tmp_path: Path, monkeypatch, legacy_ui: bool, scheduled: bool) -> None:
    root = tmp_path / "app-root"
    seed_version(root)
    dsh_home = tmp_path / "dsh"
    packages = dsh_home / "profiles" / "desktop" / "node_modules"
    for name in ("tether-dsh-plugin", "tether-dsh-client", "tether-dsh-native-ui", "tether-dsh-surface"):
        (packages / name / "lib").mkdir(parents=True)
        (packages / name / "package.json").write_text(json.dumps({"name": name, "version": "0.2.0"}), encoding="utf-8")
    (packages / "tether-dsh-client" / "lib" / "client.js").write_text(
        "const PLUGIN_VERSION = '0.2.0'", encoding="utf-8")
    url = install_manifest(artifact_server, "plugin", make_zip("plugin"))
    manager = UpdateManager(root, "plugin", dsh_home=dsh_home, manifest_url=url,
                            state_dir=tmp_path / "state")
    prepared = manager.prepare()
    assert prepared["ok"] is True

    descriptor = dsh_home / "storages" / "tether" / "native-surface.json"
    descriptor.parent.mkdir(parents=True, exist_ok=True)
    descriptor.write_text(json.dumps({"version": 1, "pid": 424242, "plugin_version": "0.2.0"}),
                          encoding="utf-8")
    monkeypatch.setattr(manager, "_dsh_host_pid", lambda: 424242)
    seen = {}

    def fake_restart(**kwargs):
        seen.update(kwargs)
        return scheduled

    monkeypatch.setattr(manager, "_spawn_dsh_restart", fake_restart)
    if legacy_ui:
        from tether.node.dsh_restart import SHADOWED_HOST_UI_PACKAGES
        scope = packages / "@deepseek-ai"
        for name in SHADOWED_HOST_UI_PACKAGES:
            (scope / name).mkdir(parents=True)
            (scope / name / "package.json").write_text(json.dumps({
                "name": "@deepseek-ai/" + name, "version": "0.2.1-rc.2",
            }), encoding="utf-8")
        (scope / "other").mkdir()
    result = manager.apply(prepared["prepared_id"])

    assert result["ok"] is True, result
    assert result["restart_required"] is True
    assert result["restart_scheduled"] is scheduled
    assert result.get("requires_host_restart", False) is legacy_ui
    for state in (manager.state_dir, dsh_home / "storages" / "tether" / "updates"):
        applied = json.loads((state / "applied-plugin.json").read_text(encoding="utf-8"))
        assert applied.get("requires_host_restart", False) is legacy_ui
    if legacy_ui:
        assert seen == {"delay": 1.5, "expect_plugin_version": "", "host_pid": 424242}
        assert manager.status()["requires_host_restart"] is True
        assert [p.name for p in scope.iterdir()] == ["other"]
        backup, = packages.parent.glob(".tether-previous-ui-*")
        assert {p.name for p in backup.iterdir()} == set(SHADOWED_HOST_UI_PACKAGES)
    else:
        assert seen == {"delay": PLUGIN_HOT_RELOAD_GRACE, "expect_plugin_version": "0.2.1", "host_pid": 424242}


def test_dsh_host_still_needs_restart_after_manual_ui_quarantine(tmp_path):
    manager = UpdateManager(tmp_path / "app", "plugin", dsh_home=tmp_path / "dsh",
                            state_dir=tmp_path / "state", manifest_url="https://example.invalid/manifest.json")
    manifest = manager.dsh_home / "profiles" / "desktop" / "node_modules" / "tether-dsh-native-ui" / "package.json"
    manifest.parent.mkdir(parents=True)
    manifest.write_text("{}", encoding="utf-8")
    previous = tmp_path / "previous.json"
    previous.write_text(json.dumps({"dependencies": {"@deepseek-ai/dsh-client-ui-chat": "0.2.1-rc.2"}}))
    assert manager._retire_pinned_dsh_ui([(manifest, previous)]) is True


def test_plugin_apply_refuses_if_host_profile_changes_after_prepare(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "app-root"
    seed_version(root)
    dsh_home = tmp_path / "dsh"
    packages = dsh_home / "profiles" / "work" / "node_modules"
    for name in ("tether-dsh-plugin", "tether-dsh-client", "tether-dsh-native-ui", "tether-dsh-surface"):
        (packages / name / "lib").mkdir(parents=True)
        (packages / name / "package.json").write_text(json.dumps({"name": name, "version": "0.2.0"}), encoding="utf-8")
    (packages / "tether-dsh-client" / "lib" / "client.js").write_text(
        "const PLUGIN_VERSION = '0.2.0'", encoding="utf-8")
    url = install_manifest(artifact_server, "plugin", make_zip("plugin"))
    manager = UpdateManager(root, "plugin", dsh_home=dsh_home, manifest_url=url,
                            state_dir=tmp_path / "state", profile="work")
    prepared = manager.prepare()
    assert prepared["ok"] is True

    manager.profile = "desktop"
    result = manager.apply(prepared["prepared_id"])

    assert result["ok"] is False
    assert result["error_code"] == "plugin_profile_changed"
    assert "0.2.0" in (packages / "tether-dsh-client" / "lib" / "client.js").read_text(encoding="utf-8")


def test_missing_remote_manifest_is_reported_without_claiming_a_version(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    manager = UpdateManager(root, "app", manifest_url=artifact_server.base + "/missing.json",
                            fallback_manifest_urls=[])

    result = manager.check()

    assert result["ok"] is False
    assert result["error_code"] in {"manifest_missing", "manifest_unavailable"}
    assert "http" not in result["error"].lower()


def test_legacy_install_without_component_version_uses_known_020_baseline(tmp_path: Path) -> None:
    root = tmp_path / "legacy"
    root.mkdir()
    manager = UpdateManager(root, "node", dsh_home=tmp_path / "empty-dsh", state_dir=tmp_path / "state")

    result = manager.status()

    assert result["ok"] is True
    assert result["current_version"] == "0.2.0"


@pytest.fixture
def release_workspace():
    # Full Codeg asset paths exceed MAX_PATH under pytest's per-test directory on Windows.
    scratch = Path(__file__).resolve().parents[1] / ".scratch"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="up-", dir=scratch) as folder:
        yield Path(folder)


def test_built_release_archives_prepare_and_apply_for_all_components(
    artifact_server: ArtifactServer, release_workspace: Path, monkeypatch
) -> None:
    import importlib.util
    import re

    tmp_path = release_workspace
    repository = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location("build_release_integration", repository / "scripts" / "build_release.py")
    assert spec and spec.loader
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    builder.OUT = tmp_path / "release"
    version = builder.VERSION
    _use_lockstep_release_fixture(builder, monkeypatch, version)
    builder.main([])

    manifest = json.loads((builder.OUT / "tether-update.json").read_text(encoding="utf-8"))
    for component in ("app", "plugin", "node"):
        archive = (builder.OUT / f"tether-{component}-{version}.zip").read_bytes()
        manifest["components"][component]["url"] = artifact_server.base + f"/{component}.zip"
        artifact_server.files[f"/{component}.zip"] = archive
    artifact_server.files["/manifest.json"] = json.dumps(manifest).encode()
    manifest_url = artifact_server.base + "/manifest.json"

    app_container = tmp_path / "app-install"
    with zipfile.ZipFile(builder.OUT / f"tether-app-{version}.zip") as app_zip:
        app_zip.extractall(app_container)
    app_root = app_container / f"tether-app-{version}"
    (app_root / "version.json").write_text(json.dumps({
        "schema": 1, "components": {"app": "0.2.0", "plugin": "0.2.0", "node": "0.2.0"}
    }), encoding="utf-8")
    app = UpdateManager(app_root, "app", dsh_home=tmp_path / "app-empty-dsh",
                        manifest_url=manifest_url, state_dir=tmp_path / "app-state")
    app_prepared = app.prepare()
    assert app_prepared["ok"] is True, app_prepared
    app_result = app.apply(app_prepared["prepared_id"])
    assert app_result["ok"] is True, app_result
    assert (app_root / "apps/tether-app/main.js").is_file()
    assert (app_root / ".env.example").is_file()

    node_container = tmp_path / "node-install"
    with zipfile.ZipFile(builder.OUT / f"tether-node-{version}.zip") as node_zip:
        node_zip.extractall(node_container)
    node_root = node_container / f"tether-node-{version}"
    (node_root / "version.json").write_text(json.dumps({
        "schema": 1, "components": {"app": "0.2.0", "plugin": "0.2.0", "node": "0.2.0"}
    }), encoding="utf-8")
    node = UpdateManager(node_root, "node", dsh_home=tmp_path / "node-empty-dsh",
                         manifest_url=manifest_url,
                         state_dir=tmp_path / "release-state")
    node_prepared = node.prepare()
    assert node_prepared["ok"] is True, node_prepared
    node_result = node.apply(node_prepared["prepared_id"])
    assert node_result["ok"] is True, node_result
    assert (node_root / "tether/node/agent.py").is_file()

    plugin_root = tmp_path / "plugin-install"
    seed_version(plugin_root)
    dsh_home = tmp_path / "plugin-dsh"
    packages = dsh_home / "profiles/desktop/node_modules"
    for package_name in ("tether-dsh-plugin", "tether-dsh-client", "tether-dsh-native-ui", "tether-dsh-surface"):
        (packages / package_name).mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(builder.OUT / f"tether-plugin-{version}.zip") as plugin_zip:
        for archive_name in plugin_zip.namelist():
            match = re.fullmatch(rf"tether-plugin-{re.escape(version)}/packages/([^/]+)/(.*)", archive_name)
            if not match:
                continue
            source_name, relative = match.groups()
            package_name = {
                "dsh-plugin-tether": "tether-dsh-plugin",
                "dsh-plugin-tether-client": "tether-dsh-client",
                "tether-dsh-native-ui": "tether-dsh-native-ui",
                "tether-dsh-surface": "tether-dsh-surface",
            }[source_name]
            target = packages / package_name / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(plugin_zip.read(archive_name))
    client = packages / "tether-dsh-client/lib/client.js"
    client.write_text(re.sub(rf"(PLUGIN_VERSION\s*=\s*['\"]){re.escape(version)}", r"\g<1>0.2.0",
                             client.read_text(encoding="utf-8")),
                      encoding="utf-8")
    client_package = packages / "tether-dsh-client/package.json"
    package_data = json.loads(client_package.read_text(encoding="utf-8"))
    package_data["version"] = "0.2.0"
    client_package.write_text(json.dumps(package_data), encoding="utf-8")
    plugin = UpdateManager(plugin_root, "plugin", dsh_home=dsh_home, manifest_url=manifest_url,
                           state_dir=tmp_path / "plugin-state")
    plugin_prepared = plugin.prepare()
    assert plugin_prepared["ok"] is True, plugin_prepared
    plugin_result = plugin.apply(plugin_prepared["prepared_id"])
    assert plugin_result["ok"] is True, plugin_result
    assert node.status()["prepared"] == []
    assert plugin.status()["prepared"] == []
    installed_client_package = json.loads((packages / "tether-dsh-client/package.json").read_text(encoding="utf-8"))
    assert installed_client_package["version"] == version
    assert plugin.status()["current_version"] == version
    assert (packages / "tether-dsh-surface/updater/tether/updates.py").is_file()
    updater_root = packages / "tether-dsh-surface/updater"
    cli_result = subprocess.run(
        [sys.executable, "-m", "tether.updates_cli", "status", "--component", "plugin",
         "--root", str(updater_root), "--dsh-home", str(dsh_home), "--state-dir",
         str(tmp_path / "plugin-state")],
        cwd=updater_root, capture_output=True, text=True, timeout=30, check=False,
    )
    assert cli_result.returncode == 0, cli_result.stderr + cli_result.stdout
    assert json.loads(cli_result.stdout)["current_version"] == version


def test_real_020_release_archives_upgrade_with_bootstrap_updater(
    artifact_server: ArtifactServer, tmp_path: Path, monkeypatch
) -> None:
    import importlib.util
    import re

    repository = Path(__file__).resolve().parents[1]
    old_assets = {
        "app": (repository / "release/tether-app-0.2.0.zip",
                "5c979e188e405cd9b878ea00902c4246cef410edca102bae1372c78f6572acc7"),
        "plugin": (repository / "release/tether-plugin-0.2.0.zip",
                   "6c9349326467e655b7ad243648b40999c09be8c3e394ffb60596f6677bd6d7b9"),
    }
    if any(not path.is_file() for path, _digest in old_assets.values()):
        pytest.skip("the local verified 0.2.0 release archives are not present; no network download attempted")
    for path, expected_digest in old_assets.values():
        assert hashlib.sha256(path.read_bytes()).hexdigest() == expected_digest

    spec = importlib.util.spec_from_file_location("build_release_020_upgrade", repository / "scripts" / "build_release.py")
    assert spec and spec.loader
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    builder.OUT = tmp_path / "release-0.2.1"
    _use_lockstep_release_fixture(builder, monkeypatch, builder.VERSION)
    builder.main([])
    manifest = json.loads((builder.OUT / "tether-update.json").read_text(encoding="utf-8"))
    for component in ("app", "plugin", "node"):
        artifact = (builder.OUT / f"tether-{component}-{version}.zip").read_bytes()
        manifest["components"][component]["url"] = artifact_server.base + f"/{component}.zip"
        artifact_server.files[f"/{component}.zip"] = artifact
    artifact_server.files["/manifest.json"] = json.dumps(manifest).encode()
    manifest_url = artifact_server.base + "/manifest.json"

    app_root = tmp_path / "legacy-app"
    with zipfile.ZipFile(old_assets["app"][0]) as archive:
        archive.extractall(app_root)
    app_root = app_root / "tether-app-0.2.0"
    assert not (app_root / "version.json").exists()
    (app_root / "apps/tether-app/.env").write_text("keep local configuration", encoding="utf-8")
    user_data = app_root / "apps/tether-app/data/preferences.json"
    user_data.parent.mkdir(parents=True, exist_ok=True)
    user_data.write_text('{"keep":true}', encoding="utf-8")
    app = UpdateManager(app_root, "app", dsh_home=tmp_path / "legacy-app-dsh",
                        manifest_url=manifest_url, state_dir=tmp_path / "app-update-state")
    assert app.status()["current_version"] == "0.2.0"
    app_prepared = app.prepare()
    assert app_prepared["ok"] is True, app_prepared
    app_result = app.apply(app_prepared["prepared_id"])
    assert app_result["ok"] is True, app_result
    assert (app_root / "apps/tether-app/.env").read_text(encoding="utf-8") == "keep local configuration"
    assert user_data.read_text(encoding="utf-8") == '{"keep":true}'

    node = UpdateManager(app_root, "node", dsh_home=tmp_path / "legacy-node-dsh",
                         manifest_url=manifest_url, state_dir=tmp_path / "node-update-state")
    assert node.status()["current_version"] == "0.2.0"
    node_prepared = node.prepare()
    assert node_prepared["ok"] is True, node_prepared
    node_result = node.apply(node_prepared["prepared_id"])
    assert node_result["ok"] is True, node_result
    assert (app_root / "tether/node/agent.py").is_file()

    plugin_root = tmp_path / "legacy-plugin-root"
    plugin_root.mkdir()
    dsh_home = tmp_path / "legacy-plugin-dsh"
    packages = dsh_home / "profiles/desktop/node_modules"
    package_names = {
        "dsh-plugin-tether": "tether-dsh-plugin",
        "dsh-plugin-tether-client": "tether-dsh-client",
        "tether-dsh-native-ui": "tether-dsh-native-ui",
        "tether-dsh-surface": "tether-dsh-surface",
    }
    with zipfile.ZipFile(old_assets["plugin"][0]) as archive:
        for archive_name in archive.namelist():
            match = re.fullmatch(r"tether-plugin-0\.2\.0/packages/([^/]+)/(.*)", archive_name)
            if not match:
                continue
            source_package, relative = match.groups()
            target = packages / package_names[source_package] / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.read(archive_name))
    plugin = UpdateManager(plugin_root, "plugin", dsh_home=dsh_home, manifest_url=manifest_url,
                           state_dir=tmp_path / "plugin-update-state")
    assert plugin.check()["current_version"] == "0.2.0"
    plugin_prepared = plugin.prepare()
    assert plugin_prepared["ok"] is True, plugin_prepared
    plugin_result = plugin.apply(plugin_prepared["prepared_id"])
    assert plugin_result["ok"] is True, plugin_result
    assert plugin.status()["current_version"] == version
    assert (packages / "tether-dsh-surface/updater/tether/updates.py").is_file()


def test_app_and_node_version_reads_preserve_actual_plugin_version(tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    dsh_home = tmp_path / "dsh"
    packages = dsh_home / "profiles/desktop/node_modules"
    for name in ("tether-dsh-plugin", "tether-dsh-client", "tether-dsh-native-ui", "tether-dsh-surface"):
        package = packages / name
        (package / "lib").mkdir(parents=True)
        (package / "package.json").write_text(json.dumps({"name": name, "version": "0.2.2"}), encoding="utf-8")
    client = packages / "tether-dsh-client/lib/client.js"
    client.write_text("const PLUGIN_VERSION = '0.2.2'\n", encoding="utf-8")
    for component in ("app", "node"):
        manager = UpdateManager(root, component, dsh_home=dsh_home, state_dir=tmp_path / f"state-{component}")
        versions = manager._versions()
        assert versions == {"app": "0.2.0", "node": "0.2.0", "plugin": "0.2.2"}
    plugin = UpdateManager(root, "plugin", dsh_home=dsh_home, state_dir=tmp_path / "state-plugin")
    assert plugin._versions() == {"app": "0.2.0", "node": "0.2.0", "plugin": "0.2.2"}


def test_status_ignores_prepared_updates_that_are_not_newer(tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    manager = UpdateManager(root, "app", dsh_home=tmp_path / "empty-dsh", state_dir=tmp_path / "state")
    prepared_dir = manager.state_dir / "prepared" / ("a" * 32)
    prepared_dir.mkdir(parents=True)
    (prepared_dir / "prepared.json").write_text(json.dumps({
        "id": "a" * 32, "component": "app", "from_version": "0.2.0", "to_version": "0.2.2",
    }), encoding="utf-8")
    assert manager.status()["prepared"][0]["to_version"] == "0.2.2"
    (root / "version.json").write_text(json.dumps({
        "schema": 1, "components": {"app": "0.2.2", "plugin": "0.2.0", "node": "0.2.0"},
    }), encoding="utf-8")
    assert manager.status()["prepared"] == []


# --- release signature, protocol floor, rollout, and Hub mirror ---

import base64 as _base64

from cryptography.hazmat.primitives import serialization as _serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey as _Ed25519PrivateKey

from tether.release import canonical_bytes as _canonical_bytes

_TEST_KEY = _Ed25519PrivateKey.from_private_bytes(bytes(range(32)))
_TEST_PUBLIC_HEX = _TEST_KEY.public_key().public_bytes(
    _serialization.Encoding.Raw, _serialization.PublicFormat.Raw).hex()


def _signed_manifest(server: ArtifactServer, component: str, archive: bytes, *, version: str = "0.2.1",
                     protocol: int = 1, min_protocol: int = 1, rollout: dict | None = None,
                     sign: bool = True, channel: str = "stable") -> str:
    entry = {
        "version": version, "url": server.base + f"/{component}.zip",
        "sha256": hashlib.sha256(archive).hexdigest(), "size": len(archive),
        "protocol": protocol, "min_protocol": min_protocol, "min_updater": "0.2.1",
        "rollout": rollout or {"percent": 100, "include": [], "exclude": []},
    }
    manifest = {"schema": 1, "channel": channel,
                "components": {name: dict(entry) for name in ("app", "plugin", "node")}}
    if sign:
        manifest["signature"] = _base64.b64encode(_TEST_KEY.sign(_canonical_bytes(manifest))).decode("ascii")
    server.files[f"/{component}.zip"] = archive
    server.files["/manifest.json"] = json.dumps(manifest).encode()
    return server.base + "/manifest.json"


def _strict_manager(root: Path, url: str, state: Path, **kwargs) -> UpdateManager:
    kwargs.setdefault("fallback_manifest_urls", [])
    return UpdateManager(root, "app", manifest_url=url, state_dir=state,
                         allow_unsigned=False, public_key_hex=_TEST_PUBLIC_HEX, **kwargs)


def test_signed_manifest_round_trip_and_tamper_detection(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = _signed_manifest(artifact_server, "app", make_zip("app", version="0.2.1"))
    manager = _strict_manager(root, url, tmp_path / "state")
    checked = manager.check()
    assert checked["ok"] is True
    assert checked["update_available"] is True

    tampered = json.loads(artifact_server.files["/manifest.json"])
    tampered["components"]["app"]["version"] = "0.2.2"
    artifact_server.files["/manifest.json"] = json.dumps(tampered).encode()
    strict = _strict_manager(root, url, tmp_path / "state-2")
    result = strict.check(force=True)
    assert result["ok"] is False
    assert result["error_code"] == "signature_invalid"


def test_strict_manager_rejects_unsigned_manifest(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = _signed_manifest(artifact_server, "app", make_zip("app"), sign=False)
    result = _strict_manager(root, url, tmp_path / "state").check()
    assert result["ok"] is False
    assert result["error_code"] == "signature_missing"


def test_protocol_floor_rejects_a_future_client(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = _signed_manifest(artifact_server, "app", make_zip("app"), protocol=2)
    result = _strict_manager(root, url, tmp_path / "state").check()
    assert result["ok"] is False
    assert result["error_code"] == "client_update_required"
    url = _signed_manifest(artifact_server, "app", make_zip("app"), protocol=2, min_protocol=2)
    result = _strict_manager(root, url, tmp_path / "state-2").check()
    assert result["ok"] is False
    assert result["error_code"] == "client_update_required"


def test_rollout_pauses_devices_until_included(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = _signed_manifest(artifact_server, "app", make_zip("app", version="0.2.1"),
                           rollout={"percent": 0, "include": [], "exclude": []})
    paused = _strict_manager(root, url, tmp_path / "state", device="TEST-DEVICE").check()
    assert paused["ok"] is True
    assert paused["update_available"] is False
    assert paused["rollout_paused"] is True

    url = _signed_manifest(artifact_server, "app", make_zip("app", version="0.2.1"),
                           rollout={"percent": 0, "include": ["TEST-DEVICE"], "exclude": []})
    included = _strict_manager(root, url, tmp_path / "state-2", device="TEST-DEVICE").check(force=True)
    assert included["update_available"] is True
    assert included["rollout_paused"] is False


def test_apply_rechecks_a_held_rollout_from_the_cached_manifest(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = _signed_manifest(artifact_server, "app", make_zip("app", version="0.2.1"))
    manager = _strict_manager(root, url, tmp_path / "state", device="TEST-DEVICE")
    prepared = manager.prepare()
    assert prepared["ok"] is True, prepared

    _signed_manifest(artifact_server, "app", make_zip("app", version="0.2.1"),
                     rollout={"percent": 100, "include": [], "exclude": [], "hold": True})
    assert manager.check(force=True)["update_available"] is False

    applied = manager.apply(prepared["prepared_id"])

    assert applied["ok"] is False
    assert applied["error_code"] == "rollout_paused"
    assert json.loads((root / "version.json").read_text(encoding="utf-8"))["components"]["app"] == "0.2.0"


def test_beta_channel_is_opt_in_only(artifact_server: ArtifactServer, tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = _signed_manifest(artifact_server, "app", make_zip("app", version="0.2.1"), channel="beta")

    monkeypatch.delenv("TETHER_UPDATE_CHANNEL", raising=False)
    assert _strict_manager(root, url, tmp_path / "stable").check()["error_code"] == "channel_not_selected"

    monkeypatch.setenv("TETHER_UPDATE_CHANNEL", "beta")
    checked = _strict_manager(root, url, tmp_path / "beta").check()
    assert checked["ok"] is True
    assert checked["update_available"] is True


def test_plugin_detection_tolerates_missing_optional_packages(tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    dsh_home = tmp_path / "dsh"
    client = dsh_home / "profiles" / "desktop" / "node_modules" / "tether-dsh-client"
    client.mkdir(parents=True)
    (client / "package.json").write_text(json.dumps({"name": "tether-dsh-client", "version": "0.2.13"}), encoding="utf-8")
    (client / "lib").mkdir()
    (client / "lib" / "client.js").write_text("const PLUGIN_VERSION = '0.2.13'", encoding="utf-8")
    health = UpdateManager(root, "plugin", dsh_home=dsh_home, state_dir=tmp_path / "state").plugin_health()
    assert health["ok"] is True
    assert health["version"] == "0.2.13"
    assert "tether-dsh-surface" in health["missing_packages"]


def test_manifest_disk_cache_is_used_when_the_network_fails(artifact_server: ArtifactServer, tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = _signed_manifest(artifact_server, "app", make_zip("app"))
    manager = _strict_manager(root, url, tmp_path / "state")
    assert manager.check()["latest_version"] == "0.2.1"
    artifact_server.close()
    monkeypatch.setattr("tether.updates.MANIFEST_DISK_CACHE_TTL", -1)
    cached = _strict_manager(root, url, tmp_path / "state").check(force=True)
    assert cached["ok"] is True
    assert cached["latest_version"] == "0.2.1"
    assert cached["stale"] is True


def test_artifact_source_order_comes_from_the_hub_policy(
        artifact_server: ArtifactServer, tmp_path: Path, monkeypatch) -> None:
    """The Hub can serve the manifest while the release host serves all package bytes."""
    archive = make_zip("app", version="0.2.1")
    sha = hashlib.sha256(archive).hexdigest()
    manifest_url = artifact_server.base + "/releases/manifest"
    hub_url = artifact_server.base + f"/releases/artifacts/{sha}"
    mirror_url = artifact_server.base + f"/mirror/{sha}"
    official_url = artifact_server.base + "/official.zip"

    def prepare_with_sources(suffix: str, available: set[str], mirror: str | None = None,
                             policy: list[str] | None = None) -> tuple[dict, list[str]]:
        root = tmp_path / suffix / "install"
        seed_version(root)
        _signed_manifest(artifact_server, "app", archive)
        manifest = json.loads(artifact_server.files.pop("/manifest.json"))
        for item in manifest["components"].values():
            item["url"] = official_url
        if policy is not None:
            manifest["artifact_sources"] = policy
        manifest["signature"] = _base64.b64encode(_TEST_KEY.sign(_canonical_bytes(manifest))).decode("ascii")
        artifact_server.files["/releases/manifest"] = json.dumps(manifest).encode()
        for path in ("/official.zip", f"/releases/artifacts/{sha}", f"/mirror/{sha}"):
            artifact_server.files.pop(path, None)
        for path in available:
            artifact_server.files[path] = archive
        if mirror:
            monkeypatch.setenv("TETHER_UPDATE_ARTIFACT_MIRROR", artifact_server.base + mirror)
        else:
            monkeypatch.delenv("TETHER_UPDATE_ARTIFACT_MIRROR", raising=False)
        manager = _strict_manager(root, manifest_url, tmp_path / suffix / "state")
        requests: list[str] = []
        stream = manager._stream_once

        def record_stream(url: str, part, **kwargs):
            requests.append(url)
            return stream(url, part, **kwargs)

        manager._stream_once = record_stream
        return manager.prepare(), requests

    def artifacts_of(requests: list[str]) -> list[str]:
        return [url for url in requests if url != manifest_url]

    prepared, requests = prepare_with_sources("origin", {"/official.zip", f"/releases/artifacts/{sha}"})
    assert prepared["ok"] is True, prepared
    assert artifacts_of(requests) == [official_url]
    assert prepared["served_by"] == "origin"

    prepared, requests = prepare_with_sources("hub_only", {f"/releases/artifacts/{sha}"})
    assert prepared["ok"] is True, prepared
    assert artifacts_of(requests) == [official_url, hub_url]
    assert prepared["served_by"] == "hub_mirror"

    prepared, requests = prepare_with_sources("env", {f"/releases/artifacts/{sha}"}, "/mirror")
    assert prepared["ok"] is True, prepared
    assert artifacts_of(requests) == [mirror_url, official_url, hub_url]

    prepared, requests = prepare_with_sources("policy", {f"/releases/artifacts/{sha}"},
                                              "/mirror", policy=["hub_mirror", "origin"])
    assert prepared["ok"] is True, prepared
    assert artifacts_of(requests) == [hub_url]
    assert prepared["served_by"] == "hub_mirror"

    prepared, requests = prepare_with_sources("origin_policy", {f"/releases/artifacts/{sha}"},
                                              policy=["origin", "hub_mirror"])
    assert prepared["ok"] is True, prepared
    assert artifacts_of(requests) == [official_url, hub_url]
    assert prepared["served_by"] == "hub_mirror"


def test_invalid_artifact_source_policy_is_rejected(artifact_server: ArtifactServer, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = _signed_manifest(artifact_server, "app", make_zip("app", version="0.2.1"))
    _resign(artifact_server, lambda m: m.update({"artifact_sources": ["cdn_unknown"]}))
    manager = _strict_manager(root, url, tmp_path / "state")

    assert manager.check(force=True)["error_code"] == "invalid_manifest"


def test_restart_cleared_requires_a_different_live_host_pid():
    assert _restart_cleared({"restart_required": True, "dsh_pid": 10}, 11) is True
    assert _restart_cleared({"restart_required": True, "dsh_pid": 10}, 10) is False
    assert _restart_cleared({"restart_required": True, "dsh_pid": 10}, None) is False
    assert _restart_cleared({"restart_required": True}, 11) is False
    assert _restart_cleared({"restart_required": False, "dsh_pid": 10}, 11) is False
    assert _restart_cleared(None, 11) is False


def test_dsh_host_scan_ignores_hosts_from_other_homes(tmp_path):
    from tether.updates import _scan_dsh_host_pid

    assert _scan_dsh_host_pid(tmp_path) is None


def test_runtime_loaded_requires_the_live_descriptor_to_report_the_applied_version():
    applied = {"restart_required": True, "version": "0.2.91"}
    host = {"descriptor_pid": 10, "plugin_version": "0.2.91"}
    assert _runtime_loaded(applied, host) is True
    assert _runtime_loaded(applied, {**host, "plugin_version": "0.2.90"}) is False
    assert _runtime_loaded(applied, {**host, "plugin_version": None}) is False
    assert _runtime_loaded(applied, {**host, "descriptor_pid": None}) is False
    assert _runtime_loaded({**applied, "restart_required": False}, host) is False
    assert _runtime_loaded({**applied, "version": ""}, host) is False
    assert _runtime_loaded(None, host) is False


def _plugin_status_fixture(tmp_path: Path, version: str):
    root = tmp_path / "app-root"
    seed_version(root)
    dsh_home = tmp_path / "dsh"
    packages = dsh_home / "profiles" / "desktop" / "node_modules"
    for name in ("tether-dsh-plugin", "tether-dsh-client", "tether-dsh-native-ui", "tether-dsh-surface"):
        (packages / name / "lib").mkdir(parents=True)
        (packages / name / "package.json").write_text(json.dumps({"name": name, "version": version}), encoding="utf-8")
    (packages / "tether-dsh-client" / "lib" / "client.js").write_text(
        f"const PLUGIN_VERSION = '{version}'", encoding="utf-8")
    state = tmp_path / "state"
    state.mkdir()
    (state / "applied-plugin.json").write_text(json.dumps({
        "schema": 1, "component": "plugin", "version": version,
        "restart_required": True, "applied_at": int(time.time() * 1000), "dsh_pid": os.getpid(),
    }), encoding="utf-8")
    return UpdateManager(root, "plugin", dsh_home=dsh_home, manifest_url="",
                         state_dir=state, profile="desktop"), dsh_home


def test_hot_reload_capability_requires_the_surface_version_field(tmp_path):
    manager, dsh_home = _plugin_status_fixture(tmp_path, "0.2.1")
    assert manager._hot_reload_capable() is False
    descriptor = dsh_home / "storages" / "tether" / "native-surface.json"
    descriptor.parent.mkdir(parents=True)
    descriptor.write_text(json.dumps({"version": 1, "pid": 1, "plugin_version": "0.2.0"}),
                          encoding="utf-8")
    assert manager._hot_reload_capable() is True


def test_plugin_status_clears_restart_when_the_running_host_loaded_the_applied_version(tmp_path, monkeypatch):
    manager, dsh_home = _plugin_status_fixture(tmp_path, "0.2.1")
    assert manager.status()["restart_required"] is True
    descriptor = dsh_home / "storages" / "tether" / "native-surface.json"
    descriptor.parent.mkdir(parents=True)
    descriptor.write_text(json.dumps({
        "version": 1, "pid": os.getpid(), "profile": "desktop",
        "origin": "http://127.0.0.1:45678", "authenticated_url": "http://127.0.0.1:45678/?token=x",
        "plugin_version": "0.2.1", "updated_at": time.time() * 1000,
    }), encoding="utf-8")
    monkeypatch.setattr("tether.updates._looks_like_dsh_host", lambda _process: True)
    assert manager.status()["restart_required"] is False


def test_plugin_status_keeps_restart_when_the_running_host_has_an_old_version(tmp_path, monkeypatch):
    manager, dsh_home = _plugin_status_fixture(tmp_path, "0.2.1")
    descriptor = dsh_home / "storages" / "tether" / "native-surface.json"
    descriptor.parent.mkdir(parents=True)
    descriptor.write_text(json.dumps({
        "version": 1, "pid": os.getpid(), "profile": "desktop",
        "origin": "http://127.0.0.1:45678", "authenticated_url": "http://127.0.0.1:45678/?token=x",
        "plugin_version": "0.2.0", "updated_at": time.time() * 1000,
    }), encoding="utf-8")
    monkeypatch.setattr("tether.updates._looks_like_dsh_host", lambda _process: True)
    assert manager.status()["restart_required"] is True


@pytest.mark.parametrize("previous_pid", [424242, None])
def test_retired_dsh_ui_requires_a_new_host_even_after_plugin_hot_reload(tmp_path, monkeypatch, previous_pid):
    manager, _ = _plugin_status_fixture(tmp_path, "0.2.1")
    record = manager.state_dir / "applied-plugin.json"
    applied = json.loads(record.read_text(encoding="utf-8"))
    applied.update(requires_host_restart=True, dsh_profile="desktop", dsh_pid=previous_pid)
    record.write_text(json.dumps(applied), encoding="utf-8")
    original_alive = True
    monkeypatch.setattr("tether.updates.psutil.pid_exists", lambda pid: original_alive and pid == previous_pid)
    host = {"descriptor_pid": previous_pid or 424242, "plugin_version": "0.2.1", "profile": "desktop",
            "started_at": applied["applied_at"] - 100, "updated_at": applied["applied_at"] + 5}
    monkeypatch.setattr(manager, "_dsh_host_state", lambda: host)

    status = manager.status()
    assert status["restart_required"] is True
    assert status["requires_host_restart"] is True
    assert json.loads(record.read_text(encoding="utf-8"))["restart_required"] is True

    host.update(descriptor_pid=424243, started_at=applied["applied_at"] + 200)
    if previous_pid is not None:
        assert manager.status()["restart_required"] is True
    original_alive = False
    host["profile"] = "web"
    assert manager.status()["restart_required"] is True
    host["profile"] = "desktop"
    host["plugin_version"] = "0.2.0"
    assert manager.status()["restart_required"] is True
    host["plugin_version"] = "0.2.1"
    assert manager.status()["restart_required"] is False


def test_restart_cleared_when_dsh_was_closed_during_apply():
    applied = {"restart_required": True, "applied_at": 2_000_000}
    assert _restart_cleared(applied, 11, 2_000_100) is True
    assert _restart_cleared(applied, 11, 1_990_000) is False
    assert _restart_cleared(applied, None, 2_000_100) is False
    assert _restart_cleared({"restart_required": True}, 11, 2_000_100) is False
    # A recorded pid still wins over the timestamp: the same host never reloads in place.
    assert _restart_cleared({"restart_required": True, "dsh_pid": 11, "applied_at": 1}, 11, 9_999_999) is False


def test_plugin_apply_schedules_the_dsh_restart_helper():
    source = Path(__file__).resolve().parents[1] / "tether" / "updates.py"
    text = source.read_text(encoding="utf-8")
    assert 'dsh_pid = self._dsh_host_pid() if self.component == "plugin" else None' in text
    assert 'if self.component == "plugin" and dsh_pid:' in text
    assert "self._spawn_dsh_restart()" in text
    # Restart delay and hot reload eligibility are exercised with real profiles above.
    assert '_restart_cleared(applied, self._dsh_host_pid())' not in text
    assert '_restart_cleared(applied, host["descriptor_pid"], host["updated_at"])' in text
    assert '_runtime_loaded(applied, host)' in text
    assert '"applied_at": int(time.time() * 1000)' in text
    helper = Path(__file__).resolve().parents[1] / "tether" / "node" / "dsh_restart.py"
    helper_text = helper.read_text(encoding="utf-8")
    assert "_scan_dsh_host_pid(home)" in helper_text
    assert 'exe.lower().endswith("deepseek harness.exe")' in helper_text


def test_dsh_host_scan_ignores_a_shell_that_mentions_the_marker(monkeypatch):
    class FakeProcess:
        def __init__(self, pid: int, name: str, cmdline: list[str]) -> None:
            self.info = {"pid": pid, "name": name, "cmdline": cmdline}

    class FakePsutil:
        @staticmethod
        def process_iter(_attrs):
            return [
                FakeProcess(1, "bash.exe", ["bash.exe", "-c", "grep dsh-desktop-host"]),
                FakeProcess(2, "DeepSeek Harness.exe", [
                    "D:/DeepSeek harness/DeepSeek Harness.exe",
                    "resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js",
                ]),
            ]

    from tether.updates import _scan_dsh_host_pid
    monkeypatch.setattr("tether.updates.psutil.process_iter", FakePsutil.process_iter)
    assert _scan_dsh_host_pid() == 2


def test_host_state_scans_for_a_live_dsh_when_the_descriptor_pid_is_stale(tmp_path, monkeypatch):
    dsh_home = tmp_path / ".dsh"
    descriptor = dsh_home / "storages" / "tether" / "native-surface.json"
    descriptor.parent.mkdir(parents=True)
    descriptor.write_text(json.dumps({"pid": 2_147_483_000, "updated_at": 1_000}), encoding="utf-8")
    manager = UpdateManager(tmp_path / "install", "plugin", dsh_home=dsh_home,
                            state_dir=tmp_path / "state",
                            manifest_url="https://example.invalid/manifest.json")
    monkeypatch.setattr("tether.updates._scan_dsh_host_pid", lambda *_args: 424242)
    state = manager._dsh_host_state()
    assert state["pid"] == 424242
    assert state["descriptor_pid"] is None
    assert state["updated_at"] == 1000.0

    missing = UpdateManager(tmp_path / "install", "plugin", dsh_home=tmp_path / "none",
                            state_dir=tmp_path / "state",
                            manifest_url="https://example.invalid/manifest.json")
    assert missing._dsh_host_state()["pid"] == 424242
    assert missing._dsh_host_state()["descriptor_pid"] is None


def test_latest_manifest_url_resolves_through_the_github_api(monkeypatch):
    import tether.updates as updates

    class Response:
        def __enter__(self):
            return self

        def __exit__(self, *_exc):
            return False

        def read(self, _size=-1):
            return json.dumps({"tag_name": "v9.9.9"}).encode()

    monkeypatch.setattr("tether.updates.urllib.request.urlopen", lambda *_args, **_kwargs: Response())
    url = "https://github.com/o/r/releases/latest/download/x.json"
    updates._LATEST_RESOLVE_CACHE.pop(url, None)
    assert _resolve_latest_manifest_url(url) == "https://github.com/o/r/releases/download/v9.9.9/x.json"
    assert _resolve_latest_manifest_url("https://example.test/x.json") == "https://example.test/x.json"


class FlakyArtifactServer:
    """Serves Range requests and can cut the first response partway through."""

    def __init__(self) -> None:
        self.files: dict[str, bytes] = {}
        self.cut_after: int | None = None
        self.content_range: str | None = None
        self.range_body_delta = 0
        self.range_headers: list[str] = []
        self.hang_paths: set[str] = set()
        self.hang_seconds = 6.0
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                payload = owner.files.get(self.path)
                owner.range_headers.append(self.headers.get("Range") or "")
                if self.path in owner.hang_paths:
                    time.sleep(owner.hang_seconds)
                if payload is None:
                    self.send_error(404)
                    return
                match = re.fullmatch(r"bytes=(\d+)-", self.headers.get("Range") or "")
                start = int(match.group(1)) if match else 0
                body = payload[start:]
                cut = owner.cut_after if self.path.endswith(".zip") else None
                if cut is not None:
                    owner.cut_after = None
                if start:
                    self.send_response(206)
                    self.send_header("Content-Range", owner.content_range or f"bytes {start}-{len(payload) - 1}/{len(payload)}")
                    if owner.range_body_delta < 0:
                        body = body[:owner.range_body_delta]
                    elif owner.range_body_delta > 0:
                        body += b"x" * owner.range_body_delta
                else:
                    self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                if cut is not None:
                    # Announce the whole remainder, then drop the connection mid-body.
                    self.wfile.write(body[:cut])
                    self.close_connection = True
                    return
                self.wfile.write(body)

            def log_message(self, _format: str, *_args) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)


@pytest.fixture
def flaky_server():
    server = FlakyArtifactServer()
    yield server
    server.close()


def _large_app_archive() -> bytes:
    return make_zip("app", version="0.2.1", extra={"tether/big.bin": os.urandom(3_000_000)})


@pytest.mark.parametrize("alternate", [True, False])
def test_slow_transfer_switches_once_and_resumes_only_with_an_alternate(flaky_server, tmp_path, monkeypatch, alternate):
    from tether import updates

    monkeypatch.delenv("TETHER_UPDATE_ARTIFACT_MIRROR", raising=False)
    archive = _large_app_archive()
    url = _signed_manifest(flaky_server, "app", archive)
    manager = _strict_manager(tmp_path / "install", url, tmp_path / "state")
    item = json.loads(flaky_server.files["/manifest.json"])["components"]["app"]
    if alternate:
        flaky_server.files["/mirror.zip"] = archive
        item["mirror_urls"] = [flaky_server.base + "/mirror.zip"]
    cache = manager._download_dir()
    cache.mkdir(parents=True, exist_ok=True)
    offset = 4096
    (cache / (item["sha256"] + ".part")).write_bytes(archive[:offset])
    ticks = iter(range(0, 2000, 40))
    monkeypatch.setattr(updates, "time", SimpleNamespace(monotonic=lambda: next(ticks), time=time.time))
    result = manager._download_artifact(item, limit=len(archive))
    expected = [f"bytes={offset}-"]
    if alternate:
        expected.append(f"bytes={offset + updates.DOWNLOAD_BLOCK_BYTES}-")
        assert result["attempts"][0]["error"] == "slow_download"
    assert flaky_server.range_headers == expected
    assert result["path"].read_bytes() == archive


def test_download_resumes_after_a_cut_connection(flaky_server, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    archive = _large_app_archive()
    url = _signed_manifest(flaky_server, "app", archive)
    flaky_server.cut_after = len(archive) // 3
    manager = _strict_manager(root, url, tmp_path / "state")

    prepared = manager.prepare()
    assert prepared["ok"] is True, prepared
    assert manager._download_dir().joinpath(hashlib.sha256(archive).hexdigest()).read_bytes() == archive
    assert any(header.startswith("bytes=") for header in flaky_server.range_headers)


def test_download_keeps_bytes_when_a_resumed_connection_is_cut(flaky_server, tmp_path: Path, monkeypatch) -> None:
    from tether import updates
    from tether.updater_core import downloader

    monkeypatch.delenv("TETHER_UPDATE_ARTIFACT_MIRROR", raising=False)
    monkeypatch.setattr(downloader, "DOWNLOAD_BACKOFF_SECONDS", (0,))
    block_size = updates.DOWNLOAD_BLOCK_BYTES
    archive = make_zip("node", extra={"tether/big.bin": os.urandom(3 * block_size)})
    url = _signed_manifest(flaky_server, "node", archive)
    manager = UpdateManager(tmp_path / "install", "node", manifest_url=url, state_dir=tmp_path / "state")
    item = json.loads(flaky_server.files["/manifest.json"])["components"]["node"]
    cache = manager._download_dir()
    cache.mkdir(parents=True)
    offset = 4096
    (cache / (item["sha256"] + ".part")).write_bytes(archive[:offset])
    flaky_server.cut_after = block_size

    result = manager._download_artifact(item, limit=len(archive))

    assert flaky_server.range_headers == [f"bytes={offset}-", f"bytes={offset + block_size}-"]
    assert result["path"].read_bytes() == archive


@pytest.mark.parametrize(("end_delta", "size_delta", "body_delta", "error_code"), [
    (-1, 0, 0, "download_resume_mismatch"),
    (0, 1, 0, "download_resume_mismatch"),
    (0, 0, -1, "download_resume_mismatch"),
    (0, 0, 1, "download_resume_mismatch"),
], ids=["wrong-end", "wrong-total", "short-body", "long-body"])
def test_invalid_206_cannot_replace_partial_download(
        flaky_server, tmp_path: Path, monkeypatch, end_delta, size_delta, body_delta, error_code) -> None:
    from tether.updater_core import downloader

    monkeypatch.setattr(downloader, "DOWNLOAD_RETRY_BUDGET_SECONDS", 0)
    root = tmp_path / "install"
    seed_version(root)
    archive = make_zip("app", version="0.2.1")
    manager = _strict_manager(root, _signed_manifest(flaky_server, "app", archive), tmp_path / "state")
    offset = len(archive) // 2
    sha = hashlib.sha256(archive).hexdigest()
    cache = manager._download_dir()
    cache.mkdir(parents=True)
    part = cache / (sha + ".part")
    part.write_bytes(archive[:offset])
    flaky_server.content_range = f"bytes {offset}-{len(archive) - 1 + end_delta}/{len(archive) + size_delta}"
    flaky_server.range_body_delta = body_delta

    result = manager.prepare()

    assert flaky_server.range_headers.count(f"bytes={offset}-") == 1
    assert result["error_code"] == error_code
    assert part.read_bytes() == archive[:offset]
    assert not (cache / sha).exists()
    assert not (cache / (sha + ".verified")).exists()


@pytest.mark.parametrize(("budget", "expected_waits"), [(600, [4, 18, 36, 144, 240]), (20, [4])])
def test_download_backoff_preserves_partial_and_skips_404_origin(
        flaky_server, tmp_path: Path, monkeypatch, budget, expected_waits) -> None:
    from tether.updater_core import downloader

    monkeypatch.delenv("TETHER_UPDATE_ARTIFACT_MIRROR", raising=False)
    root = tmp_path / "install"
    seed_version(root)
    archive = _large_app_archive()
    url = _signed_manifest(flaky_server, "app", archive)
    origin = flaky_server.base + "/app.zip"
    mirror = flaky_server.base + "/mirror.zip"
    flaky_server.files["/mirror.zip"] = flaky_server.files.pop("/app.zip")
    _resign(flaky_server, lambda manifest: manifest["components"]["app"].update(mirror_urls=[mirror]))
    manager = _strict_manager(root, url, tmp_path / "state")
    stream = manager._stream_once
    requests = []
    waits = []

    def cut_mirror(source, part, **kwargs):
        requests.append(source)
        if source == mirror:
            flaky_server.cut_after = 4096
        return stream(source, part, **kwargs)

    def wait(delay):
        waits.append(delay)
        return False

    monkeypatch.setattr(manager, "_stream_once", cut_mirror)
    monkeypatch.setattr(manager._cancel, "wait", wait)
    monkeypatch.setattr(downloader, "time", SimpleNamespace(monotonic=lambda: sum(waits)))
    monkeypatch.setattr(downloader, "DOWNLOAD_RETRY_BUDGET_SECONDS", budget)
    monkeypatch.setattr(downloader.random, "uniform", lambda low, high: high if len(waits) % 2 else low)

    result = manager.prepare()

    assert waits == pytest.approx(expected_waits)
    assert requests == [origin, *([mirror] * (len(waits) + 1))]
    assert result["error_code"] == "download_waiting_recovery"
    assert "等待恢复" in result["error"]
    part = manager._download_dir() / (hashlib.sha256(archive).hexdigest() + ".part")
    assert part.read_bytes() == archive[:4096 * (len(waits) + 1)]


def test_verified_artifact_is_reused_without_a_second_download(flaky_server, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    archive = _large_app_archive()
    sha = hashlib.sha256(archive).hexdigest()
    url = _signed_manifest(flaky_server, "app", archive)
    manager = _strict_manager(root, url, tmp_path / "state")

    assert manager.prefetch()["ok"] is True
    del flaky_server.files["/app.zip"]

    assert manager.prepare()["ok"] is True
    assert (manager._download_dir() / sha).is_file()
    receipt = manager.status()["prepared"][0]["download"]
    assert receipt["source"] == "cache" and receipt["package_bytes"] == len(archive)
    assert receipt["elapsed_ms"] >= 0 and receipt["failed_attempts"] == 0


def test_disk_space_shortage_stops_download_before_first_byte(flaky_server, tmp_path: Path, monkeypatch) -> None:
    import tether.updates as updates

    root = tmp_path / "install"
    seed_version(root)
    url = _signed_manifest(flaky_server, "app", _large_app_archive())
    manager = _strict_manager(root, url, tmp_path / "state")
    usage = type(shutil.disk_usage(tmp_path))
    monkeypatch.setattr(updates.shutil, "disk_usage", lambda _path: usage(10**12, 10**12, 1024))

    result = manager.prepare()
    assert result["error_code"] == "insufficient_disk_space"
    assert not list(manager._download_dir().glob("*.part"))


def test_wrong_artifact_body_is_not_kept_for_resume(flaky_server, tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "install"
    seed_version(root)
    archive = _large_app_archive()
    url = _signed_manifest(flaky_server, "app", archive)
    flaky_server.files["/app.zip"] = bytes(len(archive))
    manager = _strict_manager(root, url, tmp_path / "state")
    monkeypatch.setattr(manager._cancel, "wait", lambda _delay: False)

    assert manager.prepare()["error_code"] == "hash_mismatch"
    assert not list(manager._download_dir().glob("*.part"))


def test_prefetch_skips_when_the_component_is_already_latest(flaky_server, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = _signed_manifest(flaky_server, "app", make_zip("app", version="0.2.0"), version="0.2.0")
    manager = _strict_manager(root, url, tmp_path / "state")

    assert manager.prefetch()["skipped"] == "no_update"
    assert not manager._download_dir().exists()


def test_hub_manifest_is_ordered_before_the_github_origin(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("TETHER_UPDATE_MANIFEST_URL", raising=False)
    monkeypatch.setenv("TETHER_CONTROLLER_URL", "https://hub.test")
    manager = UpdateManager(tmp_path / "install", "node", fallback_manifest_urls=[])

    assert manager._manifest_urls == ["https://hub.test/releases/manifest", DEFAULT_MANIFEST_URL]
    assert manager.manifest_url == "https://hub.test/releases/manifest"


def test_hub_manifest_wins_even_when_the_origin_answers_first(tmp_path: Path) -> None:
    import tether.updates as updates

    hub, origin = FlakyArtifactServer(), FlakyArtifactServer()
    try:
        root = tmp_path / "install"
        seed_version(root)
        archive = make_zip("app", version="0.2.1")
        origin_url = _signed_manifest(origin, "app", archive)
        hub_url = _signed_manifest(hub, "app", archive)
        hub.hang_paths.add("/manifest.json")
        hub.hang_seconds = 1.2
        manager = _strict_manager(root, hub_url, tmp_path / "state", fallback_manifest_urls=[origin_url])

        started = time.monotonic()
        manifest = manager._load_manifest(force=True)
        assert manifest["components"]["app"]["version"] == "0.2.1"
        assert manager._last_source == hub_url
        assert time.monotonic() - started < updates.MANIFEST_SOURCE_TIMEOUT
    finally:
        hub.close()
        origin.close()


def test_one_hanging_source_does_not_block_discovery(tmp_path: Path) -> None:
    hub, origin = FlakyArtifactServer(), FlakyArtifactServer()
    try:
        root = tmp_path / "install"
        seed_version(root)
        archive = make_zip("app", version="0.2.1")
        origin_url = _signed_manifest(origin, "app", archive)
        _signed_manifest(hub, "app", archive)
        hub.hang_paths.add("/manifest.json")
        manager = _strict_manager(root, hub.base + "/manifest.json", tmp_path / "state",
                                  fallback_manifest_urls=[origin_url])

        started = time.monotonic()
        manifest = manager._load_manifest(force=True)
        elapsed = time.monotonic() - started

        assert manifest["components"]["app"]["version"] == "0.2.1"
        assert manager._last_source == origin_url
        assert elapsed < 4.0, f"serial fallback cost {elapsed:.1f}s"
    finally:
        hub.close()
        origin.close()


def _resign(server: ArtifactServer, mutate) -> str:
    manifest = json.loads(server.files["/manifest.json"])
    manifest.pop("signature", None)
    mutate(manifest)
    manifest["signature"] = _base64.b64encode(
        _TEST_KEY.sign(_canonical_bytes(manifest))).decode("ascii")
    server.files["/manifest.json"] = json.dumps(manifest).encode()
    return server.base + "/manifest.json"


def test_withdrawn_version_is_not_advertised_or_prepared(flaky_server, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    archive = make_zip("app", version="0.2.1")
    _signed_manifest(flaky_server, "app", archive)
    url = _resign(flaky_server, lambda m: m.update({"withdrawn": {"app": ["0.2.1"]}}))
    manager = _strict_manager(root, url, tmp_path / "state")

    checked = manager.check(force=True)
    assert checked["ok"] is True
    assert checked["withdrawn"] is True
    assert checked["update_available"] is False
    assert checked["latest_version"] == "0.2.1"
    assert manager.prepare()["error_code"] == "update_withdrawn"
    assert manager.prefetch()["error_code"] == "update_withdrawn"


def test_withdrawn_field_shape_is_validated(flaky_server, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = _signed_manifest(flaky_server, "app", make_zip("app", version="0.2.1"))
    _resign(flaky_server, lambda m: m.update({"withdrawn": {"desktop": ["0.2.1"]}}))
    manager = _strict_manager(root, url, tmp_path / "state")

    assert manager.check(force=True)["error_code"] == "invalid_manifest"


def test_other_components_still_update_when_only_app_is_withdrawn(flaky_server, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = _signed_manifest(flaky_server, "node", make_zip("node", version="0.2.1"))
    _resign(flaky_server, lambda m: m.update({"withdrawn": {"app": ["0.2.1"]}}))
    manager = UpdateManager(root, "node", manifest_url=url, state_dir=tmp_path / "state",
                            allow_unsigned=False, public_key_hex=_TEST_PUBLIC_HEX,
                            fallback_manifest_urls=[])

    checked = manager.check(force=True)
    assert checked["withdrawn"] is False
    assert checked["update_available"] is True


def test_cancel_stops_an_inflight_download_at_the_next_block(flaky_server, tmp_path: Path) -> None:
    """Cancel applies to a running pull; a new prepare starts from a clean slate."""
    root = tmp_path / "install"
    seed_version(root)
    archive = _large_app_archive()
    sha = hashlib.sha256(archive).hexdigest()
    url = _signed_manifest(flaky_server, "app", archive)
    manager = _strict_manager(root, url, tmp_path / "state")
    manifest = manager._load_manifest(force=True)
    item = manifest["components"]["app"]

    def progress(_received: int, _expected) -> None:
        manager.cancel()

    with pytest.raises(UpdateError) as raised:
        manager._download_artifact(item, limit=180 * 1024 * 1024, manifest=manifest, progress=progress)

    assert raised.value.code == "cancelled"
    partial = manager._download_dir() / (sha + ".part")
    assert partial.is_file() and 0 < partial.stat().st_size < len(archive)
    assert not (manager._download_dir() / sha).exists()

    manager._cancel.clear()
    assert manager.prepare()["ok"] is True, "a stale cancel flag must not poison the next prepare"


def test_prefetch_honours_the_hub_window_and_spreads_devices(flaky_server, tmp_path: Path) -> None:
    root = tmp_path / "install"
    seed_version(root)
    url = _signed_manifest(flaky_server, "app", make_zip("app", version="0.2.1"))
    now = 1_800_000_000.0
    _resign(flaky_server, lambda m: [item.update({"not_before": now + 3600}) for item in m["components"].values()])

    offsets = set()
    for device in ("node-a", "node-b", "node-c", "node-d", "node-e"):
        manager = UpdateManager(root, "app", manifest_url=url, state_dir=tmp_path / device,
                                device=device, allow_unsigned=False, public_key_hex=_TEST_PUBLIC_HEX,
                                fallback_manifest_urls=[])
        result = manager.prefetch(now=now)
        assert result["skipped"] == "scheduled"
        assert result["scheduled_for"] >= now + 3600
        offsets.add(result["scheduled_for"])
        assert not manager._download_dir().exists()

    assert len(offsets) > 1, "every device would start on the same second"
    assert max(offsets) - min(offsets) <= 1800


def test_default_source_plan_prefers_github_even_with_a_hub_manifest(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("TETHER_UPDATE_ARTIFACT_MIRROR", raising=False)
    manager = UpdateManager(tmp_path / "install", "node",
                            manifest_url="https://hub.test/releases/manifest",
                            state_dir=tmp_path / "state", fallback_manifest_urls=[])
    manager._last_source = "https://hub.test/releases/manifest"
    item = {"url": "https://github.com/o/r/releases/download/v1/tether-node-1.zip",
            "sha256": "a" * 64, "size": 10}

    plan = manager._artifact_sources(item, {"components": {"node": item}})

    assert [kind for kind, _url in plan] == ["origin", "hub_mirror"]

def test_unreachable_hub_still_falls_through_to_the_origin(
        flaky_server, tmp_path: Path, monkeypatch) -> None:
    """Only semantic rejections stop the fallback; a dead Hub must not strand devices."""
    monkeypatch.delenv("TETHER_UPDATE_CHANNEL", raising=False)
    root = tmp_path / "install"
    seed_version(root)
    hub_url = _signed_manifest(flaky_server, "node", make_zip("node", version="0.5.14"), version="0.5.14")
    origin = FlakyArtifactServer()
    try:
        origin_url = _signed_manifest(origin, "node", make_zip("node", version="0.5.15"), version="0.5.15")
        flaky_server.hang_paths.add("/manifest.json")
        manager = _strict_manager(root, hub_url, tmp_path / "state", fallback_manifest_urls=[origin_url])

        checked = manager.check(force=True)

        assert checked["ok"] is True, checked
        assert checked["latest_version"] == "0.5.15"
        assert checked["manifest_source"] == origin_url
    finally:
        origin.close()


def test_a_policy_rejected_primary_source_is_reported_but_not_fatal(
        flaky_server, tmp_path: Path, monkeypatch) -> None:
    """受滤网与旧通道设备仍要能降级拿到东西，但降级发生过必须看得见。"""
    monkeypatch.setenv("TETHER_UPDATE_CHANNEL", "stable")
    root = tmp_path / "install"
    seed_version(root)
    hub_url = _signed_manifest(flaky_server, "node", make_zip("node", version="0.5.14"),
                               version="0.5.14", channel="preview")
    origin = FlakyArtifactServer()
    try:
        origin_url = _signed_manifest(origin, "node", make_zip("node", version="0.4.11"),
                                      version="0.4.11", channel="stable")
        manager = _strict_manager(root, hub_url, tmp_path / "state", fallback_manifest_urls=[origin_url])

        checked = manager.check(force=True)

        assert checked["ok"] is True, checked
        assert checked["latest_version"] == "0.4.11"
        assert {"source": hub_url, "code": "channel_not_selected"} in checked["source_rejections"]
        assert checked["policy_rejected_primary"] is True
    finally:
        origin.close()


def test_a_transport_failure_does_not_look_like_a_policy_rejection(
        flaky_server, tmp_path: Path, monkeypatch) -> None:
    """字段一旦被网络噪声污染就没人再信它：Hub 只是没答上时不能报策略拒绝。"""
    monkeypatch.setenv("TETHER_UPDATE_CHANNEL", "stable")
    root = tmp_path / "install"
    seed_version(root)
    hub_url = _signed_manifest(flaky_server, "node", make_zip("node", version="0.5.14"), version="0.5.14")
    origin = FlakyArtifactServer()
    try:
        origin_url = _signed_manifest(origin, "node", make_zip("node", version="0.5.15"), version="0.5.15")
        flaky_server.hang_paths.add("/manifest.json")
        manager = _strict_manager(root, hub_url, tmp_path / "state", fallback_manifest_urls=[origin_url])

        checked = manager.check(force=True)

        assert checked["ok"] is True, checked
        assert checked["policy_rejected_primary"] is False
        # Revised on purpose: source_rejections now carries every feed's outcome so
        # an operator can see each reason, while policy_rejected_primary stays driven
        # by policy codes only. Asserting the list is empty here was my earlier,
        # weaker contract; the noise-proof assertion is the boolean above.
        assert checked["source_rejections"] == [{"source": hub_url, "code": "download_failed"}]
        assert checked["manifest_source"] == origin_url
    finally:
        origin.close()


def test_a_policy_downgrade_survives_a_restart_through_the_persisted_record(
        flaky_server, tmp_path: Path, monkeypatch) -> None:
    """运维看的是重启后的那台机器，不是内存：字段必须落在 latest-<component>.json 里，
    并且由一个全新实例回读出来，不能只在当次 check() 的返回值里活着。"""
    monkeypatch.setenv("TETHER_UPDATE_CHANNEL", "stable")
    root = tmp_path / "install"
    seed_version(root)
    hub_url = _signed_manifest(flaky_server, "node", make_zip("node", version="0.5.14"),
                               version="0.5.14", channel="preview")
    origin = FlakyArtifactServer()
    try:
        origin_url = _signed_manifest(origin, "node", make_zip("node", version="0.4.11"),
                                      version="0.4.11", channel="stable")
        state = tmp_path / "state"
        checked = _strict_manager(root, hub_url, state,
                                  fallback_manifest_urls=[origin_url]).check(force=True)
        persisted = json.loads((state / "latest-app.json").read_text(encoding="utf-8"))
        # 全新实例：只靠磁盘上那份记录，内存里的竞速结果已经不存在了。
        reopened = _strict_manager(root, hub_url, state,
                                   fallback_manifest_urls=[origin_url]).status()

        assert checked["ok"] is True and checked["latest_version"] == "0.4.11"
        assert persisted["policy_rejected_primary"] is True
        assert {"source": hub_url, "code": "channel_not_selected"} in persisted["source_rejections"]
        assert reopened["policy_rejected_primary"] is True
        assert {"source": hub_url, "code": "channel_not_selected"} in reopened["source_rejections"]
    finally:
        origin.close()


def test_every_source_refusing_still_records_why_each_one_refused(
        flaky_server, tmp_path: Path, monkeypatch) -> None:
    """「一个新版也看不到」恰恰全发生在所有源都被策略挡住时，那正是运维最需要
    知道谁拒的、为何拒的一刻。失败路径不能只留一个 manifest_unavailable。"""
    monkeypatch.setenv("TETHER_UPDATE_CHANNEL", "stable")
    root = tmp_path / "install"
    seed_version(root)
    hub_url = _signed_manifest(flaky_server, "node", make_zip("node", version="0.5.14"),
                               version="0.5.14", channel="preview")
    origin = FlakyArtifactServer()
    try:
        origin_url = _signed_manifest(origin, "node", make_zip("node", version="0.5.15"),
                                      version="0.5.15", channel="preview")
        state = tmp_path / "state"
        checked = _strict_manager(root, hub_url, state,
                                  fallback_manifest_urls=[origin_url]).check(force=True)
        persisted = json.loads((state / "latest-app.json").read_text(encoding="utf-8"))
        reopened = _strict_manager(root, hub_url, state,
                                   fallback_manifest_urls=[origin_url]).status()

        assert checked["ok"] is False and checked["error_code"] == "channel_not_selected", checked
        codes = {item["code"] for item in persisted["source_rejections"]}
        sources = {item["source"] for item in persisted["source_rejections"]}
        assert codes == {"channel_not_selected"}
        assert sources == {hub_url, origin_url}
        assert persisted["policy_rejected_primary"] is True
        assert reopened["policy_rejected_primary"] is True
        assert {item["source"] for item in reopened["source_rejections"]} == {hub_url, origin_url}
    finally:
        origin.close()


def test_a_restarted_node_reads_back_each_feeds_own_reason(
        flaky_server, tmp_path: Path, monkeypatch) -> None:
    """混合故障现场：一个源被策略拒、一个源根本没答上，且没有任何陈旧清单可兜底。

    上一版这条测试是假绿：第二次 check() 全源被拒时落到了磁盘陈旧清单，走的是成功
    路径写盘，删掉落盘步骤它照样通过。这里改用全新 state，逼它真走失败路径。
    """
    monkeypatch.setenv("TETHER_UPDATE_CHANNEL", "stable")
    root = tmp_path / "install"
    seed_version(root)
    hub_url = _signed_manifest(flaky_server, "node", make_zip("node", version="0.5.14"),
                               version="0.5.14", channel="preview")
    origin = FlakyArtifactServer()
    try:
        origin_url = _signed_manifest(origin, "node", make_zip("node", version="0.5.15"), version="0.5.15")
        origin.hang_paths.add("/manifest.json")
        cold = tmp_path / "cold-state"
        checked = _strict_manager(root, hub_url, cold,
                                  fallback_manifest_urls=[origin_url]).check(force=True)
        reopened = _strict_manager(root, hub_url, cold,
                                   fallback_manifest_urls=[origin_url]).status()

        assert checked["ok"] is False, checked
        reasons = {item["source"]: item["code"] for item in reopened["source_rejections"]}
        assert reasons == {hub_url: "channel_not_selected", origin_url: "download_failed"}
        assert reopened["policy_rejected_primary"] is True
        assert reopened["ok"] is True
    finally:
        origin.close()


def test_a_policy_blocked_device_says_why_instead_of_looking_up_to_date(
        flaky_server, tmp_path: Path, monkeypatch) -> None:
    """releases/latest 回答 0.4.11 时，调用方必须能读出「被通道挡住」，不是「已是最新」。"""
    monkeypatch.setenv("TETHER_UPDATE_CHANNEL", "stable")
    root = tmp_path / "install"
    root.mkdir(parents=True)
    # 现场是设备已经在 0.5.14：只有这时源站的 0.4.11 才会既「没有更新」又是被通道
    # 挡住的。用 seed_version 的 0.2.0 会让 0.4.11 真的更新，测不到这个区别。
    (root / "version.json").write_text(json.dumps({"schema": 1, "components": {
        "app": "0.5.14", "plugin": "0.2.93", "node": "0.5.14"}}), encoding="utf-8")
    hub_url = _signed_manifest(flaky_server, "node", make_zip("node", version="0.5.14"),
                               version="0.5.14", channel="preview")
    origin = FlakyArtifactServer()
    try:
        origin_url = _signed_manifest(origin, "node", make_zip("node", version="0.4.11"),
                                      version="0.4.11", channel="stable")
        checked = _strict_manager(root, hub_url, tmp_path / "state",
                                  fallback_manifest_urls=[origin_url]).check(force=True)

        assert checked["ok"] is True and checked["update_available"] is False
        assert checked["blocked_reason"] == "channel_not_selected", checked
        assert checked["blocked_by"] == hub_url
    finally:
        origin.close()


def test_a_genuinely_up_to_date_device_reports_no_block(tmp_path: Path) -> None:
    """反向：真的没更新时不得冒出 blocked_reason，否则这个字段很快没人信。"""
    root = tmp_path / "install"
    seed_version(root)
    url = _signed_manifest(flaky_server_unused := FlakyArtifactServer(), "node",
                           make_zip("node", version="0.2.0"), version="0.2.0")
    try:
        checked = _strict_manager(root, url, tmp_path / "state").check(force=True)

        assert checked["ok"] is True
        assert checked["blocked_reason"] == ""
        assert checked["blocked_by"] == ""
    finally:
        flaky_server_unused.close()


def test_an_all_refused_check_names_the_block_and_survives_a_restart(
        flaky_server, tmp_path: Path, monkeypatch) -> None:
    """一个源都没答上时，update_available=false 是「没查到」，不是「已是最新」。

    判据分三段：失败出口当场带这对字段 → 字段落进 latest-app.json → 换新实例
    （等价于节点重启）后 status() 还读得回来。status() 不重新取清单，不落盘就永远看不见。
    """
    monkeypatch.setenv("TETHER_UPDATE_CHANNEL", "stable")
    root = tmp_path / "install"
    root.mkdir(parents=True)
    # 现场是设备已经在 0.5.14，不是 seed_version 的 0.2.0：本条测的是「查不到」，
    # 种子版本必须让设备确实没有可装的更新，否则判据会把错误前提当成通过。
    (root / "version.json").write_text(json.dumps({"schema": 1, "components": {
        "app": "0.5.14", "plugin": "0.2.93", "node": "0.5.14"}}), encoding="utf-8")
    hub_url = _signed_manifest(flaky_server, "node", make_zip("node", version="0.5.14"),
                               version="0.5.14", channel="preview")
    origin = FlakyArtifactServer()
    try:
        origin_url = _signed_manifest(origin, "node", make_zip("node", version="0.5.15"),
                                      version="0.5.15", channel="preview")
        cold = tmp_path / "cold-state"
        checked = _strict_manager(root, hub_url, cold,
                                  fallback_manifest_urls=[origin_url]).check(force=True)
        persisted = json.loads((cold / "latest-app.json").read_text(encoding="utf-8"))
        reopened = _strict_manager(root, hub_url, cold,
                                   fallback_manifest_urls=[origin_url]).status()

        assert checked["ok"] is False and checked["error_code"] == "channel_not_selected", checked
        assert checked["blocked_reason"] == "channel_not_selected", checked
        assert checked["blocked_by"] == hub_url
        assert persisted["blocked_reason"] == "channel_not_selected", persisted
        assert persisted["blocked_by"] == hub_url
        assert reopened["ok"] is True and reopened["update_available"] is False
        assert reopened["latest_version"] is None
        assert reopened["blocked_reason"] == "channel_not_selected", reopened
        assert reopened["blocked_by"] == hub_url
    finally:
        origin.close()


def test_the_block_pair_clears_once_the_feed_answers_again(
        flaky_server, tmp_path: Path, monkeypatch) -> None:
    """反向：同一次检查先被通道挡住、放行后字段必须清空，否则它变成第二句谎话。"""
    monkeypatch.setenv("TETHER_UPDATE_CHANNEL", "stable")
    root = tmp_path / "install"
    root.mkdir(parents=True)
    (root / "version.json").write_text(json.dumps({"schema": 1, "components": {
        "app": "0.5.14", "plugin": "0.2.93", "node": "0.5.14"}}), encoding="utf-8")
    archive = make_zip("node", version="0.5.14")
    url = _signed_manifest(flaky_server, "node", archive, version="0.5.14", channel="preview")
    state = tmp_path / "state"
    blocked = _strict_manager(root, url, state).check(force=True)
    assert blocked["ok"] is False, blocked
    assert blocked["blocked_reason"] == "channel_not_selected", blocked

    # 同一个 URL 换成已放行的 stable 通道重签，再查一次：必须走成功路径且不留残值。
    _signed_manifest(flaky_server, "node", archive, version="0.5.14", channel="stable")
    cleared = _strict_manager(root, url, state).check(force=True)
    persisted = json.loads((state / "latest-app.json").read_text(encoding="utf-8"))
    reopened = _strict_manager(root, url, state).status()

    assert cleared["ok"] is True and cleared["update_available"] is False, cleared
    assert cleared["blocked_reason"] == "" and cleared["blocked_by"] == "", cleared
    assert persisted["blocked_reason"] == "" and persisted["blocked_by"] == "", persisted
    assert reopened["blocked_reason"] == "" and reopened["blocked_by"] == "", reopened

def test_preview_feed_requires_an_explicit_channel_selection(
        artifact_server, tmp_path, monkeypatch):
    """默认 stable 通道会挡住 preview 清单；显式选择 preview 后才遵循并准备它。"""
    root = tmp_path / "install"
    seed_version(root)
    archive = make_zip("app")
    url = _signed_manifest(artifact_server, "app", archive, channel="preview")

    # 默认通道已从 preview 切为 stable：不设置环境变量时 preview 清单必须被挡下。
    monkeypatch.delenv("TETHER_UPDATE_CHANNEL", raising=False)
    defaulted = _strict_manager(root, url, tmp_path / "state")
    assert defaulted.channel == "stable"
    blocked = defaulted.check(force=True)
    assert blocked["ok"] is False and blocked["error_code"] == "channel_not_selected", blocked
    assert blocked["blocked_reason"] == "channel_not_selected", blocked
    assert defaulted.prepare()["error_code"] == "channel_not_selected"

    # 显式选择 preview 后，同一条清单被遵循，并且能准备出 preview 包。
    monkeypatch.setenv("TETHER_UPDATE_CHANNEL", "preview")
    preview = _strict_manager(root, url, tmp_path / "state")
    assert preview.channel == "preview"
    checked = preview.check(force=True)
    assert checked["ok"] is True and checked["channel"] == "preview", checked
    prepared = preview.prepare()
    assert prepared["ok"] is True and prepared["to_version"] == "0.2.1", prepared


def test_signed_wheel_install_and_node_rollback_restore_the_running_venv(artifact_server, tmp_path, monkeypatch):
    root = tmp_path / "install"
    seed_version(root)
    (root / "pyproject.toml").write_text("[project]\ndependencies=[]\n", encoding="utf-8")
    prefix = root / ".venv"
    subprocess.run([sys.executable, "-m", "venv", str(prefix)], check=True)
    interpreter = prefix / ("Scripts/python.exe" if os.name == "nt" else "bin/python")

    wheels = tmp_path / "wheels"
    wheels.mkdir()
    with zipfile.ZipFile(wheels / "tether_test_dependency-1.0-py3-none-any.whl", "w") as wheel:
        dist = "tether_test_dependency-1.0.dist-info/"
        wheel.writestr("tether_test_dependency.py", "version = '1.0'\n")
        wheel.writestr(dist + "METADATA", "Metadata-Version: 2.1\nName: tether-test-dependency\nVersion: 1.0\n")
        wheel.writestr(dist + "WHEEL", "Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n")
        wheel.writestr(dist + "RECORD", "\n".join(name + ",," for name in [*wheel.namelist(), dist + "RECORD"]))
    (prefix / ("pip.ini" if os.name == "nt" else "pip.conf")).write_text(
        f"[global]\nno-index = true\nfind-links = {wheels.as_uri()}\n", encoding="utf-8")
    monkeypatch.setattr(sys, "prefix", str(prefix))
    monkeypatch.setattr(sys, "executable", str(interpreter))
    def manager_for(requirement):
        offered = f"[project]\ndependencies=[{requirement!r}]\n".encode()
        url = _signed_manifest(artifact_server, "node", make_zip("node", extra={"pyproject.toml": offered}))
        return UpdateManager(root, "node", manifest_url=url, state_dir=tmp_path / "state",
                             public_key_hex=_TEST_PUBLIC_HEX, allow_unsigned=False, fallback_manifest_urls=[])

    manager = manager_for("tether-test-dependency==1.0")
    prepared = manager.prepare()
    assert prepared["ok"], prepared
    applied = manager.apply(prepared["prepared_id"])
    assert applied.get("status") == "awaiting_acceptance", applied
    probe = [str(interpreter), "-I", "-c", "import importlib.util; print(bool(importlib.util.find_spec('tether_test_dependency')))"]
    assert subprocess.check_output(probe, text=True).strip() == "True"
    # Roll back with a new manager, as the restarted Node does after failed acceptance.
    manager = manager_for("tether-test-dependency==1.0")
    assert manager.rollback(prepared["prepared_id"])["ok"]
    assert subprocess.check_output(probe, text=True).strip() == "False"

    manager = manager_for("tether-test-dependency==9.9")
    prepared = manager.prepare()
    assert prepared["ok"], prepared
    assert manager.apply(prepared["prepared_id"])["error_code"] == "dependency_install_failed"
    assert json.loads((root / "version.json").read_text())["components"]["node"] == "0.2.0"
    assert subprocess.check_output(probe, text=True).strip() == "False"


def test_unsigned_or_staged_only_dependency_changes_cannot_feed_pip(artifact_server, tmp_path, monkeypatch):
    root = tmp_path / "install"
    seed_version(root)
    (root / "pyproject.toml").write_text("[project]\ndependencies=[]\n", encoding="utf-8")
    prefix = tmp_path / "venv"
    prefix.mkdir()
    (prefix / "pyvenv.cfg").touch()
    monkeypatch.setattr(sys, "prefix", str(prefix))
    offered = b"[project]\ndependencies=['signed-package==1']\n"
    archive = make_zip("node", extra={"pyproject.toml": offered})
    url = _signed_manifest(artifact_server, "node", archive, sign=False)
    manager = UpdateManager(root, "node", manifest_url=url, state_dir=tmp_path / "state",
                            allow_unsigned=True, public_key_hex=_TEST_PUBLIC_HEX, fallback_manifest_urls=[])
    assert manager.prepare()["error_code"] == "dependency_change_requires_manual_install"
    _signed_manifest(artifact_server, "node", archive)
    prepared = manager.prepare()
    directory = manager.state_dir / "prepared" / prepared["prepared_id"]
    tampered = offered.replace(b"signed", b"unsafe")
    (directory / "pyproject.toml").write_bytes(tampered)
    record = json.loads((directory / "prepared.json").read_bytes())
    entry = next(item for item in record["files"] if item["path"] == "pyproject.toml")
    entry["sha256"] = hashlib.sha256(tampered).hexdigest()
    (directory / "prepared.json").write_text(json.dumps(record))
    assert manager.apply(prepared["prepared_id"])["error_code"] == "prepared_hash_mismatch"

    direct = b"[project]\ndependencies=['fixture @ https://invalid.example/fixture.whl']\n"
    _signed_manifest(artifact_server, "node", make_zip("node", extra={"pyproject.toml": direct}))
    assert manager.prepare()["error_code"] == "dependency_change_requires_manual_install"


def test_signed_manifest_keeps_hub_withdrawals_after_restart(artifact_server, tmp_path, monkeypatch):
    root = tmp_path / "install"
    seed_version(root)
    url = _signed_manifest(artifact_server, "app", make_zip("app"))
    manager = _strict_manager(root, url, tmp_path / "state")
    body = artifact_server.files["/manifest.json"]
    monkeypatch.setattr(manager, "_fetch_manifest", lambda *_args, **_kwargs: (body, "app:0.2.1"))
    assert manager.check(force=True)["withdrawn"] is True
    restarted = _strict_manager(root, url, tmp_path / "state")
    assert restarted._load_disk_manifest(3600)["withdrawn"] == {"app": ["0.2.1"]}
