import io
import json
import zipfile
from pathlib import Path

import pytest

from tether.node import dsh_plugin


def _write_profile(root: Path, *, plugins=("tether-dsh-plugin", "tether-dsh-client",
                                           "tether-dsh-surface", "tether-dsh-native-ui"),
                   shadowed_ui=()):
    profile = root / "profiles" / "desktop"
    profile.mkdir(parents=True)
    package = {
        "name": "dsh-profile-desktop",
        "private": True,
        "dependencies": {"tether-dsh-plugin": "0.2.83"},
        "dsh": {"profile": {"bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app",
                                        "tether-dsh-plugin"]}},
    }
    (profile / "package.json").write_text(json.dumps(package), encoding="utf-8")
    for name in plugins:
        folder = profile / "node_modules" / name
        folder.mkdir(parents=True)
        (folder / "package.json").write_text(json.dumps({"name": name, "version": "0.2.83"}),
                                             encoding="utf-8")
    for name in shadowed_ui:
        folder = profile / "node_modules" / "@deepseek-ai" / name / "lib"
        folder.mkdir(parents=True)
        (folder / "client.js").write_text("export {}", encoding="utf-8")
    return profile


def test_cli_uses_electron_in_node_mode_without_a_console(tmp_path):
    install_root = tmp_path / "install"
    cli = install_root / "resources" / "runtime" / "cli" / "bin" / "dsh.cmd"
    cli.parent.mkdir(parents=True)
    cli.write_text("", encoding="utf-8")
    (install_root / "DeepSeek Harness.exe").write_bytes(b"")
    argv, env = dsh_plugin._cli_argv(cli, ["plugin", "--profile", "desktop", "add", "file:C:\\x"])
    assert argv[0] == str(install_root / "DeepSeek Harness.exe")
    assert argv[1] == "--expose-internals"
    assert Path(argv[2]).as_posix().endswith(
        "resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js")
    assert env == {"ELECTRON_RUN_AS_NODE": "1"}


def test_hoisted_layout_is_added_without_overwriting_existing_settings(tmp_path):
    profile = tmp_path / "profiles" / "desktop"
    profile.mkdir(parents=True)
    (profile / "pnpm-workspace.yaml").write_text("packages:\n  - .\n", encoding="utf-8")
    dsh_plugin._ensure_hoisted_layout(profile)
    content = (profile / "pnpm-workspace.yaml").read_text(encoding="utf-8")
    assert "packages:" in content
    assert "nodeLinker: hoisted" in content
    assert "autoInstallPeers: false" in content
    dsh_plugin._ensure_hoisted_layout(profile)
    assert content.count("nodeLinker: hoisted") == (profile / "pnpm-workspace.yaml").read_text(
        encoding="utf-8").count("nodeLinker: hoisted")


def test_verify_profile_requires_plugin_packages_registration_and_no_shadowed_host_ui(tmp_path):
    profile = _write_profile(tmp_path)
    result = dsh_plugin._verify_profile(profile)
    assert result["versions"]["tether-dsh-plugin"] == "0.2.83"
    assert result["missing_ui"] == []
    assert result["shadowed_ui"] == []

    shadowed = profile / "node_modules" / "@deepseek-ai" / "dsh-client-ui-conversation" / "lib"
    shadowed.mkdir(parents=True)
    (shadowed / "client.js").write_text("export {}", encoding="utf-8")
    assert dsh_plugin.profile_needs_sync(profile) is True
    with pytest.raises(dsh_plugin.DshPluginError) as error:
        dsh_plugin._verify_profile(profile)
    assert error.value.code == "plugin_verify_failed"
    assert "dsh-client-ui-conversation" in error.value.details["shadowed_ui"]


def test_native_ui_package_does_not_pin_shadowing_dsh_client_ui_packages():
    pkg_json = dsh_plugin.LOCAL_PACKAGES / "tether-dsh-native-ui" / "package.json"
    deps = json.loads(pkg_json.read_text(encoding="utf-8")).get("dependencies") or {}
    assert not any(key.startswith("@deepseek-ai/dsh-client-ui-") for key in deps)


def test_verify_profile_rejects_a_profile_without_the_bundle_registration(tmp_path):
    profile = _write_profile(tmp_path)
    package = json.loads((profile / "package.json").read_text(encoding="utf-8"))
    package["dsh"]["profile"]["bundles"] = ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"]
    (profile / "package.json").write_text(json.dumps(package), encoding="utf-8")
    with pytest.raises(dsh_plugin.DshPluginError) as error:
        dsh_plugin._verify_profile(profile)
    assert error.value.code == "plugin_verify_failed"
    assert "profile-registration" in error.value.details["missing"]


class _MissingDsh:
    def status(self):
        return {"installed": False, "running": False, "pid": 0}


def test_install_fails_cleanly_when_dsh_is_not_installed():
    with pytest.raises(dsh_plugin.DshPluginError) as error:
        dsh_plugin.install(_MissingDsh())
    assert error.value.code == "dsh_not_installed"


def test_plugin_archive_rejects_path_traversal(tmp_path):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("../outside.txt", "x")
    with pytest.raises(dsh_plugin.DshPluginError) as error:
        dsh_plugin._extract_plugin_archive(buffer.getvalue(), tmp_path / "source")
    assert error.value.code == "plugin_archive_invalid"


def test_plugin_archive_extracts_a_versioned_package_tree(tmp_path):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name in ("dsh-plugin-tether", "dsh-plugin-tether-client",
                     "tether-dsh-native-ui", "tether-dsh-surface"):
            archive.writestr(f"tether-plugin-0.2.83/packages/{name}/package.json",
                             json.dumps({"name": name, "version": "0.2.83"}))
        archive.writestr("tether-plugin-0.2.83/README-INSTALL.md", "install")
    root = dsh_plugin._extract_plugin_archive(buffer.getvalue(), tmp_path / "source")
    assert (root / "packages" / "dsh-plugin-tether" / "package.json").is_file()


def _write_source_packages(root: Path, *, version: str = "0.4.2", surface_body: str = "export const inject = []\n") -> Path:
    for pkg_name, dir_name in dsh_plugin.PACKAGE_DIR_MAP:
        pkg_dir = root / dir_name
        (pkg_dir / "lib").mkdir(parents=True, exist_ok=True)
        (pkg_dir / "package.json").write_text(json.dumps({"name": pkg_name, "version": version}), encoding="utf-8")
        body = surface_body if pkg_name == "tether-dsh-surface" else f"export const pkg = {pkg_name!r}\n"
        (pkg_dir / "lib" / "index.js").write_text(body, encoding="utf-8")
    return root


def test_stage_local_packages_refreshes_same_version_when_source_changes(tmp_path):
    source = _write_source_packages(tmp_path / "src", version="0.4.2", surface_body="export const v = 1\n")
    stage_root = tmp_path / "stage"

    first = dsh_plugin._stage_local_packages(source, "0.4.2", stage_root)
    assert "v = 1" in (first / "packages" / "tether-dsh-surface" / "lib" / "index.js").read_text(encoding="utf-8")

    (source / "tether-dsh-surface" / "lib" / "index.js").write_text("export const v = 2\n", encoding="utf-8")
    second = dsh_plugin._stage_local_packages(source, "0.4.2", stage_root)
    assert second == first
    assert "v = 2" in (second / "packages" / "tether-dsh-surface" / "lib" / "index.js").read_text(encoding="utf-8")


def test_sync_and_verify_profile_detect_and_overwrite_stale_same_version_plugin(tmp_path):
    source = _write_source_packages(tmp_path / "src", version="0.4.2", surface_body="export const inject = ['webServer', 'connection']\n")
    profile = _write_profile(tmp_path)
    for pkg_name, _dir_name in dsh_plugin.PACKAGE_DIR_MAP:
        pkg_dir = profile / "node_modules" / pkg_name
        (pkg_dir / "lib").mkdir(parents=True, exist_ok=True)
        (pkg_dir / "package.json").write_text(json.dumps({"name": pkg_name, "version": "0.4.2"}), encoding="utf-8")
        (pkg_dir / "lib" / "index.js").write_text("export const inject = ['accountController']\n", encoding="utf-8")
    nested = profile / "node_modules" / "tether-dsh-surface" / "node_modules" / "keep"
    nested.mkdir(parents=True)
    (nested / "marker.txt").write_text("keep", encoding="utf-8")

    assert dsh_plugin.profile_needs_sync(profile, source) is True
    with pytest.raises(dsh_plugin.DshPluginError) as error:
        dsh_plugin._verify_profile(profile, expected_packages=source)
    assert "tether-dsh-surface" in error.value.details["stale"]

    dsh_plugin._sync_installed_packages(profile, source)
    assert dsh_plugin.profile_needs_sync(profile, source) is False
    (source / "tether-dsh-surface" / "lib" / "backlog.md").write_text("notes", encoding="utf-8")
    assert dsh_plugin.profile_needs_sync(profile, source) is False
    verified = dsh_plugin._verify_profile(profile, expected_packages=source)
    assert verified["versions"]["tether-dsh-surface"] == "0.4.2"
    assert (nested / "marker.txt").read_text(encoding="utf-8") == "keep"


def test_sync_installed_packages_prunes_shadowed_host_ui_packages(tmp_path):
    source = _write_source_packages(tmp_path / "src", version="0.4.2")
    profile = _write_profile(
        tmp_path,
        shadowed_ui=("dsh-client-ui-conversation", "dsh-client-ui-chat"),
    )
    assert dsh_plugin.profile_needs_sync(profile, source) is True
    dsh_plugin._sync_installed_packages(profile, source)
    assert not (profile / "node_modules" / "@deepseek-ai" / "dsh-client-ui-conversation").exists()
    assert not (profile / "node_modules" / "@deepseek-ai" / "dsh-client-ui-chat").exists()
    assert dsh_plugin.profile_needs_sync(profile, source) is False
    verified = dsh_plugin._verify_profile(profile, expected_packages=source)
    assert verified["shadowed_ui"] == []
