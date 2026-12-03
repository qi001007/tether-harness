"""Read local Windows Agent shortcut targets without asking the Shell to resolve them."""

from __future__ import annotations

import ctypes
from functools import lru_cache
import os
from pathlib import Path
import re
import stat
from struct import error as unpack_error, unpack_from
from typing import Any


_LINK_HEADER = bytes.fromhex("4c0000000114020000000000c000000000000046")
_MAX_LINK_BYTES = 64 * 1024


def _fixed_local_file(path: Path) -> os.stat_result | None:
    if not re.fullmatch(r"[A-Za-z]:\\", path.anchor) or ".." in path.parts:
        return None
    if ctypes.windll.kernel32.GetDriveTypeW(ctypes.c_wchar_p(path.anchor)) != 3:  # DRIVE_FIXED
        return None
    try:
        info = Path(path.anchor).lstat()
        components = (*reversed(path.parents[:-1]), path) if path != Path(path.anchor) else ()
        for component in components:
            info = component.lstat()
            if info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                return None  # Do not traverse a redirect to an unknown volume.
        return info
    except OSError:
        return None


def _shortcut_folders() -> tuple[tuple[Path, bool], ...]:
    import winreg

    home = Path.home()
    roaming = Path(os.environ.get("APPDATA") or home / "AppData/Roaming")
    public = Path(os.environ.get("PUBLIC") or "C:/Users/Public")
    machine = Path(os.environ.get("ProgramData") or "C:/ProgramData")
    rows = (
        (winreg.HKEY_CURRENT_USER, "Desktop", home / "Desktop", False),
        (winreg.HKEY_LOCAL_MACHINE, "Common Desktop", public / "Desktop", False),
        (winreg.HKEY_CURRENT_USER, "Programs", roaming / "Microsoft/Windows/Start Menu/Programs", True),
        (winreg.HKEY_LOCAL_MACHINE, "Common Programs", machine / "Microsoft/Windows/Start Menu/Programs", True),
    )
    folders = []
    for hive, name, default, programs in rows:
        try:
            with winreg.OpenKey(hive, r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders") as key:
                value, _ = winreg.QueryValueEx(key, name)
            default = Path(os.path.expandvars(value))
        except (OSError, TypeError):
            pass
        folders.append((default, programs))
    return tuple(folders)


def _link_string(data: bytes, offset: int, minimum: int, wide: bool) -> str:
    if not minimum <= offset < len(data):
        raise ValueError("invalid LinkInfo string offset")
    step = 2 if wide else 1
    for end in range(offset, len(data) - step + 1, step):
        if data[end:end + step] == bytes(step):
            return data[offset:end].decode("utf-16-le" if wide else "mbcs")
    raise ValueError("unterminated LinkInfo string")


@lru_cache(maxsize=128)
def _raw_local_target(shortcut: Path, _mtime_ns: int, _size: int) -> str:
    try:
        with shortcut.open("rb") as stream:
            data = stream.read(_MAX_LINK_BYTES + 1)
        if not data.startswith(_LINK_HEADER) or len(data) > _MAX_LINK_BYTES:
            return ""
        flags, = unpack_from("<I", data, 20)
        if not flags & 2 or flags & (0x20 | 0x100 | 0x200 | 0x1000):
            return ""  # No link info, arguments, disabled link info, expandable target or MSI.
        start = 76
        if flags & 1:
            start += 2 + unpack_from("<H", data, start)[0]
        size, header, location, volume, local, _, suffix = unpack_from("<7I", data, start)
        if not 28 <= header <= size <= len(data) - start or location != 1:
            return ""  # Require a local path and no CommonNetworkRelativeLink.
        info = data[start:start + size]
        if not header <= volume <= size - 8 or unpack_from("<I", info, volume + 4)[0] != 3:
            return ""
        wide_local, wide_suffix = unpack_from("<2I", info, 28) if header >= 36 else (0, 0)
        base = _link_string(info, wide_local or local, header, bool(wide_local))
        tail = _link_string(info, wide_suffix or suffix, header, bool(wide_suffix))
        return base.rstrip("\\") + "\\" + tail.lstrip("\\") if tail else base
    except (OSError, ValueError, unpack_error):
        return ""


def _names(value: str) -> str:
    return " ".join(re.findall(r"[\w]+", value.casefold()))


def read_agent_shortcuts(specs: tuple[dict[str, Any], ...], ides: dict[str, tuple[str, ...]]) -> dict[str, dict[str, str]]:
    if os.name != "nt":
        return {}
    by_name = {}
    for spec in specs:
        agent_id = spec["id"]
        cli_names = ("agy",) if agent_id == "antigravity" else spec["commands"]
        ide_names = ("Antigravity",) if agent_id == "antigravity" else ides.get(agent_id, ())
        display = spec["name"]
        aliases = {_names(name) for name in (display, f"{display} CLI", agent_id, f"{agent_id} CLI", *cli_names, *ide_names)}
        if agent_id == "copilot":
            aliases.discard("copilot")  # Windows also uses the bare name for its desktop app.
        for name in aliases:
            by_name.setdefault(name, []).append((agent_id, cli_names, ide_names))

    output: dict[str, dict[str, str]] = {}

    def scan(folder: Path, descend: bool) -> None:
        info = _fixed_local_file(folder)
        if info is None or not stat.S_ISDIR(info.st_mode):
            return
        try:
            entries = sorted(folder.iterdir(), key=lambda entry: entry.name.casefold())
        except OSError:
            return
        for shortcut in entries:
            if shortcut.suffix.casefold() != ".lnk":
                if descend:
                    scan(shortcut, False)
                continue
            name = _names(shortcut.stem)
            if name not in by_name:
                continue
            info = _fixed_local_file(shortcut)
            if info is None or not stat.S_ISREG(info.st_mode) or info.st_size > _MAX_LINK_BYTES:
                continue
            target = Path(_raw_local_target(shortcut, info.st_mtime_ns, info.st_size))
            if target.suffix.casefold() != ".exe" or any(":" in part for part in target.parts[1:]):
                continue
            info = _fixed_local_file(target)
            if info is None or not stat.S_ISREG(info.st_mode):
                continue
            for agent_id, cli_names, ide_names in by_name[name]:
                stem = target.stem.casefold()
                looks_like_ide = stem in {item.casefold() for item in ide_names}
                if stem in cli_names and (not looks_like_ide or name.endswith(" cli")):
                    output.setdefault(agent_id, {}).setdefault("cli_path", str(target))
                elif looks_like_ide:
                    output.setdefault(agent_id, {}).setdefault("ide_path", str(target))

    for folder, programs in _shortcut_folders():
        scan(folder, programs)
    return output
