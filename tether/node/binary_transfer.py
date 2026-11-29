"""Zero-base64, O(1)-memory streaming binary transfer protocol (tether-xfer/2 / TXF2)."""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import os
import secrets
import socket
import ssl
import struct
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable

TXF2_MAGIC = b"TXF2"
_FRAME_HDR = struct.Struct("!4sBBHQ")  # magic, opcode, flags, stream_id, length

OP_HELLO_CHALLENGE = 0x01
OP_AUTH_PROOF = 0x02
OP_AUTH_OK = 0x03
OP_PUT_INIT = 0x04
OP_PUT_READY = 0x05
OP_DATA_CHUNK = 0x06
OP_PUT_FIN = 0x07
OP_PUT_DONE = 0x08
OP_GET_INIT = 0x09
OP_GET_META = 0x0A
OP_GET_DONE = 0x0B
OP_PING = 0x0C
OP_PONG = 0x0D
OP_ERROR = 0x7F

DEFAULT_CHUNK_SIZE = 1024 * 1024  # 1 MiB reusable streaming buffer
MAX_CONTROL_FRAME = 1024 * 1024
MAX_DATA_FRAME = 4 * 1024 * 1024
SOCK_BUF_BYTES = 4 * 1024 * 1024

GrantAuthorizer = Callable[[dict[str, Any], str, str], None]
WriteStartedHook = Callable[[str, str], None]


class BinaryTransferError(RuntimeError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class _PathPublishLocks:
    """Serialize version re-check + atomic os.replace per canonical destination path."""

    def __init__(self) -> None:
        self._guard = threading.Lock()
        self._locks: dict[str, tuple[threading.RLock, int]] = {}

    @contextmanager
    def lock(self, target: Path | str):
        key = str(Path(target).resolve())
        with self._guard:
            entry = self._locks.get(key)
            if entry is None:
                rlock = threading.RLock()
                self._locks[key] = (rlock, 1)
            else:
                rlock, count = entry
                self._locks[key] = (rlock, count + 1)
        try:
            with rlock:
                yield
        finally:
            with self._guard:
                rlock_cur, count_cur = self._locks[key]
                if count_cur <= 1:
                    self._locks.pop(key, None)
                else:
                    self._locks[key] = (rlock_cur, count_cur - 1)


PUBLISH_LOCKS = _PathPublishLocks()


def _tune_socket(sock: socket.socket) -> None:
    try:
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    except OSError:
        pass
    for opt in (socket.SO_SNDBUF, socket.SO_RCVBUF):
        try:
            sock.setsockopt(socket.SOL_SOCKET, opt, SOCK_BUF_BYTES)
        except OSError:
            pass


def _auth_digest(token: str, domain: bytes, first_nonce: bytes, second_nonce: bytes,
                 first_device: str, second_device: str, operation_id: str) -> bytes:
    msg = (
        domain
        + first_nonce
        + second_nonce
        + first_device.encode("utf-8")
        + b"\x00"
        + second_device.encode("utf-8")
        + b"\x00"
        + operation_id.encode("utf-8")
    )
    return hmac.new(token.encode("utf-8"), msg, hashlib.sha256).digest()


def _recv_exact_into(sock: socket.socket, buf: bytearray | memoryview, size: int) -> None:
    view = memoryview(buf)[:size]
    received = 0
    while received < size:
        n = sock.recv_into(view[received:], size - received)
        if n <= 0:
            raise BinaryTransferError("connection_closed", "peer closed binary stream unexpectedly")
        received += n


def _recv_exact(sock: socket.socket, size: int) -> bytes:
    if size == 0:
        return b""
    buf = bytearray(size)
    _recv_exact_into(sock, buf, size)
    return bytes(buf)


def _send_frame(sock: socket.socket, opcode: int, payload: bytes | memoryview = b"",
                *, stream_id: int = 0, flags: int = 0) -> None:
    hdr = _FRAME_HDR.pack(TXF2_MAGIC, opcode, flags, stream_id, len(payload))
    sock.sendall(hdr)
    if payload:
        sock.sendall(payload)


def _send_json(sock: socket.socket, opcode: int, data: dict[str, Any], *, stream_id: int = 0) -> None:
    _send_frame(sock, opcode, json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8"),
                stream_id=stream_id)


def _recv_frame_header(sock: socket.socket) -> tuple[int, int, int, int]:
    raw = _recv_exact(sock, _FRAME_HDR.size)
    magic, opcode, flags, stream_id, length = _FRAME_HDR.unpack(raw)
    if magic != TXF2_MAGIC:
        raise BinaryTransferError("bad_magic", "invalid TXF2 frame header")
    limit = MAX_DATA_FRAME if opcode == OP_DATA_CHUNK else MAX_CONTROL_FRAME
    if length > limit:
        raise BinaryTransferError("frame_too_large", f"frame length {length} exceeds limit {limit}")
    return opcode, flags, stream_id, length


def _recv_frame_bytes(sock: socket.socket) -> tuple[int, int, int, bytes]:
    opcode, flags, stream_id, length = _recv_frame_header(sock)
    payload = _recv_exact(sock, length)
    return opcode, flags, stream_id, payload


def _parse_json_error(payload: bytes) -> BinaryTransferError:
    try:
        obj = json.loads(payload.decode("utf-8"))
        return BinaryTransferError(str(obj.get("code") or "remote_error"), str(obj.get("message") or "transfer failed"))
    except (ValueError, UnicodeDecodeError):
        return BinaryTransferError("remote_error", "binary transfer failed")


class BinaryTransferServer:
    """Thread-per-connection TXF2 binary stream server backed by FsService."""

    def __init__(
        self,
        fs: Any,
        *,
        device_id: str,
        token: str,
        host: str = "127.0.0.1",
        port: int = 0,
        allowed: tuple[str, ...] = ("127.0.0.0/8", "::1/128"),
        ssl_context: ssl.SSLContext | None = None,
        grant_authorizer: GrantAuthorizer | None = None,
        on_write_started: WriteStartedHook | None = None,
        chunk_size: int = DEFAULT_CHUNK_SIZE,
    ) -> None:
        self.fs = fs
        self.device_id = str(device_id)
        self.token = str(token)
        self.host = host
        self.port = int(port)
        self.allowed = tuple(ipaddress.ip_network(net, strict=False) for net in allowed)
        self.ssl_context = ssl_context
        self.grant_authorizer = grant_authorizer
        self.on_write_started = on_write_started
        self.chunk_size = max(64 * 1024, min(MAX_DATA_FRAME, int(chunk_size)))
        self._sock: socket.socket | None = None
        self._thread: threading.Thread | None = None
        self._stop_event = threading.Event()
        self._conn_threads: set[threading.Thread] = set()
        self._conn_guard = threading.Lock()

    def _peer_allowed(self, peer_ip: str) -> bool:
        try:
            addr = ipaddress.ip_address(peer_ip.split("%", 1)[0])
        except ValueError:
            return False
        return any(addr in net for net in self.allowed)

    def start(self) -> int:
        if self._thread is not None and self._thread.is_alive():
            return self.port
        self._stop_event.clear()
        family = socket.AF_INET6 if ":" in self.host else socket.AF_INET
        sock = socket.socket(family, socket.SOCK_STREAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((self.host, self.port))
        sock.listen(128)
        sock.settimeout(0.25)
        self.port = int(sock.getsockname()[1])
        self._sock = sock
        self._thread = threading.Thread(target=self._accept_loop, name="tether-txf2-server", daemon=True)
        self._thread.start()
        return self.port

    def _accept_loop(self) -> None:
        sock = self._sock
        if sock is None:
            return
        while not self._stop_event.is_set():
            try:
                client, addr = sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            if not self._peer_allowed(addr[0]):
                client.close()
                continue
            t = threading.Thread(target=self._handle_client, args=(client,), name="tether-txf2-conn", daemon=True)
            with self._conn_guard:
                self._conn_threads.add(t)
            t.start()

    def _handle_client(self, raw_sock: socket.socket) -> None:
        conn: socket.socket = raw_sock
        try:
            _tune_socket(conn)
            conn.settimeout(30.0)
            if self.ssl_context is not None:
                conn = self.ssl_context.wrap_socket(conn, server_side=True)
            auth_ctx = self._authenticate(conn)
            buf = bytearray(self.chunk_size)
            while not self._stop_event.is_set():
                try:
                    opcode, _flags, stream_id, length = _recv_frame_header(conn)
                except BinaryTransferError as exc:
                    if exc.code == "connection_closed":
                        break
                    raise
                if opcode == OP_PING:
                    payload = _recv_exact(conn, length)
                    _send_frame(conn, OP_PONG, payload, stream_id=stream_id)
                elif opcode == OP_PUT_INIT:
                    payload = _recv_exact(conn, length)
                    if not self._handle_put(conn, auth_ctx, payload, buf, stream_id):
                        break
                elif opcode == OP_GET_INIT:
                    payload = _recv_exact(conn, length)
                    if not self._handle_get(conn, auth_ctx, payload, buf, stream_id):
                        break
                else:
                    _recv_exact(conn, length)
                    _send_json(conn, OP_ERROR, {"code": "unsupported_op", "message": "unsupported TXF2 opcode"},
                               stream_id=stream_id)
        except (BinaryTransferError, Exception) as exc:
            if isinstance(exc, (OSError, ssl.SSLError, ValueError)):
                pass
            else:
                try:
                    _send_json(conn, OP_ERROR, {"code": getattr(exc, "code", "transfer_error"), "message": str(exc)})
                except OSError:
                    pass
        finally:
            try:
                conn.close()
            except OSError:
                pass
            with self._conn_guard:
                self._conn_threads.discard(threading.current_thread())

    def _authenticate(self, conn: socket.socket) -> dict[str, Any]:
        server_nonce = secrets.token_bytes(16)
        _send_json(
            conn,
            OP_HELLO_CHALLENGE,
            {
                "device_id": self.device_id,
                "nonce": server_nonce.hex(),
                "chunk_size": self.chunk_size,
            },
        )
        opcode, _flags, _sid, payload = _recv_frame_bytes(conn)
        if opcode != OP_AUTH_PROOF:
            raise BinaryTransferError("unauthorized", "expected TXF2 auth proof")
        try:
            proof = json.loads(payload.decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as exc:
            raise BinaryTransferError("unauthorized", "malformed auth proof") from exc
        peer_device = str(proof.get("device_id") or "")
        operation_id = str(proof.get("operation_id") or "")
        try:
            client_nonce = bytes.fromhex(str(proof.get("nonce") or ""))
            client_mac = bytes.fromhex(str(proof.get("mac") or ""))
        except ValueError as exc:
            raise BinaryTransferError("unauthorized", "invalid auth nonce or mac") from exc
        if not peer_device or len(client_nonce) != 16 or len(client_mac) != 32:
            raise BinaryTransferError("unauthorized", "invalid auth parameters")
        expected_mac = _auth_digest(
            self.token, b"txf2-c2s|", server_nonce, client_nonce, peer_device, self.device_id, operation_id
        )
        if not hmac.compare_digest(client_mac, expected_mac):
            raise BinaryTransferError("unauthorized", "TXF2 token verification failed")
        server_mac = _auth_digest(
            self.token, b"txf2-s2c|", client_nonce, server_nonce, self.device_id, peer_device, operation_id
        )
        _send_json(conn, OP_AUTH_OK, {"device_id": self.device_id, "mac": server_mac.hex()})
        return {
            "peer_device_id": peer_device,
            "operation_id": operation_id,
            "grant_token": str(proof.get("grant_token") or ""),
        }

    def _authorize_op(self, auth_ctx: dict[str, Any], mode: str, path: str) -> None:
        if self.grant_authorizer is not None:
            self.grant_authorizer(auth_ctx, mode, path)

    def _handle_put(
        self,
        conn: socket.socket,
        auth_ctx: dict[str, Any],
        payload: bytes,
        buf: bytearray,
        stream_id: int,
    ) -> bool:
        try:
            meta = json.loads(payload.decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as exc:
            _send_json(conn, OP_ERROR, {"code": "bad_args", "message": "invalid PUT_INIT metadata"}, stream_id=stream_id)
            return True
        path = str(meta.get("path") or "")
        transfer_id = str(meta.get("transfer_id") or "")
        total = meta.get("total")
        overwrite = bool(meta.get("overwrite"))
        expected_version = meta.get("expected_version")
        if type(total) is not int or total < 0:
            _send_json(conn, OP_ERROR, {"code": "bad_args", "message": "total must be a non-negative integer"}, stream_id=stream_id)
            return True
        try:
            self._authorize_op(auth_ctx, "write", path)
            if self.on_write_started is not None:
                self.on_write_started(auth_ctx.get("operation_id") or "", path)
            writer = self.fs.open_write_stream(
                path,
                transfer_id,
                total,
                overwrite,
                expected_version=expected_version,
                discard_on_abort=True,
            )
        except Exception as exc:
            _send_json(conn, OP_ERROR, {"code": getattr(exc, "code", "transfer_error"), "message": str(exc)}, stream_id=stream_id)
            return True
        received = 0
        digest = hashlib.sha256()
        started_at = time.monotonic()
        try:
            _send_json(conn, OP_PUT_READY, {"chunk_size": self.chunk_size}, stream_id=stream_id)
            while True:
                op, _flags, _sid, length = _recv_frame_header(conn)
                if op == OP_DATA_CHUNK:
                    if length > len(buf):
                        buf = bytearray(length)
                    _recv_exact_into(conn, buf, length)
                    received += length
                    if received > total:
                        raise BinaryTransferError("offset_mismatch", "received bytes exceed declared total")
                    if length:
                        view = memoryview(buf)[:length]
                        digest.update(view)
                        writer.write(view)
                elif op == OP_PUT_FIN:
                    fin_payload = _recv_exact(conn, length)
                    if len(fin_payload) != 32:
                        raise BinaryTransferError("bad_args", "PUT_FIN requires 32-byte SHA-256 digest")
                    if received != total:
                        raise BinaryTransferError("offset_mismatch", "incomplete binary stream")
                    if not hmac.compare_digest(digest.digest(), fin_payload):
                        raise BinaryTransferError("sha256_mismatch", "streaming SHA-256 verification failed")
                    try:
                        with PUBLISH_LOCKS.lock(writer.path):
                            result = writer.finish()
                    except Exception as exc:
                        writer.abort()
                        _send_json(conn, OP_ERROR, {"code": getattr(exc, "code", "transfer_error"), "message": str(exc)}, stream_id=stream_id)
                        return True
                    elapsed = max(0.0001, time.monotonic() - started_at)
                    result["sha256"] = digest.hexdigest()
                    result["bytes_per_second"] = int(total / elapsed)
                    _send_json(conn, OP_PUT_DONE, {"ok": True, "value": result}, stream_id=stream_id)
                    return True
                else:
                    _recv_exact(conn, length)
                    raise BinaryTransferError("protocol_error", f"unexpected opcode {op} during PUT")
        except Exception:
            writer.abort()
            raise

    def _handle_get(
        self,
        conn: socket.socket,
        auth_ctx: dict[str, Any],
        payload: bytes,
        buf: bytearray,
        stream_id: int,
    ) -> bool:
        try:
            meta = json.loads(payload.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            _send_json(conn, OP_ERROR, {"code": "bad_args", "message": "invalid GET_INIT metadata"}, stream_id=stream_id)
            return True
        raw_path = str(meta.get("path") or "")
        offset = int(meta.get("offset") or 0)
        limit = int(meta.get("limit") or 0)
        if offset < 0 or limit < 0:
            _send_json(conn, OP_ERROR, {"code": "bad_args", "message": "offset and limit must be non-negative"}, stream_id=stream_id)
            return True
        try:
            self._authorize_op(auth_ctx, "read", raw_path)
            file_path = self.fs._resolve(raw_path)
            self.fs._read_guard(file_path)
            if not file_path.is_file():
                raise BinaryTransferError("not_file", "not a file")
            st = file_path.stat()
            if offset > st.st_size:
                raise BinaryTransferError("bad_args", "offset exceeds file size")
        except Exception as exc:
            _send_json(conn, OP_ERROR, {"code": getattr(exc, "code", "transfer_error"), "message": str(exc)}, stream_id=stream_id)
            return True
        length = (st.st_size - offset) if limit == 0 else min(limit, st.st_size - offset)
        _send_json(
            conn,
            OP_GET_META,
            {"path": str(file_path), "size": st.st_size, "offset": offset, "length": length, "mtime": st.st_mtime},
            stream_id=stream_id,
        )
        digest = hashlib.sha256()
        remaining = length
        view = memoryview(buf)
        with file_path.open("rb") as fh:
            if offset:
                fh.seek(offset)
            while remaining > 0:
                to_read = min(len(buf), remaining)
                read_n = fh.readinto(view[:to_read])
                if not read_n:
                    raise BinaryTransferError("unexpected_eof", "source file truncated during read")
                chunk_view = view[:read_n]
                digest.update(chunk_view)
                _send_frame(conn, OP_DATA_CHUNK, chunk_view, stream_id=stream_id)
                remaining -= read_n
        _send_frame(conn, OP_GET_DONE, digest.digest(), stream_id=stream_id)
        return True

    def stop(self) -> None:
        self._stop_event.set()
        sock, self._sock = self._sock, None
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass
        thread, self._thread = self._thread, None
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=2.0)
        with self._conn_guard:
            threads = list(self._conn_threads)
        for t in threads:
            if t is not threading.current_thread():
                t.join(timeout=1.0)


class BinaryTransferClient:
    """Zero-base64, O(1)-memory TXF2 streaming client."""

    def __init__(
        self,
        host: str,
        port: int,
        *,
        device_id: str,
        target_device_id: str,
        token: str,
        operation_id: str = "",
        grant_token: str = "",
        timeout: float = 15.0,
        chunk_size: int = DEFAULT_CHUNK_SIZE,
        ssl_context: ssl.SSLContext | None = None,
        socks_proxy: tuple[str, int] | None = None,
    ) -> None:
        self.host = host
        self.port = int(port)
        self.device_id = str(device_id)
        self.target_device_id = str(target_device_id)
        self.token = str(token)
        self.operation_id = str(operation_id)
        self.grant_token = str(grant_token)
        self.timeout = timeout
        self.chunk_size = max(64 * 1024, min(MAX_DATA_FRAME, int(chunk_size)))
        self.ssl_context = ssl_context
        self.socks_proxy = socks_proxy
        self._sock: socket.socket | None = None
        self.negotiated_chunk_size = self.chunk_size

    def __enter__(self) -> "BinaryTransferClient":
        self.connect()
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def _dial(self) -> socket.socket:
        if self.socks_proxy is not None:
            proxy_host, proxy_port = self.socks_proxy
            sock = socket.create_connection((proxy_host, int(proxy_port)), timeout=self.timeout)
            sock.sendall(b"\x05\x01\x00")
            if _recv_exact(sock, 2) != b"\x05\x00":
                sock.close()
                raise BinaryTransferError("socks_auth_failed", "SOCKS5 proxy rejected no-auth")
            ip_obj = ipaddress.ip_address(self.host.split("%", 1)[0])
            atyp = b"\x01" if ip_obj.version == 4 else b"\x04"
            sock.sendall(b"\x05\x01\x00" + atyp + ip_obj.packed + self.port.to_bytes(2, "big"))
            head = _recv_exact(sock, 4)
            if head[1] != 0:
                sock.close()
                raise BinaryTransferError("socks_connect_failed", f"SOCKS5 connect error {head[1]}")
            if head[3] == 1:
                _recv_exact(sock, 6)
            elif head[3] == 4:
                _recv_exact(sock, 18)
            elif head[3] == 3:
                ln = _recv_exact(sock, 1)[0]
                _recv_exact(sock, ln + 2)
        else:
            sock = socket.create_connection((self.host, self.port), timeout=self.timeout)
        _tune_socket(sock)
        if self.ssl_context is not None:
            sock = self.ssl_context.wrap_socket(sock, server_hostname=self.host)
        return sock

    def connect(self) -> None:
        if self._sock is not None:
            return
        sock = self._dial()
        try:
            op, _flags, _sid, payload = _recv_frame_bytes(sock)
            if op == OP_ERROR:
                raise _parse_json_error(payload)
            if op != OP_HELLO_CHALLENGE:
                raise BinaryTransferError("protocol_error", "expected HELLO_CHALLENGE")
            chal = json.loads(payload.decode("utf-8"))
            peer_id = str(chal.get("device_id") or "")
            if self.target_device_id and peer_id != self.target_device_id:
                raise BinaryTransferError("peer_mismatch", f"unexpected peer device {peer_id}")
            server_nonce = bytes.fromhex(str(chal.get("nonce") or ""))
            if len(server_nonce) != 16:
                raise BinaryTransferError("protocol_error", "invalid server nonce")
            client_nonce = secrets.token_bytes(16)
            client_mac = _auth_digest(
                self.token, b"txf2-c2s|", server_nonce, client_nonce, self.device_id, peer_id, self.operation_id
            )
            _send_json(
                sock,
                OP_AUTH_PROOF,
                {
                    "device_id": self.device_id,
                    "operation_id": self.operation_id,
                    "grant_token": self.grant_token,
                    "nonce": client_nonce.hex(),
                    "mac": client_mac.hex(),
                },
            )
            op2, _f2, _s2, payload2 = _recv_frame_bytes(sock)
            if op2 == OP_ERROR:
                raise _parse_json_error(payload2)
            if op2 != OP_AUTH_OK:
                raise BinaryTransferError("unauthorized", "expected AUTH_OK")
            ok_obj = json.loads(payload2.decode("utf-8"))
            server_mac = bytes.fromhex(str(ok_obj.get("mac") or ""))
            expected_server_mac = _auth_digest(
                self.token, b"txf2-s2c|", client_nonce, server_nonce, peer_id, self.device_id, self.operation_id
            )
            if not hmac.compare_digest(server_mac, expected_server_mac):
                raise BinaryTransferError("unauthorized", "server proof verification failed")
            server_chunk = int(chal.get("chunk_size") or self.chunk_size)
            self.negotiated_chunk_size = max(64 * 1024, min(self.chunk_size, server_chunk))
            self._sock = sock
        except Exception:
            sock.close()
            raise

    def ping_rtt_ms(self) -> float:
        self.connect()
        assert self._sock is not None
        nonce = secrets.token_bytes(16)
        t0 = time.perf_counter_ns()
        _send_frame(self._sock, OP_PING, nonce)
        op, _flags, _sid, payload = _recv_frame_bytes(self._sock)
        t1 = time.perf_counter_ns()
        if op == OP_ERROR:
            raise _parse_json_error(payload)
        if op != OP_PONG or payload != nonce:
            raise BinaryTransferError("protocol_error", "unexpected PONG payload")
        return (t1 - t0) / 1_000_000.0

    def put_file(
        self,
        local_path: str | Path,
        remote_path: str,
        *,
        transfer_id: str | None = None,
        overwrite: bool = False,
        expected_version: str | None = None,
    ) -> dict[str, Any]:
        self.connect()
        assert self._sock is not None
        src = Path(local_path)
        total = src.stat().st_size
        tid = transfer_id or secrets.token_hex(16)
        _send_json(
            self._sock,
            OP_PUT_INIT,
            {
                "path": remote_path,
                "transfer_id": tid,
                "total": total,
                "overwrite": bool(overwrite),
                "expected_version": expected_version,
            },
        )
        op, _f, _s, payload = _recv_frame_bytes(self._sock)
        if op == OP_ERROR:
            raise _parse_json_error(payload)
        if op != OP_PUT_READY:
            raise BinaryTransferError("protocol_error", "expected PUT_READY")
        buf = bytearray(self.negotiated_chunk_size)
        view = memoryview(buf)
        digest = hashlib.sha256()
        sent = 0
        with src.open("rb") as fh:
            while sent < total:
                read_n = fh.readinto(view)
                if not read_n:
                    raise BinaryTransferError("unexpected_eof", "local file shrunk while streaming")
                chunk_view = view[:read_n]
                digest.update(chunk_view)
                _send_frame(self._sock, OP_DATA_CHUNK, chunk_view)
                sent += read_n
        _send_frame(self._sock, OP_PUT_FIN, digest.digest())
        op2, _f2, _s2, done_payload = _recv_frame_bytes(self._sock)
        if op2 == OP_ERROR:
            raise _parse_json_error(done_payload)
        if op2 != OP_PUT_DONE:
            raise BinaryTransferError("protocol_error", "expected PUT_DONE")
        res = json.loads(done_payload.decode("utf-8"))
        return dict(res.get("value") or {})

    def get_file(
        self,
        remote_path: str,
        local_path: str | Path,
        *,
        offset: int = 0,
        limit: int = 0,
        expected_sha256: str | None = None,
        progress_cb: Callable[[int, int], None] | None = None,
        cancel_check: Callable[[], bool] | None = None,
    ) -> dict[str, Any]:
        self.connect()
        assert self._sock is not None
        _send_json(self._sock, OP_GET_INIT, {"path": remote_path, "offset": offset, "limit": limit})
        op, _f, _s, payload = _recv_frame_bytes(self._sock)
        if op == OP_ERROR:
            raise _parse_json_error(payload)
        if op != OP_GET_META:
            raise BinaryTransferError("protocol_error", "expected GET_META")
        meta = json.loads(payload.decode("utf-8"))
        length = int(meta["length"])
        dst = Path(local_path)
        dst.parent.mkdir(parents=True, exist_ok=True)
        buf = bytearray(self.negotiated_chunk_size)
        digest = hashlib.sha256()
        received = 0
        with dst.open("wb") as out:
            while True:
                if cancel_check is not None and cancel_check():
                    raise BinaryTransferError("cancelled", "transfer was cancelled")
                fop, _ff, _fs, flen = _recv_frame_header(self._sock)
                if fop == OP_DATA_CHUNK:
                    if flen > len(buf):
                        buf = bytearray(flen)
                    _recv_exact_into(self._sock, buf, flen)
                    chunk_view = memoryview(buf)[:flen]
                    digest.update(chunk_view)
                    out.write(chunk_view)
                    received += flen
                    if progress_cb is not None:
                        progress_cb(received, length)
                elif fop == OP_GET_DONE:
                    done_digest = _recv_exact(self._sock, flen)
                    if len(done_digest) != 32:
                        raise BinaryTransferError("protocol_error", "invalid GET_DONE digest")
                    if received != length:
                        raise BinaryTransferError("offset_mismatch", "received length mismatch")
                    if not hmac.compare_digest(digest.digest(), done_digest):
                        raise BinaryTransferError("sha256_mismatch", "streamed SHA-256 verification failed")
                    actual_hex = digest.hexdigest()
                    if expected_sha256 and not hmac.compare_digest(actual_hex, expected_sha256.lower()):
                        raise BinaryTransferError("sha256_mismatch", "expected SHA-256 mismatch")
                    out.flush()
                    os.fsync(out.fileno())
                    return {**meta, "bytes": received, "sha256": actual_hex}
                elif fop == OP_ERROR:
                    err_payload = _recv_exact(self._sock, flen)
                    raise _parse_json_error(err_payload)
                else:
                    _recv_exact(self._sock, flen)
                    raise BinaryTransferError("protocol_error", f"unexpected opcode {fop} during GET")

    def close(self) -> None:
        sock, self._sock = self._sock, None
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass
