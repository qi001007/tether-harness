from pathlib import Path
from types import SimpleNamespace
import json

from tether.node.fs_service import FsService
from tether.node.dsh_rpc import DshRpcClient


def service(tmp_path: Path):
    return FsService(device="NODE-TEST", workspace=tmp_path, data_dir=tmp_path / "data",
                     workspaces_root=tmp_path / "workspaces")


def test_dsh_account_status_without_selected_surface_ignores_default_client(tmp_path: Path):
    svc = service(tmp_path)
    svc.dsh_rpc = SimpleNamespace(account_status=lambda: {
        "state": "logged_in", "reason": "credential-stored", "attempt_phase": "succeeded", "error_code": None
    })

    result = svc.dispatch("dsh_account_status", {})

    assert result["device_id"] == "NODE-TEST"
    assert result["state"] == "unknown"
    assert result["reason"] == "account_rpc_unavailable"


def test_dsh_account_status_without_rpc_client_is_unknown(tmp_path: Path):
    svc = service(tmp_path)

    result = svc.dispatch("dsh_account_status", {})

    assert result["state"] == "unknown"
    assert result["reason"] == "account_rpc_unavailable"


def test_dsh_status_uses_the_selected_owner_channel_and_rejects_another_host(tmp_path, monkeypatch):
    svc = service(tmp_path)
    selected = {"profile": "desktop", "pid": 24, "port": 5050, "pid_started_at": 1000}
    svc.dsh_account_surface = SimpleNamespace(
        descriptor_info=lambda: selected,
        account_binding=lambda: ("http://127.0.0.1:5050/?token=test-only", "a" * 32),
    )
    requests = []

    def transport(_client, method, url, headers, body, **_options):
        requests.append((method, url))
        if method == "GET":
            return 303, [("Set-Cookie", "dsh-auth=synthetic; Path=/; HttpOnly")], b""
        assert headers["Cookie"] == "dsh-auth=synthetic"
        envelope = json.loads(body)
        assert envelope["method"] == "get"
        assert envelope["payload"] == {}
        return 200, [], json.dumps({"result": {"ok": True, "value": {
            "state": "logged_in", "reason": "credential-stored", "attempt_phase": None,
        }}}).encode()

    monkeypatch.setattr(DshRpcClient, "_http_transport", transport)
    assert svc.dispatch("dsh_account_status", {})["reason"] == "host_unverified"
    assert svc.dispatch("dsh_account_status", {"instance": {"profile": "desktop"}})["reason"] == "host_unverified"
    assert svc.dispatch("dsh_account_status", {"instance": {**selected, "pid": 25}})["reason"] == "host_changed"
    assert requests == []
    result = svc.dispatch("dsh_account_status", {"instance": selected})
    assert result["instance"] == selected
    assert result["state"] == "unknown"
    assert result["reason"] == "credential_unverified"
    assert requests[-1] == ("POST", "http://127.0.0.1:5050/tether-dsh-account-status/get")


def test_legacy_plugin_uses_native_read_only_account_and_key_metadata(tmp_path, monkeypatch):
    svc = service(tmp_path)
    instance = {"profile": "desktop", "pid": 24, "port": 5050}
    svc.dsh_account_surface = SimpleNamespace(
        descriptor_info=lambda: instance,
        account_binding=lambda: ("http://127.0.0.1:5050/", ""),
    )
    def transport(_client, method, url, headers, body, **options):
        if method == "GET":
            return 303, [("Set-Cookie", "dsh-auth=synthetic; Path=/; HttpOnly")], b""
        if url.endswith("/tether-dsh-account-status/get"):
            return 405, [], b""
        if url.endswith("/api/account/getState"):
            value = {"status": "signed-out"}
        else:
            assert url.endswith("/api/credentials/describe")
            assert json.loads(body)["payload"]["args"] == {"refs": ["DEEPSEEK_API_KEY"]}
            value = {"DEEPSEEK_API_KEY": {"configured": True, "other": "not-for-the-client"}}
        return 200, [], json.dumps({"result": {"ok": True, "value": value}}).encode()
    monkeypatch.setattr(DshRpcClient, "_http_transport", transport)
    result = svc.dispatch("dsh_account_status", {"instance": instance})
    assert result["state"] == "logged_out" and result["api_key_configured"] is True
    assert result["account_login_available"] is False
    assert result["instance"] == instance and "not-for-the-client" not in str(result)
