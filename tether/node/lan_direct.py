"""Authenticated LAN Disco candidate discovery and RTT probing for Track 2."""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import os
import secrets
import selectors
import socket
import struct
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from typing import Any, Callable, Iterable

import psutil

DISCO_MAGIC = b"TETHDSC1"
DISCO_DOMAIN = b"tether-disco-v1\x00"
MSG_PING = 1
MSG_PONG = 2
FLAG_HMAC_SHA256 = 0x01

CAP_HTTP_STREAM = 1 << 0
CAP_BIN_XFER_V2 = 1 << 1

_HEADER_STRUCT = struct.Struct("!8sBBHI16sQBB")
_MAC_SIZE = 32
_MAX_ID_LEN = 64

_VIRTUAL_IFACE_HINTS = (
    "vethernet",
    "wsl",
    "docker",
    "hyper-v",
    "vmware",
    "virtualbox",
    "vbox",
    "tailscale",
    "zerotier",
    "wintun",
    "utun",
    "tun",
    "tap",
    "et_",
    "easytier",
    "loopback",
)
_MESH_VIP_NETS = (
    ipaddress.IPv4Network("10.240.0.0/12"),
    ipaddress.IPv4Network("10.224.0.0/12"),
    ipaddress.IPv4Network("10.144.0.0/24"),
)
_CGNAT_NET = ipaddress.IPv4Network("100.64.0.0/10")


@dataclass(frozen=True)
class CandidateEndpoint:
    host: str
    port: int = 0
    tcp_port: int = 0
    family: int = socket.AF_INET
    kind: str = "lan_private"
    interface: str = ""
    netmask: str = ""
    tier: int = 1


@dataclass(frozen=True)
class ProbeResult:
    candidate: CandidateEndpoint
    reachable: bool
    transport: str
    min_rtt_ms: float | None = None
    p50_rtt_ms: float | None = None
    p95_rtt_ms: float | None = None
    loss_rate: float = 1.0
    advertised_tcp_port: int = 0
    capabilities: int = 0
    path_kind: str = "lan_direct"
    error: str = ""


@dataclass(frozen=True)
class ProbeSummary:
    best: ProbeResult | None
    results: tuple[ProbeResult, ...]
    fallback_reason: str = ""


@dataclass(frozen=True)
class DiscoPacket:
    msg_type: int
    flags: int
    tcp_port: int
    capabilities: int
    nonce: bytes
    timestamp_ns: int
    sender_device_id: str
    target_device_id: str


def _derive_key(secret: str | bytes) -> bytes:
    raw = secret.encode("utf-8") if isinstance(secret, str) else bytes(secret)
    if not raw:
        raise ValueError("auth_key must not be empty")
    return hashlib.sha256(DISCO_DOMAIN + raw).digest()


def encode_disco_packet(
    *,
    msg_type: int,
    auth_key: str | bytes,
    sender_device_id: str,
    target_device_id: str = "",
    tcp_port: int = 0,
    capabilities: int = CAP_HTTP_STREAM | CAP_BIN_XFER_V2,
    nonce: bytes | None = None,
    timestamp_ns: int | None = None,
) -> bytes:
    if msg_type not in (MSG_PING, MSG_PONG):
        raise ValueError("unsupported disco msg_type")
    if not 0 <= tcp_port <= 65535:
        raise ValueError("tcp_port out of range")
    sender_bytes = sender_device_id.encode("utf-8")
    target_bytes = target_device_id.encode("utf-8")
    if not sender_bytes or len(sender_bytes) > _MAX_ID_LEN or len(target_bytes) > _MAX_ID_LEN:
        raise ValueError("device_id length invalid")
    tx_nonce = secrets.token_bytes(16) if nonce is None else bytes(nonce)
    if len(tx_nonce) != 16:
        raise ValueError("nonce must be 16 bytes")
    ts = time.time_ns() if timestamp_ns is None else int(timestamp_ns)
    body = (
        _HEADER_STRUCT.pack(
            DISCO_MAGIC,
            msg_type,
            FLAG_HMAC_SHA256,
            tcp_port,
            capabilities & 0xFFFFFFFF,
            tx_nonce,
            ts,
            len(sender_bytes),
            len(target_bytes),
        )
        + sender_bytes
        + target_bytes
    )
    mac = hmac.new(_derive_key(auth_key), DISCO_DOMAIN + body, hashlib.sha256).digest()
    return body + mac


def decode_disco_packet(raw: bytes, *, auth_key: str | bytes) -> DiscoPacket | None:
    min_len = _HEADER_STRUCT.size + _MAC_SIZE
    if len(raw) < min_len:
        return None
    body = raw[:-_MAC_SIZE]
    tag = raw[-_MAC_SIZE:]
    expected = hmac.new(_derive_key(auth_key), DISCO_DOMAIN + body, hashlib.sha256).digest()
    if not hmac.compare_digest(tag, expected):
        return None
    magic, msg_type, flags, tcp_port, capabilities, nonce, ts, s_len, t_len = _HEADER_STRUCT.unpack_from(body, 0)
    if magic != DISCO_MAGIC or msg_type not in (MSG_PING, MSG_PONG) or flags != FLAG_HMAC_SHA256:
        return None
    if len(body) != _HEADER_STRUCT.size + s_len + t_len:
        return None
    offset = _HEADER_STRUCT.size
    try:
        sender = body[offset:offset + s_len].decode("utf-8")
        target = body[offset + s_len:].decode("utf-8")
    except UnicodeDecodeError:
        return None
    if not sender:
        return None
    return DiscoPacket(
        msg_type=msg_type,
        flags=flags,
        tcp_port=tcp_port,
        capabilities=capabilities,
        nonce=nonce,
        timestamp_ns=ts,
        sender_device_id=sender,
        target_device_id=target,
    )


class _ReplayCache:
    def __init__(self, *, ttl_seconds: float = 60.0, max_entries: int = 4096) -> None:
        self.ttl_seconds = ttl_seconds
        self.max_entries = max_entries
        self._guard = threading.Lock()
        self._seen: dict[tuple[str, bytes], float] = {}

    def accept(self, sender_id: str, nonce: bytes, now: float | None = None) -> bool:
        ts = time.monotonic() if now is None else now
        key = (sender_id, nonce)
        with self._guard:
            cutoff = ts - self.ttl_seconds
            if len(self._seen) >= self.max_entries:
                expired = [k for k, seen_at in self._seen.items() if seen_at < cutoff]
                for k in expired:
                    self._seen.pop(k, None)
                while len(self._seen) >= self.max_entries:
                    self._seen.pop(next(iter(self._seen)))
            prev = self._seen.get(key)
            if prev is not None and prev >= cutoff:
                return False
            self._seen[key] = ts
            return True


def _is_virtual_iface(name: str) -> bool:
    lowered = name.lower()
    return any(hint in lowered for hint in _VIRTUAL_IFACE_HINTS)


def _classify_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address, iface: str) -> tuple[str, int]:
    if ip_obj.is_loopback:
        return "loopback", 4
    if isinstance(ip_obj, ipaddress.IPv4Address):
        if any(ip_obj in net for net in _MESH_VIP_NETS):
            return "mesh_vip", 3
        if ip_obj in _CGNAT_NET or _is_virtual_iface(iface):
            return "lan_virtual", 2
        if ip_obj.is_private:
            return "lan_physical", 0
        return "public_ipv4", 3
    if _is_virtual_iface(iface):
        return "lan_virtual", 2
    if ip_obj.is_private:
        return "lan_ipv6", 1
    return "public_ipv6", 3


def collect_lan_candidates(
    *,
    disco_port: int = 0,
    tcp_port: int = 0,
    include_ipv6: bool = True,
    include_loopback: bool = False,
) -> list[CandidateEndpoint]:
    """Enumerate active local unicast IP candidates prioritized by physical LAN first."""
    try:
        interfaces = psutil.net_if_addrs()
    except (psutil.Error, OSError):
        return []
    try:
        stats = psutil.net_if_stats()
    except (psutil.Error, OSError):
        stats = {}

    seen: set[tuple[str, int]] = set()
    candidates: list[CandidateEndpoint] = []
    for iface, addrs in interfaces.items():
        if stats and iface in stats and not getattr(stats[iface], "isup", True):
            continue
        for addr in addrs:
            family = getattr(addr, "family", None)
            if family not in (socket.AF_INET, socket.AF_INET6):
                continue
            if family == socket.AF_INET6 and not include_ipv6:
                continue
            raw_ip = str(getattr(addr, "address", "") or "").split("%", 1)[0].strip()
            if not raw_ip:
                continue
            try:
                ip_obj = ipaddress.ip_address(raw_ip)
            except ValueError:
                continue
            if ip_obj.is_unspecified or ip_obj.is_multicast or ip_obj.is_link_local:
                continue
            if ip_obj.is_loopback and not include_loopback:
                continue
            key = (str(ip_obj), int(family))
            if key in seen:
                continue
            seen.add(key)
            kind, tier = _classify_ip(ip_obj, iface)
            candidates.append(
                CandidateEndpoint(
                    host=str(ip_obj),
                    port=disco_port,
                    tcp_port=tcp_port,
                    family=int(family),
                    kind=kind,
                    interface=iface,
                    netmask=str(getattr(addr, "netmask", "") or ""),
                    tier=tier,
                )
            )
    candidates.sort(key=lambda c: (c.tier, c.family != socket.AF_INET, c.interface.lower(), c.host))
    return candidates


def rank_remote_candidates(
    remote_candidates: Iterable[CandidateEndpoint | dict[str, Any]],
    local_candidates: Iterable[CandidateEndpoint] | None = None,
) -> list[CandidateEndpoint]:
    """Sort remote endpoints: same-subnet physical LAN > other private LAN > IPv6 > mesh VIP > loopback."""
    locals_list = list(local_candidates) if local_candidates is not None else collect_lan_candidates(include_loopback=True)
    local_nets: list[ipaddress.IPv4Network] = []
    for item in locals_list:
        if item.family == socket.AF_INET and item.netmask and item.tier <= 2:
            try:
                local_nets.append(ipaddress.IPv4Network(f"{item.host}/{item.netmask}", strict=False))
            except ValueError:
                pass

    normalized: list[tuple[tuple[int, int, str], CandidateEndpoint]] = []
    seen: set[tuple[str, int, int]] = set()
    for raw in remote_candidates:
        if isinstance(raw, CandidateEndpoint):
            ep = raw
        elif isinstance(raw, dict):
            host = str(raw.get("host") or "").strip()
            if not host:
                continue
            try:
                ip_obj = ipaddress.ip_address(host)
            except ValueError:
                continue
            family = int(raw.get("family") or (socket.AF_INET6 if ip_obj.version == 6 else socket.AF_INET))
            kind, base_tier = _classify_ip(ip_obj, str(raw.get("interface") or ""))
            tier = int(raw.get("tier")) if isinstance(raw.get("tier"), int) else base_tier
            ep = CandidateEndpoint(
                host=str(ip_obj),
                port=int(raw.get("port") or 0),
                tcp_port=int(raw.get("tcp_port") or 0),
                family=family,
                kind=str(raw.get("kind") or kind),
                interface=str(raw.get("interface") or ""),
                netmask=str(raw.get("netmask") or ""),
                tier=tier,
            )
        else:
            continue

        dedup_key = (ep.host, ep.port, ep.tcp_port)
        if dedup_key in seen:
            continue
        seen.add(dedup_key)

        same_subnet_bonus = 1
        effective_tier = ep.tier
        try:
            ip_obj = ipaddress.ip_address(ep.host)
            if isinstance(ip_obj, ipaddress.IPv4Address) and any(ip_obj in net for net in local_nets):
                same_subnet_bonus = 0
                if ep.kind in ("lan_physical", "lan_private"):
                    effective_tier = 0
        except ValueError:
            pass
        normalized.append(((same_subnet_bonus, effective_tier, ep.host), ep))

    normalized.sort(key=lambda item: item[0])
    return [item[1] for item in normalized]


class LanDiscoResponder:
    """UDP authenticated Disco PING/PONG responder advertising the direct TCP transfer port."""

    def __init__(
        self,
        *,
        device_id: str,
        auth_key: str | bytes,
        advertised_tcp_port: int | Callable[[], int] = 0,
        host: str = "0.0.0.0",
        port: int = 0,
        capabilities: int = CAP_HTTP_STREAM | CAP_BIN_XFER_V2,
        max_skew_ns: int = 30_000_000_000,
    ) -> None:
        self.device_id = str(device_id)
        self.auth_key = auth_key
        self._advertised_tcp_port = advertised_tcp_port
        self.host = host
        self.port = int(port)
        self.capabilities = capabilities
        self.max_skew_ns = max_skew_ns
        self._replay = _ReplayCache()
        self._sock: socket.socket | None = None
        self._thread: threading.Thread | None = None
        self._stop_event = threading.Event()

    def _current_tcp_port(self) -> int:
        value = self._advertised_tcp_port() if callable(self._advertised_tcp_port) else self._advertised_tcp_port
        return int(value or 0)

    def start(self) -> int:
        if self._thread is not None and self._thread.is_alive():
            return self.port
        self._stop_event.clear()
        family = socket.AF_INET6 if ":" in self.host else socket.AF_INET
        sock = socket.socket(family, socket.SOCK_DGRAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((self.host, self.port))
        sock.settimeout(0.25)
        self.port = int(sock.getsockname()[1])
        self._sock = sock
        self._thread = threading.Thread(target=self._serve, name="tether-lan-disco", daemon=True)
        self._thread.start()
        return self.port

    def _serve(self) -> None:
        sock = self._sock
        if sock is None:
            return
        while not self._stop_event.is_set():
            try:
                data, addr = sock.recvfrom(2048)
            except socket.timeout:
                continue
            except OSError:
                break
            pkt = decode_disco_packet(data, auth_key=self.auth_key)
            if pkt is None or pkt.msg_type != MSG_PING:
                continue
            if pkt.target_device_id and pkt.target_device_id != self.device_id:
                continue
            if self.max_skew_ns > 0 and abs(time.time_ns() - pkt.timestamp_ns) > self.max_skew_ns:
                continue
            if not self._replay.accept(pkt.sender_device_id, pkt.nonce):
                continue
            try:
                reply = encode_disco_packet(
                    msg_type=MSG_PONG,
                    auth_key=self.auth_key,
                    sender_device_id=self.device_id,
                    target_device_id=pkt.sender_device_id,
                    tcp_port=self._current_tcp_port(),
                    capabilities=self.capabilities,
                    nonce=pkt.nonce,
                    timestamp_ns=pkt.timestamp_ns,
                )
                sock.sendto(reply, addr)
            except OSError:
                continue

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


def _percentile(sorted_vals: list[float], pct: float) -> float:
    if not sorted_vals:
        return 0.0
    idx = min(len(sorted_vals) - 1, max(0, int(round((len(sorted_vals) - 1) * pct))))
    return sorted_vals[idx]


def _path_kind_for(candidate: CandidateEndpoint) -> str:
    if candidate.kind == "loopback":
        return "loopback"
    if candidate.kind in ("lan_physical", "lan_private", "lan_virtual", "lan_ipv6"):
        return "lan_direct"
    if candidate.kind == "mesh_vip":
        return "wan_p2p"
    return "lan_direct"


def _probe_one_udp(
    candidate: CandidateEndpoint,
    *,
    sender_device_id: str,
    target_device_id: str,
    auth_key: str | bytes,
    rounds: int,
    timeout: float,
) -> ProbeResult:
    if candidate.port <= 0:
        return ProbeResult(candidate=candidate, reachable=False, transport="udp", error="missing_disco_port")
    rtts_ms: list[float] = []
    advertised_port = candidate.tcp_port
    caps = 0
    last_error = "timeout"
    sock = socket.socket(candidate.family, socket.SOCK_DGRAM)
    try:
        sock.settimeout(timeout)
        for _ in range(max(1, rounds)):
            tx_nonce = secrets.token_bytes(16)
            pkt = encode_disco_packet(
                msg_type=MSG_PING,
                auth_key=auth_key,
                sender_device_id=sender_device_id,
                target_device_id=target_device_id,
                nonce=tx_nonce,
            )
            t0_ns = time.perf_counter_ns()
            sock.sendto(pkt, (candidate.host, candidate.port))
            deadline_ns = t0_ns + int(timeout * 1_000_000_000)
            matched = False
            while True:
                rem_ns = deadline_ns - time.perf_counter_ns()
                if rem_ns <= 0:
                    break
                sock.settimeout(rem_ns / 1_000_000_000)
                try:
                    raw, _ = sock.recvfrom(2048)
                except socket.timeout:
                    break
                t1_ns = time.perf_counter_ns()
                pong = decode_disco_packet(raw, auth_key=auth_key)
                if pong is None:
                    last_error = "auth_failed"
                    continue
                if pong.msg_type != MSG_PONG or pong.nonce != tx_nonce:
                    continue
                if pong.sender_device_id != target_device_id or pong.target_device_id not in ("", sender_device_id):
                    last_error = "peer_mismatch"
                    continue
                rtts_ms.append((t1_ns - t0_ns) / 1_000_000.0)
                if pong.tcp_port > 0:
                    advertised_port = pong.tcp_port
                caps = pong.capabilities
                matched = True
                break
            if not matched and last_error == "timeout":
                last_error = "udp_timeout"
    except OSError as exc:
        last_error = f"udp_os_error:{exc.errno or exc}"
    finally:
        sock.close()

    if not rtts_ms:
        return ProbeResult(
            candidate=candidate,
            reachable=False,
            transport="udp",
            loss_rate=1.0,
            path_kind=_path_kind_for(candidate),
            error=last_error,
        )
    rtts_ms.sort()
    return ProbeResult(
        candidate=candidate,
        reachable=True,
        transport="udp",
        min_rtt_ms=rtts_ms[0],
        p50_rtt_ms=_percentile(rtts_ms, 0.50),
        p95_rtt_ms=_percentile(rtts_ms, 0.95),
        loss_rate=1.0 - (len(rtts_ms) / max(1, rounds)),
        advertised_tcp_port=advertised_port,
        capabilities=caps,
        path_kind=_path_kind_for(candidate),
    )


def _probe_one_tcp(
    candidate: CandidateEndpoint,
    *,
    rounds: int,
    timeout: float,
) -> ProbeResult:
    port = candidate.tcp_port or candidate.port
    if port <= 0:
        return ProbeResult(candidate=candidate, reachable=False, transport="tcp", error="missing_tcp_port")
    rtts_ms: list[float] = []
    last_error = "tcp_timeout"
    for _ in range(max(1, rounds)):
        sock = socket.socket(candidate.family, socket.SOCK_STREAM)
        sock.settimeout(timeout)
        t0_ns = time.perf_counter_ns()
        try:
            sock.connect((candidate.host, port))
            rtts_ms.append((time.perf_counter_ns() - t0_ns) / 1_000_000.0)
        except OSError as exc:
            last_error = f"tcp_error:{exc.errno or exc}"
        finally:
            sock.close()
    if not rtts_ms:
        return ProbeResult(
            candidate=candidate,
            reachable=False,
            transport="tcp",
            loss_rate=1.0,
            path_kind=_path_kind_for(candidate),
            error=last_error,
        )
    rtts_ms.sort()
    return ProbeResult(
        candidate=candidate,
        reachable=True,
        transport="tcp",
        min_rtt_ms=rtts_ms[0],
        p50_rtt_ms=_percentile(rtts_ms, 0.50),
        p95_rtt_ms=_percentile(rtts_ms, 0.95),
        loss_rate=1.0 - (len(rtts_ms) / max(1, rounds)),
        advertised_tcp_port=port,
        path_kind=_path_kind_for(candidate),
    )


def probe_candidates(
    remote_candidates: Iterable[CandidateEndpoint | dict[str, Any]],
    *,
    sender_device_id: str,
    target_device_id: str,
    auth_key: str | bytes,
    local_candidates: Iterable[CandidateEndpoint] | None = None,
    rounds: int = 3,
    timeout: float = 0.35,
    tcp_fallback: bool = True,
) -> ProbeSummary:
    """Concurrently probe authenticated LAN UDP Disco candidates with optional TCP fallback."""
    ranked = rank_remote_candidates(remote_candidates, local_candidates)
    if not ranked:
        return ProbeSummary(best=None, results=(), fallback_reason="no_candidates")

    def probe_single(ep: CandidateEndpoint) -> ProbeResult:
        res = _probe_one_udp(
            ep,
            sender_device_id=sender_device_id,
            target_device_id=target_device_id,
            auth_key=auth_key,
            rounds=rounds,
            timeout=timeout,
        )
        if res.reachable:
            return res
        if tcp_fallback and ep.tcp_port > 0 and res.error != "auth_failed":
            tcp_res = _probe_one_tcp(ep, rounds=min(2, rounds), timeout=timeout)
            if tcp_res.reachable:
                return tcp_res
        return res

    results: list[ProbeResult] = []
    with ThreadPoolExecutor(max_workers=min(8, len(ranked))) as pool:
        futures = [pool.submit(probe_single, ep) for ep in ranked]
        for fut in as_completed(futures):
            results.append(fut.result())

    results.sort(
        key=lambda r: (
            not r.reachable,
            r.candidate.tier,
            r.loss_rate,
            r.p50_rtt_ms if r.p50_rtt_ms is not None else float("inf"),
        )
    )
    best = results[0] if results and results[0].reachable else None
    fallback_reason = ""
    if best is None:
        if any(r.error == "auth_failed" for r in results):
            fallback_reason = "auth_failed"
        else:
            fallback_reason = "lan_unreachable"
    return ProbeSummary(best=best, results=tuple(results), fallback_reason=fallback_reason)
