"""Streaming artifact downloader with disk headroom check and HTTP Range resume."""

from __future__ import annotations

import hashlib
import os
import random
import shutil
import threading
import time
from pathlib import Path
from typing import Any, Callable

DEFAULT_HEADROOM_BYTES = 256 * 1024 * 1024
DOWNLOAD_BLOCK_BYTES = 256 * 1024
DOWNLOAD_READ_TIMEOUT = 20.0
DOWNLOAD_BACKOFF_SECONDS = (5, 15, 45, 120, 300)
DOWNLOAD_ATTEMPTS = len(DOWNLOAD_BACKOFF_SECONDS) + 1
DOWNLOAD_RETRY_BUDGET_SECONDS = 600


def require_disk_space(
    directory: Path,
    needed_bytes: int,
    *,
    multiplier: float = 2.5,
    headroom_bytes: int = DEFAULT_HEADROOM_BYTES,
    min_floor_bytes: int = 512 * 1024 * 1024,
    disk_usage_fn: Callable[[Path], Any] = shutil.disk_usage,
    error_cls: type[Exception] = RuntimeError,
) -> None:
    """Ensure free space covers staging + backup copies plus headroom."""
    directory.mkdir(parents=True, exist_ok=True)
    try:
        free = disk_usage_fn(directory).free
    except OSError:
        return
    required = max(int(needed_bytes * multiplier) + headroom_bytes, needed_bytes + min_floor_bytes)
    if free < required:
        raise error_cls("insufficient_disk_space")


class ArtifactDownloader:
    """Thread-safe streaming downloader with Range resume and SHA-256 verification."""

    def __init__(
        self,
        download_dir: Path,
        *,
        stream_once: Callable[..., tuple[int, str]],
        cached_lookup: Callable[[str, int], Path | None],
        write_atomic: Callable[[Path, bytes], None],
        cancel_event: threading.Event,
        lock_for: Callable[[str], threading.Lock],
        disk_usage_fn: Callable[[Path], Any] = shutil.disk_usage,
        error_cls: type[Exception] = RuntimeError,
    ) -> None:
        self.download_dir = Path(download_dir)
        self._stream_once = stream_once
        self._cached_lookup = cached_lookup
        self._write_atomic = write_atomic
        self._cancel = cancel_event
        self._lock_for = lock_for
        self._disk_usage = disk_usage_fn
        self._error_cls = error_cls

    def download(
        self,
        key: str,
        size: int,
        sources: list[tuple[str, str]],
        *,
        limit: int,
        progress: Callable[[int, int | None], None] | None = None,
    ) -> dict[str, Any]:
        cached = self._cached_lookup(key, size)
        if cached is not None:
            if progress is not None:
                progress(size, size)
            return {"path": cached, "served_by": "cache", "attempts": []}

        self.download_dir.mkdir(parents=True, exist_ok=True)
        with self._lock_for(key):
            cached = self._cached_lookup(key, size)
            if cached is not None:
                if progress is not None:
                    progress(size, size)
                return {"path": cached, "served_by": "cache", "attempts": []}
            require_disk_space(
                self.download_dir,
                size,
                disk_usage_fn=self._disk_usage,
                error_cls=self._error_cls,
            )
            part = self.download_dir / (key + ".part")
            if part.is_file() and part.stat().st_size > size:
                part.unlink()

            attempts: list[dict[str, Any]] = []
            last_error: Exception | None = None
            missing_origin = False
            retry_deadline = None
            for attempt in range(DOWNLOAD_ATTEMPTS):
                for kind, url in sources:
                    if kind == "origin" and missing_origin:
                        continue
                    if self._cancel.is_set():
                        raise self._error_cls("cancelled")
                    try:
                        total, digest = self._stream_once(
                            url, part, size=size, limit=limit, progress=progress,
                            try_alternate=len(sources) > 1 and not attempts,
                        )
                        if total != size:
                            raise self._error_cls("download_failed")
                        if digest != key:
                            raise self._error_cls("hash_mismatch")
                    except self._error_cls as exc:
                        code = getattr(exc, "code", str(exc))
                        if code == "cancelled":
                            raise
                        if code == "hash_mismatch":
                            part.unlink(missing_ok=True)
                        attempts.append({
                            "attempt": attempt + 1,
                            "source": kind,
                            "error": code,
                            "bytes": part.stat().st_size if part.is_file() else 0,
                        })
                        if kind == "origin" and code == "artifact_not_found":
                            missing_origin = True
                            if last_error is None:
                                last_error = exc
                        else:
                            last_error = exc
                        continue
                    artifact = self.download_dir / key
                    os.replace(part, artifact)
                    stamp = (
                        f'{{"sha256":"{key}","size":{size},"verified_at":{time.time()}}}'
                    ).encode("utf-8")
                    self._write_atomic(artifact.with_name(key + ".verified"), stamp)
                    return {"path": artifact, "served_by": kind, "attempts": attempts}
                if attempt == len(DOWNLOAD_BACKOFF_SECONDS) or not any(
                    kind != "origin" or not missing_origin for kind, _url in sources
                ):
                    break
                # Give the first transfer time to run at the link's speed. The
                # budget limits further retries, never an active stream.
                now = time.monotonic()
                if retry_deadline is None:
                    retry_deadline = now + DOWNLOAD_RETRY_BUDGET_SECONDS
                delay = DOWNLOAD_BACKOFF_SECONDS[attempt] * random.uniform(0.8, 1.2)
                if now + delay >= retry_deadline:
                    break
                if self._cancel.wait(delay):
                    raise self._error_cls("cancelled")
            if last_error is not None:
                if getattr(last_error, "code", str(last_error)) == "download_failed":
                    raise self._error_cls("download_waiting_recovery") from None
                raise last_error
            raise self._error_cls("download_failed")
