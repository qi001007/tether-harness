from types import SimpleNamespace

import pytest

from tether.node import agent_account_state
from tether.node.agent_registry import BUILTINS


def fixture(tmp_path, *, codeg=(), node=(), apis=None):
    calls = []
    records = [{"id": item["id"], "available": item["id"] in node} for item in BUILTINS]

    def api(command, _args, port, token, _timeout):
        assert port == 4200 and token == "test-runtime-token"
        calls.append(command)
        if command == "acp_list_agents":
            return list(codeg)
        return (apis or {}).get(command, {})

    return SimpleNamespace(workspace=tmp_path, calls=calls,
                           agents=SimpleNamespace(catalog=lambda: {"agents": records}),
                           agents_runtime=SimpleNamespace(_api_post=api, _pid_matches=lambda pid: pid == 21,
                               qoder_login_context=lambda: ({"installed": False, "logged_in": False}, None, {}),
                               _read_state=lambda: {"pid": 21, "port": 4200, "token": "test-runtime-token"}))


def test_dsh_key_and_web_login_are_distinct(tmp_path):
    service = fixture(tmp_path, node=("dsh",))
    instance = {"pid": 24, "profile": "desktop", "port": 5050}
    service.dsh_account_surface = SimpleNamespace(descriptor_info=lambda: instance)
    def status(args):
        assert args == {"instance": instance}
        return {"state": "logged_out", "api_key_configured": True}
    service._op_dsh_account_status = status
    result = agent_account_state.read_agent_account(service, "dsh")
    assert result["state"] == "configured" and result["api_key_configured"] is True
    assert result["login_mode"] == "dsh"


def test_all_builtins_have_explicit_uninstalled_state(tmp_path, monkeypatch):
    def missing(_selection):
        raise agent_account_state.CodexCliMissing()

    monkeypatch.setattr(agent_account_state, "resolve_codex_command", missing)
    service = fixture(tmp_path)
    assert len(BUILTINS) == 21
    for spec in BUILTINS:
        report = agent_account_state.read_agent_account(service, spec["id"])
        assert report["state"] == "not_installed"
        assert report["installed"] is False
        assert report["agent_id"] == spec["id"]


def test_provider_configuration_does_not_claim_verified_login_for_custom_or_builtin(tmp_path):
    service = fixture(tmp_path, codeg=[
        {"agent_type": "custom:workshop", "installed_version": "1", "env": {"VENDOR_API_KEY": "private-demo"}},
        {"agent_type": "gemini", "installed_version": "2", "env": {"GEMINI_API_KEY": "private-demo"}},
    ])
    for agent in ("custom:workshop", "gemini"):
        report = agent_account_state.read_agent_account(service, agent)
        assert report["state"] == "configured" and report["login_mode"] == "provider_settings"
        assert report["codeg_agent_type"] == agent
        assert "private-demo" not in str(report)
    with pytest.raises(ValueError, match="not registered"):
        agent_account_state.read_agent_account(service, "custom:unregistered")


@pytest.mark.parametrize("verified,expected", [(True, "logged_in"), (False, "logged_out"), (None, "configured")])
def test_cursor_requires_live_provider_verification(tmp_path, verified, expected):
    service = fixture(tmp_path, node=("cursor",), apis={"acp_cursor_auth_status": {
        "installed": True, "is_authenticated": True, "credential_verified": verified,
        "raw_status": "private-demo",
    }})
    report = agent_account_state.read_agent_account(service, "cursor")
    assert report["state"] == expected
    assert "private-demo" not in str(report)


def test_installation_is_not_login_and_codex_api_key_is_only_configured(tmp_path, monkeypatch):
    service = fixture(tmp_path, node=("codex", "pi"))
    service.accounts = SimpleNamespace(codex_home=tmp_path)
    assert agent_account_state.read_agent_account(service, "pi")["state"] == "unknown"
    account = {"type": "apiKey"}
    monkeypatch.setattr(agent_account_state, "resolve_codex_command", lambda _selection: ["fixture-codex"])
    monkeypatch.setattr(agent_account_state, "CodexAppServer", lambda _home, _command: SimpleNamespace(
        initialize=lambda: None, close=lambda: None, account_read=lambda: {"account": account},
    ))
    assert agent_account_state.read_agent_account(service, "codex")["state"] == "configured"
    account["type"] = "chatgpt"
    assert agent_account_state.read_agent_account(service, "codex")["state"] == "logged_in"

    def missing(_selection):
        raise agent_account_state.CodexCliMissing()

    monkeypatch.setattr(agent_account_state, "resolve_codex_command", missing)
    assert agent_account_state.read_agent_account(service, "codex")["state"] == "not_installed"
