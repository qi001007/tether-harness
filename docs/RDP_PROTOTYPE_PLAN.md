# Track 2：硬件低延迟远程桌面引擎（`tether-rdp`）原型设计与融合方案

- **所属工作线**：二号线（`.worktrees/tether-core-net-rdp` · 分支 `feat/core-transport-rdp`）
- **关联总纲**：[ADR-001](CORE_TRANSPORT_RDP_ADR.md) · [TRACK2_CORE_TRANSPORT_RDP_CHARTER.md](../../../docs/TRACK2_CORE_TRANSPORT_RDP_CHARTER.md)
- **对标目标**：**Sunshine + Moonlight / RustDesk / QuickDesk** —— `1080p60 / 2K60 >= 60 fps`、Glass-to-Glass 端到端延迟 **`p95 < 20 ms`**、独立轻量原生进程（零 Electron `node-gyp` 绑定）、兼容现有一号线 `workbench` 契约与 AI MCP 低延迟句柄。

---

## 一、现网底座代差与根因定位

当前远程桌面实现位于 `tether/node/remote_desktop.py`（`MeshCentralDesktop`），经 `tether/node/service_access.py`（`SERVICE_IDS` 中的 `"desktop"` 服务，经 Caddy 反代）与 `apps/tether-app/native-workbench.js`（Electron `createNativeWorkbench`）接入：

1. **进程与冷启动税**：每次开会话需启动并健康检查 `meshcentral.js`（Node.js）与 `MeshService64.exe`，通过 `meshctrl.js` CLI 轮询创建/校验 24 小时访客共享链接，冷启动与节点校验路径重。
2. **CPU 软抓屏 + JPEG 管线瓶颈**：`MeshAgent` 采用 GDI/CPU 软抓屏与 JPEG 分块压缩，无硬件编码器（NVENC/AMF/QSV），带宽效率低、高运动画面糊且 CPU 占用高。
3. **TCP/WSS 单流队头阻塞**：视频帧与鼠标/键盘事件复用同一条 Loopback HTTPS → Caddy → Hub WSS TCP 链路，弱网出现 1% 丢包即产生 **200ms+ 队头阻塞**，无法满足 60fps 跟手交互。
4. **缺少文本锐化与 AI 视觉句柄**：高帧率下 12px 代码/终端字体发虚，且缺少供 Tether Agent 使用的低开销（`<8 ms`）受控截帧与输入通道。

---

## 二、目标架构：`tether-rdpd` + `WebCodecs/WebGL2` 流媒体宿主

采用**控制面与媒体面彻底解耦**、**独立原生守护进程 `tether-rdpd`**（Rust Workspace `crates/tether-rdp`，零 Electron 原生插件 ABI 绑定）方案：

```text
[被控端 Target Host]
  DXGI Desktop Duplication (主) / Windows.Graphics.Capture (兜底)
     ├─► 独立硬件光标通道 (形状Hash缓存 + 120Hz相对/绝对坐标)
     └─► GPU 纹理零拷贝 ─► NVENC (P1/P2 ULL) / AMF / QSV / VideoToolbox
                              ├─► 动态帧: H.264 / HEVC Annex-B (NV12)
                              └─► 静止>250ms: 无损文字锐化补丁 (YCbCr 4:4:4 / Zstd Rect)
                                      │
          ┌───────────────────────────┴───────────────────────────┐
          ▼                                                       ▼
  [QUIC 媒体传输面 (Track 2 LAN Disco + P2P/Binary Relay)]   [AI MCP 受控句柄]
   • Stream 0 (可靠高优): 控制信令 / 键鼠绝对+相对锁死输入     • desktop_CaptureFrame (<8ms)
   • Stream 1 (可靠):     IDR 关键帧 / 静止无损文字补丁        • desktop_InputAction
   • Datagrams (RFC 9221): P帧分片 + FEC/快速NACK (零队头阻塞)   (受人类操作抢占只读让位)
          │
          ▼
[主控端 Electron APP (`apps/tether-app`)]
  native-workbench.js (desktop.stream.v1 能力协商)
     └─► 本地隔离媒体宿主页 (http://127.0.0.1:<port>/rdp-player?grant=...)
           ├─► WebSocket / WebTransport (接 Node 本地 QUIC-to-WS/WT 桥接)
           ├─► WebCodecs VideoDecoder (hardwareAcceleration: "prefer-hardware", optimizeForLatency: true)
           └─► WebGL2 / WebGPU Canvas 零拷贝渲染 + 独立 Cursor Overlay + PointerLock 输入捕获
```

---

## 三、核心模块与接口边界设计

### 1. 采集层（Capture Abstraction）

| 平台 | 首选路径 | 兜底路径 | 关键机制 |
|---|---|---|---|
| **Windows** | **DXGI Desktop Duplication** (`IDXGIOutputDuplication::AcquireNextFrame`) | **Windows.Graphics.Capture** (`WGC`，兼容混合 GPU / 笔记本核显+独显 / 特定保护窗口) | ① `MoveRects` / `DirtyRects` 脏区提取；② **硬件光标分离**（`GetFramePointerShape` 按 SHA-256 缓存纹理，仅传坐标与显隐位）；③ GPU 纹理句柄直接喂入编码器（避免 GPU→CPU→GPU 回读） |
| **Linux** | **PipeWire + DMA-BUF** | X11 `MIT-SHM` / `XDamage` | Wayland / X11 统一抽象，树莓派 `PI-01` 等 ARM64 设备优先走 `V4L2 M2M` 或低开销缩放 |
| **macOS** | **ScreenCaptureKit** (`SCStream`) | `CGDisplayStream`（旧系统） | 直接输出 `CVPixelBuffer` (IOSurface) 至 `VideoToolbox` |

### 2. 硬件编码与“静止文字锐化”双模管线

- **动态交互态（默认 60fps）**：
  - `NVENC`：`NV_ENC_PRESET_P1/P2` + `NV_ENC_TUNING_INFO_ULTRA_LOW_LATENCY`、`0 B-frames`、开启 `IntraRefresh` 与按需瞬时 `ForceIDR`（严禁周期大 I 帧引发带宽尖峰）。
  - 编码优先级：`NVENC` → `AMD AMF` → `Intel QSV` → `Apple VideoToolbox` → 仅当无可用硬编时降级软件 `OpenH264 / x264 ultrafast zerolatency`。
- **代码/文档静止态（> 250ms 无脏区变化）**：
  - 针对 4:2:0 色度抽样导致 IDE（如 VSCode）红蓝细字边缘发虚的痛点，当连续 `250 ms` 无大面积脏区变动时，自动触发一帧 **高色度无损文本补丁**（Dirty-Rect PNG/Zstd 或 HEVC/H.264 4:4:4 无损片段），保证 12px 等宽代码与 UI 细线像素级锐利。

### 3. 低延迟媒体帧封装与传输（与 Track 2 传输层联动）

- **复用 Track 2 LAN Disco 直连**：优先通过 `lan_direct.py` 探测到的同局域网直连通道（`< 2 ms` RTT）建立 QUIC 连接，绕开 Hub 与 `smoltcp`；跨网走 `tether-transport` 打洞或二进制中继。
- **零队头阻塞分片协议（`TRDP1`）**：
  - 媒体报文头（16 字节）：`magic(4B="TRDP") | frame_id(uint32) | frag_idx(uint16) | frag_total(uint16) | flags(uint8: IDR/TEXT_SHARP/CURSOR) | codec(uint8) | timestamp_us_mod(uint16)`。
  - **GCC（Google Congestion Control）轻量码控**：根据接收端每 100ms 上报的 `ack_loss`、`owd_delta_ms`（单向延迟梯度）动态调整目标码率（2 Mbps – 40 Mbps）与帧率（30–120 fps）。
  - **输入优先队列**：鼠标移动（120Hz 合批合并）与按键扫描码走独立高优可靠流，不与视频帧排队；支持绝对坐标（正常窗口）与 `PointerLock` 相对位移（FPS/全屏/拖拽）。

### 4. Electron `tether-app` 融合路径（严格遵守一号线冻结契约）

一号线（`.worktrees/tether-0510-node-compat`）**无需改写任何 UI 业务流或组件外观**，仅通过既有契约升级能力协商：

1. **Node 侧（`tether/node/service_access.py` & `remote_desktop.py`）**：
   - 在 `ServiceAccess` 打开 `"desktop"` 服务时增加能力协商字段：`desktop_protocol`（`["desktop.stream.v1", "meshcentral.v1"]`）。
   - 若本机 `tether-rdpd` 二进制就绪且与主控端能力匹配：由 `RdpDesktopAdapter` 启动或复用受管 `tether-rdpd` 进程（沿用 `secure_private_directory`、PID+create_time 属主校验、`lease_expires_at` 租约、`tombstones` 撤销与 `agent_busy` 只读降级），向 `ServiceAccess` 返回 `surfaceKind = "stream.v1"` 及本地 Loopback 宿主 URL。
   - 若任一端为旧版本节点或缺少 `tether-rdpd` 资产：**平滑回退 `MeshCentralDesktop`**（零中断兼容）。
2. **Electron 侧（`apps/tether-app/native-workbench.js`）**：
   - `tether:workbench-open(targetId, 'desktop')` / `workbench-view` / `workbench-close` API 签名保持 100% 不变。
   - 宿主页面运行在已有的隔离 Partition (`persist:tether-wb-...`) 中，使用浏览器原生 **`VideoDecoder`**（`WebCodecs`）硬解收到的 H.264/HEVC 帧并绘制到 **`WebGL2` Canvas**（`desynchronized: true` 低延迟画布上下文），通过 `ImageBitmap` / GPU 纹理上传实现毫秒级渲染；若环境不支持 `WebCodecs` 硬件解码，自动回退 MSE (`SourceBuffer` `lowLatency` fMP4) 或 `MeshCentral` 兼容页。

### 5. AI 原生视觉与输入 MCP 句柄（对标 QuickDesk）

在 `tether-rdpd` 内置本地受控 Unix Socket / Named Pipe 接口，供 Tether Node / DSH MCP 调用：
- `desktop_CaptureFrame(display_id, max_width, format)`：直接从采集环形缓冲取最近一帧 GPU/共享内存快照并快速缩放编码（目标 **`< 8 ms`**），不触发全量桌面录像流。
- `desktop_InputAction(action_type, payload)`：结构化键鼠点击/输入/快捷键；**严格沿用安全边界**：仅在存在有效授权租约且无人类主动抢占时生效，人类移动鼠标/按键即刻触发 AI 控制权让位（降为只读观测并回报 `view_only_reason = "human_takeover"`）。

---

## 四、分阶段落地计划与硬性验收 KPI

| 阶段 | 交付内容 | 量化验收门槛 |
|---|---|---|
| **Stage R1（进程骨架与 DXGI/WGC 采集）** | `crates/tether-rdp` 采集守护进程 + 硬件光标分离 + `desktop_CaptureFrame` 本地基准 | 1080p 采集单帧 CPU 占用 `< 3%`；`desktop_CaptureFrame` **`< 8 ms`**；支持无显示器/混合显卡自动回退 `WGC` |
| **Stage R2（NVENC/AMF/QSV 硬编 + `TRDP1` 媒体流）** | 硬件编码器封装、静止 `>250ms` 无损文字补丁、QUIC Datagram 分片与 GCC 码控 | 局域网 1080p60 连续 5 分钟 **`>= 60 fps`**、丢帧 **`< 1%`**；12px VSCode 代码字体无发虚 |
| **Stage R3（`tether-app` WebCodecs 宿主与契约对接）** | `ServiceAccess` `desktop.stream.v1` 协商、Electron `WebCodecs + WebGL2` 宿主、绝对/相对输入通道与旧版 `MeshCentral` 优雅降级 | Glass-to-Glass 端到端延迟 **`p95 < 20 ms`**；1% 人工丢包下无 200ms 死卡；`tether:workbench-*` 契约 100% 兼容 |
| **Stage R4（跨平台与 MCP 闭环）** | Linux (`PipeWire/DMA-BUF`) / macOS (`ScreenCaptureKit`) 对齐、MCP 截帧+点击 `< 25 ms`、三方许可声明收口 | 跨平台构建通过；AI 视觉+输入闭环 **`< 25 ms`**；人类操作 100% 实时抢占让位 |
