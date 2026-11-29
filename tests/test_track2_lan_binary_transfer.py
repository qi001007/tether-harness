from __future__ import annotations

import hashlib
import http.client
import json
import os
import shutil
import socket
import statistics
import threading
import time
import urllib.parse
import uuid
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from pathlib import Path

import pytest

from tether.node import direct_api as direct_api_mod
from tether.node import lan_direct as lan_direct_mod
from tether.node.binary_transfer import (
    BinaryTransferClient,
    BinaryTransferError,
    BinaryTransferServer,
)
from tether.node.direct_api import DirectApi, easy_tier_address
from tether.node.fs_service import FsService
from tether.node.lan_direct import (
    MSG_PING,
    LanDiscoResponder,
    collect_lan_candidates,
    decode_disco_packet,
    encode_disco_packet,
    probe_candidates,
    rank_remote_candidates,
)
from tether.node.transfer_jobs import RcloneJobs


@pytest.fixture
def work_root() -> Path:
    root = Path(__file__).resolve().parent.parent / ".scratch" / "track2" / f"pytest_{uuid.uuid4().hex[:8]}"
    root.mkdir(parents=True, exist_ok=True)
    try:
        yield root
    finally:
        shutil.rmtree(root, ignore_errors=True)


def _make_fs(base_path: Path, name: str = "node") -> tuple[FsService, Path]:
    ws = base_path / name / "ws"
    dd = base_path / name / "dd"
    ws.mkdir(parents=True, exist_ok=True)
    dd.mkdir(parents=True, exist_ok=True)
    fs = FsService(device=f"DEV-{name.upper()}", workspace=ws, data_dir=dd, workspaces_root=ws)
    return fs, ws


def test_collect_and_rank_lan_candidates_breaks_10_144_deadlock(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_addrs = {
        "以太网": [SimpleNamespace(family=socket.AF_INET, address="192.168.137.1", netmask="255.255.255.0")],
        "WLAN": [SimpleNamespace(family=socket.AF_INET, address="10.68.37.100", netmask="255.255.255.0")],
        "vEthernet (WSL)": [SimpleNamespace(family=socket.AF_INET, address="172.25.176.1", netmask="255.255.240.0")],
        "Tailscale": [SimpleNamespace(family=socket.AF_INET, address="100.112.233.102", netmask="255.192.0.0")],
        "EasyTier": [SimpleNamespace(family=socket.AF_INET, address="10.240.0.1", netmask="255.255.255.0")],
        "LinkLocal": [SimpleNamespace(family=socket.AF_INET, address="169.254.1.2", netmask="255.255.0.0")],
        "DownNIC": [SimpleNamespace(family=socket.AF_INET, address="192.168.99.5", netmask="255.255.255.0")],
    }
    fake_stats = {
        "以太网": SimpleNamespace(isup=True),
        "WLAN": SimpleNamespace(isup=True),
        "vEthernet (WSL)": SimpleNamespace(isup=True),
        "Tailscale": SimpleNamespace(isup=True),
        "EasyTier": SimpleNamespace(isup=True),
        "LinkLocal": SimpleNamespace(isup=True),
        "DownNIC": SimpleNamespace(isup=False),
    }
    monkeypatch.setattr(lan_direct_mod.psutil, "net_if_addrs", lambda: fake_addrs)
    monkeypatch.setattr(lan_direct_mod.psutil, "net_if_stats", lambda: fake_stats)
    monkeypatch.setattr(direct_api_mod.psutil, "net_if_addrs", lambda: fake_addrs)

    assert easy_tier_address() == "10.240.0.1"
    locals_list = collect_lan_candidates(include_ipv6=False)
    hosts = [c.host for c in locals_list]
    assert "169.254.1.2" not in hosts
    assert "192.168.99.5" not in hosts
    assert hosts[:2] == ["10.68.37.100", "192.168.137.1"] or set(hosts[:2]) == {"10.68.37.100", "192.168.137.1"}
    assert hosts.index("192.168.137.1") < hosts.index("172.25.176.1") < hosts.index("10.240.0.1")

    ranked = rank_remote_candidates(
        [
            {"host": "10.240.0.2", "port": 18896, "tcp_port": 18897},
            {"host": "172.16.8.9", "port": 18896, "tcp_port": 18897},
            {"host": "192.168.137.74", "port": 18896, "tcp_port": 18897},
        ],
        local_candidates=locals_list,
    )
    assert [r.host for r in ranked] == ["192.168.137.74", "172.16.8.9", "10.240.0.2"]


def test_disco_auth_replay_and_rtt_probe() -> None:
    secret = "cluster-disco-secret-key"
    responder = LanDiscoResponder(
        device_id="PEER-LAN",
        auth_key=secret,
        advertised_tcp_port=19991,
        host="127.0.0.1",
        port=0,
    )
    disco_port = responder.start()
    try:
        # 1. Valid authenticated multi-round probe achieves sub-2ms loopback RTT
        summary = probe_candidates(
            [
                {"host": "127.0.0.1", "port": disco_port, "tcp_port": 19991, "kind": "lan_physical", "tier": 0},
                {"host": "127.0.0.1", "port": 1, "tcp_port": 0, "kind": "mesh_vip", "tier": 3},
            ],
            sender_device_id="LOCAL-PC",
            target_device_id="PEER-LAN",
            auth_key=secret,
            rounds=20,
            timeout=0.5,
            tcp_fallback=False,
        )
        assert summary.best is not None
        assert summary.best.reachable is True
        assert summary.best.transport == "udp"
        assert summary.best.advertised_tcp_port == 19991
        assert summary.best.loss_rate == 0.0
        assert summary.best.p50_rtt_ms is not None and summary.best.p50_rtt_ms <= 2.0

        # 2. Wrong auth key fails verification
        bad_summary = probe_candidates(
            [{"host": "127.0.0.1", "port": disco_port, "tcp_port": 19991}],
            sender_device_id="LOCAL-PC",
            target_device_id="PEER-LAN",
            auth_key="wrong-key",
            rounds=2,
            timeout=0.15,
            tcp_fallback=False,
        )
        assert bad_summary.best is None
        assert bad_summary.fallback_reason in ("lan_unreachable", "auth_failed")

        # 3. Replay packet with identical nonce is dropped by responder
        fixed_nonce = os.urandom(16)
        pkt = encode_disco_packet(
            msg_type=MSG_PING,
            auth_key=secret,
            sender_device_id="LOCAL-PC",
            target_device_id="PEER-LAN",
            nonce=fixed_nonce,
        )
        assert decode_disco_packet(pkt, auth_key="wrong") is None
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(0.3)
        try:
            sock.sendto(pkt, ("127.0.0.1", disco_port))
            first_reply, _ = sock.recvfrom(2048)
            assert decode_disco_packet(first_reply, auth_key=secret) is not None
            sock.sendto(pkt, ("127.0.0.1", disco_port))
            with pytest.raises(socket.timeout):
                sock.recvfrom(2048)
        finally:
            sock.close()
    finally:
        responder.stop()


def test_txf2_auth_streaming_sha256_and_concurrent_publish_lock(work_root: Path) -> None:
    src_fs, src_ws = _make_fs(work_root, "src")
    dst_fs, dst_ws = _make_fs(work_root, "dst")
    src_file = src_ws / "random_16m.bin"
    payload = os.urandom(16 * 1024 * 1024)
    src_file.write_bytes(payload)
    expected_sha = hashlib.sha256(payload).hexdigest()

    def authorizer(auth_ctx: dict, mode: str, path: str) -> None:
        if "forbidden" in path:
            raise BinaryTransferError("forbidden", "path outside grant scope")

    server = BinaryTransferServer(
        dst_fs,
        device_id="DST-NODE",
        token="txf2-secret",
        host="127.0.0.1",
        port=0,
        grant_authorizer=authorizer,
        chunk_size=512 * 1024,
    )
    port = server.start()
    try:
        # 1. Wrong token rejected
        with pytest.raises(BinaryTransferError) as bad_auth:
            with BinaryTransferClient("127.0.0.1", port, device_id="SRC-NODE", target_device_id="DST-NODE", token="bad"):
                pass
        assert bad_auth.value.code == "unauthorized"

        # 2. Grant authorizer blocks out-of-scope path
        with BinaryTransferClient("127.0.0.1", port, device_id="SRC-NODE", target_device_id="DST-NODE", token="txf2-secret") as cli:
            with pytest.raises(BinaryTransferError) as denied:
                cli.put_file(src_file, str(dst_ws / "forbidden.bin"), overwrite=True)
            assert denied.value.code == "forbidden"

            # 3. Streaming PUT + GET round-trip with exact SHA-256 verification
            dst_target = dst_ws / "uploaded_16m.bin"
            put_res = cli.put_file(src_file, str(dst_target), overwrite=False, expected_version="absent")
            assert put_res["sha256"] == expected_sha
            assert hashlib.sha256(dst_target.read_bytes()).hexdigest() == expected_sha

            roundtrip = src_ws / "downloaded_16m.bin"
            get_res = cli.get_file(str(dst_target), roundtrip, expected_sha256=expected_sha)
            assert get_res["bytes"] == len(payload)
            assert hashlib.sha256(roundtrip.read_bytes()).hexdigest() == expected_sha

        # 4. Concurrent PUT with expected_version="absent" must allow exactly 1 winner and reject the loser
        race_target = dst_ws / "race.bin"
        race_src = src_ws / "race_src.bin"
        race_src.write_bytes(os.urandom(2 * 1024 * 1024))

        def attempt(idx: int) -> str:
            with BinaryTransferClient("127.0.0.1", port, device_id=f"SRC-{idx}", target_device_id="DST-NODE", token="txf2-secret") as c:
                try:
                    c.put_file(race_src, str(race_target), expected_version="absent", overwrite=True)
                    return "ok"
                except BinaryTransferError as exc:
                    return exc.code

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = sorted(pool.map(attempt, (1, 2)))
        assert outcomes == ["conflict", "ok"]
    finally:
        server.stop()


def test_direct_api_zero_base64_and_streaming_endpoints(work_root: Path) -> None:
    fs, ws = _make_fs(work_root, "dapi")
    src = ws / "sample.bin"
    payload = os.urandom(4 * 1024 * 1024)
    src.write_bytes(payload)
    expected_sha = hashlib.sha256(payload).hexdigest()

    called_ops: list[str] = []

    def tracking_dispatch(op: str, args: dict) -> dict:
        called_ops.append(op)
        return fs.dispatch(op, args)

    api = DirectApi(
        tracking_dispatch,
        port=0,
        token="direct-tok",
        allowed=("127.0.0.0/8",),
        stream=fs,
        device_id="DEV-DAPI",
        enable_binary=True,
        enable_disco=True,
    )
    api.start()
    try:
        info = api.info()
        assert info["binary_port"] > 0
        assert info["disco_port"] > 0

        # /fs/read_raw & /fs/write_raw bypass dispatch("read"/"write_chunk") base64 path
        conn = http.client.HTTPConnection("127.0.0.1", api.port, timeout=10)
        conn.request("POST", "/fs/read_raw", body=json.dumps({"path": str(src), "offset": 0, "limit": len(payload)}),
                     headers={"Authorization": "Bearer direct-tok", "Content-Type": "application/json"})
        r = conn.getresponse()
        raw_bytes = r.read()
        assert r.status == 200
        assert hashlib.sha256(raw_bytes).hexdigest() == expected_sha

        out_raw = ws / "out_raw.bin"
        for off in range(0, len(payload), 1024 * 1024):
            blk = payload[off:off + 1024 * 1024]
            final = 1 if off + len(blk) == len(payload) else 0
            q = urllib.parse.urlencode({
                "path": str(out_raw), "transfer_id": "1111222233334444",
                "offset": off, "total": len(payload), "final": final, "overwrite": 1,
            })
            conn.request("POST", f"/fs/write_raw?{q}", body=blk, headers={"Authorization": "Bearer direct-tok"})
            wr = json.loads(conn.getresponse().read())
            assert wr["ok"] is True
        assert hashlib.sha256(out_raw.read_bytes()).hexdigest() == expected_sha
        assert "read" not in called_ops and "write_chunk" not in called_ops

        # /fs/read_stream streams directly from disk
        q_stream = urllib.parse.urlencode({"path": str(src), "offset": 1024, "limit": 2 * 1024 * 1024})
        conn.request("GET", f"/fs/read_stream?{q_stream}", headers={"Authorization": "Bearer direct-tok"})
        sr = conn.getresponse()
        streamed = sr.read()
        assert sr.status == 200
        assert len(streamed) == 2 * 1024 * 1024
        assert streamed == payload[1024:1024 + 2 * 1024 * 1024]
        conn.close()
    finally:
        api.stop()


def test_transfer_jobs_txf2_fast_path_and_pre_staging_fallback(work_root: Path) -> None:
    src_fs, src_ws = _make_fs(work_root, "jobsrc")
    dst_fs, dst_ws = _make_fs(work_root, "jobdst")
    blob = src_ws / "archive.bin"
    data = os.urandom(8 * 1024 * 1024)
    blob.write_bytes(data)
    sha = hashlib.sha256(data).hexdigest()

    src_srv = BinaryTransferServer(src_fs, device_id="DEV-JOBSRC", token="job-direct-tok", host="127.0.0.1", port=0)
    bin_port = src_srv.start()
    disco = LanDiscoResponder(device_id="DEV-JOBSRC", auth_key="job-direct-tok", advertised_tcp_port=bin_port, host="127.0.0.1", port=0)
    disco_port = disco.start()

    jobs = RcloneJobs(
        work_root / "jobs_store",
        target_id="DEV-JOBDST",
        resolver=dst_fs._resolve,
        read_guard=dst_fs._read_guard,
        write_guard=dst_fs._write_guard,
        binary="",
    )
    try:
        op_id = "op_txf2_fast_1"
        payload_args = {
            "operation_id": op_id,
            "executor_device_id": "DEV-JOBDST",
            "network_id": "net-1",
            "authorization_revision": "rev-1",
            "source": {"device_id": "DEV-JOBSRC", "path": str(src_ws)},
            "destination": {"device_id": "DEV-JOBDST", "path": str(dst_ws)},
            "items": [{"path": "archive.bin", "kind": "file"}],
            "mode": "copy",
            "conflict_policy": "fail",
        }
        prep = jobs.prepare(payload_args)
        assert prep["state"] == "authorizing"
        start_res = jobs.start({
            **payload_args,
            "_hub_authority": {
                "kind": "hub_transfer",
                "operation_id": op_id,
                "authorization_revision": "rev-1",
                "network_id": "net-1",
                "source_device_id": "DEV-JOBSRC",
                "executor_device_id": "DEV-JOBDST",
            },
            "source_grant": {
                "operation_id": op_id,
                "authorization_revision": "rev-1",
                "network_id": "net-1",
                "source_device_id": "DEV-JOBSRC",
                "executor_device_id": "DEV-JOBDST",
                "expires_at": int(time.time()) + 300,
                "endpoint": {"host": "10.240.0.2", "port": 20222, "host_key": "ssh-ed25519 AAAA", "username": "tether"},
                "source_fingerprints": [{"path": "archive.bin", "sha256": sha}],
                "direct_transfer": {
                    "source_device_id": "DEV-JOBSRC",
                    "token": "job-direct-tok",
                    "candidates": [{"host": "127.0.0.1", "port": disco_port, "tcp_port": bin_port, "kind": "loopback", "tier": 0}],
                },
            },
        })
        assert start_res["state"] in ("queued", "authorizing", "running", "completed")
        deadline = time.monotonic() + 15.0
        snap = jobs.status(op_id)
        while snap["state"] not in ("completed", "failed", "cancelled") and time.monotonic() < deadline:
            time.sleep(0.05)
            snap = jobs.status(op_id)
        assert snap["state"] == "completed", snap
        assert snap["engine"] == "tether-xfer/2"
        assert snap["path_kind"] == "loopback"
        assert snap["peer_rtt_ms"] is not None and snap["peer_rtt_ms"] <= 5.0
        assert snap["goodput_bps"] > 0
        assert snap["write_started"] is True
        assert snap["fallback_safe"] is False
        assert hashlib.sha256((dst_ws / "archive.bin").read_bytes()).hexdigest() == sha

        # Pre-staging failure (unreachable candidate, no rclone) leaves write_started=False & fallback_safe=True
        op_fail = "op_txf2_fallback_1"
        fail_args = {
            **payload_args,
            "operation_id": op_fail,
            "items": [{"path": "archive.bin", "destination_path": "archive_fallback.bin", "kind": "file"}],
        }
        jobs.prepare(fail_args)
        jobs.start({
            **fail_args,
            "_hub_authority": {
                "kind": "hub_transfer",
                "operation_id": op_fail,
                "authorization_revision": "rev-1",
                "network_id": "net-1",
                "source_device_id": "DEV-JOBSRC",
                "executor_device_id": "DEV-JOBDST",
            },
            "source_grant": {
                "operation_id": op_fail,
                "authorization_revision": "rev-1",
                "network_id": "net-1",
                "source_device_id": "DEV-JOBSRC",
                "executor_device_id": "DEV-JOBDST",
                "expires_at": int(time.time()) + 300,
                "endpoint": {"host": "10.240.0.2", "port": 20222, "host_key": "ssh-ed25519 AAAA", "username": "tether"},
                "source_fingerprints": [{"path": "archive.bin", "sha256": sha}],
                "direct_transfer": {
                    "source_device_id": "DEV-JOBSRC",
                    "token": "job-direct-tok",
                    "probe_rounds": 1,
                    "probe_timeout": 0.05,
                    "candidates": [{"host": "127.0.0.1", "port": 1, "tcp_port": 0, "kind": "lan_physical", "tier": 0}],
                },
            },
        })
        deadline = time.monotonic() + 5.0
        fsnap = jobs.status(op_fail)
        while fsnap["state"] not in ("completed", "failed", "cancelled") and time.monotonic() < deadline:
            time.sleep(0.05)
            fsnap = jobs.status(op_fail)
        assert fsnap["state"] == "failed"
        assert fsnap["fallback_reason"] == "lan_unreachable"
        assert fsnap["write_started"] is False
        assert fsnap["fallback_safe"] is True
    finally:
        disco.stop()
        src_srv.stop()


def test_txf2_large_file_throughput_and_rtt_benchmark(work_root: Path) -> None:
    src_fs, src_ws = _make_fs(work_root, "benchsrc")
    dst_fs, dst_ws = _make_fs(work_root, "benchdst")
    size_mib = 64
    payload = os.urandom(size_mib * 1024 * 1024)
    src_file = src_ws / "bench_64m.bin"
    src_file.write_bytes(payload)
    expected_sha = hashlib.sha256(payload).hexdigest()

    srv = BinaryTransferServer(dst_fs, device_id="BENCH-DST", token="bench-tok", host="127.0.0.1", port=0)
    port = srv.start()
    try:
        with BinaryTransferClient("127.0.0.1", port, device_id="BENCH-SRC", target_device_id="BENCH-DST", token="bench-tok") as cli:
            rtts = [cli.ping_rtt_ms() for _ in range(50)]
            rtts.sort()
            p50_rtt = statistics.median(rtts)
            assert p50_rtt <= 2.0

            dst_file = dst_ws / "bench_put.bin"
            t0 = time.perf_counter()
            put_res = cli.put_file(src_file, str(dst_file), overwrite=True)
            put_s = time.perf_counter() - t0
            put_mib_s = size_mib / put_s
            assert put_res["sha256"] == expected_sha

            get_file = src_ws / "bench_get.bin"
            t1 = time.perf_counter()
            get_res = cli.get_file(str(dst_file), get_file, expected_sha256=expected_sha)
            get_s = time.perf_counter() - t1
            get_mib_s = size_mib / get_s
            assert get_res["sha256"] == expected_sha

            print(f"\n[BENCH] TXF2 ping p50={p50_rtt:.3f}ms, PUT 64MiB={put_mib_s:.2f} MiB/s ({put_s:.3f}s), GET 64MiB={get_mib_s:.2f} MiB/s ({get_s:.3f}s)")
            assert put_mib_s >= 100.0
            assert get_mib_s >= 100.0
    finally:
        srv.stop()
