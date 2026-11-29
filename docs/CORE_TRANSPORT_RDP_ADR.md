# ADR-001：Tether 二号线核心传输引擎与硬件低延迟远程桌面架构

- **所属工作线**：二号线（`.worktrees/tether-core-net-rdp` · 分支 `feat/core-transport-rdp`）
- **协同制定**：Codex（`gpt-6.2-astra`）× `claude-architect`（`gemini-4-carbon-high`）× Coordinator
- **开源对齐边界**：MIT 适配层 + 独立双 Rust Core Workspace Crates（`crates/tether-transport`、`crates/tether-rdp`），严格分离开源合规与一号线 UI。

---

## 一、现网源码级根因定因（为何未达 2ms / 线速 / 60fps）

1. **控制面与数据面脱节 + `DirectApi` 与 `no_tun` 死锁**：
   - `tether/node/direct_api.py:28-46` 通过 `psutil.net_if_addrs()` 寻找 `10.144.0.0/24` OS 虚拟网卡，而 `mesh_runtime.py:66,666` 强制 `no_tun = true, use_smoltcp = true`（且 VIP 段迁至 `10.240.0.0/12`），导致无 TUN 节点永远拿不到直连 OS 接口；即使走 `direct_api.py` raw 接口也仍在 Python `BaseHTTPRequestHandler` 内做 `base64` 编解码。
   - `mesh_runtime.py:650` 仅绑随机端口 `tcp/udp://0.0.0.0:0`（未开 `quic://`），缺同局域网网卡候选交换（Disco UDP 探测），跨网 `tether-stun` `:3478` 云防火墙可达性未闭环验证。
2. **文件传输五重套娃与冷启动税（`sftpgo_grants.py` + `sftp_relay_client.py` + `transfer_jobs.py`）**：
   - 原生 SFTP 路径需经历：**磁盘 → SFTPGo（SSH2 + 32KB 窗口）→ EasyTier `smoltcp` 单线程用户态 TCP → 隧道加密 → 目标 SOCKS5**；若走 `sftp_relay_client.py` 再叠一层 Python `asyncio` 拷贝与 mTLS，形成严重 TCP-over-TCP 拥塞互斥。
   - 单次任务冷启动耗时 **5–12s**（拉起 `sftpgo`、`rclone rcd`、`rclone size`，传完若无预签名指纹甚至再跑 `rclone check --download` 全量重读！）；一旦兜底走 Hub 块传输，则命中 `4 MiB` **两段 33% `base64` JSON 膨胀 + 串行块确认**，跨国实测仅 ~1.1 MiB/s。
   - `route_selection.py` 仅做一次性 8s 静态探测，缺乏常驻 EWMA RTT/抖动/丢包率选路表；切换 SFTP 映射时 `mesh_runtime.py:545` 还会重启 core 导致链路闪断。
3. **远程桌面底座代差（`remote_desktop.py` 基于 `MeshCentral 1.3.1`）**：
   - 每次会话需冷启动 `meshcentral.js` + `MeshService64.exe` 并经 CLI 子进程控制；`MeshAgent` 采用 CPU 软抓屏 + JPEG 分块走 Loopback HTTPS → Caddy → Hub WSS 单流 TCP 传输，遇丢包即队头阻塞 `200ms+`，缺乏 DXGI/WGC 显存零拷贝、NVENC/AMF/QSV/VideoToolbox 硬编、WebCodecs 硬解与 AI 原生低延迟读帧句柄。

---

## 二、对标行业标杆的核心技术选型

| 子系统 | 行业对标 | 二号线核心架构方案 |
|---|---|---|
| **P2P 组网与 NAT 穿透** | **Tailscale** (`Magicsock` + Disco/STUN + DERP) + **Iroh** | 构建 **`crates/tether-transport`**（单 UDP 端口持久化多路复用 `quinn` QUIC + Ed25519/X25519 双向 `rustls`）：<br>① **L1 局域网零配置直通**（认证网卡内网端点数表交换 + 32B Disco Ping，`<30ms` 切入直连，目标 `<=2ms`）；<br>② **L2 跨 NAT 并发打洞**（打通首尔 STUN `:3478` + Hub `:443` QUIC `OBSERVED_ADDRESS` 反射，QUIC Connection Migration 切网 `<300ms` 不断流）；<br>③ **L3 零队头阻塞二进制中继**（Hub QUIC/Binary Relay，帧头开销 `<4%`，彻底告别 HTTP+base64）。 |
| **线速文件引擎** | 原生 QUIC 多流 vs SFTPGo | 新建 **`tether-xfer/2`**（零子进程冷启动）：大文件走单 QUIC 连接多条并发流 + `2 MiB` 环形缓冲 `pread/pwrite` + **流式 `BLAKE3` 树哈希边传边验**（省去二次全量读盘）；海量小文件走流水线 Tar-Frame 流；保留旧 `SFTPGo/rclone/Croc` 作为老版本节点优雅降级兜底。 |
| **低延迟远程桌面** | **Sunshine + Moonlight** / **RustDesk** / **QuickDesk** | 构建 **`crates/tether-rdp`**（独立轻量进程 `tether-rdpd`，零 Electron `node-gyp` 绑定）：<br>① **显存零拷贝采集**：Windows **DXGI Desktop Duplication**（分离独立硬件光标通道，本地 120Hz `0ms` 跟手）+ **WGC** 兜底；macOS ScreenCaptureKit；Linux PipeWire DMA-BUF；<br>② **超低延迟硬编 + 代码锐化**：NVENC(`P1/P2`, `UltraLowLatency`, 0 B-frame) → AMF → QSV → VideoToolbox，动态 60fps `NV12`、静止 `>250ms` 自动补高色度无损文字块（VSCode 清晰不发虚）；<br>③ **无阻塞媒体与客户端硬解**：QUIC Unreliable Datagrams (RFC 9221) + GCC 码控 + WebCodecs `VideoDecoder` + WebGL/WebGPU 渲染 + 独立高优键鼠流；<br>④ **AI 原生 MCP（对标 QuickDesk）**：内置 `desktop_CaptureFrame`（`<8ms`）/ `desktop_InputAction` 受控句柄，沿用 consent 与人类抢占只读让位。 |

---

## 三、四阶段实施路线图与硬性验收门槛

1. **Phase 1 · 确定性基线归因与可观测性**：
   - 在两台千兆局域网实体机（`DESKTOP-LOCAL` ↔ `LAPTOP-01`）按同一 `operation_id` 全链路打点（真实对端 IP、引擎、隧道类型、Hub 载荷字节、`iperf3` 基线对照），补齐公网 UDP `3478` 实测诊断。
2. **Phase 2 · `tether-transport` 局域网 `<= 2ms` 与跨网打洞打通**：
   - 同局域网双机 `< 200ms` 建立直连，1,000 次认证探测 **`p95 <= 2.0 ms`**、`0%` 丢包；屏蔽公网 STUN 仍可同 LAN 直连；完成 Hub 二进制中继替换 base64 RPC（字节开销 `< 4%`）。
3. **Phase 3 · `tether-xfer/2` 线速文件传输引擎**：
   - 真实 APP 双向互传 `4 GiB` 不可压缩大文件 3 轮：首字节 `< 80 ms`，千兆有线每轮 **`>= 85 MiB/s`**（Wi-Fi 6 `>= 45 MiB/s`，达 `iperf3` `>= 80%`），Hub 文件字节载荷 **`0 B`**，BLAKE3/SHA-256 100% 一致；`1000 × 16 KiB` 小文件批 `< 1.5 s`。
4. **Phase 4 · `tether-rdp` 硬件 60fps 远控与 MCP/多屏收口**：
   - 1080p60 连续运动 5 分钟呈现 `>= 60 fps`（丢帧 `< 1%`）、实测物理输入到屏幕出光 **`p95 < 20 ms`**、`1%` 丢包无死卡、12px 代码字体锐利；MCP 截帧+点击 `< 25 ms`；整理许可证与三方源码披露清单后平滑接入一号线契约。

---

## 四、与一号线的冻结契约（零界面侵入）

- **文件传输接口**：一号线继续调用 `transfer_job_start` / `transfer_job_status(operation_id)`；Track 2 仅增量回传 `engine`、`path_kind`（`lan_direct` / `wan_p2p` / `binary_relay` / `hub_legacy`）、`peer_rtt_ms`、`goodput_bps`、`fallback_reason`、`sampled_at` 可选观测字段。
- **远程桌面接口**：一号线保留 `tether:workbench-open(targetId, 'desktop')` / `workbench-view` / `workbench-close`，仅通过能力协商升级 `desktop.stream.v1`（返回独立流媒体宿主页面 `surfaceKind` 与权限状态事件），UI 不碰底层 UDP/编码细节。
