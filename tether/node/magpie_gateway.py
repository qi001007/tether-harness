"""Non-invasive probe helper for an optional local `yetone/magpie` gateway."""

from __future__ import annotations

import json
import os
import shutil
import socket
import threading
import time
from typing import Any
from urllib.error import HTTPError
from urllib.parse import urlparse
from urllib.request import ProxyHandler, Request, build_opener


DEFAULT_MAGPIE_URL = "http://127.0.0.1:3425"
_LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
_CACHE_TTL_SECONDS = 15.0

_cache_lock = threading.Lock()
_cached_probe: tuple[float, str, dict[str, Any]] | None = None


def resolve_magpie_url() -> tuple[str, str, int]:
    """Validate optional `TETHER_MAGPIE_URL` strictly to local loopback HTTP."""
    raw = (os.environ.get("TETHER_MAGPIE_URL") or DEFAULT_MAGPIE_URL).strip()
    parsed = urlparse(raw)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "http" or host not in _LOOPBACK_HOSTS:
        parsed = urlparse(DEFAULT_MAGPIE_URL)
        host = "127.0.0.1"
    port = parsed.port or 3425
    netloc_host = f"[{host}]" if ":" in host else host
    base_url = f"http://{netloc_host}:{port}"
    return base_url, host, port


def _magpie_search_path() -> str:
    parts: list[str] = []
    env_path = os.environ.get("PATH") or ""
    if env_path:
        parts.append(env_path)
    try:
        from .agent_registry import agent_home

        home = agent_home()
        for candidate in (home, home / "bin"):
            text = str(candidate)
            if text not in parts:
                parts.append(text)
    except Exception:
        pass
    return os.pathsep.join(parts)


def _is_verified_models_payload(payload: Any) -> tuple[bool, bool, list[str]]:
    if not isinstance(payload, dict):
        return False, False, []
    data = payload.get("data")
    if not isinstance(data, list):
        return False, False, []
    models: list[str] = []
    for item in data[:32]:
        if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip():
            models.append(item["id"].strip())
    gateway_detected = payload.get("object") == "list" or bool(models)
    return bool(models), gateway_detected, models


def magpie_status(*, timeout: float = 0.4, use_cache: bool = True) -> dict[str, Any]:
    """Probe whether an optional local Magpie gateway is installed and reachable."""
    global _cached_probe
    base_url, host, port = resolve_magpie_url()
    now = time.monotonic()
    if use_cache:
        with _cache_lock:
            if (
                _cached_probe is not None
                and _cached_probe[1] == base_url
                and now - _cached_probe[0] < _CACHE_TTL_SECONDS
            ):
                return dict(_cached_probe[2])

    search_path = _magpie_search_path()
    installed = bool(shutil.which("magpie", path=search_path) if search_path else shutil.which("magpie"))
    reachable = False
    verified = False
    gateway_detected = False
    models: list[str] = []

    req = Request(
        f"{base_url}/v1/models",
        headers={"Accept": "application/json"},
        method="GET",
    )
    opener = build_opener(ProxyHandler({}))
    try:
        with opener.open(req, timeout=timeout) as resp:
            reachable = True
            raw_body = resp.read(256 * 1024)
            payload = json.loads(raw_body.decode("utf-8", "replace"))
            verified, gateway_detected, models = _is_verified_models_payload(payload)
    except HTTPError:
        # Another local HTTP server (401/404) is reachable, but unverified as Magpie.
        reachable = True
        verified = False
    except Exception:
        try:
            with socket.create_connection((host, port), timeout=min(0.2, timeout)):
                reachable = True
        except OSError:
            reachable = False
        verified = False

    result = {
        "installed": installed,
        "reachable": reachable,
        "gateway_detected": gateway_detected,
        "verified": verified,
        "running": verified,
        "url": base_url,
        "openai_base_url": f"{base_url}/v1",
        "anthropic_base_url": base_url,
        "models": models,
    }
    if use_cache:
        with _cache_lock:
            _cached_probe = (now, base_url, dict(result))
    return result
