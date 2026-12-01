import hashlib
import json
import zipfile
from pathlib import Path

import pytest

from tether.node import dsh_web


PLUGIN_VERSION = "1.0.0"
PACKAGE_DIRS = {
    "tether-dsh-plugin": "dsh-plugin-tether",
    "tether-dsh-client": "dsh-plugin-tether-client",
    "tether-dsh-native-ui": "tether-dsh-native-ui",
    "tether-dsh-surface": "tether-dsh-surface",
}


@pytest.fixture
def bundled_plugin(tmp_path, monkeypatch):
    components = tmp_path / "components"
    runtime = components / "dsh"
    monkeypatch.setenv("TETHER_DSH_RUNTIME_DIR", str(runtime))
    monkeypatch.setenv("TETHER_NODEJS_EXE", str(components / "node" / "node"))
    archive = components / "dsh-plugin" / f"tether-plugin-{PLUGIN_VERSION}.zip"
    archive.parent.mkdir(parents=True)
    with zipfile.ZipFile(archive, "w") as bundle:
        for name, directory in PACKAGE_DIRS.items():
            bundle.writestr(f"{archive.stem}/packages/{directory}/package.json",
                            json.dumps({"name": name, "version": PLUGIN_VERSION}))
    meta_path = archive.with_name("asset.json")
    meta_path.write_text(json.dumps({
        "component": "Tether DSH plugin",
        "version": PLUGIN_VERSION,
        "asset": archive.name,
        "size": archive.stat().st_size,
        "sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
    }), encoding="utf-8")
    return dsh_web.DshWeb(tmp_path / "data"), archive


def test_dsh_web_reads_local_plugin_asset_metadata(bundled_plugin):
    web, archive = bundled_plugin
    assert web._verified_plugin_bundle() == (archive, PLUGIN_VERSION)


@pytest.mark.parametrize("field,value", [
    ("sha256", "0" * 64),
    ("size", 1),
    ("asset", "../tether-plugin-1.0.0.zip"),
    ("asset", "..\\tether-plugin-1.0.0.zip"),
])
def test_dsh_web_rejects_invalid_plugin_asset_metadata(bundled_plugin, field, value):
    web, archive = bundled_plugin
    meta_path = archive.with_name("asset.json")
    metadata = json.loads(meta_path.read_text(encoding="utf-8"))
    metadata[field] = value
    meta_path.write_text(json.dumps(metadata), encoding="utf-8")
    with pytest.raises(RuntimeError, match="dsh_plugin_bundle_invalid"):
        web._verified_plugin_bundle()


def _populate_profile(node_modules, version, *, omit=None):
    for name in PACKAGE_DIRS:
        if name == omit:
            continue
        package = node_modules / name / "package.json"
        package.parent.mkdir(parents=True, exist_ok=True)
        package.write_text(json.dumps({"name": name, "version": version}), encoding="utf-8")


@pytest.mark.parametrize("installed_version,omit", [
    ("0.2.93", None),
    (PLUGIN_VERSION, "tether-dsh-native-ui"),
], ids=["old-profile", "matching-version-with-missing-native-ui"])
def test_dsh_web_repairs_incomplete_or_old_plugin(bundled_plugin, monkeypatch, installed_version, omit):
    web, archive = bundled_plugin
    node_modules = web.dsh_home / "profiles" / "web" / "node_modules"
    _populate_profile(node_modules, installed_version, omit=omit)
    calls = []

    def run(command, **kwargs):
        calls.append(command)
        package = web.root / "plugin-source" / PLUGIN_VERSION / archive.stem / "packages" / "dsh-plugin-tether"
        assert command[-5:] == ["plugin", "--profile", "web", "add", "file:" + str(package)]
        assert (package / "package.json").is_file()
        _populate_profile(node_modules, PLUGIN_VERSION)

    monkeypatch.setattr(dsh_web.subprocess, "run", run)
    web._install_bundled_plugin(*web._verified_plugin_bundle())
    web._install_bundled_plugin(*web._verified_plugin_bundle())

    assert len(calls) == 1
    for name in PACKAGE_DIRS:
        package = json.loads((node_modules / name / "package.json").read_text(encoding="utf-8"))
        assert package["version"] == PLUGIN_VERSION


def test_dsh_web_node_does_not_own_a_system_wide_systemd_unit():
    """The Node keeps DSH Web inside its own data directory (9e96bedd).

    Linux DSH Web was previously installed as root-owned
    /etc/systemd/system/tether-dsh-{web,gateway}.service units with MemoryHigh
    and MemoryMax caps. The isolated per-device workspace packaging replaced
    that model, so this regression now asserts the retired contract instead of
    the removed unit text: the manager must not write system-wide units or
    host-wide memory limits.
    """
    source = (Path(__file__).parents[1] / "tether/node/dsh_web.py").read_text(encoding="utf-8")
    assert "/etc/systemd/system" not in source
    assert "MemoryHigh=" not in source
    assert "MemoryMax=" not in source
