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


def _read_json_dict(path: Path) -> dict[str, Any]:
    try:
        if not path.is_file():
            return {}
        data = json.loads(path.read_text(encoding="utf-8", errors="replace"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _read_toml_dict(path: Path) -> dict[str, Any]:
    try:
        if not path.is_file():
            return {}
        data = tomllib.loads(path.read_text(encoding="utf-8", errors="replace"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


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
) -> tuple[bool, list[dict[str, str]]]:
    """Merge secret-free MCP server names & transports across candidate config files."""
    merged: dict[str, Any] = {}
    config_present = False
    for path in json_files or []:
        if path.is_file():
            config_present = True
            data = _read_json_dict(path)
            for key in ("mcpServers", "mcp_servers"):
                raw_map = data.get(key)
                if isinstance(raw_map, dict):
                    for k, v in raw_map.items():
                        merged.setdefault(k, v)
    for path in toml_files or []:
        if path.is_file():
            config_present = True
            data = _read_toml_dict(path)
            for key in ("mcp_servers", "mcpServers"):
                raw_map = data.get(key)
                if isinstance(raw_map, dict):
                    for k, v in raw_map.items():
                        merged.setdefault(k, v)
    return config_present, _extract_mcp_map(merged)


def _scan_skills_dirs(dirs: list[Path]) -> tuple[int, list[str]]:
    seen: list[str] = []
    seen_set: set[str] = set()
    for base in dirs:
        try:
            if not base.is_dir():
                continue
            for entry in sorted(base.iterdir(), key=lambda p: p.name.lower()):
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
            continue
    return len(seen), seen[:_MAX_SKILL_SAMPLES]


def _glob_plugin_mcp_files(plugins_dir: Path) -> list[Path]:
    if not plugins_dir.is_dir():
        return []
    found: list[Path] = []
    try:
        for plugin_dir in sorted(plugins_dir.iterdir(), key=lambda p: p.name.lower()):
            if not plugin_dir.is_dir():
                continue
            for fname in ("mcp_config.json", "mcp.json", ".mcp.json"):
                candidate = plugin_dir / fname
                if candidate.is_file():
                    found.append(candidate)
    except Exception:
        pass
    return found


def extensions_overview(*, home: Path | None = None) -> dict[str, Any]:
    """Return a strictly read-only, secret-free MCP & Skills summary per local agent."""
    root = Path(home) if home is not None else Path.home()

    # 1. Antigravity
    ag_mcp_files = [
        root / ".gemini" / "antigravity" / "mcp_config.json",
        root / ".gemini" / "settings.json",
        root / ".gemini" / "config" / "mcp_config.json",
        *_glob_plugin_mcp_files(root / ".gemini" / "config" / "plugins"),
    ]
    ag_mcp_present, ag_mcps = _collect_mcp_from_files(json_files=ag_mcp_files)
    ag_skills_count, ag_skills = _scan_skills_dirs([
        root / ".gemini" / "config" / "plugins" / "owner-preferences" / "skills",
        root / ".gemini" / "config" / "skills",
        root / ".gemini" / "antigravity" / "builtin" / "skills",
        root / ".gemini" / "antigravity" / "skills",
        root / ".gemini" / "skills",
        root / ".agents" / "skills",
    ])

    # 2. Codex CLI
    codex_cfg_file = root / ".codex" / "config.toml"
    codex_mcp_present, codex_mcps = _collect_mcp_from_files(toml_files=[codex_cfg_file])
    codex_skills_count, codex_skills = _scan_skills_dirs([
        root / ".codex" / "skills",
        root / ".codex" / "skills" / ".system",
        root / ".agents" / "skills",
    ])

    # 3. QoderCN
    qoder_mcp_files = [
        root / ".qoder" / "mcp.json",
        root / ".qoder" / "settings.json",
        root / ".qoder-cn" / "settings.json",
        root / ".qoder-cn" / "mcp.json",
        root / ".qoder.json",
    ]
    qoder_mcp_present, qoder_mcps = _collect_mcp_from_files(json_files=qoder_mcp_files)
    qoder_skills_count, qoder_skills = _scan_skills_dirs([
        root / ".qoder" / "skills",
        root / ".qoder-cn" / "skills",
        root / ".agents" / "skills",
    ])

    # 4. Claude Code
    claude_mcp_files = [
        root / ".claude.json",
        root / ".claude" / "settings.json",
        root / ".claude" / ".mcp.json",
    ]
    claude_mcp_present, claude_mcps = _collect_mcp_from_files(json_files=claude_mcp_files)
    claude_skills_count, claude_skills = _scan_skills_dirs([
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
    dsh_mcp_present, dsh_mcps = _collect_mcp_from_files(json_files=dsh_mcp_files)
    dsh_skills_count, dsh_skills = _scan_skills_dirs([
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
        },
    ]
    return {"readonly": True, "sources": sources}
