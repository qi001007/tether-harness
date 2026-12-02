"""Locate the target's Google Antigravity CLI, IDE and legacy ACP server."""

from pathlib import Path
import os
import platform
import shutil


INSTALL_GUIDE = "https://antigravity.google/docs/cli/tutorial/"


def _executable(path: str | Path | None) -> str:
    if not path:
        return ""
    try:
        file = Path(path).expanduser().resolve()
        if file.is_file() and (os.name == "nt" or os.access(file, os.X_OK)):
            return str(file)
    except (OSError, ValueError):
        pass
    return ""


def is_antigravity_cli(path: str) -> bool:
    return Path(path).name.casefold() in {"agy", "agy.exe"}


def detect_antigravity(selected: str = "", legacy_acp: str = "") -> dict[str, str]:
    home = Path.home()
    system = platform.system()
    if system == "Windows":
        local = Path(os.environ.get("LOCALAPPDATA") or home / "AppData" / "Local")
        cli_dir = local / "agy" / "bin"
        cli_default = cli_dir / "agy.exe"
        ide_candidates = [local / "Programs" / "Antigravity" / "Antigravity.exe"]
        for key in ("ProgramFiles", "ProgramFiles(x86)"):
            if os.environ.get(key):
                ide_candidates.append(Path(os.environ[key]) / "Antigravity" / "Antigravity.exe")
    else:
        cli_dir = home / ".local" / "bin"
        cli_default = cli_dir / "agy"
        if system == "Darwin":
            ide_candidates = [root / "Antigravity.app" / "Contents" / "MacOS" / name
                              for root in (home / "Applications", Path("/Applications"))
                              for name in ("Antigravity", "Electron")]
        else:
            ide_candidates = [shutil.which("antigravity"), Path("/usr/share/antigravity/antigravity")]

    configured = selected or os.environ.get("TETHER_CODEG_ANTIGRAVITY_CLI", "")
    cli = (_executable(configured) if is_antigravity_cli(configured) else "")
    cli = cli or _executable(shutil.which("agy")) or _executable(cli_default)
    return {
        "cli_path": cli,
        "ide_path": next((found for candidate in ide_candidates if (found := _executable(candidate))), ""),
        "legacy_acp_path": _executable(legacy_acp or shutil.which("agy_acp_server")),
        "install_dir": str(cli_dir),
    }
