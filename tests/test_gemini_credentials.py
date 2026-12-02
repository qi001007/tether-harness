import json
import os
from pathlib import Path
from threading import RLock
from types import SimpleNamespace

import pytest

from tether.node import gemini_credentials as credentials
from tether.node.fs_service import FsError, FsService


@pytest.fixture
def profile(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    for name in (*credentials._AUTH_ENV, "GOOGLE_GEMINI_BASE_URL", "GEMINI_BASE_URL", "GOOGLE_GENAI_BASE_URL"):
        monkeypatch.delenv(name, raising=False)
    folder = tmp_path / ".gemini"
    folder.mkdir()
    config = folder / "settings.json"
    config.write_text(json.dumps({"security": {"auth": {"selectedType": "gemini-api-key"}}}))
    record = {"config_file_path": str(config), "env": {}}
    runtime = SimpleNamespace(lock=RLock(), port=4200, token="fixture",
                              _adopt=lambda: None, _is_running=lambda: True,
                              _catalog_agent_record=lambda agent: record if agent == "gemini" else {})
    return folder / ".env", record, SimpleNamespace(agents_runtime=runtime)


def test_verifies_then_saves_to_vendor_dotenv_without_readback(profile, monkeypatch):
    path, record, service = profile
    path.write_bytes(b"OTHER_SETTING=keep")
    key = "fictional_fixture_key_1234"
    verified = []
    monkeypatch.setattr(credentials, "_verify_google_key", verified.append)
    receipt = FsService._op_agents_gemini_key_save(service, {"key": key})
    assert receipt == {"state": "configured"}
    assert verified == [key]
    assert path.read_bytes() == b"OTHER_SETTING=keep\nGEMINI_API_KEY=" + key.encode() + b"\n"
    if os.name != "nt":
        assert path.stat().st_mode & 0o777 == 0o600
    assert credentials.gemini_key_configured(record)


@pytest.mark.parametrize(("blocked_by", "code"), [
    ("malformed", "gemini_bad_key"),
    ("existing", "gemini_key_exists"),
    ("oauth", "gemini_select_key_mode"),
    ("unverified", "gemini_key_unverified"),
])
def test_preserves_existing_profile_and_unsaved_secrets(profile, monkeypatch, blocked_by, code):
    path, record, service = profile
    key = "fictional_fixture_key_1234"
    if blocked_by == "malformed":
        key = "bad"
    if blocked_by == "existing":
        path.write_bytes(b"export GEMINI_API_KEY=existing\n")
    if blocked_by == "oauth":
        Path(record["config_file_path"]).write_text('{"security":{"auth":{"selectedType":"oauth-personal"}}}')
    config = Path(record["config_file_path"]).read_bytes()
    existing = path.read_bytes() if path.exists() else None
    seen = []

    def verify(value):
        seen.append(value)
        raise credentials.GeminiCredentialError("gemini_key_unverified")

    monkeypatch.setattr(credentials, "_verify_google_key", verify)
    with pytest.raises(FsError) as error:
        FsService._op_agents_gemini_key_save(service, {"key": key})
    assert error.value.code == code
    assert (path.read_bytes() if path.exists() else None) == existing
    assert Path(record["config_file_path"]).read_bytes() == config
    assert seen == ([key] if blocked_by == "unverified" else [])
