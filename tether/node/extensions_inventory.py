"""Read-only, secret-redacted inventory of local agent MCP servers and Skills."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

try:
    import tomllib  # Python 3.11+
except ModuleNotFoundError:  # pragma: no cover
    from . import _tomli as tomllib  # type: ignore[no-redef]


_MAX_SKILL_SAMPLES = 24
_MAX_MCP_SAMPLES = 32


def _read_json_dict(path: Path) -> tuple[dict[str, Any], bool]:
    """Return (data, failed); failed means an existing file could not be read or parsed."""
    try:
        data = json.loads(path.read_text(encoding="utf-8", errors="replace"))
        return (data if isinstance(data, dict) else {}), False
    except Exception:
        return {}, True


def _read_toml_dict(path: Path) -> tuple[dict[str, Any], bool]:
    """Return (data, failed); failed means an existing file could not be read or parsed."""
    try:
        data = tomllib.loads(path.read_text(encoding="utf-8", errors="replace"))
        return (data if isinstance(data, dict) else {}), False
    except Exception:
        return {}, True


def _infer_transport(entry: Any) -> str:
    if not isinstance(entry, dict):
        return "unknown"
    kind = str(entry.get("type") or entry.get("transport") or "").strip().lower()
    if kind in {"stdio", "sse", "http", "streamable_http", "streamable-http"}:
        return kind
    if entry.get("command"):
        return "stdio"
    if entry.get("url") or entry.get("httpUrl") or entry.get("serverUrl"):
        return "http"
    return "unknown"


def _extract_mcp_map(raw_map: Any) -> list[dict[str, str]]:
    if not isinstance(raw_map, dict):
        return []
    items: list[dict[str, str]] = []
    for name in sorted(raw_map.keys()):
        if not isinstance(name, str) or not name.strip():
            continue
        items.append({
            "name": name.strip()[:80],
            "transport": _infer_transport(raw_map.get(name)),
        })
        if len(items) >= _MAX_MCP_SAMPLES:
            break
    return items


def _collect_mcp_from_files(
    json_files: list[Path] | None = None,
    toml_files: list[Path] | None = None,
) -> tuple[bool, list[dict[str, str]], bool]:
    """Merge secret-free MCP server names & transports across candidate config files."""
    merged: dict[str, Any] = {}
    config_present = False
    scan_error = False
    for path in json_files or []:
        try:
            present = path.is_file()
        except Exception:
            scan_error = True
            continue
        if not present:
            continue
        config_present = True
        data, failed = _read_json_dict(path)
        if failed:
            scan_error = True
            continue
        for key in ("mcpServers", "mcp_servers"):
            raw_map = data.get(key)
            if isinstance(raw_map, dict):
                for k, v in raw_map.items():
                    merged.setdefault(k, v)
    for path in toml_files or []:
        try:
            present = path.is_file()
        except Exception:
            scan_error = True
            continue
        if not present:
            continue
        config_present = True
        data, failed = _read_toml_dict(path)
        if failed:
            scan_error = True
            continue
        for key in ("mcp_servers", "mcpServers"):
            raw_map = data.get(key)
            if isinstance(raw_map, dict):
                for k, v in raw_map.items():
                    merged.setdefault(k, v)
    return config_present, _extract_mcp_map(merged), scan_error


def _scan_skills_dirs(dirs: list[Path]) -> tuple[int, list[str], bool]:
    seen: list[str] = []
    seen_set: set[str] = set()
    scan_error = False
    for base in dirs:
        try:
            if not base.is_dir():
                continue
            entries = sorted(base.iterdir(), key=lambda p: p.name.lower())
        except Exception:
            scan_error = True
            continue
        for entry in entries:
            try:
                name = entry.name.strip()
                if not name or name.startswith("."):
                    continue
                if entry.is_dir():
                    if (entry / "SKILL.md").is_file() or any(entry.iterdir()):
                        if name not in seen_set:
                            seen_set.add(name)
                            seen.append(name[:80])
                elif entry.is_file() and entry.suffix.lower() == ".md" and name.lower() != "readme.md":
                    stem = entry.stem.strip()
                    if stem and stem not in seen_set:
                        seen_set.add(stem)
                        seen.append(stem[:80])
            except Exception:
                scan_error = True
                continue
    return len(seen), seen[:_MAX_SKILL_SAMPLES], scan_error


def _glob_plugin_mcp_files(plugins_dir: Path) -> tuple[list[Path], bool]:
    try:
        if not plugins_dir.is_dir():
            return [], False
        plugin_dirs = sorted(plugins_dir.iterdir(), key=lambda p: p.name.lower())
    except Exception:
        return [], True
    found: list[Path] = []
    scan_error = False
    for plugin_dir in plugin_dirs:
        try:
            if not plugin_dir.is_dir():
                continue
        except Exception:
            scan_error = True
            continue
        for fname in ("mcp_config.json", "mcp.json", ".mcp.json"):
            candidate = plugin_dir / fname
            try:
                if candidate.is_file():
                    found.append(candidate)
            except Exception:
                scan_error = True
    return found, scan_error


_MCP_FILENAMES = ("mcp_config.json", "mcp.json", ".mcp.json")
_SKIP_DIR_NAMES = {"node_modules", "__pycache__", ".git", ".hg", ".svn"}


def _walk_mcp_files(base: Path, max_depth: int) -> tuple[list[Path], bool]:
    """Collect plugin MCP config files under *base* without crawling large subtrees."""
    found: list[Path] = []
    scan_error = False

    def visit(directory: Path, depth: int) -> None:
        nonlocal scan_error
        for fname in _MCP_FILENAMES:
            candidate = directory / fname
            try:
                if candidate.is_file():
                    found.append(candidate)
            except Exception:
                scan_error = True
        if depth >= max_depth:
            return
        try:
            entries = sorted(directory.iterdir(), key=lambda p: p.name.lower())
        except Exception:
            scan_error = True
            return
        for entry in entries:
            try:
                if not entry.is_dir() or entry.name.lower() in _SKIP_DIR_NAMES:
                    continue
            except Exception:
                scan_error = True
                continue
            visit(entry, depth + 1)

    try:
        if not base.is_dir():
            return [], False
    except Exception:
        return [], True
    visit(base, 0)
    return found, scan_error


def _strip_extended_prefix(value: str) -> str:
    text = value.strip()
    if text.startswith("\\\\?\\"):
        text = text[4:]
    return text


def _codex_plugin_mcp_files(config_path: Path, root: Path) -> tuple[list[Path], bool]:
    """Return MCP files of enabled Codex plugins from marketplace sources and the cache.

    Codex records ``[plugins."<plugin>@<marketplace>"]`` toggles in ``config.toml``
    and ships the actual MCP manifests either under ``[marketplaces.<m>.source]/plugins/<plugin>``
    or in ``~/.codex/plugins/cache/<marketplace>/<plugin>/<version>``. Only plugins whose
    entry is explicitly ``enabled = true`` are aggregated; file contents are never returned.
    """
    try:
        if not config_path.is_file():
            return [], False
    except Exception:
        return [], True
    data, failed = _read_toml_dict(config_path)
    if failed:
        return [], True
    plugins = data.get("plugins")
    if not isinstance(plugins, dict):
        return [], False
    marketplaces = data.get("marketplaces")
    files: list[Path] = []
    scan_error = False
    for key, entry in plugins.items():
        if not isinstance(key, str) or not isinstance(entry, dict) or entry.get("enabled") is not True:
            continue
        plugin, _, marketplace = key.rpartition("@")
        plugin, marketplace = plugin.strip(), marketplace.strip()
        if not plugin:
            continue
        bases: list[Path] = []
        if marketplace and isinstance(marketplaces, dict):
            meta = marketplaces.get(marketplace)
            source = meta.get("source") if isinstance(meta, dict) else None
            if isinstance(source, str) and source.strip():
                bases.append(Path(_strip_extended_prefix(source)) / "plugins" / plugin)
        if marketplace:
            bases.append(root / ".codex" / "plugins" / "cache" / marketplace / plugin)
        for base in bases:
            found, err = _walk_mcp_files(base, 2)
            files.extend(found)
            scan_error = scan_error or err
    return files, scan_error


def extensions_overview(*, home: Path | None = None) -> dict[str, Any]:
    """Return a strictly read-only, secret-free MCP & Skills summary per local agent."""
    root = Path(home) if home is not None else Path.home()

    # 1. Antigravity
    ag_plugin_files, ag_plugin_mcp_error = _glob_plugin_mcp_files(
        root / ".gemini" / "config" / "plugins"
    )
    ag_mcp_files = [
        root / ".gemini" / "antigravity" / "mcp_config.json",
        root / ".gemini" / "settings.json",
        root / ".gemini" / "config" / "mcp_config.json",
        *ag_plugin_files,
    ]
    ag_mcp_present, ag_mcps, ag_mcp_error = _collect_mcp_from_files(json_files=ag_mcp_files)
    ag_mcp_error = ag_mcp_error or ag_plugin_mcp_error
    ag_skills_count, ag_skills, ag_skills_error = _scan_skills_dirs([
        root / ".gemini" / "config" / "plugins" / "owner-preferences" / "skills",
        root / ".gemini" / "config" / "skills",
        root / ".gemini" / "antigravity" / "builtin" / "skills",
        root / ".gemini" / "antigravity" / "skills",
        root / ".gemini" / "skills",
        root / ".agents" / "skills",
    ])

    # 2. Codex CLI
    codex_cfg_file = root / ".codex" / "config.toml"
    codex_plugin_files, codex_plugin_mcp_error = _codex_plugin_mcp_files(codex_cfg_file, root)
    codex_mcp_present, codex_mcps, codex_mcp_error = _collect_mcp_from_files(
        json_files=codex_plugin_files, toml_files=[codex_cfg_file]
    )
    codex_mcp_error = codex_mcp_error or codex_plugin_mcp_error
    codex_skills_count, codex_skills, codex_skills_error = _scan_skills_dirs([
        root / ".codex" / "skills",
        root / ".codex" / "skills" / ".system",
        root / ".agents" / "skills",
    ])

    # 3. QoderCN
    qoder_plugin_files: list[Path] = []
    qoder_plugin_mcp_error = False
    for cache_dir in (root / ".qoder-cn" / "plugins" / "cache", root / ".qoder" / "plugins" / "cache"):
        found, err = _walk_mcp_files(cache_dir, 3)
        qoder_plugin_files.extend(found)
        qoder_plugin_mcp_error = qoder_plugin_mcp_error or err
    qoder_mcp_files = [
        root / ".qoder" / "mcp.json",
        root / ".qoder" / "settings.json",
        root / ".qoder-cn" / "settings.json",
        root / ".qoder-cn" / "mcp.json",
        root / ".qoder.json",
        *qoder_plugin_files,
    ]
    qoder_mcp_present, qoder_mcps, qoder_mcp_error = _collect_mcp_from_files(json_files=qoder_mcp_files)
    qoder_mcp_error = qoder_mcp_error or qoder_plugin_mcp_error
    qoder_skills_count, qoder_skills, qoder_skills_error = _scan_skills_dirs([
        root / ".qoder" / "skills",
        root / ".qoder-cn" / "skills",
        root / ".agents" / "skills",
    ])

    # 4. Claude Code
    claude_plugin_files, claude_plugin_mcp_error = _walk_mcp_files(
        root / ".claude" / "plugins" / "cache", 3
    )
    claude_mcp_files = [
        root / ".claude.json",
        root / ".claude" / "settings.json",
        root / ".claude" / ".mcp.json",
        *claude_plugin_files,
    ]
    claude_mcp_present, claude_mcps, claude_mcp_error = _collect_mcp_from_files(json_files=claude_mcp_files)
    claude_mcp_error = claude_mcp_error or claude_plugin_mcp_error
    claude_skills_count, claude_skills, claude_skills_error = _scan_skills_dirs([
        root / ".claude" / "skills",
        root / ".agents" / "skills",
    ])

    # 5. DeepSeek Harness (DSH)
    dsh_home = Path(os.environ.get("DSH_HOME") or (root / ".dsh"))
    if home is not None:
        dsh_home = root / ".dsh"
    dsh_mcp_files = [
        dsh_home / "mcp.json",
        dsh_home / "settings.json",
    ]
    dsh_mcp_present, dsh_mcps, dsh_mcp_error = _collect_mcp_from_files(json_files=dsh_mcp_files)
    dsh_skills_count, dsh_skills, dsh_skills_error = _scan_skills_dirs([
        dsh_home / "skills",
    ])

    sources = [
        {
            "id": "dsh",
            "label": "DeepSeek Harness",
            "readonly": True,
            "config_present": dsh_mcp_present or dsh_skills_count > 0,
            "mcp_count": len(dsh_mcps),
            "mcp_servers": dsh_mcps,
            "skills_count": dsh_skills_count,
            "skills": dsh_skills,
            "mcp_scan_error": dsh_mcp_error,
            "skills_scan_error": dsh_skills_error,
        },
        {
            "id": "codex",
            "label": "Codex CLI",
            "readonly": True,
            "config_present": codex_mcp_present or codex_skills_count > 0,
            "mcp_count": len(codex_mcps),
            "mcp_servers": codex_mcps,
            "skills_count": codex_skills_count,
            "skills": codex_skills,
            "mcp_scan_error": codex_mcp_error,
            "skills_scan_error": codex_skills_error,
        },
        {
            "id": "claude_code",
            "label": "Claude Code",
            "readonly": True,
            "config_present": claude_mcp_present or claude_skills_count > 0,
            "mcp_count": len(claude_mcps),
            "mcp_servers": claude_mcps,
            "skills_count": claude_skills_count,
            "skills": claude_skills,
            "mcp_scan_error": claude_mcp_error,
            "skills_scan_error": claude_skills_error,
        },
        {
            "id": "qoder",
            "label": "QoderCN",
            "readonly": True,
            "config_present": qoder_mcp_present or qoder_skills_count > 0,
            "mcp_count": len(qoder_mcps),
            "mcp_servers": qoder_mcps,
            "skills_count": qoder_skills_count,
            "skills": qoder_skills,
            "mcp_scan_error": qoder_mcp_error,
            "skills_scan_error": qoder_skills_error,
        },
        {
            "id": "antigravity",
            "label": "Antigravity",
            "readonly": True,
            "config_present": ag_mcp_present or ag_skills_count > 0,
            "mcp_count": len(ag_mcps),
            "mcp_servers": ag_mcps,
            "skills_count": ag_skills_count,
            "skills": ag_skills,
            "mcp_scan_error": ag_mcp_error,
            "skills_scan_error": ag_skills_error,
        },
    ]
    return {"readonly": True, "sources": sources}
