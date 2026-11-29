"""Portable, UI-agnostic transactional updater core for Tether and standalone nodes."""

from __future__ import annotations

from .downloader import (
    DEFAULT_HEADROOM_BYTES,
    DOWNLOAD_ATTEMPTS,
    DOWNLOAD_BACKOFF_SECONDS,
    DOWNLOAD_BLOCK_BYTES,
    DOWNLOAD_READ_TIMEOUT,
    ArtifactDownloader,
    require_disk_space,
)
from .manifest import (
    DEFAULT_HEALTH_GATE,
    MAX_HEALTH_GATE_DEADLINE,
    ManifestVerifier,
    collect_artifact_sources,
    current_platform_key,
    resolve_component_artifact,
    validate_manifest_v2_fields,
)
from .sentinel import (
    DEFAULT_HEALTH_DEADLINE_SECONDS,
    DEFAULT_HEALTH_PORT,
    DEFAULT_MIN_ALIVE_SECONDS,
    WatchdogSentinel,
    probe_local_health,
    restore_directory_tree,
)

__all__ = [
    "ArtifactDownloader",
    "DEFAULT_HEADROOM_BYTES",
    "DEFAULT_HEALTH_DEADLINE_SECONDS",
    "DEFAULT_HEALTH_GATE",
    "DEFAULT_HEALTH_PORT",
    "DEFAULT_MIN_ALIVE_SECONDS",
    "DOWNLOAD_ATTEMPTS",
    "DOWNLOAD_BACKOFF_SECONDS",
    "DOWNLOAD_BLOCK_BYTES",
    "DOWNLOAD_READ_TIMEOUT",
    "MAX_HEALTH_GATE_DEADLINE",
    "ManifestVerifier",
    "WatchdogSentinel",
    "collect_artifact_sources",
    "current_platform_key",
    "probe_local_health",
    "require_disk_space",
    "resolve_component_artifact",
    "restore_directory_tree",
    "validate_manifest_v2_fields",
]
