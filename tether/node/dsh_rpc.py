"""RPC client for the local DeepSeek Harness Host.

The APP's DSH process publishes ``storages/tether/native-surface.json`` with the
loopback origin and a one-shot authenticated URL. Opening that URL with the
token returns ``303`` plus a ``dsh-auth-*`` HttpOnly cookie; every later call is
a one-shot RPC::

    POST /api/<endpoint>
    {"type": "client-request", "rpcId": "<uuid>",
     "method": "<endpoint>", "payload": {"args": {...}}}

    -> {"rpcId": "...", "result": {"ok": true, "value": {...}}}
    -> {"rpcId": "...", "result": {"ok": false,
                                   "error": {"code": "session/not-found", ...}}}

The Host owns session creation, history, and prompt admission. Workspace and
session follow opening frames arrive over the Host's Remote stream carrier.
"""

from __future__ import annotations

import hashlib
import http.client
import inspect
import json
import os
import socket
import threading
import time
import urllib.parse
import uuid
from concurrent.futures import Future
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
from typing import Any, Callable, Iterator

from websockets.exceptions import ConnectionClosed, InvalidStatus, WebSocketException
from websockets.sync.client import connect

DESCRIPTOR_NAME = ("storages", "tether", "native-surface.json")
READ_ENDPOINTS = frozenset({"session/list", "session/page", "session/projections",
                            "session/modelCatalog", "commands/list", "tether-dsh-account-status/get",
                            "account/getState", "credentials/describe"})
ATTACH_ENDPOINT = "tether-dsh-workspace/attach"
INSPECT_ATTACHMENT_ENDPOINT = "tether-dsh-workspace/inspect"
ALLOWED_ENDPOINTS = READ_ENDPOINTS | {"session/prompt", "session/create", "workspace/create",
                                    "workspace/delete", "workspace/rename", "workspace/unarchiveSession",
                                    "session/selectModel", "commands/execute",
                                    "session/rename", "session/fork", "workspace/archiveSession",
                                    ATTACH_ENDPOINT, INSPECT_ATTACHMENT_ENDPOINT}
MISSING_ENDPOINT = {"endpoint_not_found", "gateway/definition-unavailable",
                    "gateway/invocation-unavailable", "gateway/method-unavailable", "gateway/service-unavailable"}
AUTH_COOKIE_PREFIX = "dsh-auth"
TIMEOUT = 20.0
MAX_RESPONSE = 32 * 1024 * 1024
MAX_SESSION_ID = 200
MAX_MESSAGES = 500
PAGE_MESSAGES = 50

Transport = Callable[[str, str, dict[str, str], bytes | None], tuple[int, list[tuple[str, str]], bytes]]
Surface = tuple[str, str]


class DshRpcError(Exception):
    """A native DSH call failed; ``code`` is the upstream code when there is one."""

    def __init__(self, message: str, code: str = "dsh_error", *,
                 status: int | None = None, details: Any = None) -> None:
        super().__init__(message)
        self.code = code
        self.status = status
        self.details = details

    def as_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {"error": str(self), "code": self.code}
        if self.status is not None:
            payload["status"] = self.status
        if self.details is not None:
            payload["details"] = self.details
        return payload


def _remaining(deadline: float) -> float:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise DshRpcError("native DSH startup probe timed out", "timeout")
    return remaining


def _surface_from_url(auth_url: str) -> Surface:
    parsed = urllib.parse.urlsplit(auth_url)
    return f"{parsed.scheme}://{parsed.netloc}", auth_url


def default_descriptor_homes() -> tuple[Path, ...]:
    configured = os.environ.get("TETHER_NATIVE_DSH_HOME") or os.environ.get("DSH_HOME")
    if configured:
        return (Path(configured).expanduser(),)
    return (Path.home() / ".dsh",)


def _descriptor_path(home: Path) -> Path:
    return home.joinpath(*DESCRIPTOR_NAME)


def _validated_surface(path: Path) -> tuple[str, str]:
    """Return (origin, authenticated_url) or raise for anything but loopback http."""
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        raise DshRpcError("native DSH descriptor missing", "descriptor_missing") from None
    except OSError:
        raise DshRpcError("native DSH descriptor unreadable", "descriptor_invalid") from None
    try:
        data = json.loads(raw)
    except ValueError:
        raise DshRpcError("native DSH descriptor invalid", "descriptor_invalid") from None
    if not isinstance(data, dict) or data.get("version") != 1:
        raise DshRpcError("native DSH descriptor invalid", "descriptor_invalid")
    origin, auth = data.get("origin"), data.get("authenticated_url")
    if not isinstance(origin, str) or not isinstance(auth, str):
        raise DshRpcError("native DSH descriptor invalid", "descriptor_invalid")
    try:
        parsed = urllib.parse.urlsplit(origin)
        authorized = urllib.parse.urlsplit(auth)
        if (parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "::1")
                or parsed.port is None or not 1 <= parsed.port <= 65535
                or parsed.username or parsed.password or parsed.path not in ("", "/")
                or parsed.query or parsed.fragment):
            raise ValueError
        if (authorized.scheme != "http" or authorized.hostname != parsed.hostname
                or authorized.port != parsed.port or authorized.username or authorized.password
                or authorized.fragment or not authorized.path.startswith("/")):
            raise ValueError
    except (TypeError, ValueError):
        raise DshRpcError("native DSH descriptor invalid", "descriptor_invalid") from None
    if "\r" in auth or "\n" in auth:
        raise DshRpcError("native DSH descriptor invalid", "descriptor_invalid")
    return origin.rstrip("/"), auth


def _cookie_pairs(headers: list[tuple[str, str]]) -> dict[str, str]:
    cookies: dict[str, str] = {}
    for name, value in headers:
        if not isinstance(name, str) or not isinstance(value, str):
            continue
        if name.lower() != "set-cookie":
            continue
        pair = value.split(";", 1)[0]
        key, separator, cookie = pair.partition("=")
        key = key.strip()
        if separator and key.startswith(AUTH_COOKIE_PREFIX):
            cookies[key] = cookie.strip()
    return cookies


class DshRpcClient:
    """Native DSH client with cached Host authentication."""

    def __init__(self, home: Path | str | None = None, *,
                 fallback_homes: tuple[Path, ...] | list[Path] = (),
                 timeout: float = TIMEOUT, transport: Transport | None = None,
                 surface_url: Callable[[], str | None] | None = None,
                 start_host: Callable[[Callable[[str, float], bool]], str] | None = None) -> None:
        primary = Path(home).expanduser() if home is not None else default_descriptor_homes()[0]
        homes = [primary]
        for candidate in fallback_homes:
            resolved = Path(candidate).expanduser()
            if resolved not in homes:
                homes.append(resolved)
        self.descriptor = _descriptor_path(homes[0])
        self._descriptors = tuple(_descriptor_path(item) for item in homes)
        self.timeout = float(timeout)
        self._transport = transport
        self._surface_url = surface_url
        self._start_host = start_host
        self._startup_lock = threading.Lock()
        self._startup: Future[Surface] | None = None
        self._bound_surface: ContextVar[Surface | None] = ContextVar("dsh_bound_surface", default=None)
        self._lock = threading.Lock()
        self._origin = ""
        self._cookies: dict[str, str] = {}

    # -- transport ---------------------------------------------------------
    def _http_transport(self, method: str, url: str,
                        headers: dict[str, str], body: bytes | None, *, deadline: float | None = None,
                        ) -> tuple[int, list[tuple[str, str]], bytes]:
        parsed = urllib.parse.urlsplit(url)
        if parsed.scheme != "http" or not parsed.hostname or parsed.port is None:
            raise DshRpcError("native DSH url rejected", "descriptor_invalid")
        target = parsed.path or "/"
        if parsed.query:
            target = f"{target}?{parsed.query}"
        timeout = self.timeout if deadline is None else _remaining(deadline)
        connection = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=timeout)
        try:
            if deadline is not None:
                connection.connect()
                connection.sock.settimeout(_remaining(deadline))
            connection.request(method, target, body=body, headers=headers)
            if deadline is not None:
                connection.sock.settimeout(_remaining(deadline))
            response = connection.getresponse()
            if deadline is not None:
                # The startup login needs only the status and Set-Cookie headers.
                _remaining(deadline)
                return response.status, response.getheaders(), b""
            raw = response.read(MAX_RESPONSE + 1)
            if len(raw) > MAX_RESPONSE:
                raise DshRpcError("native DSH response too large", "too_large")
            return response.status, response.getheaders(), raw
        except socket.timeout:
            raise DshRpcError("native DSH request timed out", "timeout") from None
        except DshRpcError:
            raise
        except OSError:
            raise DshRpcError("native DSH host unreachable", "host_unreachable") from None
        except http.client.HTTPException:
            raise DshRpcError("native DSH response invalid", "bad_response") from None
        finally:
            connection.close()

    # -- surface / auth ----------------------------------------------------
    def surface(self) -> Surface:
        bound = self._bound_surface.get()
        if bound is not None:
            return bound
        if self._surface_url is not None:
            auth_url = self._surface_url()
            if not auth_url:
                raise DshRpcError("native DSH Host unavailable", "host_unreachable")
            # NativeSurface.local_url validates the selected loopback descriptor.
            return _surface_from_url(auth_url)
        last: DshRpcError | None = None
        for path in self._descriptors:
            try:
                origin, auth = _validated_surface(path)
            except DshRpcError as exc:
                last = exc
                continue
            self.descriptor = path
            return origin, auth
        raise last or DshRpcError("native DSH descriptor missing", "descriptor_missing")

    def _login(self, origin: str, auth_url: str, deadline: float | None) -> str:
        args = ("GET", auth_url, {"Accept": "*/*"}, None)
        status, headers, _ = (self._transport(*args) if self._transport else
                              self._http_transport(*args, deadline=deadline))
        if status not in (301, 302, 303, 307, 308):
            raise DshRpcError(f"native DSH login rejected (HTTP {status})", "auth_failed", status=status)
        cookies = _cookie_pairs(headers)
        if not cookies:
            raise DshRpcError("native DSH login returned no auth cookie", "auth_failed", status=status)
        self._origin = origin
        self._cookies = cookies
        return self._cookie_header(origin)

    def _cookie_header(self, origin: str) -> str:
        if self._cookies and self._origin == origin:
            return "; ".join(f"{name}={value}" for name, value in self._cookies.items())
        return ""

    # -- rpc ---------------------------------------------------------------
    def rpc(self, endpoint: str, arguments: dict[str, Any]) -> Any:
        """Call one allowed endpoint and return ``result.value``."""
        if endpoint not in ALLOWED_ENDPOINTS:
            raise DshRpcError(f"{endpoint} is not an allowed DSH endpoint", "read_only")
        if not isinstance(arguments, dict):
            raise DshRpcError("DSH arguments must be an object", "bad_args")
        origin, auth_url = self.surface()
        # A HostConnection plugin channel uses the action as method and receives the raw payload.
        path, method, payload = ((f"/{endpoint}", endpoint.rsplit("/", 1)[1], arguments)
                                 if endpoint in {ATTACH_ENDPOINT, INSPECT_ATTACHMENT_ENDPOINT, "tether-dsh-account-status/get"}
                                 else (f"/api/{endpoint}", endpoint, {"args": arguments}))
        body = json.dumps({"type": "client-request", "rpcId": str(uuid.uuid4()),
                           "method": method, "payload": payload},
                          ensure_ascii=False).encode("utf-8")
        for attempt in (0, 1):
            cookie = self._authorized_cookie(origin, auth_url)
            status, _, raw = (self._transport or self._http_transport)(
                "POST", origin + path,
                {"Content-Type": "application/json", "Accept": "application/json",
                 "Cookie": cookie, "Content-Length": str(len(body))},
                body)
            if status == 401 and attempt == 0:
                self._expire_cookie(origin, cookie)
                continue
            if status == 401:
                raise DshRpcError("native DSH rejected the session cookie", "unauthorized", status=401)
            if status in (404, 405, 501):
                raise DshRpcError(f"native DSH endpoint {endpoint} not found",
                                  "endpoint_not_found", status=status)
            if status == 403:
                raise DshRpcError("native DSH rejected access", "forbidden", status=403)
            if status != 200:
                raise DshRpcError(f"native DSH returned HTTP {status}",
                                  "upstream_error", status=status)
            return self._value(raw)
        raise DshRpcError("native DSH authentication failed", "unauthorized")

    @contextmanager
    def _cookie_lock(self, deadline: float | None) -> Iterator[None]:
        timeout = -1 if deadline is None else _remaining(deadline)
        if not self._lock.acquire(timeout=timeout):
            raise DshRpcError("native DSH startup login timed out", "timeout")
        try:
            yield
        finally:
            self._lock.release()

    def _authorized_cookie(self, origin: str, auth_url: str, deadline: float | None = None) -> str:
        with self._cookie_lock(deadline):
            return self._cookie_header(origin) or self._login(origin, auth_url, deadline)

    def _expire_cookie(self, origin: str, previous: str, deadline: float | None = None) -> None:
        with self._cookie_lock(deadline):
            if self._cookie_header(origin) == previous:
                self._cookies, self._origin = {}, ""

    def _ensure_session_host(self) -> Surface:
        start_host = self._start_host
        if start_host is None:
            return self.surface()
        with self._startup_lock:
            startup = self._startup
            if startup is None:
                try:
                    return self.surface()
                except DshRpcError as exc:
                    if exc.code != "host_unreachable":
                        raise
                startup = self._startup = Future()
                leader = True
            else:
                leader = False
        if leader:
            try:
                surface = _surface_from_url(start_host(self._workspace_rpc_ready))
            except Exception as exc:
                startup.set_exception(exc)
            else:
                startup.set_result(surface)
            finally:
                with self._startup_lock:
                    self._startup = None
        return startup.result()

    @contextmanager
    def _session_host(self, start: bool = True) -> Iterator[None]:
        surface = self._ensure_session_host() if start else self.surface()
        token = self._bound_surface.set(surface)
        try:
            yield
        finally:
            self._bound_surface.reset(token)

    def _workspace_rpc_ready(self, auth_url: str, deadline: float) -> bool:
        try:
            self._workspace_registry(surface=_surface_from_url(auth_url),
                                     deadline=min(deadline, time.monotonic() + 1.0))
        except DshRpcError as exc:
            if exc.code not in {"host_unreachable", "timeout"}:
                raise
            return False
        return True

    def _opening(self, endpoint: str, arguments: dict[str, Any], *,
                 surface: Surface | None = None, deadline: float | None = None) -> dict[str, Any]:
        """Read a single opening frame and close this short-lived Host stream."""
        origin, auth_url = surface or self.surface()
        address = "ws" + origin[4:] + "/api/remote.mux"
        stream_id = uuid.uuid4().hex
        body = json.dumps({"type": "open", "streamId": stream_id, "endpoint": endpoint,
                           "payload": {"args": arguments}}, ensure_ascii=False)
        options = {"proxy": None} if "proxy" in inspect.signature(connect).parameters else {}
        for attempt in (0, 1):
            cookie = self._authorized_cookie(origin, auth_url, deadline)
            try:
                timeout = self.timeout if deadline is None else _remaining(deadline)
                with connect(address, additional_headers={"Cookie": cookie}, origin=origin,
                             open_timeout=timeout, close_timeout=1 if deadline is None else 0,
                             max_size=MAX_RESPONSE, **options) as websocket:
                    websocket.send(body)
                    timeout = self.timeout if deadline is None else _remaining(deadline)
                    raw = websocket.recv(timeout=timeout)
            except InvalidStatus as exc:
                status = exc.response.status_code
                if status == 401 and attempt == 0:
                    self._expire_cookie(origin, cookie, deadline)
                    continue
                code = {401: "unauthorized", 403: "forbidden", 404: "upgrade_required",
                        405: "upgrade_required", 501: "upgrade_required"}.get(status, "upstream_error")
                raise DshRpcError(f"native DSH stream rejected (HTTP {status})", code, status=status) from None
            except TimeoutError:
                raise DshRpcError("native DSH stream timed out", "timeout") from None
            except (ConnectionClosed, OSError):
                raise DshRpcError("native DSH stream disconnected", "host_unreachable") from None
            except WebSocketException:
                raise DshRpcError("native DSH stream invalid", "bad_response") from None
            try:
                message = json.loads(raw)
            except (UnicodeDecodeError, ValueError):
                raise DshRpcError("native DSH stream response invalid", "bad_response") from None
            if isinstance(message, dict) and message.get("streamId") == stream_id:
                if message.get("type") == "error":
                    self._raise_remote_error(message.get("error"), native=True)
                if message.get("type") == "item" and isinstance(message.get("value"), dict):
                    return message["value"]
            raise DshRpcError("native DSH stream response invalid", "bad_response")
        raise DshRpcError("native DSH authentication failed", "unauthorized")

    @staticmethod
    def _value(raw: bytes) -> Any:
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise DshRpcError("native DSH response invalid", "bad_response") from None
        if not isinstance(payload, dict):
            raise DshRpcError("native DSH response invalid", "bad_response")
        result = payload.get("result")
        if not isinstance(result, dict):
            raise DshRpcError("native DSH response missing result", "bad_response")
        if not result.get("ok"):
            DshRpcClient._raise_remote_error(result.get("error"))
        return result.get("value")

    @staticmethod
    def _raise_remote_error(error: Any, *, native: bool = False) -> None:
        if isinstance(error, dict):
            code = str(error.get("code") or "upstream_error")
            if native and code in MISSING_ENDPOINT:
                code = "upgrade_required"
            raise DshRpcError(str(error.get("message") or "native DSH call failed"),
                              code, details=error.get("details"))
        raise DshRpcError(str(error) or "native DSH call failed", "upstream_error")

    # -- reader API --------------------------------------------------------
    def list_sessions(self) -> list[dict[str, Any]]:
        value = self.rpc("session/list", {"_request": {}})
        items = value.get("items") if isinstance(value, dict) else None
        if not isinstance(items, list):
            raise DshRpcError("native DSH session list malformed", "bad_response")
        return [item for item in items if isinstance(item, dict)]

    def page(self, session_id: str, through_seq: int, max_messages: int = PAGE_MESSAGES,
             *, before_seq: int | None = None) -> dict[str, Any]:
        address = self._session_address(session_id)
        if type(through_seq) is not int or through_seq < -1:
            raise DshRpcError("throughSeq must be an integer of at least -1", "bad_args")
        if before_seq is not None and (type(before_seq) is not int or before_seq < 0):
            raise DshRpcError("beforeSeq must be a non-negative integer", "bad_args")
        if type(max_messages) is not int or not 1 <= max_messages <= MAX_MESSAGES:
            raise DshRpcError(f"maxMessages must be 1..{MAX_MESSAGES}", "bad_args")
        request = {"address": address, "throughSeq": through_seq, "maxMessages": max_messages}
        if before_seq is not None:
            request["beforeSeq"] = before_seq
        value = self.rpc("session/page", {"request": request})
        if not isinstance(value, dict) or not isinstance(value.get("records"), list):
            raise DshRpcError("native DSH session page malformed", "bad_response")
        return value

    @staticmethod
    def _session_address(session_id: str) -> dict[str, str]:
        if not isinstance(session_id, str) or not session_id:
            raise DshRpcError("session_id is required", "bad_args")
        if (len(session_id) > MAX_SESSION_ID or session_id != session_id.strip()
                or "/" in session_id or "\\" in session_id):
            raise DshRpcError("session_id is invalid", "bad_args")
        return {"kind": "session", "sessionId": session_id}

    @staticmethod
    def _project_key(project_path: str) -> str:
        if not isinstance(project_path, str) or not project_path or not Path(project_path).is_absolute():
            raise DshRpcError("projectPath must be an absolute path", "bad_args")
        return os.path.normcase(os.path.realpath(project_path))

    def _workspace_registry(self, **options: Any) -> dict[str, Any]:
        frame = self._opening("workspace/follow", {}, **options)
        value = frame.get("value")
        if frame.get("type") != "baseline" or not isinstance(value, dict) or not isinstance(value.get("items"), list):
            raise DshRpcError("native DSH workspace list malformed", "bad_response")
        return value

    def native_capabilities(self) -> dict[str, int]:
        # CodeG calls this when the user opens a native DSH draft.
        with self._session_host():
            self._workspace_registry()
        return {"nativeSessions": 1}

    @staticmethod
    def _memberships(registry: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
        memberships: dict[str, list[dict[str, Any]]] = {}
        for workspace in registry["items"]:
            for session_id in workspace["sessionIds"]:
                memberships.setdefault(session_id, []).append(workspace)
        return memberships

    def workspace_sessions(self, project_path: str | None = None) -> list[dict[str, Any]]:
        return self._workspace_sessions(project_path, self._workspace_registry(), self.list_sessions())

    def _workspace_sessions(self, project_path: str | None, registry: dict[str, Any],
                            sessions: list[dict[str, Any]]) -> list[dict[str, Any]]:
        project = self._project_key(project_path) if project_path is not None else None
        memberships = self._memberships(registry)
        archived = set(self._archived_ids(registry) or [])
        result = []
        for session in sessions:
            session_id = session.get("sessionId")
            workspaces = memberships.get(session_id, [])
            if (session.get("blank") is not False or session.get("parentSessionId")
                    or session.get("origin") == "subagent" or session.get("formatStatus") == "migration-required"
                    or session_id in archived or len(workspaces) != 1):
                continue
            workspace = workspaces[0]
            if project is not None and self._project_key(workspace["path"]) != project:
                continue
            summary = {key: session[key] for key in ("updatedAt", "createdAt", "running") if key in session}
            projections = session.get("projections") or {}
            values = projections.get("values") or {}
            result.append({**summary, "sessionId": session_id, "workspaceId": workspace["workspaceId"],
                           "projectPath": workspace["path"], "title": values.get("title"),
                           "agentPreset": values.get("agentPreset")})
        return result

    def workspace_index(self, project_path: str | None = None) -> dict[str, Any]:
        with self._session_host(False):
            sessions = self.list_sessions()
            registry = self._workspace_registry()
            result = {"hostBinding": self._title_host_binding(),
                      "sessions": self._workspace_sessions(project_path, registry, sessions)}
            archived = self._archived_ids(registry)
            if archived is not None:
                listed = {item.get("sessionId") for item in sessions}
                drafts = {item.get("sessionId") for item in sessions if item.get("blank") is True
                          and not item.get("parentSessionId") and item.get("origin") != "subagent"
                          and item.get("formatStatus") != "migration-required"}
                result["archiveState"] = {
                    "archivedSessionIds": archived,
                    "members": [
                        {"sessionId": session_id, "projectPath": workspaces[0]["path"],
                         "listed": session_id in listed, **({"draft": True} if session_id in drafts else {})}
                        for session_id, workspaces in self._memberships(registry).items()
                        if len(workspaces) == 1
                    ],
                }
            return result

    @staticmethod
    def _archived_ids(value: Any) -> list[str] | None:
        ids = value.get("archivedSessionIds") if isinstance(value, dict) else None
        return ids if isinstance(ids, list) and all(isinstance(item, str) for item in ids) else None

    def archive_session(self, session_id: str, project_path: str) -> None:
        self._set_session_archived(session_id, project_path, archived=True)

    def restore_session(self, session_id: str, project_path: str) -> None:
        self._set_session_archived(session_id, project_path, archived=False)

    def _set_session_archived(self, session_id: str, project_path: str, *, archived: bool) -> None:
        self._session_address(session_id)
        project = self._project_key(project_path)
        with self._session_host(False):
            registry = self._workspace_registry()
            if self._archived_ids(registry) is None:
                raise DshRpcError("native DSH archive capability unavailable", "upgrade_required")
            members = self._memberships(registry).get(session_id, [])
            if len(members) != 1 or self._project_key(members[0]["path"]) != project:
                raise DshRpcError("native DSH session belongs to a different or ambiguous project", "forbidden")
            # The Host verifies the exact ID and atomically refuses archiving active sessions.
            endpoint = "workspace/archiveSession" if archived else "workspace/unarchiveSession"
            receipt = self.rpc(endpoint, {"request": {"sessionId": session_id}})
            ids = self._archived_ids(receipt)
            if ids is None or (session_id in ids) != archived:
                raise DshRpcError("native DSH archive state was not confirmed", "bad_response")

    def _title_host_binding(self) -> str:
        # Distinguish a replacement on the same port without returning its auth URL.
        return hashlib.sha256(self.surface()[1].encode()).hexdigest()

    def confirmed_title(self, session_id: str, project_path: str, workspace_id: str,
                        host_binding: str) -> dict[str, Any]:
        self._session_address(session_id)
        project = self._project_key(project_path)
        with self._session_host(False):
            if self._title_host_binding() != host_binding:
                raise DshRpcError("Native DSH Host changed after listing", "forbidden")
            registry = self._workspace_registry()
            members = self._memberships(registry).get(session_id, [])
            if (session_id in registry.get("archivedSessionIds", []) or len(members) != 1
                    or members[0]["workspaceId"] != workspace_id
                    or self._project_key(members[0]["path"]) != project):
                raise DshRpcError("Native DSH session belongs to a different or ambiguous project", "forbidden")
            projection = self.rpc("session/projections", {"request": {"sessionId": session_id}})
            if (isinstance(projection, dict) and projection.get("kind") == "sequenced"
                    and type(projection.get("asOfSeq")) is int and projection["asOfSeq"] >= 0
                    and isinstance(projection.get("values"), dict)):
                title = projection["values"].get("title")
                if isinstance(title, str) and title.strip():
                    return {"title": title, "asOfSeq": projection["asOfSeq"]}
            return {"title": None}

    def create(self, project_path: str, agent_preset: str | None = None) -> dict[str, Any]:
        self._project_key(project_path)
        request = {}
        if agent_preset is not None:
            if not isinstance(agent_preset, str) or not agent_preset.strip():
                raise DshRpcError("agentPreset must be a non-empty string", "bad_args")
            request["agentPreset"] = agent_preset
        with self._session_host():
            return self._create_session(project_path, request)

    def _create_session(self, project_path: str, request: dict[str, Any]) -> dict[str, Any]:
        resolved = self.rpc("workspace/create", {"request": {"path": project_path}})
        workspace = resolved.get("workspace") if isinstance(resolved, dict) else None
        if (not isinstance(workspace, dict) or not isinstance(workspace.get("workspaceId"), str)
                or not isinstance(workspace.get("path"), str)):
            raise DshRpcError("native DSH workspace receipt malformed", "bad_response")
        request["workspaceId"] = workspace["workspaceId"]
        receipt = self.rpc("session/create", {"request": request})
        if not isinstance(receipt, dict) or not isinstance(receipt.get("sessionId"), str) or not receipt["sessionId"]:
            raise DshRpcError("native DSH creation receipt malformed", "bad_response")
        return {**receipt, "workspaceId": workspace["workspaceId"], "projectPath": workspace["path"]}

    def session_cwd(self, session_id: str) -> str:
        return self._session_snapshot(session_id)["header"].get("cwd") or ""

    def _session_snapshot(self, session_id: str) -> dict[str, Any]:
        snapshot = self._opening("session/follow", {"request": {"address": self._session_address(session_id),
                                                                "maxMessages": PAGE_MESSAGES}})
        if (snapshot.get("type") != "snapshot" or not isinstance(snapshot.get("header"), dict)
                or snapshot["header"].get("id") != session_id or type(snapshot.get("cursor")) is not int
                or not isinstance(snapshot.get("records"), list)):
            raise DshRpcError("native DSH session snapshot malformed", "bad_response")
        return snapshot

    @contextmanager
    def project_session(self, session_id: str, project_path: str, allow_unassigned: bool = False,
                        *, start_host: bool = True,
                        report_archived: bool = False) -> Iterator[dict[str, Any] | None]:
        self._session_address(session_id)
        project = self._project_key(project_path)
        with self._session_host(start_host):
            yield self._require_project_session(session_id, project, allow_unassigned, report_archived)

    def _require_project_session(self, session_id: str, project: str,
                                 allow_unassigned: bool, report_archived: bool) -> dict[str, Any] | None:
        registry = self._workspace_registry()
        workspaces = [item for item in registry["items"] if session_id in item["sessionIds"]]
        if not workspaces and not allow_unassigned:
            raise DshRpcError("native DSH session is not registered to a workspace", "session/not-found")
        if session_id in registry.get("archivedSessionIds", []):
            if (report_archived and session_id in (self._archived_ids(registry) or [])
                    and len(workspaces) == 1 and self._project_key(workspaces[0]["path"]) == project):
                raise DshRpcError("native DSH session is archived", "session/archived")
            raise DshRpcError("native DSH session is archived", "session/not-found")
        if workspaces and (len(workspaces) != 1 or self._project_key(workspaces[0]["path"]) != project):
            raise DshRpcError("native DSH session belongs to a different or ambiguous project", "forbidden")
        # This Host preflight can detect old log formats without migrating them.
        projections = self.rpc("session/projections", {"request": {"sessionId": session_id}})
        if projections is None:
            raise DshRpcError("native DSH session not found", "session/not-found")
        kind = projections.get("kind") if isinstance(projections, dict) else None
        if kind == "migration-required":
            raise DshRpcError("native DSH session requires migration", "session/migration-required")
        if kind != "sequenced":
            raise DshRpcError("native DSH session projection malformed", "bad_response")
        if not workspaces:
            snapshot = self._session_snapshot(session_id)
            header = snapshot["header"]
            cwd = header.get("cwd")
            if (header.get("parentSession") or header.get("origin") == "subagent"
                    or not isinstance(cwd, str) or not Path(cwd).is_absolute()
                    or self._project_key(cwd) != project):
                raise DshRpcError("native DSH session belongs to a different project", "forbidden")
            return snapshot
        return None

    def changes(self, session_id: str, project_path: str, after_seq: int,
                *, allow_unassigned: bool = False) -> dict[str, Any]:
        """Return ordered durable records strictly after the caller's cursor."""
        if type(after_seq) is not int or after_seq < -1:
            raise DshRpcError("afterSeq must be an integer of at least -1", "bad_args")
        try:
            with self.project_session(session_id, project_path, allow_unassigned,
                                      start_host=after_seq == -1, report_archived=True) as snapshot:
                result = self._read_changes(session_id, after_seq, snapshot)
                result["workspaceAssigned"] = snapshot is None
                try:
                    summary = next((item for item in self.list_sessions()
                                    if item.get("sessionId") == session_id), {})
                    if type(summary.get("running")) is bool:
                        result["running"] = summary["running"]
                except DshRpcError:
                    # An unavailable list says nothing about a live turn.
                    pass
                return result
        except DshRpcError as exc:
            if exc.code != "session/archived":
                raise
            return {"cursor": after_seq, "records": [], "archived": True}

    def fork_at_message(self, session_id: str, project_path: str, message_id: str) -> dict[str, Any]:
        if not isinstance(message_id, str) or not message_id.strip() or len(message_id) > 256:
            raise DshRpcError("A persisted assistant message is required", "bad_args")
        with self.project_session(session_id, project_path, start_host=False):
            history = self._read_changes(session_id, -1, None)
            ends: dict[int, int] = {}
            newer_messages: set[int] = set()
            for record in reversed(history["records"]):
                event = record["event"]
                data = event.get("data") or {}
                turn = data.get("turn")
                if type(turn) is not int:
                    continue
                if event.get("type") == "turn/end":
                    ends[turn] = event["seq"]
                elif event.get("type") == "assistant/message":
                    if (data.get("message") or {}).get("id") == message_id:
                        if turn not in ends or turn in newer_messages:
                            break
                        return self._fork_at_seq(session_id, project_path, ends[turn])
                    newer_messages.add(turn)
        raise DshRpcError("The selected reply has no completed native DSH fork point", "session/fork-unavailable")

    def _fork_at_seq(self, session_id: str, project_path: str, seq: int) -> dict[str, Any]:
        result = self.rpc("session/fork", {"request": {
            "sessionId": session_id, "atSeq": seq, "allowMigration": False,
        }})
        child = result.get("sessionId") if isinstance(result, dict) else None
        if not isinstance(child, str) or not child or child == session_id:
            raise DshRpcError("Native DSH fork receipt malformed", "bad_response")
        self._session_address(child)
        registry = self._workspace_registry()
        workspaces = self._memberships(registry).get(child, [])
        if len(workspaces) != 1 or self._project_key(workspaces[0]["path"]) != self._project_key(project_path):
            raise DshRpcError("Forked DSH session was not attached to the source project", "session/workspace-attach-failed")
        return {"sessionId": child, "projectPath": project_path, "workspaceId": workspaces[0]["workspaceId"]}

    def _optional_session_control(self, endpoint: str, arguments: dict[str, Any]) -> Any:
        try:
            return self.rpc(endpoint, arguments)
        except DshRpcError as exc:
            if exc.code in MISSING_ENDPOINT or exc.code in {"upgrade_required", "session/not-found"}:
                return None
            raise

    def _supports_plan(self, session_id: str) -> bool:
        commands = self._optional_session_control("commands/list", {"agentId": session_id})
        return isinstance(commands, list) and any(
            isinstance(command, dict) and command.get("name") == "plan"
            and command.get("definitionId") == "@deepseek-ai/dsh-plan-mode"
            for command in commands
        )

    def model_catalog(self, project_path: str) -> dict[str, Any]:
        self._project_key(project_path)
        with self._session_host(False):
            return {"catalog": self._optional_session_control("session/modelCatalog", {})}

    def session_settings(self, session_id: str) -> dict[str, Any]:
        projection = self.rpc("session/projections", {"request": {"sessionId": session_id}})
        values = projection.get("values") if isinstance(projection, dict) else None
        if not isinstance(values, dict):
            raise DshRpcError("native DSH session settings projection malformed", "bad_response")
        return {"catalog": self._optional_session_control("session/modelCatalog", {}),
                "modelSelection": values.get("modelSelection"),
                "plan": self._supports_plan(session_id)}

    def select_session_model(self, session_id: str, selection: Any) -> dict[str, Any]:
        fields = ("provider", "model", "reasoningEffort")
        if not isinstance(selection, dict) or any(
            not isinstance(selection.get(key), str) or not selection[key].strip()
            for key in fields if key != "reasoningEffort" or key in selection
        ):
            raise DshRpcError("Invalid native model selection", "bad_args")
        request = {key: selection[key] for key in fields if key in selection}
        return self.rpc("session/selectModel", {"request": {"sessionId": session_id, **request}})

    def set_session_plan(self, session_id: str, active: Any) -> dict[str, Any]:
        if type(active) is not bool:
            raise DshRpcError("active must be a boolean", "bad_args")
        if not self._supports_plan(session_id):
            raise DshRpcError("Native plan command unavailable", "upgrade_required")
        receipt = self.rpc("commands/execute", {
            "agentId": session_id, "line": "/plan" if active else "/plan off", "submittedAttachments": [],
        })
        result = receipt.get("result") if isinstance(receipt, dict) else None
        if not isinstance(result, dict) or result.get("kind") != "success":
            raise DshRpcError("Native plan command was not accepted", "bad_response")
        return receipt


    def _read_changes(self, session_id: str, after_seq: int,
                      snapshot: dict[str, Any] | None) -> dict[str, Any]:
        if snapshot is None:
            snapshot = self._session_snapshot(session_id)
        cursor = snapshot["cursor"]
        if after_seq > cursor:
            raise DshRpcError("afterSeq is past the native DSH cursor", "bad_args")
        page = snapshot
        end = cursor + 1
        pages = []
        while end > after_seq + 1:
            records = page["records"]
            try:
                seqs = [record["event"]["seq"] for record in records]
            except (TypeError, KeyError):
                raise DshRpcError("native DSH session page malformed", "bad_response") from None
            if not seqs or seqs != list(range(end - len(seqs), end)):
                raise DshRpcError("native DSH session page is not contiguous", "bad_response")
            pages.append([record for record, seq in zip(records, seqs) if seq > after_seq])
            end = seqs[0]
            if end <= after_seq + 1:
                break
            if not page.get("hasMore"):
                raise DshRpcError("native DSH session history ended before the requested cursor", "bad_response")
            page = self.page(session_id, cursor, before_seq=end)
        return {"cursor": cursor, "records": [record for page in reversed(pages) for record in page],
                "header": snapshot["header"], "projections": snapshot.get("projections", {})}

    def deepseek_key_configured(self) -> bool | None:
        """Ask the selected Host for presence only. Never read or verify a key here."""
        try:
            data = self.rpc("credentials/describe", {"refs": ["DEEPSEEK_API_KEY"]})
        except DshRpcError:
            return None
        info = data.get("DEEPSEEK_API_KEY") if isinstance(data, dict) else None
        return info["configured"] if isinstance(info, dict) and type(info.get("configured")) is bool else None

    def native_account_status(self) -> dict[str, Any]:
        """Older Tether plugins lack the account bridge. Read the Host's standard projection."""
        try:
            view = self.rpc("account/getState", {})
        except DshRpcError:
            view = None
        status = view.get("status") if isinstance(view, dict) else None
        if status == "signed-out":
            return {"state": "logged_out", "reason": "signed-out"}
        # A stored web credential alone is not proof of an active account.
        return {"state": "unknown", "reason": "credential_unverified" if status == "credential-stored"
                else "account_rpc_unavailable"}

    def account_status(self) -> dict[str, Any]:
        """Return a redacted DSH account projection; absence of a source is unknown."""
        try:
            value = self.rpc("tether-dsh-account-status/get", {})
        except DshRpcError as exc:
            if exc.status not in (404, 405, 501):
                return {"state": "unknown", "reason": exc.code}
            value = self.native_account_status()
            value["account_login_available"] = False
        if not isinstance(value, dict):
            return {"state": "unknown", "reason": "malformed_account_status"}
        state = value.get("state") if value.get("state") in {"logged_in", "logged_out", "unknown"} else "unknown"
        result = {"state": state, "reason": str(value.get("reason") or "provided")[:80]}
        for key in ("attempt_phase", "error_code"):
            raw = value.get(key)
            result[key] = raw[:64] if isinstance(raw, str) and raw else None
        if value.get("account_login_available") is False:
            result["account_login_available"] = False
        if state != "logged_in":
            configured = self.deepseek_key_configured()
            if configured is not None:
                result["api_key_configured"] = configured
        return result

    # -- writer API --------------------------------------------------------
    def workspace_registration(self, session_id: str, project_path: str, *,
                               attach_to: str | None = None, allow_draft: bool = False) -> dict[str, str]:
        """Preview or attach one existing session against the same running Host."""
        if attach_to is not None and (not isinstance(attach_to, str) or not attach_to.strip()):
            raise DshRpcError("workspaceId is required", "bad_args")
        self._session_address(session_id)
        project = self._project_key(project_path)
        with self._session_host(False):
            registry = self._workspace_registry()
            if session_id in registry.get("archivedSessionIds", []):
                raise DshRpcError("An archived session cannot be attached", "session/not-eligible")
            candidates = [item for item in registry["items"] if self._project_key(item["path"]) == project]
            if not candidates:
                raise DshRpcError("Native DSH project is not registered", "workspace/not-found")
            if len(candidates) != 1:
                raise DshRpcError("Native DSH project has ambiguous workspace registrations", "forbidden")
            target = candidates[0]
            workspace_id = target["workspaceId"]
            if attach_to is not None and attach_to != workspace_id:
                raise DshRpcError("Native DSH workspace changed since preview", "forbidden")
            members = self._memberships(registry).get(session_id, [])
            if members and members != [target]:
                raise DshRpcError("Native DSH session belongs to a different or ambiguous project", "forbidden")

            identity = {"sessionId": session_id, "workspaceId": workspace_id}
            request = {**identity, "allowDraft": True} if allow_draft else identity
            inspected = self.rpc(INSPECT_ATTACHMENT_ENDPOINT, request)
            if (not isinstance(inspected, dict) or any(inspected.get(key) != val for key, val in identity.items())
                    or type(inspected.get("delegationDepth")) is not int):
                raise DshRpcError("Native DSH attachment preview malformed", "bad_response")
            if inspected["delegationDepth"] > 0:
                raise DshRpcError("Only top-level sessions may be attached", "session/not-eligible")
            if members:
                return {**identity, "state": "registered"}
            if attach_to is None:
                return {**identity, "state": "eligible"}
            receipt = self.rpc(ATTACH_ENDPOINT, request)
            if receipt != identity:
                raise DshRpcError("Native DSH attachment receipt malformed", "bad_response")
            return {**identity, "state": "registered"}

    def rename(self, session_id: str, title: str) -> dict[str, Any]:
        self._session_address(session_id)
        if not isinstance(title, str) or not title.strip():
            raise DshRpcError("title is required", "bad_args")
        receipt = self.rpc("session/rename", {"request": {"sessionId": session_id, "title": title}})
        if (not isinstance(receipt, dict) or not isinstance(receipt.get("title"), str)
                or not receipt["title"].strip() or type(receipt.get("seq")) is not int or receipt["seq"] < 0):
            raise DshRpcError("Native DSH rename receipt malformed", "bad_response")
        return {"title": receipt["title"], "seq": receipt["seq"]}

    def prompt(self, session_id: str, text: str, request_id: str | None = None,
               mode: str = "queue") -> dict[str, Any]:
        self._session_address(session_id)
        if not isinstance(text, str) or not text.strip():
            raise DshRpcError("text is required", "bad_args")
        if request_id is not None and (not isinstance(request_id, str) or not request_id.strip()):
            raise DshRpcError("requestId must be a non-empty string", "bad_args")
        value = self.rpc("session/prompt", {"request": {
            "requestId": request_id or uuid.uuid4().hex,
            "sessionId": session_id,
            "mode": "steer" if mode == "steer" else "queue",
            "content": [{"type": "text", "text": text}]}})
        return value if isinstance(value, dict) else {}
