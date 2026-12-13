"""Passively locate known Agent executables on the target device."""

from __future__ import annotations

import os
import re
import shutil
from pathlib import Path
from sys import platform

from .acp import EXECUTABLE_SUFFIXES


ADAPTERS = {
    "claude": ("claude-agent-acp", "claude-code-acp"),
    "codex": ("codex-acp",),
    "zcode": ("zcode-acp-server",),
}

IDES = {
    "cursor": ("Cursor",),
    "codex": ("Codex",),
    "qoder": ("Qoder", "QoderCN"),
    "kiro": ("Kiro",),
    "trae": ("Trae", "Trae CN"),
    "zcode": ("ZCode",),
    "codebuddy": ("CodeBuddy",),
    "copilot": ("Microsoft Copilot",),
}


def executable_file(path: Path) -> bool:
    try:
        return path.is_absolute() and path.is_file() and (
            os.name == "nt" and path.suffix.lower() in EXECUTABLE_SUFFIXES
            or os.name != "nt" and os.access(path, os.X_OK)
        )
    except (OSError, ValueError):
        return False


def matches_cli_name(path: Path, aliases: tuple[str, ...]) -> bool:
    name = path.name.casefold()
    if os.name == "nt" and path.suffix.lower() in EXECUTABLE_SUFFIXES:
        name = path.stem.casefold()
    return name in aliases


def _configured_path(value: str, home: Path) -> Path | None:
    value = os.path.expandvars(value.strip().strip("'\""))
    path = home / value[2:] if value.startswith("~/") else Path(value)
    return path if path.is_absolute() else None


def _npm_prefix(home: Path) -> Path | None:
    value = os.environ.get("npm_config_prefix") or os.environ.get("NPM_CONFIG_PREFIX")
    if value:
        return _configured_path(value, home)
    raw_config = os.environ.get("npm_config_userconfig") or os.environ.get("NPM_CONFIG_USERCONFIG")
    config = _configured_path(raw_config, home) if raw_config else home / ".npmrc"
    if config is None:
        return None
    try:
        if not config.is_file() or config.stat().st_size > 128 * 1024:
            return None
        with config.open(encoding="utf-8", errors="replace") as stream:
            for line in stream:
                key, sep, value = line.partition("=")
                if sep and key.strip() == "prefix":
                    return _configured_path(value, home)
    except OSError:
        pass
    return None


def _nvm_bins(home: Path) -> tuple[Path, ...]:
    active = _configured_path(os.environ.get("NVM_BIN", ""), home)
    xdg = _configured_path(os.environ.get("XDG_CONFIG_HOME", ""), home)
    configured = _configured_path(os.environ.get("NVM_DIR", ""), home)
    root = configured or (xdg / "nvm" if xdg else home / ".nvm")
    versions = []
    try:
        for directory in (root / "versions/node").iterdir():
            match = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", directory.name)
            if match and executable_file(directory / "bin/node"):
                versions.append((tuple(map(int, match.groups())), directory / "bin"))
    except OSError:
        pass
    alias = "default"
    for _ in range(5):
        if not re.fullmatch(r"(?:lts/)?(?:[\w-]+|\*)", alias):
            break
        try:
            with (root / "alias" / alias).open(encoding="utf-8") as stream:
                alias = stream.read(128).strip()
        except (OSError, UnicodeError):
            break
    prefix = alias.removeprefix("v").split(".")
    preferred = tuple(map(int, prefix)) if 1 <= len(prefix) <= 3 and all(p.isdecimal() for p in prefix) else ()
    versions.sort(key=lambda row: (bool(preferred and row[0][:len(preferred)] == preferred), row[0]), reverse=True)
    bins = [active] if active else []
    bins.extend(directory for _, directory in versions)
    return tuple(bins)


def _posix_install_bin_dirs(home: Path, system: str, machine: str) -> tuple[Path, ...]:
    npm = _npm_prefix(home)
    brew = _configured_path(os.environ.get("HOMEBREW_PREFIX", ""), home)
    volta = _configured_path(os.environ.get("VOLTA_HOME", ""), home) or home / ".volta"
    pnpm = _configured_path(os.environ.get("PNPM_HOME", ""), home)
    standard = (Path("/opt/homebrew/bin"), Path("/usr/local/bin"))
    if system == "darwin" and machine != "arm64":
        standard = standard[::-1]
    dirs = [
        *((npm / "bin",) if npm else ()), *_nvm_bins(home),
        *((brew / "bin",) if brew else ()), home / ".local/bin",
        home / ".npm-global/bin", home / ".bun/bin", volta / "bin",
        *((pnpm,) if pnpm else ()), *standard,
        home / ".linuxbrew/bin", Path("/home/linuxbrew/.linuxbrew/bin"), Path("/usr/bin"),
    ]
    return tuple(dict.fromkeys(dirs))


def install_bin_dirs() -> tuple[Path, ...]:
    home = Path.home()
    if os.name != "nt":
        return _posix_install_bin_dirs(home, platform, os.uname().machine)
    local = Path(os.environ.get("LOCALAPPDATA") or home / "AppData/Local")
    roaming = Path(os.environ.get("APPDATA") or home / "AppData/Roaming")
    system = Path(os.environ.get("ProgramFiles") or "C:/Program Files")
    npm = _npm_prefix(home)
    configured = tuple(path for key in ("NVM_SYMLINK", "PNPM_HOME")
                       if (path := _configured_path(os.environ.get(key, ""), home)))
    volta = _configured_path(os.environ.get("VOLTA_HOME", ""), home) or local / "Volta"
    return tuple(dict.fromkeys((
        *_windows_registered_bin_dirs(home), *((npm,) if npm else ()), *configured, volta / "bin",
        roaming / "npm", home / ".local/bin", home / ".bun/bin", home / "scoop/shims",
        local / "Microsoft/WinGet/Links", system / "WinGet/Links",
        local / "Microsoft/WindowsApps",
    )))


def _windows_registered_bin_dirs(home: Path) -> tuple[Path, ...]:
    import winreg

    # A running background Node can retain the PATH from before the user installed a CLI.
    keys = ((winreg.HKEY_CURRENT_USER, "Environment"),
            (winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"))
    directories = []
    for hive, key_name in keys:
        try:
            with winreg.OpenKey(hive, key_name) as key:
                value, _ = winreg.QueryValueEx(key, "Path")
        except OSError:
            continue
        if isinstance(value, str):
            directories.extend(path for entry in value.split(os.pathsep)
                               if (path := _configured_path(entry, home)) and re.fullmatch(r"[A-Za-z]:", path.drive))
    return tuple(directories)


def desktop_codex_binaries() -> list[Path]:
    if os.name == "nt":
        local = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData/Local")
        root = local / "OpenAI/Codex/bin"
        return [path for path in root.glob("*/codex.exe")
                if re.fullmatch(r"[0-9a-f]{8,64}", path.parent.name, re.IGNORECASE)
                and path.resolve().is_relative_to(root.resolve())]
    if platform == "darwin":
        return [root / "Codex.app/Contents/Resources/codex"
                for root in (Path.home() / "Applications", Path("/Applications"))]
    return []


def cli_launch_environment(command: str, inherited: dict[str, str], configured: dict[str, str]) -> dict[str, str]:
    """Keep a POSIX npm launcher paired with an available Node interpreter."""
    if os.name == "nt" or "PATH" in configured:
        return configured
    cli = Path(command)
    try:
        with cli.open("rb") as stream:
            if not re.match(rb"^#!\s*/usr/bin/env\s+(?:-S\s+)?node(?:\s|$)", stream.readline(256)):
                return configured
    except OSError:
        return configured
    path = inherited.get("PATH") or os.defpath
    found = shutil.which("node", path=path)
    if executable_file(cli.parent / "node"):
        node_dir = cli.parent
    elif found and Path(found).is_absolute():
        return configured
    else:
        node_dir = next((p for p in install_bin_dirs() if executable_file(p / "node")), None)
    if node_dir is None:
        return configured
    return {**configured, "PATH": os.pathsep.join(dict.fromkeys((str(node_dir), *path.split(os.pathsep))))}


def windows_app_path(file_name: str) -> str:
    """Read the fixed application name from Windows' registered App Paths."""
    import winreg

    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        try:
            with winreg.OpenKey(hive, r"Software\Microsoft\Windows\CurrentVersion\App Paths" + "\\" + file_name) as key:
                value, _ = winreg.QueryValueEx(key, None)
            path = Path(os.path.expandvars(value).strip('"'))
            if path.name.casefold() == file_name.casefold() and executable_file(path):
                return str(path)
        except (OSError, TypeError):
            continue
    return ""


def detect_ide(agent_id: str) -> str:
    home = Path.home()
    names = IDES.get(agent_id, ())
    if os.name == "nt":
        local = Path(os.environ.get("LOCALAPPDATA") or home / "AppData/Local")
        roots = (local / "Programs", Path(os.environ.get("ProgramFiles") or "C:/Program Files"))
        for name in names:
            file_name = name + ".exe"
            path = windows_app_path(file_name)
            if path:
                return path
            for root in roots:
                candidate = root / name / file_name
                if executable_file(candidate):
                    return str(candidate)
    elif platform == "darwin":
        for root in (home / "Applications", Path("/Applications")):
            for name in names:
                candidate = root / (name + ".app") / "Contents/MacOS" / name
                if executable_file(candidate):
                    return str(candidate)
    return ""
