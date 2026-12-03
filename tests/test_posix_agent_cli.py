from __future__ import annotations

import os
from pathlib import Path
import subprocess
from types import SimpleNamespace

import pytest

from tether.node import agent_installation
from tether.node.agent_registry import AgentRegistry


def test_posix_discovery_prefers_npm_prefix_and_nvm_default_without_shell(tmp_path, monkeypatch):
    for key in (
        "npm_config_prefix", "NPM_CONFIG_PREFIX", "npm_config_userconfig", "NPM_CONFIG_USERCONFIG",
        "NVM_BIN", "NVM_DIR", "XDG_CONFIG_HOME", "HOMEBREW_PREFIX",
    ):
        monkeypatch.delenv(key, raising=False)
    (tmp_path / ".npmrc").write_text("prefix=~/local-tools\n", encoding="utf-8")
    nvm = tmp_path / ".nvm"
    (nvm / "alias").mkdir(parents=True)
    (nvm / "alias/default").write_text("20\n", encoding="utf-8")
    v20 = nvm / "versions/node/v20.16.0/bin"
    v22 = nvm / "versions/node/v22.5.0/bin"
    for directory in (v20, v22):
        directory.mkdir(parents=True)
        (directory / "node").touch()
    monkeypatch.setattr(agent_installation, "executable_file", lambda path: path.is_file())
    mac_arm = agent_installation._posix_install_bin_dirs(tmp_path, "darwin", "arm64")
    mac_intel = agent_installation._posix_install_bin_dirs(tmp_path, "darwin", "x86_64")
    assert mac_arm[:3] == (tmp_path / "local-tools/bin", v20, v22)
    assert mac_arm.index(Path("/opt/homebrew/bin")) < mac_arm.index(Path("/usr/local/bin"))
    assert mac_intel.index(Path("/usr/local/bin")) < mac_intel.index(Path("/opt/homebrew/bin"))
    monkeypatch.setenv("NPM_CONFIG_PREFIX", str(tmp_path / "override"))
    linux = agent_installation._posix_install_bin_dirs(tmp_path, "linux", "x86_64")
    assert linux[0] == tmp_path / "override/bin"
    assert Path("/home/linuxbrew/.linuxbrew/bin") in linux


def test_posix_npm_launch_reconstructs_only_the_selected_child_environment(tmp_path, monkeypatch):
    codex = tmp_path / "codex"
    codex.write_bytes(b"#!/usr/bin/env node\n")
    (tmp_path / "node").touch()
    monkeypatch.setattr(agent_installation, "os", SimpleNamespace(name="posix", defpath="/usr/bin:/bin", pathsep=":"))
    monkeypatch.setattr(agent_installation, "executable_file", lambda path: path.is_file())
    monkeypatch.setattr(agent_installation.shutil, "which", lambda *_a, **_kw: None)
    inherited = {"PATH": "/usr/bin:/bin"}
    assert agent_installation.cli_launch_environment(str(codex), inherited, {}) == {
        "PATH": f"{tmp_path}:/usr/bin:/bin",
    }
    deliberate = {"PATH": "/chosen/node/bin"}
    assert agent_installation.cli_launch_environment(str(codex), inherited, deliberate) == deliberate
    codex.write_bytes(b"native executable marker")
    assert agent_installation.cli_launch_environment(str(codex), inherited, {}) == {}


@pytest.mark.skipif(os.name == "nt", reason="requires the native POSIX permission and argv model")
def test_bind_npm_symlink_and_launch_it_without_a_login_shell(tmp_path, monkeypatch):
    prefix = tmp_path / "outside-path"
    bin_dir = prefix / "bin"
    bin_dir.mkdir(parents=True)
    package = prefix / "pkg"
    package.mkdir()
    entry = package / "cli.js"
    entry.write_bytes(b"#!/usr/bin/env node\n")
    entry.chmod(0o700)
    executable = bin_dir / "codex"
    executable.symlink_to(entry)
    node = bin_dir / "node"
    node.write_bytes(b"#!/bin/sh\nprintf 'BOUND_CLI_STARTED\\n'\n")
    node.chmod(0o700)
    monkeypatch.setenv("NPM_CONFIG_PREFIX", str(prefix))
    monkeypatch.setenv("PATH", "/usr/bin:/bin")
    registry = AgentRegistry(tmp_path / "state")
    assert registry.get("codex")["installation"]["cli_path"] == str(executable)
    registry.bind_cli("codex", executable)
    record = registry.get("codex")
    assert record["installation"]["selected"] is True
    assert record["command"] == str(executable)
    env = agent_installation.cli_launch_environment(record["command"], {"PATH": "/usr/bin:/bin"}, {})
    assert env["PATH"].split(":")[0] == str(bin_dir)
    result = subprocess.run([record["command"]], env=env, cwd=tmp_path, check=True, capture_output=True, timeout=5)
    assert result.stdout == b"BOUND_CLI_STARTED\n"
