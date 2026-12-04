from __future__ import annotations

import json
import socket
import threading
import time
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from http import HTTPStatus
from pathlib import Path
from types import SimpleNamespace
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import pytest
from websockets.exceptions import ConnectionClosed
from websockets.sync.server import serve

from tether.node import agent, console, dsh_desktop
from tether.node.agent import Node
from tether.node.dsh_desktop import DshDesktop
from tether.node.dsh_rpc import DshRpcClient, DshRpcError
from tether.node.fs_service import FsError, FsService
from tether.node.native_surface import NativeSurface

COOKIE = "dsh-auth-abc123=v1.payload.sig"


def write_descriptor(home: Path, origin: str = "http://127.0.0.1:59999",
                     token: str = "tok") -> Path:
    path = home / "storages" / "tether" / "native-surface.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"version": 1, "origin": origin,
                                "authenticated_url": f"{origin}/?token={token}"}), encoding="utf-8")
    return path


def reply(status: int, payload=None, cookies: str | None = None) -> tuple[int, list, bytes]:
    headers: list[tuple[str, str]] = []
    if cookies:
        headers.append(("Set-Cookie", f"{cookies}; Max-Age=2592000; Path=/; HttpOnly; SameSite=Strict"))
    if payload is None:
        return status, headers, b"unauthorized" if status == 401 else b""
    body = json.dumps(payload, ensure_ascii=False).encode()
    headers.append(("Content-Type", "application/json"))
    return status, headers, body


def ok(value) -> dict:
    return {"type": "server-response", "rpcId": "x", "result": {"ok": True, "value": value}}


def failed(code: str, message: str) -> dict:
    return {"type": "server-response", "rpcId": "x",
            "result": {"ok": False, "error": {"code": code, "message": message, "details": {}}}}


class FakeTransport:
    def __init__(self, *responses) -> None:
        self.queue = list(responses)
        self.calls: list[dict] = []

    def __call__(self, method, url, headers, body):
        self.calls.append({"method": method, "url": url, "headers": dict(headers),
                           "body": json.loads(body) if body else None})
        if not self.queue:
            raise AssertionError(f"unexpected {method} {url}")
        return self.queue.pop(0)


def make_client(tmp_path: Path, transport) -> DshRpcClient:
    write_descriptor(tmp_path)
    return DshRpcClient(tmp_path, transport=transport)


def test_rpc_envelope_and_session_list(tmp_path: Path) -> None:
    transport = FakeTransport(reply(303, cookies=COOKIE),
                              reply(200, ok({"items": [{"sessionId": "s1", "cwd": "C:/w"}]})))
    client = make_client(tmp_path, transport)
    sessions = client.list_sessions()

    assert sessions == [{"sessionId": "s1", "cwd": "C:/w"}]
    login, call = transport.calls
    assert login["method"] == "GET"
    assert login["url"] == "http://127.0.0.1:59999/?token=tok"
    assert call["method"] == "POST"
    assert call["url"] == "http://127.0.0.1:59999/api/session/list"
    assert call["body"]["type"] == "client-request"
    assert call["body"]["method"] == "session/list"
    assert call["body"]["payload"] == {"args": {"_request": {}}}
    assert len(call["body"]["rpcId"]) == 36
    assert call["headers"]["Cookie"] == COOKIE


def test_page_arguments_match_native_schema(tmp_path: Path) -> None:
    transport = FakeTransport(reply(303, cookies=COOKIE),
                              reply(200, ok({"records": [{"type": "event"}], "hasMore": False})))
    client = make_client(tmp_path, transport)
    page = client.page("session-1", 42, 20)

    assert page["records"] == [{"type": "event"}]
    assert transport.calls[1]["body"]["payload"]["args"] == {"request": {
        "address": {"kind": "session", "sessionId": "session-1"},
        "throughSeq": 42, "maxMessages": 20}}


def test_account_status_returns_redacted_login_projection(tmp_path: Path) -> None:
    transport = FakeTransport(reply(303, cookies=COOKIE),
                              reply(200, ok({"state": "logged_in", "reason": "credential-stored",
                                             "attempt_phase": "succeeded", "error_code": None})))
    client = make_client(tmp_path, transport)

    result = client.account_status()

    assert result == {"state": "logged_in", "reason": "credential-stored",
                      "attempt_phase": "succeeded", "error_code": None}
    assert transport.calls[1]["url"] == "http://127.0.0.1:59999/tether-dsh-account-status/get"
    assert transport.calls[1]["body"]["method"] == "get"
    assert transport.calls[1]["body"]["payload"] == {}


def test_account_status_unavailable_is_unknown_not_logged_in(tmp_path: Path) -> None:
    transport = FakeTransport(reply(303, cookies=COOKIE),
                              reply(200, failed("endpoint_not_found", "not installed")))
    client = make_client(tmp_path, transport)

    assert client.account_status() == {"state": "unknown", "reason": "endpoint_not_found"}


def test_401_relogins_once(tmp_path: Path) -> None:
    transport = FakeTransport(reply(303, cookies=COOKIE),
                              reply(401),
                              reply(303, cookies=COOKIE),
                              reply(200, ok({"items": []})))
    client = make_client(tmp_path, transport)

    assert client.list_sessions() == []
    assert [call["method"] for call in transport.calls] == ["GET", "POST", "GET", "POST"]
    assert transport.calls[3]["headers"]["Cookie"] == COOKIE


def test_second_401_surfaces_unauthorized(tmp_path: Path) -> None:
    transport = FakeTransport(reply(303, cookies=COOKIE), reply(401),
                              reply(303, cookies=COOKIE), reply(401))
    client = make_client(tmp_path, transport)
    with pytest.raises(DshRpcError) as caught:
        client.list_sessions()
    assert caught.value.code == "unauthorized"
    assert caught.value.status == 401


def test_login_without_cookie_is_auth_failure(tmp_path: Path) -> None:
    transport = FakeTransport(reply(303))
    client = make_client(tmp_path, transport)
    with pytest.raises(DshRpcError) as caught:
        client.list_sessions()
    assert caught.value.code == "auth_failed"


def test_upstream_error_code_passthrough(tmp_path: Path) -> None:
    transport = FakeTransport(reply(303, cookies=COOKIE),
                              reply(200, failed("session/not-found", 'session "x" not found')))
    client = make_client(tmp_path, transport)
    with pytest.raises(DshRpcError) as caught:
        client.page("x", 1, 5)
    assert caught.value.code == "session/not-found"
    assert "not found" in str(caught.value)


def test_unsupported_write_endpoints_are_refused_locally(tmp_path: Path) -> None:
    transport = FakeTransport()
    client = make_client(tmp_path, transport)
    for endpoint in ("session/delete", "workspace/attach"):
        with pytest.raises(DshRpcError) as caught:
            client.rpc(endpoint, {})
        assert caught.value.code == "read_only"
    assert transport.calls == []


def test_bad_page_arguments_rejected_before_network(tmp_path: Path) -> None:
    transport = FakeTransport()
    client = make_client(tmp_path, transport)
    for args in (("", 1, 5), ("a/b", 1, 5), ("s", -2, 5), ("s", 1, 0), ("s", "3", 5)):
        with pytest.raises(DshRpcError) as caught:
            client.page(*args)
        assert caught.value.code == "bad_args"
    assert transport.calls == []


def test_descriptor_must_be_loopback(tmp_path: Path) -> None:
    write_descriptor(tmp_path, origin="http://10.0.0.5:59999")
    client = DshRpcClient(tmp_path, transport=FakeTransport())
    with pytest.raises(DshRpcError) as caught:
        client.list_sessions()
    assert caught.value.code == "descriptor_invalid"


def test_fallback_home_is_used(tmp_path: Path) -> None:
    primary, secondary = tmp_path / "primary", tmp_path / "secondary"
    primary.mkdir()
    write_descriptor(secondary)
    transport = FakeTransport(reply(303, cookies=COOKIE), reply(200, ok({"items": []})))
    client = DshRpcClient(primary, fallback_homes=(secondary,), transport=transport)
    assert client.list_sessions() == []
    assert client.descriptor == secondary / "storages" / "tether" / "native-surface.json"


def test_default_transport_reports_dead_daemon() -> None:
    probe = socket.socket()
    probe.bind(("127.0.0.1", 0))
    port = probe.getsockname()[1]
    probe.close()
    client = DshRpcClient.__new__(DshRpcClient)
    client.timeout = 1.0
    with pytest.raises(DshRpcError) as caught:
        DshRpcClient._http_transport(client, "GET", f"http://127.0.0.1:{port}/?token=t", {}, None)
    # Windows retries the refused loopback connect until the socket timeout fires.
    assert caught.value.code in ("host_unreachable", "timeout")


class FakeClient:
    def __init__(self, sessions=None, page=None, error: DshRpcError | None = None) -> None:
        self._sessions = sessions or []
        self._page = page or {"records": [], "hasMore": False}
        self._error = error
        self.pages: list[tuple] = []

    def list_sessions(self):
        if self._error:
            raise self._error
        return self._sessions

    def page(self, session_id, through_seq, max_messages):
        self.pages.append((session_id, through_seq, max_messages))
        if self._error:
            raise self._error
        return self._page


@pytest.fixture()
def live_api(tmp_path):
    dsh_rpc = FakeClient(sessions=[{"sessionId": "session-1", "cwd": "D:/w"}])
    fs = FsService(device="DEV", workspace=tmp_path, data_dir=tmp_path / "state",
                   workspaces_root=tmp_path / "workspaces", dsh_home=tmp_path / "dsh")
    api = SimpleNamespace(dsh_rpc=dsh_rpc, fs=fs)
    store = SimpleNamespace(snapshot=lambda device: {"device": device})
    server = console.start(store, "DEV", 0, api=api, token="local-token", native_token="native-token")
    try:
        yield {"port": server.server_address[1], "dsh_rpc": dsh_rpc, "api": api}
    finally:
        server.shutdown()
        server.server_close()


def call(port: int, path: str, token: str | None = "local-token", *, body=None):
    headers = {"Authorization": "Bearer " + token} if token else {}
    request = Request(f"http://127.0.0.1:{port}{path}", headers=headers,
                      data=json.dumps(body).encode("utf-8") if body is not None else None)
    try:
        with urlopen(request, timeout=5) as response:
            return response.status, json.loads(response.read().decode())
    except HTTPError as exc:
        return exc.code, json.loads(exc.read().decode())


def test_console_live_sessions_route(live_api) -> None:
    status, body = call(live_api["port"], "/api/devices/DEV/dsh/live/sessions")
    assert status == 200
    assert body == {"sessions": [{"sessionId": "session-1", "cwd": "D:/w"}], "source": "native"}


def test_console_live_page_route(live_api) -> None:
    status, body = call(live_api["port"],
                        "/api/devices/DEV/dsh/live/sessions/session-1/page?throughSeq=155&maxMessages=20")
    assert status == 200
    assert body == {"records": [], "hasMore": False}
    assert live_api["dsh_rpc"].pages == [("session-1", 155, 20)]


def test_console_live_routes_require_token(live_api) -> None:
    status, body = call(live_api["port"], "/api/devices/DEV/dsh/live/sessions", token=None)
    assert status == 401
    assert body["detail"]["code"] == "unauthorized"


def test_console_live_page_rejects_bad_query(live_api) -> None:
    status, body = call(live_api["port"],
                        "/api/devices/DEV/dsh/live/sessions/session-1/page?throughSeq=&maxMessages=5")
    assert status == 400
    assert body["detail"]["code"] == "bad_args"
    assert live_api["dsh_rpc"].pages == []


def test_console_live_page_maps_upstream_code(live_api) -> None:
    live_api["dsh_rpc"]._error = DshRpcError('session "x" not found', "session/not-found")
    status, body = call(live_api["port"],
                        "/api/devices/DEV/dsh/live/sessions/x/page?throughSeq=1&maxMessages=5")
    assert status == 404
    assert body["detail"] == {"error": 'session "x" not found', "code": "session/not-found"}


def test_console_live_route_without_proxy(live_api) -> None:
    del live_api["api"].dsh_rpc
    status, body = call(live_api["port"], "/api/devices/DEV/dsh/live/sessions")
    assert status == 409
    assert body["detail"]["code"] == "surface_unavailable"

def test_prompt_envelope(tmp_path: Path) -> None:
    transport = FakeTransport(reply(303, cookies=COOKIE),
                              reply(200, ok({"requestId": "req-1", "sessionId": "s1"})))
    client = make_client(tmp_path, transport)
    result = client.prompt("s1", "hello", request_id="req-1")

    login, call = transport.calls
    assert call["url"] == "http://127.0.0.1:59999/api/session/prompt"
    assert call["body"]["method"] == "session/prompt"
    assert call["body"]["payload"]["args"] == {"request": {
        "requestId": "req-1", "sessionId": "s1", "mode": "queue",
        "content": [{"type": "text", "text": "hello"}]}}
    assert result == {"requestId": "req-1", "sessionId": "s1"}


def workspace_reply(path: Path) -> tuple[int, list, bytes]:
    return reply(200, ok({"workspace": {"workspaceId": "w1", "path": str(path), "sessionIds": []},
                          "created": False}))


def test_native_create_returns_host_allotted_id(tmp_path: Path) -> None:
    transport = FakeTransport(reply(303, cookies=COOKIE), workspace_reply(tmp_path),
                              reply(200, ok({"sessionId": "host-allocated", "agentPreset": "standard"})))
    client = make_client(tmp_path, transport)

    assert client.create(str(tmp_path), "standard") == {
        "sessionId": "host-allocated", "workspaceId": "w1", "projectPath": str(tmp_path),
        "agentPreset": "standard",
    }
    assert transport.calls[1]["body"]["payload"] == {"args": {"request": {"path": str(tmp_path)}}}
    assert transport.calls[2]["body"]["payload"] == {"args": {"request": {
        "workspaceId": "w1", "agentPreset": "standard"}}}


NATIVE = "/api/devices/DEV/dsh/native"


def test_native_partial_create_preserves_receipt_and_does_not_retry(tmp_path: Path, live_api) -> None:
    error = failed("session/workspace-attach-failed", "workspace registration failed")
    details = {"sessionId": "host-partial", "workspaceId": "w1"}
    error["result"]["error"]["details"] = details
    transport = FakeTransport(reply(303, cookies=COOKIE), workspace_reply(tmp_path), reply(200, error))
    live_api["api"].native_dsh_rpc = make_client(tmp_path, transport)

    status, body = call(live_api["port"], NATIVE + "/sessions", "native-token",
                        body={"projectPath": str(tmp_path)})

    assert status == 409
    assert body["detail"] == {"error": "workspace registration failed",
                              "code": "session/workspace-attach-failed", "details": details}
    assert [call["body"]["method"] for call in transport.calls[1:]] == ["workspace/create", "session/create"]


def workspace_baseline(path: Path, *session_ids: str) -> dict:
    return {"type": "baseline", "value": {
        "items": [{"workspaceId": "w1", "path": str(path), "sessionIds": list(session_ids)}],
        "archivedSessionIds": [],
    }}


def test_native_list_requires_explicit_unambiguous_workspace_membership(tmp_path: Path, monkeypatch) -> None:
    baseline = workspace_baseline(tmp_path, "s1", "blank", "ambiguous", "archived", "child", "old-format")
    baseline["value"]["items"].append({"workspaceId": "w2", "path": str(tmp_path / "other"),
                                       "sessionIds": ["ambiguous", "s2"]})
    baseline["value"]["archivedSessionIds"] = ["archived"]
    rows = [{"sessionId": key, "cwd": str(tmp_path), "blank": key == "blank"}
            for key in ("s1", "ambiguous", "unregistered", "blank", "archived", "child", "old-format", "s2")]
    rows[5]["parentSessionId"] = "s1"
    rows[6]["formatStatus"] = "migration-required"
    rows[0].update(updatedAt=1234, projections={"values": {"title": "QA session", "agentPreset": "standard"}})
    transport = FakeTransport(reply(303, cookies=COOKIE), reply(200, ok({"items": rows})),
                              reply(200, ok({"items": rows})))
    client = make_client(tmp_path, transport)
    monkeypatch.setattr(client, "_opening", lambda *_: baseline)

    assert client.workspace_sessions(str(tmp_path)) == [
        {"sessionId": "s1", "workspaceId": "w1", "projectPath": str(tmp_path),
         "title": "QA session", "agentPreset": "standard", "updatedAt": 1234}]
    assert [(item["sessionId"], item["workspaceId"]) for item in client.workspace_sessions()] == [
        ("s1", "w1"), ("s2", "w2")]


def record(seq: int, event_type: str = "user/message") -> dict:
    return {"type": "event", "event": {"seq": seq, "time": seq, "type": event_type, "data": {}}}


def snapshot(path: Path, session_id: str, records: list[dict], *, has_more: bool = False) -> dict:
    cursor = records[-1]["event"]["seq"] if records else -1
    return {"type": "snapshot", "header": {"id": session_id, "cwd": str(path)},
            "cursor": cursor, "records": records, "hasMore": has_more, "projections": {"asOfSeq": cursor}}


def test_native_changes_paginates_at_frozen_cursor_and_orders_increment(tmp_path: Path, monkeypatch, live_api) -> None:
    history = [record(i) for i in range(9)]
    opening = snapshot(tmp_path, "existing", history[5:8], has_more=True)
    baseline = workspace_baseline(tmp_path, "existing")
    allowed = reply(200, ok({"kind": "sequenced"}))
    transport = FakeTransport(reply(303, cookies=COOKIE), allowed,
                              reply(200, ok({"records": history[2:5], "hasMore": True})),
                              reply(200, ok({"records": history[:2], "hasMore": False})),
                              reply(200, ok({"items": [{"sessionId": "existing", "running": True}]})),
                              allowed, reply(200, ok({"items": [{"sessionId": "existing"}]})),
                              allowed, reply(200, ok({"items": [{"sessionId": "existing", "running": False}]})))
    client = make_client(tmp_path, transport)
    monkeypatch.setattr(client, "_opening", lambda method, _: baseline if method == "workspace/follow" else opening)
    live_api["api"].native_dsh_rpc = client
    base = NATIVE + "/sessions/existing/changes?" + urlencode({"projectPath": str(tmp_path)})

    status, result = call(live_api["port"], base + "&afterSeq=0", "native-token")
    assert status == 200
    assert (result["records"], result["cursor"]) == (history[1:8], 7)
    assert result["running"] is True
    requests = [entry["body"]["payload"]["args"]["request"] for entry in transport.calls[2:4]]
    assert [(entry["throughSeq"], entry["beforeSeq"]) for entry in requests] == [(7, 5), (7, 2)]

    opening.update(snapshot(tmp_path, "existing", history[5:], has_more=True))
    status, result = call(live_api["port"], base + "&afterSeq=7", "native-token")
    assert status == 200
    assert (result["records"], result["cursor"]) == (history[8:], 8)
    assert "running" not in result

    status, result = call(live_api["port"], base + "&afterSeq=8", "native-token")
    assert status == 200
    assert result["cursor"] == 8 and result["records"] == []
    assert result["running"] is False and result["workspaceAssigned"] is True
    assert not transport.queue


@pytest.mark.parametrize("partial", [False, True])
def test_native_cold_prompt_reuses_the_original_id(tmp_path: Path, monkeypatch, live_api, partial: bool) -> None:
    assigned_ids = [] if partial else ["opaque-native-42"]
    baseline = workspace_baseline(tmp_path, *assigned_ids)
    transport = FakeTransport(reply(303, cookies=COOKIE), reply(200, ok({"kind": "sequenced"})),
                              reply(200, ok({"accepted": True})))
    client = make_client(tmp_path, transport)
    opening = snapshot(tmp_path, "opaque-native-42", [])
    monkeypatch.setattr(client, "_opening", lambda method, _: baseline if method == "workspace/follow" else opening)
    live_api["api"].native_dsh_rpc = client

    status, result = call(live_api["port"], NATIVE + "/sessions/opaque-native-42/prompt", "native-token",
                          body={"projectPath": str(tmp_path), "allowUnassigned": partial,
                                "text": "QA only", "requestId": "req-fixed"})

    assert (status, result) == (200, {"accepted": True})
    assert [call["body"]["method"] for call in transport.calls[1:]] == ["session/projections", "session/prompt"]
    assert transport.calls[-1]["body"]["payload"]["args"]["request"]["sessionId"] == "opaque-native-42"


def test_native_prompt_rejects_legacy_format_without_migration(tmp_path: Path, monkeypatch, live_api) -> None:
    transport = FakeTransport(reply(303, cookies=COOKIE), reply(200, ok({"kind": "migration-required"})))
    client = make_client(tmp_path, transport)
    monkeypatch.setattr(client, "_opening", lambda *_: workspace_baseline(tmp_path, "old"))
    live_api["api"].native_dsh_rpc = client

    status, result = call(live_api["port"], NATIVE + "/sessions/old/prompt", "native-token",
                          body={"projectPath": str(tmp_path), "text": "QA only"})

    assert status == 409
    assert result["detail"]["code"] == "session/migration-required"
    assert [call["body"]["method"] for call in transport.calls[1:]] == ["session/projections"]


def test_native_history_reports_archive_from_the_existing_project_check(tmp_path: Path, monkeypatch, live_api):
    baseline = workspace_baseline(tmp_path, "existing")
    baseline["value"]["archivedSessionIds"] = ["existing"]
    history = [record(0), record(1)]
    opening = snapshot(tmp_path, "existing", history)
    transport = FakeTransport(reply(303, cookies=COOKIE),
                              reply(200, ok({"kind": "sequenced"})),
                              reply(200, ok({"items": [{"sessionId": "existing"}]})))
    client = make_client(tmp_path, transport)
    openings = []

    def open_fixture(method, _):
        openings.append(method)
        return baseline if method == "workspace/follow" else opening

    monkeypatch.setattr(client, "_opening", open_fixture)
    live_api["api"].native_dsh_rpc = client
    base = NATIVE + "/sessions/existing"
    query = urlencode({"projectPath": str(tmp_path), "afterSeq": 0})

    assert call(live_api["port"], base + "/changes?" + query, "native-token") == (
        200, {"cursor": 0, "records": [], "archived": True},
    )
    assert openings == ["workspace/follow"]
    wrong = urlencode({"projectPath": str(tmp_path / "wrong"), "afterSeq": 0})
    status, error = call(live_api["port"], base + "/changes?" + wrong, "native-token")
    assert (status, error["detail"]["code"]) == (404, "session/not-found")
    status, error = call(live_api["port"], base + "/prompt", "native-token",
                         body={"projectPath": str(tmp_path), "text": "QA only"})
    assert (status, error["detail"]["code"]) == (404, "session/not-found")
    assert transport.calls == []

    baseline["value"]["archivedSessionIds"].clear()
    status, result = call(live_api["port"], base + "/changes?" + query, "native-token")
    assert status == 200
    assert "archived" not in result
    assert (result["cursor"], result["records"]) == (1, history[1:])
    assert openings.count("workspace/follow") == 4


def test_native_prompt_rejects_wrong_or_missing_project_session(tmp_path: Path, monkeypatch, live_api) -> None:
    transport = FakeTransport()
    client = make_client(tmp_path, transport)
    monkeypatch.setattr(client, "_opening", lambda *_: workspace_baseline(tmp_path, "other"))
    live_api["api"].native_dsh_rpc = client
    prompt = {"projectPath": str(tmp_path / "wrong-project"), "text": "QA only"}

    wrong_status, wrong = call(live_api["port"], NATIVE + "/sessions/other/prompt", "native-token", body=prompt)
    absent_status, absent = call(live_api["port"], NATIVE + "/sessions/absent/prompt", "native-token", body=prompt)

    assert (wrong_status, wrong["detail"]["code"]) == (403, "forbidden")
    assert (absent_status, absent["detail"]["code"]) == (404, "session/not-found")
    assert transport.calls == []


def test_native_console_token_has_only_native_scope(live_api) -> None:
    assert call(live_api["port"], NATIVE + "/capabilities")[0] == 401
    assert call(live_api["port"], "/api/devices/DEV/dsh/live/sessions", "native-token")[0] == 401
    status, body = call(live_api["port"], NATIVE + "/capabilities", "native-token")
    assert (status, body["detail"]["code"]) == (426, "upgrade_required")


@pytest.mark.parametrize("kind", ["wrong-project", "subagent", "archived"])
def test_unassigned_native_session_still_checks_host_ownership(tmp_path, monkeypatch, live_api, kind):
    baseline = workspace_baseline(tmp_path)
    opening = snapshot(tmp_path, "existing", [])
    if kind == "wrong-project":
        opening["header"]["cwd"] = str(tmp_path / "different")
    elif kind == "subagent":
        opening["header"]["parentSession"] = "parent"
    else:
        baseline["value"]["archivedSessionIds"] = ["existing"]
    transport = FakeTransport(reply(303, cookies=COOKIE), reply(200, ok({"kind": "sequenced"})))
    client = make_client(tmp_path, transport)
    monkeypatch.setattr(client, "_opening", lambda method, _: baseline if method == "workspace/follow" else opening)
    live_api["api"].native_dsh_rpc = client

    status, _ = call(live_api["port"], NATIVE + "/sessions/existing/prompt", "native-token",
                     body={"projectPath": str(tmp_path), "allowUnassigned": True, "text": "QA only"})

    assert status == (404 if kind == "archived" else 403)
    assert not any(item["url"].endswith("/session/prompt") for item in transport.calls)


def test_codeg_herdr_loopback_only_reaches_managed_herdr_sessions(live_api):
    calls = []
    live_api["api"].fs = SimpleNamespace(
        dispatch=lambda action, args: calls.append((action, args)) or {"ok": True},
        terminal=SimpleNamespace(sessions={
            "ordinary": SimpleNamespace(herdr=None), "managed": SimpleNamespace(herdr=object()),
        }),
    )
    route = "/api/devices/DEV/codeg/herdr/"
    port = live_api["port"]
    assert call(port, route + "start", "local-token", body={})[0] == 401
    assert call(port, route + "poll", "native-token", body={"session_id": "ordinary"})[0] == 404
    assert call(port, route + "unknown", "native-token", body={})[0] == 404
    assert call(port, route + "start", "native-token", body={"cwd": "project"})[0] == 200
    assert call(port, route + "poll", "native-token", body={"session_id": "managed"})[0] == 200
    assert calls == [("terminal_start", {"cwd": "project", "herdr_codeg": 1}),
                     ("terminal_poll", {"session_id": "managed"})]


@pytest.mark.parametrize("action", ["poll", "write", "resize", "theme", "stop"])
def test_terminal_rpc_herdr_only_rejects_ordinary_terminal_sessions(tmp_path, action):
    from tether.node.terminal import TerminalService, _Session

    fs = FsService(device="DEV", workspace=tmp_path, data_dir=tmp_path / "state",
                   workspaces_root=tmp_path / "workspaces", dsh_home=tmp_path / "dsh")
    fs.terminal = TerminalService(tmp_path)
    session = _Session("ordinary", str(tmp_path), "test-shell")
    fs.terminal.sessions[session.id] = session
    args = {"session_id": session.id, "herdr_only": 1}
    if action == "theme":
        args["herdr_theme"] = "terminal"
    with pytest.raises(FsError, match="^Herdr session not found$") as exc:
        fs.dispatch("terminal_" + action, args)
    assert exc.value.code == "terminal_error"
    assert fs.terminal.sessions[session.id] is session and not session.closed


def test_locked_console_cannot_prompt_native_dsh(live_api, tmp_path):
    fs = live_api["api"].fs
    live_api["api"].native_dsh_rpc = object()
    fs.dispatch("policy_set", {"mode": "locked"})
    status, body = call(live_api["port"], NATIVE + "/sessions/example/prompt", "native-token",
                        body={"projectPath": str(tmp_path), "text": "test-body-omitted-from-audit"})
    assert status == 403 and body["detail"]["code"] == "policy_locked"
    audit = fs.dispatch("audit_list", {})["entries"]
    assert audit[0]["op"] == "dsh_native_prompt" and audit[0]["result"] == "denied"
    assert "test-body-omitted-from-audit" not in json.dumps(audit)


@pytest.mark.parametrize(("error", "status", "code"), [
    ("gateway/invocation-unavailable", 426, "upgrade_required"),
    ("remote-access/denied", 403, "remote-access/denied"),
    ("host_unreachable", 502, "host_unreachable"),
])
def test_native_capability_errors_are_distinct(live_api, error, status, code) -> None:
    def unavailable():
        raise DshRpcError("host failure", error)

    live_api["api"].native_dsh_rpc = SimpleNamespace(native_capabilities=unavailable)
    actual_status, body = call(live_api["port"], NATIVE + "/capabilities", "native-token")

    assert (actual_status, body["detail"]["code"]) == (status, code)


def test_native_mux_reads_workspace_opening_frame_with_host_cookie(tmp_path: Path) -> None:
    calls = []

    def handler(connection):
        request = json.loads(connection.recv(timeout=4))
        calls.append((connection.request.path, connection.request.headers["Cookie"], request))
        connection.send(json.dumps({"type": "item", "streamId": request["streamId"],
                                    "value": workspace_baseline(tmp_path)}))

    with serve(handler, "127.0.0.1", 0) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        port = server.socket.getsockname()[1]
        write_descriptor(tmp_path, f"http://127.0.0.1:{port}")
        transport = FakeTransport(reply(303, cookies=COOKIE))
        assert DshRpcClient(tmp_path, timeout=4, transport=transport).native_capabilities() == {"nativeSessions": 1}
    thread.join(timeout=4)

    path, cookie, request = calls[0]
    assert (path, cookie) == ("/api/remote.mux", COOKIE)
    assert (request["type"], request["endpoint"], request["payload"]) == (
        "open", "workspace/follow", {"args": {}})


def test_native_on_demand_waits_for_selected_host_and_shares_desktop_start(tmp_path: Path, monkeypatch, live_api) -> None:
    launched = threading.Event()
    finish_spawn = threading.Event()
    probing = threading.Event()
    rpc_ready = threading.Event()
    launches = []
    writes = []
    session_list_reads = []
    mux_ports = []
    desktop = DshDesktop(tmp_path / "data", dsh_home=tmp_path / "desktop")
    web_home = tmp_path / "web"
    surface = NativeSurface(desktop.dsh_home, fallback_homes=(web_home,))
    monkeypatch.setattr(surface, "_process_identity_matches", lambda *_, **__: (True, "ready"))
    monkeypatch.setattr(desktop, "_find_exe", lambda: (tmp_path / "desktop.exe", "test"))
    monkeypatch.setattr(dsh_desktop.psutil, "pid_exists", lambda pid: pid == 444)
    monkeypatch.setattr(desktop, "_running", lambda _: (True, 444))
    assert desktop.status()["running"] is True
    monkeypatch.setattr(desktop, "_running", lambda _: (False, 0))

    def popen(args, **kwargs):
        launches.append((args, kwargs["env"]["DSH_HOME"]))
        launched.set()
        assert finish_spawn.wait(4)
        return SimpleNamespace(poll=lambda: None)

    monkeypatch.setattr(dsh_desktop.subprocess, "Popen", popen)
    fs = object.__new__(FsService)
    fs.dsh_desktop = desktop
    fs.policy = SimpleNamespace(device="DEV", data={})
    fs.audit = SimpleNamespace(add=lambda **_: None)
    live_api["api"].fs = fs

    def handler(connection):
        try:
            request = json.loads(connection.recv(timeout=4))
        except ConnectionClosed:  # NativeSurface's TCP liveness check
            return
        port = connection.local_address[1]
        mux_ports.append(port)
        if port == desktop_port and not rpc_ready.is_set():
            probing.set()
            if not rpc_ready.wait(4):
                return
            desktop.descriptor.unlink()
        value = workspace_baseline(tmp_path)
        if request["endpoint"] == "session/follow":
            session_id = request["payload"]["args"]["request"]["address"]["sessionId"]
            value = snapshot(tmp_path, session_id, [record(0)])
        connection.send(json.dumps({"type": "item", "streamId": request["streamId"], "value": value}))

    def transport(method, url, _headers, body):
        if method == "GET":
            return reply(303, cookies=COOKIE)
        assert url.startswith(f"http://127.0.0.1:{desktop_port}/")
        endpoint = json.loads(body)["method"]
        if endpoint == "session/projections":
            return reply(200, ok({"kind": "sequenced"}))
        if endpoint == "session/list":
            session_list_reads.append(url)
            return reply(200, ok({"items": [{"sessionId": "existing", "running": False}]}))
        writes.append(endpoint)
        return workspace_reply(tmp_path) if endpoint == "workspace/create" else reply(
            200, ok({"sessionId": "host-allocated"}))

    def publish(home, profile, port):
        path = write_descriptor(home, f"http://127.0.0.1:{port}")
        descriptor = json.loads(path.read_text(encoding="utf-8"))
        path.write_text(json.dumps({**descriptor, "profile": profile, "pid": 444}), encoding="utf-8")

    node = SimpleNamespace(fs=fs, native_surface=surface)
    base = NATIVE + "/sessions/existing/changes?" + urlencode({
        "projectPath": str(tmp_path), "allowUnassigned": "true",
    })
    with serve(handler, "127.0.0.1", 0) as desktop_server, serve(handler, "127.0.0.1", 0) as web_server:
        desktop_port = desktop_server.socket.getsockname()[1]
        web_port = web_server.socket.getsockname()[1]
        threads = [threading.Thread(target=server.serve_forever, daemon=True)
                   for server in (desktop_server, web_server)]
        for thread in threads:
            thread.start()
        live_api["api"].native_dsh_rpc = DshRpcClient(
            surface_url=surface.local_url,
            start_host=lambda ready: Node._start_native_dsh(node, ready), transport=transport,
        )
        port = live_api["port"]
        assert call(port, NATIVE + "/sessions", "native-token")[0] == 502
        assert call(port, base + "&afterSeq=0", "native-token")[0] == 502
        assert launches == []

        with ThreadPoolExecutor(max_workers=3) as pool:
            history = pool.submit(call, port, base, "native-token")
            try:
                assert launched.wait(4)
                app_start = pool.submit(call, port, "/api/devices/DEV/fs/dsh_start", body={})
                with pytest.raises(FutureTimeout):
                    app_start.result(timeout=0.05)
                publish(web_home, "web", web_port)
                assert surface.local_url() == f"http://127.0.0.1:{web_port}/?token=tok"
                finish_spawn.set()
                assert app_start.result(timeout=4)[0] == 200
                with pytest.raises(FutureTimeout):
                    history.result(timeout=0.05)
                assert mux_ports == []
                publish(desktop.dsh_home, "desktop", desktop_port)
                assert probing.wait(4)
                created = pool.submit(call, port, NATIVE + "/sessions", "native-token",
                                      body={"projectPath": str(tmp_path)})
                with pytest.raises(FutureTimeout):
                    created.result(timeout=0.05)
                assert writes == []
            finally:
                finish_spawn.set()
                rpc_ready.set()
            status, result = history.result(timeout=4)
            assert (status, result["header"]["id"], result["records"]) == (200, "existing", [record(0)])
            assert result["running"] is False
            status, result = created.result(timeout=4)
            assert (status, result["sessionId"]) == (200, "host-allocated")

        assert set(mux_ports) == {desktop_port}
        assert session_list_reads == [f"http://127.0.0.1:{desktop_port}/api/session/list"]
        assert writes == ["workspace/create", "session/create"]
        assert call(port, NATIVE + "/capabilities", "native-token") == (200, {"nativeSessions": 1})
        assert mux_ports[-1] == web_port
        assert launches == [([str(tmp_path / "desktop.exe")], str(desktop.dsh_home))]
    for thread in threads:
        thread.join(timeout=4)


@pytest.mark.parametrize("desktop", [True, False])
def test_native_on_demand_returns_launcher_failure(tmp_path: Path, live_api, desktop: bool) -> None:
    code = "dsh_start_failed" if desktop else "node_runtime_missing"
    message = "desktop launch refused" if desktop else "bundled Node.js runtime is missing"

    def dispatch(op, _args):
        if op == "dsh_status":
            return {"installed": desktop, "running": False}
        if desktop:
            assert op == "dsh_start"
            raise FsError(message, code)
        assert op == "dsh_web_start"
        return {"error": message, "error_code": code, "running": False, "installing": False}

    node = SimpleNamespace(fs=SimpleNamespace(dispatch=dispatch, dsh_web=SimpleNamespace(dsh_home=tmp_path)))
    live_api["api"].native_dsh_rpc = DshRpcClient(
        surface_url=lambda: None, start_host=lambda ready: Node._start_native_dsh(node, ready),
        transport=FakeTransport(),
    )
    assert call(live_api["port"], NATIVE + "/capabilities", "native-token") == (
        502, {"detail": {"error": message, "code": code}},
    )


@pytest.mark.parametrize("slow_stage", ["login", "mux"])
def test_native_on_demand_deadline_covers_host_login_and_mux(tmp_path, monkeypatch, live_api, slow_stage) -> None:
    started = threading.Event()
    release_host = threading.Event()
    reached = threading.Event()
    # Allow a loaded runner to open the second connection. The upper bound
    # still rejects a fresh timeout budget after the login stage.
    monkeypatch.setattr(agent, "NATIVE_DSH_START_TIMEOUT", 1.20)

    def process_request(connection, request):
        if request.path == "/api/remote.mux":
            return None
        if slow_stage == "login":
            reached.set()
            release_host.wait(3)
        else:
            time.sleep(0.66)
        response = connection.respond(HTTPStatus.SEE_OTHER, "")
        response.headers["Location"] = "/"
        response.headers["Set-Cookie"] = COOKIE
        return response

    def handler(connection):
        connection.recv(timeout=2)
        assert connection.request.headers["Cookie"] == COOKIE
        reached.set()
        release_host.wait(3)

    def dispatch(op, _args):
        if op == "dsh_start":
            started.set()
        return {"installed": True, "running": started.is_set()}

    with serve(handler, "127.0.0.1", 0, process_request=process_request) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        auth = f"http://127.0.0.1:{server.socket.getsockname()[1]}/?token=fake"
        endpoint = lambda **_: auth if started.is_set() else None
        desktop = SimpleNamespace(dsh_home=tmp_path)
        node = SimpleNamespace(fs=SimpleNamespace(dispatch=dispatch, dsh_desktop=desktop),
                               native_surface=SimpleNamespace(local_url=endpoint))
        live_api["api"].native_dsh_rpc = DshRpcClient(
            surface_url=endpoint, start_host=lambda ready: Node._start_native_dsh(node, ready),
        )
        try:
            begin = time.monotonic()
            status, body = call(live_api["port"], NATIVE + "/capabilities", "native-token")
            elapsed = time.monotonic() - begin
            assert (status, body["detail"]["code"]) == (502, "dsh_start_timeout")
            assert reached.is_set()
            assert 1.10 <= elapsed < 1.55
        finally:
            release_host.set()
    thread.join(timeout=4)


def test_legacy_registration_previews_without_writes_and_attaches_only_original_id(tmp_path, monkeypatch, live_api):
    project = tmp_path / "project"
    project.mkdir()
    other = tmp_path / "other"
    other.mkdir()
    registry = workspace_baseline(project)
    registry["value"]["archivedSessionIds"] = ["archived"]
    writes = []

    def transport(method, url, _headers, body):
        if method == "GET":
            return reply(303, cookies=COOKIE)
        request = json.loads(body)
        if request["method"] == "inspect":
            assert url.endswith("/tether-dsh-workspace/inspect")
            identity = request["payload"]
            session_id = identity["sessionId"]
            if session_id == "empty":
                return reply(200, failed("session/not-eligible", "Empty"))
            if session_id == "child":
                return reply(200, failed("forbidden", "Child"))
            return reply(200, ok({**identity, "delegationDepth": int(session_id == "delegated")}))
        assert url.endswith("/tether-dsh-workspace/attach")
        assert request["method"] == "attach"
        assert request["payload"] == {"sessionId": "original", "workspaceId": "w1"}
        writes.append(request["payload"])
        registry["value"]["items"][0]["sessionIds"].append("original")
        return reply(200, ok(request["payload"]))

    def opening(method, _arguments):
        assert method == "workspace/follow", "registration must never open session/follow"
        return registry

    client = make_client(tmp_path, transport)
    monkeypatch.setattr(client, "_opening", opening)
    live_api["api"].native_dsh_rpc = client
    port = live_api["port"]
    attach = NATIVE + "/sessions/original/attach"
    query = "?" + urlencode({"projectPath": str(project)})
    assert call(port, attach + query, "native-token") == (
        200, {"sessionId": "original", "workspaceId": "w1", "state": "eligible"},
    )
    assert call(port, NATIVE + "/sessions/empty/attach" + query, "native-token")[0] == 409
    assert call(port, NATIVE + "/sessions/archived/attach" + query, "native-token")[0] == 409
    assert call(port, NATIVE + "/sessions/child/attach" + query, "native-token")[0] == 403
    assert call(port, NATIVE + "/sessions/delegated/attach", "native-token",
                body={"projectPath": str(project), "workspaceId": "w1"})[0] == 409
    registry["value"]["items"].append({"workspaceId": "alias", "path": str(project), "sessionIds": []})
    assert call(port, attach + query, "native-token")[0] == 403
    registry["value"]["items"].pop()
    assert call(port, attach, "native-token", body={"projectPath": str(other), "workspaceId": "w1"})[0] == 404
    assert call(port, attach, "native-token", body={"projectPath": str(project), "workspaceId": "other"})[0] == 403
    assert call(port, attach, body={"projectPath": str(project), "workspaceId": "w1"})[0] == 401
    assert writes == []

    status, receipt = call(port, attach, "native-token", body={"projectPath": str(project), "workspaceId": "w1"})
    assert (status, receipt) == (200, {"sessionId": "original", "workspaceId": "w1", "state": "registered"})
    assert call(port, attach, "native-token", body={"projectPath": str(project), "workspaceId": "w1"}) == (200, receipt)
    assert call(port, attach + query, "native-token") == (200, receipt)
    assert writes == [{"sessionId": "original", "workspaceId": "w1"}]
    assert registry["value"]["items"][0]["sessionIds"] == ["original"]


def test_native_title_confirms_only_sequenced_projections_on_the_listed_host(tmp_path, monkeypatch, live_api):
    hint = {"sessionId": "original", "blank": False, "projections": {"values": {"title": "Cached old"}}}
    transport = FakeTransport(reply(303, cookies=COOKIE), reply(200, ok({"items": [hint]})),
                              reply(200, ok({"kind": "migration-required", "values": {"title": "Stale"}})),
                              reply(200, ok({"kind": "sequenced", "asOfSeq": 18,
                                            "values": {"title": "From DSH"}})))
    endpoint = ["http://127.0.0.1:59999/?token=first"]
    client = DshRpcClient(tmp_path, transport=transport, surface_url=lambda: endpoint[0])
    monkeypatch.setattr(client, "_opening", lambda *_: workspace_baseline(tmp_path, "original"))
    live_api["api"].native_dsh_rpc = client
    port = live_api["port"]
    status, listed = call(port, NATIVE + "/sessions", "native-token")
    assert status == 200 and listed["sessions"][0]["title"] == "Cached old"
    query = urlencode({"projectPath": str(tmp_path), "workspaceId": "w1", "hostBinding": listed["hostBinding"]})
    path = NATIVE + "/sessions/original/title?" + query
    assert call(port, path, "native-token") == (200, {"title": None})
    assert call(port, path, "native-token") == (200, {"title": "From DSH", "asOfSeq": 18})
    endpoint[0] = "http://127.0.0.1:59999/?token=replaced"
    assert call(port, path, "native-token")[0] == 403
    assert not transport.queue


def test_native_rename_forwards_original_id_and_returns_only_host_accepted_title(tmp_path, monkeypatch, live_api):
    projection = reply(200, ok({"kind": "sequenced"}))
    transport = FakeTransport(reply(303, cookies=COOKIE), projection,
                              reply(200, ok({"title": "Host normalized", "seq": 17})),
                              projection, reply(200, failed("session/title-invalid", "Invalid title")))
    client = make_client(tmp_path, transport)
    monkeypatch.setattr(client, "_opening", lambda *_: workspace_baseline(tmp_path, "original"))
    live_api["api"].native_dsh_rpc = client
    route = NATIVE + "/sessions/original/rename"
    port = live_api["port"]
    body = {"projectPath": str(tmp_path), "title": " Host normalized "}
    assert call(port, route, "native-token", body=body) == (200, {"title": "Host normalized", "seq": 17})
    rename = transport.calls[2]
    assert rename["url"].endswith("/api/session/rename")
    assert rename["body"]["payload"] == {"args": {"request": {"sessionId": "original", "title": body["title"]}}}
    status, error = call(port, route, "native-token", body=body)
    assert (status, error["detail"]["code"]) == (400, "session/title-invalid")
    assert call(port, route, "native-token", body={**body, "projectPath": str(tmp_path / "wrong")})[0] == 403
    assert not transport.queue
