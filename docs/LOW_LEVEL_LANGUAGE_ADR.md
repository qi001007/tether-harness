# Track 2 ADR · 底层语言与 Sidecar 边界

- **日期** · 2026-11-29
- **状态** · Workstream A 推荐方案，供后续实现与实机验收
- **关联** · [核心传输与远程桌面 ADR](CORE_TRANSPORT_RDP_ADR.md)

## 决策

采用 **C++20 `tether-natived` + Go `tether-netd`**。`tether-natived` 是贴近操作系统和硬件的用户态进程，负责文件索引、桌面帧采集、编码和经过授权的输入注入。`tether-netd` 负责 P2P 路径、认证 Disco、QUIC 流与二进制 Relay。现有 Node 和 APP 负责身份、权限、会话及能力协商，沿用已有调用契约。旧节点的兼容路径遵循 [跨节点版本兼容性契约](TECHNICAL.md#跨节点版本兼容性契约5-条铁律)。

## 语言取舍

| 路径 | C | C++20 | Go | Rust |
| --- | --- | --- | --- | --- |
| P2P、Disco、QUIC、Relay | 便于接原生网络库和控制缓冲区。跨平台事件循环、依赖链接和包解析的内存安全成本高。 | RAII 和容器改善资源管理，可接成熟原生 QUIC 库。网络输入仍需要严格审查，四平台链接和分发工作较多。 | **首选**。纯 Go 的套接字、并发模型和 `quic-go` 适合跨平台交付。常规 Go 代码有内存安全保障，GC 和分配率对尾延迟的影响需测量。 | Quinn 和 EasyTier 证明生态可用。所有权模型保障安全 Rust 的内存访问，无 GC，适合可控的数据面。异步调试、跨目标链接与团队工具链有额外成本。 |
| Win32 文件索引 | 可直接使用宽字符 Win32 API，Everything 是现成先例。目录搜索句柄、卷句柄和错误路径清理需手工管理。 | **首选**。RAII 管理搜索和卷句柄，`std::wstring` 与容器管理名称、路径和索引。USN 二进制记录仍需校验边界、版本与文件引用号。 | `os.ReadDir` 或原生 syscall 封装可以承担普通目录扫描。卷句柄、UTF-16 和变长 USN 记录仍需 Windows 专用代码，可通过 `x/sys/windows` 接入。 | `windows` 绑定能调用同一 API，记录解析可在安全 Rust 中完成，系统调用边界仍含 `unsafe`。Anything 证明普通扫描与受控提权加速可以共存。 |
| Windows 远程桌面 | 可调用 Win32 和 C ABI 编码 SDK。COM、WinRT、驱动回调和 GPU 资源生命周期管理比较繁琐。 | **首选**。DXGI Desktop Duplication、WGC、D3D11 资源与 NVENC、AMF、QSV 更贴近原生 SDK 和示例。RAII 能明确 COM 引用、帧归还和编码缓冲区所有权。 | `SendInput` 等调用可用 Windows syscall。采集与编码热路径涉及 COM、线程和 GPU 内存，采用 cgo 会增加原生编译工具链、指针生命周期和封装维护。 | 可通过 `windows`/FFI 实现同一管线，安全包装有价值。驱动与 SDK 绑定、COM/WinRT 线程模型及 GPU 资源仍需逐项处理，部分接口可能需要 C/C++ shim。 |
| 与 Monaco / CodeMirror 的边界 | 可用作局部 C ABI 或测试工具。 | 原生索引、文件范围读取、版本检查与 GPU 管线集中在 `tether-natived`。 | 对外输送文件字节、编码帧及输入消息，负责路由和流控。 | 可承载同样的原生后台职责，有可用的搜索和解析生态，采用它意味着维持另一套原生绑定与构建链。 |

### P2P 与二进制中继

参考 Tailscale 的直接路径发现、NAT 穿透与 DERP 兜底模式，以 `quic-go` 作为 QUIC 的首选验证对象。Tailscale 的 WireGuard 数据面与 DERP 仅提供架构对照，Tether 的 QUIC 线路需自行验证。Quinn 是 Rust QUIC 实现，EasyTier 是 Rust 组网项目，两者分别提供传输库和组网实现的对照。跨节点输入由 `tether-netd` 解析和认证，文件走有背压的二进制流。独立验证路径切换、加密、Relay 帧开销及高负载下的尾延迟。 [Tailscale 架构](https://tailscale.com/blog/how-tailscale-works) · [quic-go](https://github.com/quic-go/quic-go) · [Quinn](https://github.com/quinn-rs/quinn) · [EasyTier](https://github.com/EasyTier/EasyTier)

以 Tailscale 风格的 `GOOS`/`GOARCH` 构建作为运维目标。**约 0.5 秒四目标交叉编译**是对小型 Go Sidecar 热缓存构建的待测设想。Tailscale 的构建脚本支持多目标构建，公开资料未给出这个四目标耗时，当前工作树也无 Go 实现可计时。分别记录各目标冷、热构建和四目标总墙钟时间，性能验收以真实数据面为准。 [Tailscale Makefile](https://github.com/tailscale/tailscale/blob/main/Makefile) · [Go cgo 文档](https://pkg.go.dev/cmd/cgo)

### Windows 文件索引

普通权限通道用 `FindFirstFileExW`、`FindExInfoBasic` 和 `FIND_FIRST_EX_LARGE_FETCH` 进行目录扫描，再按名称建立可搜索索引。已获卷访问权限时可用 `FSCTL_ENUM_USN_DATA` 枚举卷上的 MFT 记录，按父文件引用号确定工作区范围。随后可用 `FSCTL_READ_USN_JOURNAL` 从记录的 USN 游标追赶变更，处理标识变更、游标过期后重建。目录扫描和日志追赶各有成本，权限不足时继续用普通目录通道。卷索引中的元数据只在工作区授权范围内向调用方返回。 [FindFirstFileExW](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-findfirstfileexw) · [FSCTL_ENUM_USN_DATA](https://learn.microsoft.com/en-us/windows/win32/api/winioctl/ni-winioctl-fsctl_enum_usn_data) · [FSCTL_READ_USN_JOURNAL](https://learn.microsoft.com/en-us/windows/win32/api/winioctl/ni-winioctl-fsctl_read_usn_journal)

Everything 属于 C/C++ 原生方案的对照，作者明确说明其核心实现使用 C，并以 MFT 建立文件名数据库。`PierrunoYT/Anything` 使用 Rust，提供目录扫描，以及由提权助手直接读取 MFT 的加速路径。两者说明性能取决于元数据来源、索引布局和增量维护。`FSCTL_ENUM_USN_DATA` 是本项目基准所用的 Win32 接口。 [Everything 作者说明](https://www.voidtools.com/forum/viewtopic.php?p=60222) · [Everything 服务](https://www.voidtools.com/support/everything/everything_service/) · [Anything](https://github.com/PierrunoYT/Anything)

### 硬件远控和编辑器

借鉴 Sunshine 的主机侧和 Moonlight 的客户端分工。Windows 原生进程在会话中选择 DXGI 或 WGC，按驱动和 GPU 能力选择 NVENC、AMF 或 QSV，尽量在 GPU 上完成采集、转换和编码。跨进程交给网络进程的是压缩后的二进制帧。GPU 硬件零拷贝要在支持的采集与编码组合上实测，跨进程传递仍有同步和缓冲成本。`SendInput` 在已授权的交互会话执行，受 Windows UIPI 限制。Go 进程处理传输，原生进程持有 GPU 与输入会话资源。项目复用源码前按仓库许可边界审查。 [Sunshine 配置](https://docs.lizardbyte.dev/projects/sunshine/master/md_docs_2configuration.html) · [Moonlight Qt](https://github.com/moonlight-stream/moonlight-qt) · [SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput)

Monaco 或 CodeMirror 6 继续承担 Web/Electron 内的文本模型、光标、选区和 IME。文件树检索、范围读取与受权限和版本约束的写入经由 Node 的 Sidecar 接口完成，UI 获取可分页的结果；大块字节按需传输。两进程通过带能力协商的版本化接口交换控制消息，流式数据路径独立。提前衡量 IPC 复制、进程监控和两件产物的升级与回滚成本。 [Monaco](https://microsoft.github.io/monaco-editor/) · [CodeMirror 6](https://codemirror.net/)

## 构建与验收

- **本机** · 已核实 `E:\C_mingw64\mingw64\bin\gcc.exe` 和 `g++.exe` 均为 MinGW-w64 16.2.0，目标 `x86_64-w64-mingw32`。可编译本工作线的 C17 Winsock/CNG 与 C++20 Win32 基准。Windows GPU SDK 和 C++/WinRT 的完整构建可选用兼容的 MSVC/Windows SDK 工具链，具体按依赖实测。
- **GitHub Actions 四目标** · `tether-netd` 拟以纯 Go、`CGO_ENABLED=0` 交叉构建 `windows/amd64`、`linux/amd64`、`linux/arm64`、`darwin/arm64`，映射 `win32-x64`、`linux-x64`、`linux-arm64`、`darwin-arm64`。`tether-natived` 按相同产物键使用对应平台 SDK 或 Linux 交叉 sysroot，按实际硬件后端声明能力。目标机分别做启动与能力冒烟、签名、摘要及升级回滚验证。此处记录 CI 方案，本轮交付本机基准。 [GitHub Actions 矩阵](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/run-job-variations)
- **验收边界** · [`native_bench/`](../native_bench/description.md) 提供本机 UDP、TCP、目录与 NTFS 枚举基线。语言决策由 API/SDK、交付和维护成本主导。既有 ADR 的双机 LAN、跨 NAT、端到端文件一致性与硬编远控指标仍需通过真实 APP 验收。
