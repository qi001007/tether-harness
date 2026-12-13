from __future__ import annotations

import json

import pytest

from tether.node.agent_accounts import AgentAccounts
from tether.node.codex_accounts import CodexCliMissing


def _write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def test_codex_login_requires_its_target_executable_before_creating_a_profile(tmp_path, monkeypatch) -> None:
    accounts = AgentAccounts(tmp_path / "data", home=tmp_path / "home")
    monkeypatch.delenv("TETHER_CODEX_COMMAND", raising=False)
    with pytest.raises(CodexCliMissing):
        accounts.login_start("codex", executable=str(tmp_path / "not-installed.exe"))
    assert not (accounts.root / "codex").exists()


def test_explicit_codex_selection_never_silently_uses_another_install(tmp_path, monkeypatch):
    from tether.node.codex_accounts import codex_command_override, resolve_codex_command

    cli = tmp_path / "codex.exe"
    cli.touch(mode=0o700)
    monkeypatch.setenv("CODEX_PATH", str(tmp_path / "old.exe"))
    detail = {"selected": True, "cli_path": str(cli)}
    record = {"installation": detail, "source": "overridden"}
    assert resolve_codex_command(codex_command_override(record)) == [str(cli)]
    detail["cli_path"] = ""
    with pytest.raises(CodexCliMissing):
        codex_command_override(record)


def test_save_and_switch_restores_files(tmp_path) -> None:
    home = tmp_path / "home"
    accounts = AgentAccounts(tmp_path / "data", home=home)
    _write(home / ".codex" / "auth.json", "account-a")
    saved = accounts.save("codex", "个人号")
    profile = saved["profiles"][0]
    assert profile["name"] == "个人号"
    assert profile["current"] is True

    _write(home / ".codex" / "auth.json", "account-b")
    listed = accounts.list("codex")
    assert listed["profiles"][0]["current"] is False

    switched = accounts.switch("codex", profile["id"])
    assert switched["profiles"][0]["current"] is True
    assert (home / ".codex" / "auth.json").read_text(encoding="utf-8") == "account-a"


def test_delete_profile_keeps_live_files(tmp_path) -> None:
    home = tmp_path / "home"
    accounts = AgentAccounts(tmp_path / "data", home=home)
    _write(home / ".gemini" / "settings.json", "{}")
    saved = accounts.save("gemini", "work")
    profile = saved["profiles"][0]
    accounts.delete("gemini", profile["id"])
    assert (home / ".gemini" / "settings.json").exists()
    assert accounts.list("gemini")["profiles"] == []


def test_requires_existing_files_and_valid_names(tmp_path) -> None:
    accounts = AgentAccounts(tmp_path / "data", home=tmp_path / "home")
    try:
        accounts.save("codex", "empty")
    except ValueError as exc:
        assert "no account files" in str(exc)
    else:
        raise AssertionError("save should fail without files")

    (tmp_path / "home" / ".codex").mkdir(parents=True)
    (tmp_path / "home" / ".codex" / "auth.json").write_text("x", encoding="utf-8")
    try:
        accounts.save("codex", "   ")
    except ValueError as exc:
        assert "name" in str(exc)
    else:
        raise AssertionError("empty name should fail")


def test_profile_ids_are_validated(tmp_path) -> None:
    accounts = AgentAccounts(tmp_path / "data", home=tmp_path / "home")
    try:
        accounts.switch("codex", "../../etc")
    except ValueError as exc:
        assert "profile id" in str(exc)
    else:
        raise AssertionError("bad id should fail")


def test_codex_cancel_rejects_a_late_native_completion(tmp_path):
    from types import SimpleNamespace

    accounts = AgentAccounts(tmp_path / "data", home=tmp_path / "home")
    live = accounts.codex_home / "auth.json"
    _write(live, "original-live-state")
    profile_id, profile_home = accounts._make_profile("codex", "saved")
    _write(profile_home / "auth.json", "original-profile")
    home = accounts.root / "codex" / ".login-staging"
    _write(home / "auth.json", "late-native-credential")
    cancellations = []
    server = SimpleNamespace(
        login_cancel=cancellations.append,
        close=lambda: None,
        wait_notification=lambda *_args: {"loginId": "challenge", "success": True},
        account_read=lambda: {"account": {"type": "chatgpt", "email": "new@example.com"}},
        rate_limits=lambda: {},
    )
    accounts.logins["challenge"] = {"loginId": "challenge", "status": "pending", "server": server}
    assert accounts.login_cancel("other-node-challenge")["status"] == "unknown"
    assert accounts.login_cancel("challenge")["status"] == "cancelled"
    accounts._wait_login("challenge", profile_id, home, server)
    assert accounts.login_status("challenge")["status"] == "cancelled"
    assert cancellations == ["challenge"]
    assert live.read_text(encoding="utf-8") == "original-live-state"
    assert (profile_home / "auth.json").read_text(encoding="utf-8") == "original-profile"
    assert not home.exists()


def _jwt(claims):
    import base64
    enc = lambda value: base64.urlsafe_b64encode(json.dumps(value).encode()).rstrip(b"=").decode()
    return "h." + enc(claims) + ".s"


def test_codex_switch_preserves_live_settings_and_saves_new_credentials(tmp_path):
    home = tmp_path / "home"
    accounts = AgentAccounts(tmp_path / "data", home=home)
    auth = home / ".codex/auth.json"
    config = home / ".codex/config.toml"
    def save_live(marker):
        _write(auth, json.dumps({"tokens": {"id_token": _jwt({"email": "a@example.com"}),
                                             "account_id": "acct-a"}, "marker": marker}))
        return accounts.save("codex", "A")["profiles"]
    _write(config, 'model = "old"')
    first = save_live("first")[0]
    refreshed = save_live("new")
    assert len(refreshed) == 1 and refreshed[0]["id"] == first["id"]
    _write(config, 'model = "new"')
    _write(auth, "other")
    accounts.switch("codex", first["id"])
    assert json.loads(auth.read_text())["marker"] == "new"
    assert config.read_text() == 'model = "new"'


def test_codex_saved_signin_is_not_active_until_applied(tmp_path):
    home = tmp_path / "home"
    accounts = AgentAccounts(tmp_path / "data", home=home)
    auth = home / ".codex/auth.json"
    _write(auth, json.dumps({"tokens": {"account_id": "acct-a", "id_token": _jwt({"email": "a@example.com"})}}))
    profile = accounts.save("codex", "A")["profiles"][0]
    data = accounts._load("codex")
    item = data["profiles"][0]
    target = accounts._profile_home(accounts.root, "codex", profile["id"])
    _write(target / "auth.json", auth.read_text() + " ")
    item.update(files=accounts._entries_codex(target), pendingActivation=True)
    accounts._save("codex", data)
    before = accounts.list("codex")["profiles"][0]
    assert before["pendingActivation"] and not before["current"]
    after = accounts.switch("codex", profile["id"])["profiles"][0]
    assert after["current"] and not after["pendingActivation"]


def test_codex_identity_and_usage(tmp_path) -> None:
    from tether.node import codex_accounts

    claims = {
        "email": "person@example.com",
        "https://api.openai.com/auth": {
            "chatgpt_plan_type": "plus",
            "chatgpt_account_id": "acct-1",
        },
    }
    home = tmp_path / ".codex"
    _write(home / "auth.json", json.dumps({"tokens": {"id_token": _jwt(claims), "account_id": "acct-1"}}))
    info = codex_accounts.identity(home)
    assert info["email"] == "person@example.com"
    assert info["plan"] == "plus"
    assert info["account_id"] == "acct-1"

    usage = codex_accounts.normalize_usage({
        "rateLimits": {
            "primary": {"usedPercent": 3, "windowDurationMins": 300, "resetsAt": 123},
            "secondary": {"usedPercent": 8, "windowDurationMins": 10080, "resetsAt": 456},
            "planType": "plus",
        }
    })
    assert usage["primary"]["usedPercent"] == 3
    assert usage["secondary"]["windowMins"] == 10080
    assert usage["plan"] == "plus"


def test_dsh_auto_import_and_delete(tmp_path) -> None:
    home = tmp_path / "home"
    accounts = AgentAccounts(tmp_path / "data", home=home)
    _write(home / ".dsh" / ".credentials.yaml", "token: fake")
    listed = accounts.list("dsh")
    assert len(listed["profiles"]) == 1
    assert listed["profiles"][0]["current"] is True
    profile = listed["profiles"][0]
    accounts.delete("dsh", profile["id"])
    assert accounts.list("dsh")["profiles"] == []
    assert (home / ".dsh" / ".credentials.yaml").exists()
