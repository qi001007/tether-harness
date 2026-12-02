"""Connect the selected Node's Gemini CLI to Google AI with a write-only key."""
from __future__ import annotations

import json
import os
import re
import tempfile
from pathlib import Path
from threading import Lock
from urllib.request import HTTPRedirectHandler, Request, build_opener

_SAVE_LOCK = Lock()
_KEY = re.compile(r"[A-Za-z0-9_-]{20,512}")
_AUTH_ENV = {"GEMINI_API_KEY", "GOOGLE_GEMINI_API_KEY", "GOOGLE_API_KEY"}
_EXISTING_KEY = re.compile(
    rb"^\s*(?:export\s+)?(?:GEMINI_API_KEY|GOOGLE_GEMINI_API_KEY|GOOGLE_API_KEY)\s*(?:=|:\s)",
    re.M,
)


class GeminiCredentialError(ValueError):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _verify_google_key(key: str) -> None:
    request = Request("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
                      headers={"X-Goog-Api-Key": key})
    try:
        with build_opener(_NoRedirect()).open(request, timeout=6) as response:
            if response.status == 200:
                return
    except (OSError, ValueError):
        pass
    raise GeminiCredentialError("gemini_key_unverified") from None


def _credential_path(record: dict) -> Path:
    env = record.get("env") or {}
    # The CLI searches the OS user's .gemini/.env, including when its
    # settings home was overridden. Require the default settings profile.
    expected = Path.home() / ".gemini" / "settings.json"
    config_path = record.get("config_file_path")
    if not config_path or Path(config_path) != expected or expected.parent.is_symlink():
        raise GeminiCredentialError("gemini_profile_unavailable")
    try:
        settings = json.loads(expected.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        settings = {}
    auth = settings.get("security", {}).get("auth", {})
    if any(auth.get(field) not in (None, "gemini-api-key") for field in ("selectedType", "enforcedType")):
        raise GeminiCredentialError("gemini_select_key_mode")
    if any(env.get(name) or os.environ.get(name) for name in _AUTH_ENV):
        raise GeminiCredentialError("gemini_key_exists")
    if any(env.get(name) or os.environ.get(name) for name in
           ("GOOGLE_GEMINI_BASE_URL", "GEMINI_BASE_URL", "GOOGLE_GENAI_BASE_URL")):
        raise GeminiCredentialError("gemini_profile_unavailable")
    dotenv = expected.parent / ".env"
    if not dotenv.exists() and (expected.parent.parent / ".env").exists():
        # Gemini uses the first dotenv found. Do not shadow a working fallback.
        raise GeminiCredentialError("gemini_profile_unavailable")
    return dotenv


def _read_existing(path: Path) -> bytes:
    if path.is_symlink():
        raise GeminiCredentialError("gemini_profile_unavailable")
    try:
        with path.open("rb") as stream:
            contents = stream.read(65537)
    except FileNotFoundError:
        return b""
    if len(contents) > 65536:
        raise GeminiCredentialError("gemini_profile_unavailable")
    if _EXISTING_KEY.search(contents.removeprefix(b"\xef\xbb\xbf")):
        raise GeminiCredentialError("gemini_key_exists")
    return contents


def save_gemini_key(runtime, key) -> None:
    if not isinstance(key, str) or not _KEY.fullmatch(key):
        raise GeminiCredentialError("gemini_bad_key")
    with runtime.lock:
        runtime._adopt()
        if not runtime._is_running() or not runtime.port or not runtime.token:
            raise GeminiCredentialError("gemini_profile_unavailable")
        record = runtime._catalog_agent_record("gemini")
    path = _credential_path(record)
    _read_existing(path)
    _verify_google_key(key)
    with _SAVE_LOCK:
        path = _credential_path(record)
        contents = _read_existing(path)
        path.parent.mkdir(mode=0o700, exist_ok=True)
        newline = b"" if not contents or contents.endswith(b"\n") else b"\n"
        fd, temporary = tempfile.mkstemp(prefix=".env-", dir=path.parent)
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(contents + newline + b"GEMINI_API_KEY=" + key.encode("ascii") + b"\n")
            os.replace(temporary, path)
        finally:
            Path(temporary).unlink(missing_ok=True)


def gemini_key_configured(record: dict) -> bool:
    try:
        _read_existing(_credential_path(record))
    except GeminiCredentialError as exc:
        return exc.code == "gemini_key_exists"
    except (OSError, ValueError, AttributeError):
        pass
    return False
