"""Token-authenticated file API on the EasyTier virtual LAN and local LAN interfaces.

The Hub control link remains the default path. This listener lets the owner's
other devices use the direct mesh or authenticated LAN interfaces for bulk
zero-base64 binary reads/writes without a TUN-aware client.
"""

from __future__ import annotations

import base64
import hmac
import ipaddress
import json
import os
import secrets
import socketserver
import threading
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs, urlparse

import psutil

from .binary_transfer import PUBLISH_LOCKS, BinaryTransferServer
from .lan_direct import LanDiscoResponder, collect_lan_candidates

MAX_WRITE_CHUNK = 1024 * 1024
MAX_TRANSFER_BYTES = 64 * 1024 * 1024 * 1024

MAX_BODY = 8 * 1024 * 1024
STREAM_CHUNK = 1024 * 1024
LOOPBACK = ("127.0.0.0/8", "::1/128")
MESH = ("10.240.0.0/12", "10.224.0.0/12", "10.144.0.0/24")
LAN_PRIVATE = ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7")


def easy_tier_address() -> str:
    """Return the local EasyTier virtual IPv4 if an OS TUN interface exists (10.240.* or legacy 10.144.*)."""
    try:
        interfaces = psutil.net_if_addrs()
    except (psutil.Error, OSError):
        return ""
    fallback = ""
    for name, addresses in interfaces.items():
        lowered = name.lower()
        preferred = lowered.startswith("et_") or "easytier" in lowered
        for address in addresses:
            value = getattr(address, "address", "")
            if getattr(address, "family", None) == 2 and (
                value.startswith("10.240.") or value.startswith("10.144.")
            ):
                if preferred:
                    return value
                fallback = fallback or value
    return fallback


class _Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    dispatch: Callable[[str, dict[str, Any]], Any]
    token: str
    allowed: tuple[ipaddress._BaseNetwork, ...]
    api: "DirectApi"

    def _json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Max-Age", "600")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _authorized(self) -> bool:
        try:
            address = ipaddress.ip_address(self.client_address[0].split("%", 1)[0])
        except ValueError:
            return False
        if not any(address in network for network in self.allowed):
            return False
        header = self.headers.get("Authorization", "")
        if not header.startswith("Bearer "):
            return False
        return hmac.compare_digest(header[7:], self.token)

    def do_GET(self) -> None:
        if not self._authorized():
            self._json(401, {"ok": False, "error": {"code": "forbidden", "message": "unauthorized"}})
            return
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            self._json(200, {
                "ok": True,
                "host": self.api.host,
                "port": self.api.port,
                "binary_port": self.api.binary_port,
                "disco_port": self.api.disco_port,
                "zero_base64": True,
            })
            return
        if parsed.path == "/fs/read_stream":
            self._read_stream(parsed)
            return
        self._json(404, {"ok": False, "error": {"code": "not_found", "message": "unknown path"}})

    def do_POST(self) -> None:
        if not self._authorized():
            self._json(401, {"ok": False, "error": {"code": "forbidden", "message": "unauthorized"}})
            return
        if not self.path.startswith("/fs/"):
            self._json(404, {"ok": False, "error": {"code": "not_found", "message": "unknown path"}})
            return
        parsed = urlparse(self.path)
        if parsed.path == "/fs/read_raw":
            self._read_raw()
            return
        if parsed.path == "/fs/read_stream":
            self._read_stream(parsed)
            return
        if parsed.path == "/fs/write_raw":
            self._write_raw(parsed)
            return
        if parsed.path == "/fs/write_stream":
            self._write_stream(parsed)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY:
            self._json(400, {"ok": False, "error": {"code": "bad_request", "message": "invalid body size"}})
            return
        try:
            body = json.loads(self.rfile.read(length))
        except (ValueError, OSError):
            self._json(400, {"ok": False, "error": {"code": "bad_request", "message": "invalid json"}})
            return
        if not isinstance(body, dict):
            self._json(400, {"ok": False, "error": {"code": "bad_request", "message": "body must be an object"}})
            return
        operation = self.path[len("/fs/"):]
        from .fs_service import FsError
        try:
            value = self.dispatch(operation, body)
        except FsError as error:
            self._json(200, {"ok": False, "error": {"code": error.code, "message": str(error)}})
            return
        except Exception:
            self._json(500, {"ok": False, "error": {"code": "internal", "message": "direct operation failed"}})
            return
        self._json(200, {"ok": True, "value": value})

    def _body_size(self) -> int:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length < 0 or length > MAX_BODY:
            self._json(400, {"ok": False, "error": {"code": "bad_request", "message": "invalid body size"}})
            return -1
        return length

    def _read_raw(self) -> None:
        length = self._body_size()
        if length < 0:
            return
        if length <= 0:
            self._json(400, {"ok": False, "error": {"code": "bad_request", "message": "invalid body size"}})
            return
        try:
            body = json.loads(self.rfile.read(length))
        except (ValueError, OSError):
            self._json(400, {"ok": False, "error": {"code": "bad_request", "message": "invalid json"}})
            return
        if not isinstance(body, dict):
            self._json(400, {"ok": False, "error": {"code": "bad_request", "message": "body must be an object"}})
            return
        from .fs_service import FsError
        stream = getattr(self.api, "stream", None)
        if stream is not None and hasattr(stream, "_resolve") and hasattr(stream, "_read_guard"):
            try:
                p = stream._resolve(body.get("path"))
                stream._read_guard(p)
                if not p.is_file():
                    raise FsError("not a file", "not_file")
                size = p.stat().st_size
                offset = max(0, int(body.get("offset") or 0))
                limit = max(1, min(MAX_BODY, int(body.get("limit") or STREAM_CHUNK)))
                with p.open("rb") as fh:
                    if offset:
                        fh.seek(offset)
                    data = fh.read(limit)
                reset = offset == 0
            except FsError as error:
                self._json(200, {"ok": False, "error": {"code": error.code, "message": str(error)}})
                return
            except Exception:
                self._json(500, {"ok": False, "error": {"code": "internal", "message": "direct read failed"}})
                return
        else:
            try:
                value = self.dispatch("read", {
                    "path": body.get("path"), "offset": body.get("offset", 0),
                    "limit": body.get("limit", 0), "encoding": "base64",
                })
            except FsError as error:
                self._json(200, {"ok": False, "error": {"code": error.code, "message": str(error)}})
                return
            except Exception:
                self._json(500, {"ok": False, "error": {"code": "internal", "message": "direct read failed"}})
                return
            data = base64.b64decode(value.get("base64") or "")
            size = value.get("size", 0)
            offset = value.get("offset", 0)
            reset = bool(value.get("reset"))

        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Tether-Size", str(size))
        self.send_header("X-Tether-Offset", str(offset))
        self.send_header("X-Tether-Reset", "1" if reset else "0")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Expose-Headers", "X-Tether-Size, X-Tether-Offset, X-Tether-Reset")
        self.end_headers()
        self.wfile.write(data)

    def _read_stream(self, parsed: Any) -> None:
        from .fs_service import FsError
        stream = getattr(self.api, "stream", None)
        if stream is None or not hasattr(stream, "_resolve") or not hasattr(stream, "_read_guard"):
            self._json(400, {"ok": False, "error": {"code": "unavailable", "message": "stream reader unavailable"}})
            return
        query = parse_qs(parsed.query)
        raw_path = (query.get("path") or [""])[0]
        try:
            offset = max(0, int((query.get("offset") or ["0"])[0] or 0))
            limit = max(0, int((query.get("limit") or ["0"])[0] or 0))
        except ValueError:
            self._json(400, {"ok": False, "error": {"code": "bad_args", "message": "offset and limit must be integers"}})
            return
        try:
            p = stream._resolve(raw_path)
            stream._read_guard(p)
            if not p.is_file():
                raise FsError("not a file", "not_file")
            st = p.stat()
            if offset > st.st_size:
                raise FsError("offset exceeds file size", "bad_args")
            length = (st.st_size - offset) if limit == 0 else min(limit, st.st_size - offset)
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(length))
            self.send_header("X-Tether-Size", str(st.st_size))
            self.send_header("X-Tether-Offset", str(offset))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Expose-Headers", "X-Tether-Size, X-Tether-Offset")
            self.end_headers()
            buf = bytearray(min(STREAM_CHUNK, max(1, length)))
            view = memoryview(buf)
            remaining = length
            with p.open("rb") as fh:
                if offset:
                    fh.seek(offset)
                while remaining > 0:
                    read_n = fh.readinto(view[:min(len(buf), remaining)])
                    if not read_n:
                        break
                    self.wfile.write(view[:read_n])
                    remaining -= read_n
        except FsError as error:
            self._json(200, {"ok": False, "error": {"code": error.code, "message": str(error)}})
        except OSError:
            self.close_connection = True

    def _write_raw(self, parsed: Any) -> None:
        length = self._body_size()
        if length < 0:
            return
        data = self.rfile.read(length) if length else b""
        query = parse_qs(parsed.query)

        def one(name: str, default: str = "") -> str:
            values = query.get(name)
            return values[0] if values else default

        from .fs_service import FsError
        stream = getattr(self.api, "stream", None)
        if stream is not None and hasattr(stream, "_transfer_part"):
            try:
                value = self._write_chunk_direct(
                    stream,
                    path=one("path"),
                    transfer_id=one("transfer_id"),
                    offset=int(one("offset", "0") or 0),
                    total=int(one("total", "0") or 0),
                    data=data,
                    final=one("final") in {"1", "true"},
                    overwrite=one("overwrite") in {"1", "true"},
                    resume=one("resume") in {"1", "true"},
                )
            except (TypeError, ValueError):
                self._json(400, {"ok": False, "error": {"code": "bad_request", "message": "invalid transfer metadata"}})
                return
            except FsError as error:
                self._json(200, {"ok": False, "error": {"code": error.code, "message": str(error)}})
                return
            except Exception:
                self._json(500, {"ok": False, "error": {"code": "internal", "message": "direct write failed"}})
                return
            self._json(200, {"ok": True, "value": value})
            return

        try:
            args = {
                "path": one("path"), "transfer_id": one("transfer_id"),
                "offset": int(one("offset", "0") or 0), "total": int(one("total", "0") or 0),
                "base64": base64.b64encode(data).decode("ascii"),
                "final": one("final") in {"1", "true"},
                "overwrite": one("overwrite") in {"1", "true"},
                "resume": one("resume") in {"1", "true"},
            }
        except (TypeError, ValueError):
            self._json(400, {"ok": False, "error": {"code": "bad_request", "message": "invalid transfer metadata"}})
            return
        try:
            value = self.dispatch("write_chunk", args)
        except FsError as error:
            self._json(200, {"ok": False, "error": {"code": error.code, "message": str(error)}})
            return
        except Exception:
            self._json(500, {"ok": False, "error": {"code": "internal", "message": "direct write failed"}})
            return
        self._json(200, {"ok": True, "value": value})

    @staticmethod
    def _write_chunk_direct(
        stream: Any,
        *,
        path: str,
        transfer_id: str,
        offset: int,
        total: int,
        data: bytes,
        final: bool,
        overwrite: bool,
        resume: bool,
    ) -> dict[str, Any]:
        from .fs_service import FsError, _path_version
        p, part, transfer = stream._transfer_part({"path": path, "transfer_id": transfer_id})
        if len(data) > MAX_WRITE_CHUNK:
            raise FsError("chunk exceeds 1 MiB", "bad_args")
        if total < 0 or total > MAX_TRANSFER_BYTES:
            raise FsError("total is out of range", "bad_args")
        if offset < 0 or offset + len(data) > total:
            raise FsError("chunk exceeds the declared size", "bad_args")
        if not data and not final and total:
            raise FsError("empty chunk", "bad_args")
        if final and offset + len(data) != total:
            raise FsError("final chunk does not complete the file", "bad_args")
        stream._write_guard(p, "write", bytes=total)
        if offset == 0:
            if p.exists() and not overwrite:
                raise FsError("file exists", "exists")
            if part.exists() and not resume:
                part.unlink()
        elif not part.exists() or part.stat().st_size != offset:
            raise FsError("partial transfer offset does not match", "offset_mismatch")
        p.parent.mkdir(parents=True, exist_ok=True)
        with part.open("r+b" if part.exists() else "wb") as handle:
            handle.seek(offset)
            handle.write(data)
            handle.flush()
            if final:
                os.fsync(handle.fileno())
        if not final:
            return {"path": str(p), "transfer_id": transfer, "offset": offset + len(data),
                    "total": total, "complete": False}
        if part.stat().st_size != total:
            raise FsError("partial transfer is incomplete", "offset_mismatch")
        stream._write_guard(p, "write", bytes=total)
        with PUBLISH_LOCKS.lock(p):
            if p.exists() and not overwrite:
                raise FsError("file exists", "exists")
            os.replace(part, p)
        st = p.stat()
        version = _path_version(p)
        stream.audit.add(op="transfer", path=str(p), mode=stream.policy.data.get("mode"),
                         phase="result", result="ok", bytes=total, version=version)
        return {"path": str(p), "transfer_id": transfer, "offset": total, "total": total,
                "size": st.st_size, "mtime": st.st_mtime, "version": version, "complete": True}

    def _write_stream(self, parsed: Any) -> None:
        query = parse_qs(parsed.query)

        def one(name: str, default: str = "") -> str:
            values = query.get(name)
            return values[0] if values else default

        try:
            total = int(one("total", "0") or 0)
            length = int(self.headers.get("Content-Length", "-1"))
        except (TypeError, ValueError):
            self._json(400, {"ok": False, "error": {"code": "bad_request", "message": "invalid transfer metadata"}})
            return
        if length != total or length < 0:
            self._json(400, {"ok": False, "error": {"code": "bad_request", "message": "content length must match total"}})
            return
        from .fs_service import FsError
        stream = getattr(self.api, "stream", None)
        if stream is None:
            self._json(400, {"ok": False, "error": {"code": "unavailable", "message": "stream writer unavailable"}})
            return
        try:
            writer = stream.open_write_stream(one("path"), one("transfer_id"), total,
                                              one("overwrite") in {"1", "true"}, discard_on_abort=True)
        except FsError as error:
            self._json(200, {"ok": False, "error": {"code": error.code, "message": str(error)}})
            return
        except Exception:
            self._json(500, {"ok": False, "error": {"code": "internal", "message": "stream open failed"}})
            return
        remaining = length
        try:
            while remaining:
                chunk = self.rfile.read(min(STREAM_CHUNK, remaining))
                if not chunk:
                    raise OSError("client closed the stream")
                writer.write(chunk)
                remaining -= len(chunk)
            with PUBLISH_LOCKS.lock(writer.path):
                value = writer.finish()
        except FsError as error:
            writer.abort()
            self._json(200, {"ok": False, "error": {"code": error.code, "message": str(error)}})
            return
        except Exception:
            writer.abort()
            self._json(500, {"ok": False, "error": {"code": "internal", "message": "stream write failed"}})
            return
        self._json(200, {"ok": True, "value": value})

    def log_message(self, _format: str, *_args: object) -> None:
        pass


class _Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


class DirectApi:
    def __init__(
        self,
        dispatch: Callable[[str, dict[str, Any]], Any],
        *,
        port: int | None = None,
        token: str | None = None,
        allowed: tuple[str, ...] = MESH + LOOPBACK,
        stream: Any = None,
        device_id: str = "",
        bind_lan: bool = False,
        enable_binary: bool = False,
        enable_disco: bool = False,
        binary_port: int = 0,
        disco_port: int = 0,
    ) -> None:
        self.dispatch = dispatch
        self.stream = stream
        self.device_id = device_id or getattr(stream, "device", "") or "local-node"
        self.port = port if port is not None else int(os.environ.get("TETHER_DIRECT_PORT", "18895"))
        self.token = token or secrets.token_urlsafe(32)
        self.allowed_spec = tuple(allowed)
        self.allowed = tuple(ipaddress.ip_network(value, strict=False) for value in allowed)
        self.bind_lan = bind_lan
        self.enable_binary = enable_binary
        self.enable_disco = enable_disco
        self._requested_binary_port = binary_port
        self._requested_disco_port = disco_port
        self.host = ""
        self.binary_port = 0
        self.disco_port = 0
        self._servers: list[_Server] = []
        self._threads: list[threading.Thread] = []
        self._binary_server: BinaryTransferServer | None = None
        self._disco_responder: LanDiscoResponder | None = None

    def _start_server(self, host: str, port: int, handler: type) -> _Server:
        server = _Server((host, port), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self._servers.append(server)
        self._threads.append(thread)
        return server

    def start(self) -> None:
        handler = type("_DirectHandler", (_Handler,), {
            "dispatch": staticmethod(self.dispatch),
            "token": self.token,
            "allowed": self.allowed,
            "api": self,
        })
        loopback = self._start_server("127.0.0.1", self.port, handler)
        self.port = loopback.server_address[1]
        bound_hosts = {"127.0.0.1"}

        mesh = easy_tier_address()
        if mesh and mesh not in bound_hosts:
            try:
                self._start_server(mesh, self.port, handler)
                bound_hosts.add(mesh)
            except OSError:
                pass

        if self.bind_lan:
            for candidate in collect_lan_candidates(include_ipv6=False):
                if candidate.host in bound_hosts or candidate.tier > 2:
                    continue
                if not any(ipaddress.ip_address(candidate.host) in net for net in self.allowed):
                    continue
                try:
                    self._start_server(candidate.host, self.port, handler)
                    bound_hosts.add(candidate.host)
                except OSError:
                    pass

        if self.enable_binary and self.stream is not None:
            bind_host = "0.0.0.0" if self.bind_lan else "127.0.0.1"
            srv = BinaryTransferServer(
                self.stream,
                device_id=self.device_id,
                token=self.token,
                host=bind_host,
                port=self._requested_binary_port,
                allowed=self.allowed_spec,
            )
            self.binary_port = srv.start()
            self._binary_server = srv

        if self.enable_disco:
            disco_host = "0.0.0.0" if self.bind_lan else "127.0.0.1"
            responder = LanDiscoResponder(
                device_id=self.device_id,
                auth_key=self.token,
                advertised_tcp_port=lambda: self.binary_port or self.port,
                host=disco_host,
                port=self._requested_disco_port,
            )
            self.disco_port = responder.start()
            self._disco_responder = responder

        if mesh:
            self.host = mesh
        elif self.bind_lan:
            lan = [c.host for c in collect_lan_candidates(include_ipv6=False) if c.tier <= 1]
            self.host = lan[0] if lan else ""
        else:
            self.host = ""

    def stop(self) -> None:
        if self._disco_responder is not None:
            self._disco_responder.stop()
            self._disco_responder = None
        if self._binary_server is not None:
            self._binary_server.stop()
            self._binary_server = None
        self.binary_port = 0
        self.disco_port = 0
        for server in self._servers:
            server.shutdown()
            server.server_close()
        self._servers = []
        self._threads = []

    def info(self) -> dict[str, Any]:
        mesh = easy_tier_address()
        if mesh:
            self.host = mesh
        candidates = []
        if self.bind_lan:
            candidates = [
                {
                    "host": item.host,
                    "port": self.disco_port,
                    "tcp_port": self.binary_port or self.port,
                    "http_port": self.port,
                    "kind": item.kind,
                    "interface": item.interface,
                    "tier": item.tier,
                }
                for item in collect_lan_candidates(include_ipv6=False)
                if item.tier <= 2
            ]
        return {
            "host": self.host,
            "port": self.port,
            "token": self.token,
            "binary_port": self.binary_port,
            "disco_port": self.disco_port,
            "candidates": candidates,
        }
