"""Manifest v1/v2 validation, platform resolution, and source selection."""

from __future__ import annotations

import os
import platform
import re
import sys
from typing import Any, Callable

from ..release import ReleaseSignatureError, verify_signature

SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
PLATFORM_KEYS = ("win32-x64", "win32-arm64", "linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64")
DEFAULT_HEALTH_GATE = {
    "min_uptime_s": 5.0,
    "deadline_s": 30.0,
    "health_port": 18894,
}
MAX_HEALTH_GATE_DEADLINE = 300.0


def current_platform_key(system: str | None = None, machine: str | None = None) -> str:
    """Return normalized platform key matching manifest `platforms` entries."""
    sys_name = (system or sys.platform).lower()
    if sys_name.startswith("win"):
        os_key = "win32"
    elif sys_name == "darwin":
        os_key = "darwin"
    else:
        os_key = "linux"
    raw_arch = (machine or platform.machine()).strip().lower()
    arch_map = {
        "amd64": "x64",
        "x86_64": "x64",
        "x64": "x64",
        "arm64": "arm64",
        "aarch64": "arm64",
    }
    arch_key = arch_map.get(raw_arch, raw_arch or "x64")
    return f"{os_key}-{arch_key}"


def _valid_url_list(value: Any, url_allowed: Callable[[Any], bool]) -> bool:
    if not isinstance(value, list) or len(value) > 16:
        return False
    return all(isinstance(url, str) and url_allowed(url) for url in value)


def validate_manifest_v2_fields(
    manifest: dict[str, Any],
    *,
    url_allowed: Callable[[Any], bool],
    max_archive_bytes: int,
    error_cls: type[Exception],
) -> None:
    """Validate optional Manifest v2 fields while preserving schema=1 compatibility."""
    if "manifest_v" in manifest:
        mv = manifest["manifest_v"]
        if type(mv) is not int or mv not in (1, 2):
            raise error_cls("unsupported_manifest")
    for text_field, max_len in (("published_at", 64), ("released_at", 64), ("release_notes", 8192)):
        if text_field in manifest:
            value = manifest[text_field]
            if not isinstance(value, str) or len(value) > max_len:
                raise error_cls("invalid_manifest")
    components = manifest.get("components")
    if not isinstance(components, dict):
        return
    for item in components.values():
        if not isinstance(item, dict):
            continue
        if "mirror_urls" in item and not _valid_url_list(item["mirror_urls"], url_allowed):
            raise error_cls("invalid_manifest")
        if "platforms" in item:
            platforms = item["platforms"]
            if not isinstance(platforms, dict) or not platforms:
                raise error_cls("invalid_manifest")
            for p_key, p_entry in platforms.items():
                if not isinstance(p_key, str) or not re.fullmatch(r"[a-z0-9_-]{3,32}", p_key):
                    raise error_cls("invalid_manifest")
                if not isinstance(p_entry, dict):
                    raise error_cls("invalid_manifest")
                if not url_allowed(p_entry.get("url")):
                    raise error_cls("insecure_url")
                p_size = p_entry.get("size")
                if type(p_size) is not int or not 0 < p_size <= max_archive_bytes:
                    raise error_cls("invalid_manifest")
                if not isinstance(p_entry.get("sha256"), str) or not SHA256_RE.fullmatch(p_entry["sha256"]):
                    raise error_cls("invalid_manifest")
                if "mirror_urls" in p_entry and not _valid_url_list(p_entry["mirror_urls"], url_allowed):
                    raise error_cls("invalid_manifest")
        if "health_gate" in item:
            gate = item["health_gate"]
            if not isinstance(gate, dict):
                raise error_cls("invalid_manifest")
            min_up = gate.get("min_uptime_s", DEFAULT_HEALTH_GATE["min_uptime_s"])
            deadline = gate.get("deadline_s", DEFAULT_HEALTH_GATE["deadline_s"])
            port = gate.get("health_port", DEFAULT_HEALTH_GATE["health_port"])
            if type(min_up) not in (int, float) or min_up < 0 or min_up > 60:
                raise error_cls("invalid_manifest")
            if type(deadline) not in (int, float) or deadline <= 0 or deadline > MAX_HEALTH_GATE_DEADLINE:
                raise error_cls("invalid_manifest")
            if min_up > deadline:
                raise error_cls("invalid_manifest")
            if type(port) is not int or not 1 <= port <= 65535:
                raise error_cls("invalid_manifest")


def resolve_component_artifact(
    item: dict[str, Any],
    *,
    platform_key: str | None = None,
) -> dict[str, Any]:
    """Resolve platform-specific artifact metadata when manifest_v=2 platforms exist."""
    platforms = item.get("platforms")
    key = platform_key or current_platform_key()
    if isinstance(platforms, dict) and isinstance(platforms.get(key), dict):
        selected = dict(item)
        override = platforms[key]
        for field in ("url", "sha256", "size", "mirror_urls"):
            if field in override:
                selected[field] = override[field]
        selected["resolved_platform"] = key
        return selected
    return item


def collect_artifact_sources(
    item: dict[str, Any],
    *,
    manifest: dict[str, Any] | None = None,
    last_source: str = "",
    explicit_mirror: str = "",
) -> list[tuple[str, str]]:
    """Build ordered (kind, url) download sources including manifest_v=2 mirror_urls."""
    sha256 = str(item.get("sha256") or "")
    candidates: dict[str, str] = {"origin": str(item.get("url") or "")}
    if isinstance(last_source, str) and last_source.endswith("/releases/manifest") and sha256:
        candidates["hub_mirror"] = last_source[: -len("/manifest")] + "/artifacts/" + sha256
    if explicit_mirror:
        candidates["explicit_mirror"] = explicit_mirror.rstrip("/") + "/" + sha256

    policy = (manifest or {}).get("artifact_sources")
    if not isinstance(policy, list):
        policy = ["explicit_mirror", "origin", "hub_mirror"] if explicit_mirror else ["origin", "hub_mirror"]
    ordered = [kind for kind in policy if kind in candidates]
    ordered += [kind for kind in candidates if kind not in ordered]

    result: list[tuple[str, str]] = []
    seen_urls: set[str] = set()
    for kind in dict.fromkeys(ordered):
        url = candidates.get(kind)
        if url and url not in seen_urls:
            seen_urls.add(url)
            result.append((kind, url))
        if kind == "origin":
            for mirror_url in item.get("mirror_urls") or ():
                if isinstance(mirror_url, str) and mirror_url and mirror_url not in seen_urls:
                    seen_urls.add(mirror_url)
                    result.append(("manifest_mirror", mirror_url))
    return result


class ManifestVerifier:
    """Reusable Ed25519 manifest signature verifier."""

    def __init__(self, public_key_hex: str | None = None) -> None:
        self.public_key_hex = public_key_hex

    def verify(self, manifest: dict[str, Any]) -> None:
        verify_signature(manifest, self.public_key_hex)

    def try_verify(self, manifest: dict[str, Any]) -> str:
        try:
            verify_signature(manifest, self.public_key_hex)
            return "verified"
        except ReleaseSignatureError as exc:
            return exc.code
