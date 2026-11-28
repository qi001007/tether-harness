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


def extensions_overview(*, home: Path | None = None) -> dict[str, Any]:
    """Return a strictly read-only, secret-free MCP & Skills summary per local agent."""
    root = Path(home) if home is not None else Path.home()

    # 1. Antigravity
    ag_mcp_file = root / ".gemini" / "antigravity" / "mcp_config.json"
    ag_mcp_data = _read_json_dict(ag_mcp_file)
    ag_mcps = _extract_mcp_map(ag_mcp_data.get("mcpServers"))
    ag_skills_count, ag_skills = _scan_skills_dirs([
        root / ".gemini" / "config" / "plugins" / "owner-preferences" / "skills",
        root / ".gemini" / "config" / "skills",
        root / ".gemini" / "antigravity" / "builtin" / "skills",
        root / ".agents" / "skills",
    ])

    # 2. Codex CLI
    codex_cfg_file = root / ".codex" / "config.toml"
    codex_cfg = _read_toml_dict(codex_cfg_file)
    codex_mcps = _extract_mcp_map(codex_cfg.get("mcp_servers"))
    codex_skills_count, codex_skills = _scan_skills_dirs([
        root / ".codex" / "skills",
        root / ".agents" / "skills",
    ])

    # 3. QoderCN
    qoder_mcp_file = root / ".qoder" / "mcp.json"
    qoder_data = _read_json_dict(qoder_mcp_file)
    qoder_mcps = _extract_mcp_map(qoder_data.get("mcpServers"))
    qoder_skills_count, qoder_skills = _scan_skills_dirs([
        root / ".qoder" / "skills",
        root / ".agents" / "skills",
    ])

    # 4. Claude Code
    claude_cfg_file = root / ".claude.json"
    claude_data = _read_json_dict(claude_cfg_file)
    claude_mcp_map: dict[str, Any] = {}
    if isinstance(claude_data.get("mcpServers"), dict):
        claude_mcp_map.update(claude_data["mcpServers"])
    claude_mcps = _extract_mcp_map(claude_mcp_map)
    claude_skills_count, claude_skills = _scan_skills_dirs([
        root / ".claude" / "skills",
        root / ".agents" / "skills",
    ])

    # 5. DeepSeek Harness (DSH)
    dsh_home = Path(os.environ.get("DSH_HOME") or (root / ".dsh"))
    if home is not None:
        dsh_home = root / ".dsh"
    dsh_mcp_file = dsh_home / "mcp.json"
    dsh_data = _read_json_dict(dsh_mcp_file)
    dsh_mcps = _extract_mcp_map(dsh_data.get("mcpServers"))
    dsh_skills_count, dsh_skills = _scan_skills_dirs([
        dsh_home / "skills",
    ])

    sources = [
        {
            "id": "dsh",
            "label": "DeepSeek Harness",
            "readonly": True,
            "config_present": dsh_mcp_file.is_file() or dsh_skills_count > 0,
            "mcp_count": len(dsh_mcps),
            "mcp_servers": dsh_mcps,
            "skills_count": dsh_skills_count,
            "skills": dsh_skills,
        },
        {
            "id": "codex",
            "label": "Codex CLI",
            "readonly": True,
            "config_present": codex_cfg_file.is_file() or codex_skills_count > 0,
            "mcp_count": len(codex_mcps),
            "mcp_servers": codex_mcps,
            "skills_count": codex_skills_count,
            "skills": codex_skills,
        },
        {
            "id": "claude_code",
            "label": "Claude Code",
            "readonly": True,
            "config_present": claude_cfg_file.is_file() or claude_skills_count > 0,
            "mcp_count": len(claude_mcps),
            "mcp_servers": claude_mcps,
            "skills_count": claude_skills_count,
            "skills": claude_skills,
        },
        {
            "id": "qoder",
            "label": "QoderCN",
            "readonly": True,
            "config_present": qoder_mcp_file.is_file() or qoder_skills_count > 0,
            "mcp_count": len(qoder_mcps),
            "mcp_servers": qoder_mcps,
            "skills_count": qoder_skills_count,
            "skills": qoder_skills,
        },
        {
            "id": "antigravity",
            "label": "Antigravity",
            "readonly": True,
            "config_present": ag_mcp_file.is_file() or ag_skills_count > 0,
            "mcp_count": len(ag_mcps),
            "mcp_servers": ag_mcps,
            "skills_count": ag_skills_count,
            "skills": ag_skills,
        },
    ]
    return {"readonly": True, "sources": sources}
