# 修改记录
- 2026-12-14 Antigravity 异机登录同时识别 CLI 声明的终端授权。只接受已知的登录参数，保留原生免开网页模式。
- 2026-12-13 统一内置 Agent 的路径选择、恢复、注册目录识别及登录方式。Codex 手选失效不改用其他安装，ZCode 区分官方程序和适配器。
- 2026-12-13 多 Agent 打开和刷新目录时同步目标 Codex 路径到后续结构化会话。只更新 Tether 管理的值，保留手动设置和运行中的对话。
- 2026-12-13 Codex 登录、账号状态和结构化服务统一按显式路径或可用新版选 CLI。单次端口探测超时不放弃真实服务。保存同一身份时刷新凭据，切换账号仅替换授权，保留本机 MCP 与模型设置。
- 2026-12-13 Antigravity 登录优先由支持免自动开网页的 CLI 生成授权链接，旧版仅支持在本机主动登录。
- 2026-12-13 Antigravity Google 登录调用选中节点的 `agy acp --login`。账号状态由 CLI 的 ACP 只读请求确认，接口仅返回状态。
- 2026-12-13 原生 DSH 升级在停机期间准备插件，按原安装位置、工作区、进程、插件版本及会话读取确认就绪，允许迟到的宿主恢复上次 98% 失败记录。源码说明文件的变化不再触发重装。
- 2026-12-04 多 Agent 启动和服务列表跳过模型网关和扩展清点，本机不等待组网地址。DSH 重启助手绑定调用时的宿主，等待期间宿主已更换时不关新进程，查找范围限当前 DSH 目录。
- 2026-12-04 桌面 APP 重启时，版本检查与心跳计时并行。查询未返回时先报节点在线，下一次补报版本。
- 2026-12-04 远程桌面 APP 准备安装时，等待下载的时限与 Hub 同为一小时，避免五分钟时误报桌面未运行。查询状态仍限五秒。
- 2026-12-03 终端停止先结束写入进程，再关伪终端主端，避免 macOS 关闭与阻塞读取互等。

- 2026-12-03 · Windows、Linux、macOS 共用硬件查询和手动刷新接口。常规采样只更新容量，树莓派补充板型与 V3D 识别。

- 2026-12-03 · 目标节点在 Agent 目录回报自己的系统。Mac 和 Linux 从桌面启动时补查 Homebrew、npm 自定义目录及 nvm，保留手选的无后缀命令或符号链接。项目终端、CodeG 和 Codex 账号子进程可使用对应的 Node 解释器。

- 2026-12-03 硬件采集扩展 CPU 核心与逻辑线程、系统可用或空闲内存、可从现有 NVIDIA 驱动准确读取的显存。

- 2026-12-03 · 审计首页按游标收录本机 CodeG 已存的 Codex 会话与轮次元数据，沿用源时间，只标记已观察。

- 2026-12-03 · Agent 被动识别增加 Windows 用户和公共桌面、开始菜单的已知名称快捷方式，区分 CLI 与 IDE，不执行目标或解析网络链接。

- 2026-12-03 · Agent 目录被动识别当前设备 CLI、桌面程序与 ACP 适配器，绑定同一 Agent 的目标可执行文件不启动进程，保留现有配置。

- 2026-12-03 · Node 采集可核实的系统、处理器、显卡、内存与存储信息，心跳只声明版本，硬件值由已有所有者链路按需读取。

- 2026-12-01 · 托管 Herdr 订阅原生窗格创建和关闭事件，并在连接建立或恢复时对齐窗格列表。轮询返回待选窗格；确认按会话、项目和窗格 ID 启动，取消只清除待选项。

- 2026-12-01 · 原生 DSH 回环接口支持旧会话登记预检、按预览 workspace ID 附加原 ID，以及在指定项目中转发 Host 改名。登记预检只读且使用已运行的 Host。
- 2026-11-30 · 扩展只读总览的每个来源新增 `mcp_scan_error` / `skills_scan_error`：路径缺失仍沿用 `config_present` 与原计数且为 false；路径存在但读取/解析/目录枚举失败置 true，保留同来源其余成功文件的去重计数，不返回、不打印异常细节。`tests/test_extensions_inventory.py` 7 项通过。
- 2026-11-30 · CodeG 打开原生 DSH 历史或草稿、创建和续聊时复用 Node 现有 DSH 启动路径。并发入口共享启动结果，等待原生 RPC 就绪。后台枚举和已有游标的历史轮询只访问运行中的 Host。
- 2026-11-30 · Node 管理独立 Herdr 工作区，首窗格和新增窗格都复用 CodeG 选中的 Agent、账号环境与项目目录；新增窗格按 Herdr 实际焦点拆分，不再依赖缺失的 `HERDR_PANE_ID`。开发版实测两个 Codex CLI 窗格同时可用。
- 2026-11-30 · CodeG 使用 Node 的受限回环接口访问选中的原生 DSH Host。支持按原生工作区列出和创建会话、保留部分失败回执、分页和按游标读历史、同 ID 续聊。旧会话格式需要迁移时返回错误。

- 2026-11-27 · 保护 Linux 系统目录，断线重试加入抖动并延长至 60 秒，非特权 DEB 返回管理员升级状态。

- 2026-11-25：Node 未显式配置 `TETHER_DEVICE` 时改用主机名派生 ID，不再把所有机器默认注册成 `DESKTOP-LOCAL`；显式配置仍优先，避免 2/10/100+ 设备身份碰撞。
- 2026-11-24：`fs_service._agents_runtime_surface` 在状态中新增 `loopback_url`（`http://127.0.0.1:<port>/token.html?token=…`），远端 `url` 仍保持 fail-closed；用于 APP 本机 Codeg 直连，避免 managed mesh `--no-tun` 下 `AppCatalog` 无 10.144 接口导致 URL 为空。已安装 0.5.15 的 `tether-python.exe` 是 PyInstaller 冻结包，源码补丁需下次重建 exe 才生效；本机实测走 APP 侧回退。单测 `tests/test_fs_service.py` 58 passed。
- 2026-11-23：文档清理同步 `description.md`：补文件面（transfer_jobs → 私网 SFTPGo / 限时 SFTP 转发，croc 不再是默认）与组网 supervisor 说明；默认页为映射 DSH，Codeg 内置自动登录、共用工作区自动同步。
- 2026-11-23：`native_surface.py` 注入门改为含查询串匹配，组合 `/plugins/??tether-dsh-client/client.js&rev=…`（urlsplit.path 仅 `/plugins/`） live 命中；组合缓存整段漏插件时按 `__ModuleLoader__.load` 格式追加已部署插件 client.js（只读 `.dsh/profiles/<profile>/node_modules/tether-dsh-client/lib/client.js`，锚点补 flow）——实测组合 4,133,201 B 标记×1、陈旧模拟追加 4,133,223 B、gzip/直连/幂等/无关组合放行均过，`node --check` 通过；部署 SHA `3d1e93a5…6178b`，Node 22112→21904（捕获 cmdline+env 分离重拉，/state 与 fs/list 200，Hub 已注册，managed-node-process.json 已同步新 PID）。证据 `.scratch/injected-combo-{live,stale}.js`。

- 2026-11-22：Python 3.10 使用随 Node 分发的 Tomli，较新 Python 继续使用标准库，独立 Node 更新保留 0.5.9 的外部依赖声明。

- 2026-11-21 持久保存设备对个人网的中转同意；接收端比较有限数量的候选，持续过慢时核实收益并按偏移换路。
- 2026-11-21：本机受认证的 Console 确认所选设备与期限后，Node 从 Hub 接收公开证书并建立一跳专用 mTLS 转发。仅空闲网重启专属 core 添加 20223 规则，关闭转发后空闲时回撤。
- 2026-11-21：使用 Node 私有数据目录的限时 mTLS 中继在对应配对网已就绪时发布 sftp_relay 注册和心跳状态。维护入口默认关闭，接收端需另配专用客户端证书。
- 2026-11-21：新增设备所有者手工启用的限时 mTLS SFTP 密文转发，目标固定本机回环。默认关闭，尚未接入 Node 或 Hub 能力发布。
- 2026-11-21：拥有设备的原 Croc 请求可按任务号执行 SHA-256 验证和无覆盖发布。兼容旧请求和旧 Hub，共享文件授权不新增 Croc 操作。
- 2026-11-13：F163 将 Codeg Agent Home 的项目上下文接回原生侧栏：移除重复项目列，原生文件夹行负责选择目标，Open Folder/Clone/launcher 入口打开 Agent Home；三种模式共用所选目录，结构化才创建会话。实测待 Root 部署验收。
- 2026-11-08：新增 `service_access.py`，按 actor/target/service 管理独立 Caddy worker、短期一次性bootstrap票据、grant cookie、上游 DSH cookie / Codeg Bearer 注入和精确撤销；仅私有 Hub service authority 可 issue/renew/revoke，普通DirectApi拒绝。service_catalog不暴露actor入口；服务缺少Caddy、mesh或原生runtime时返回明确状态。Caddy TLS使用持久内部CA，bootstrap/view/auth仅回环manager处理，授权撤销终止指定worker句柄并确认连接关闭。当前仅完成源码与语法/导入验证，尚未核对Caddyfile真实上游适配、启动Caddy/EasyTier、原生页面访问或WS撤销；files服务暂缺UI入口，保持missing。
- 2026-11-08：新增目标端受限 rclone 作业与源 SFTPGo 临时公钥授权接口。目的 Node 按 operation_id/规范化payload幂等并落 SQLite，prepare 使用 ssh-keygen 产生仅本机可读 keypair；源 REST 账号从目标 source_root 派生、只读 list/download、限期、限会话并固定 SFTP host key。私有 RPC 要求已认证 Hub WS 顶层 authority，DirectApi 不能签发；目录树递归执行源 Policy read guard、拒绝符号链接；目的 copy 进入 `.tether-incoming`，rclone RC 仅 loopback Basic Auth 并按 jobid/executeId观察，传完后上游 `rclone check --download`验证再发布。支持目标取消、持久查询、失败/中断显式重试、源授权续租/撤销断连接和move源指纹复核。修复取消与授权预检/校验发布阶段的竞态，续租ACL检查不依赖权限数组顺序；单文件 overwrite 要求并在发布前复核显式目标SHA版本，目录覆盖明确拒绝；move finalize按源清单逐项journal并缓存最终结果以支持相同请求重放。隔离执行的 rclone 1.76.0 RC copyto 验证了异步 job/status/SHA一致；实际双 Node + SFTPGo 链与多文件目录待 Controller 唯一启动方联调。运行依赖要由安装器提供 rclone、ssh-keygen，并给 SFTPGo配置loopback admin API、EasyTier SFTP地址和SSH host key；当前不重启正式节点。
- 2026-11-08：主机运行的 Croc 发送默认 auto 已按单文件与仅 Node 重启加载；向笔记本可写工作区的专用 QA 目录传输 39 B，界面完成、目标 SHA 与源一致；实际直连/DERP/relay 未证，笔记本发送端未修改。
- 2026-11-08：仅将 Croc 发送默认 transport 从 relay 改为 auto，保留 relay 地址与既有认证、权限和代理规则；开发树候选尚未加载，实际路径及传输效果待验证。
- 2026-11-07：Node 更新前通过 AgentsRuntime 的认证 loopback API 读取 Codeg connections/snapshots；只在更新 Node 时，拦截 prompting、active delegation、未终态 async/background task、待处理交互与 Croc running，snapshot 异常 fail closed。未加入存活 PTY 守卫，以免空闲交互终端永久阻断更新。
- 2026-11-07：Croc send 保留自有 relay 与 relay transport，同时允许本机 relay/接口候选探索（移除 `--no-local`），使接收端可尝试可达的发送端本机路径；尚未做真实传输或吞吐验收。
- 2026-11-07：Node按可信本机APP绑定root/state管理APP更新；heartbeat携带短字段app_version/app_installed，外置APP重启不延迟/停止独立Node，managed同root行为沿用。
- 2026-11-07：补齐从 Codeg 固定上游提交重放 Agents 前端所需的完整源码改动。
- 2026-11-07：Herdr 终端清单声明项目会话能力，失效项目路径在启动前报错。
- 2026-11-07：Codeg 主页按上游版本规则区分 OpenCode 旧版的终端入口和 2.x 的结构化入口。
- 2026-11-07：Codeg 已有会话标签直接显示历史。新建会话仍显示 Agent 主页，避免主页盖住持久化回复。
- 2026-11-07：`transfer_info` 声明 Croc 按任务 ID 取消能力；`transfer_cancel` 有 ID 时仅取消当前匹配上下文捕获的 job，并只清理该上下文，旧客户端无 ID 时保留既有节点级兼容行为。
- 2026-11-07：记录 Codeg `v0.42.0` / `e3171d69d208bdf37697b15e8b14f8c9b70825bf` 上游 pin 与 Herdr cwd 源码补丁；见 `agents-runtime-codeg.patch` 和 `docs/codeg-runtime-rebuild.md`。
- 2026-11-07：追踪原 Tether Codeg 静态导出缺失 token bootstrap 时，构建后从 `agents-runtime-token.html` 恢复；导出保持应用网关根路径。
- 2026-11-07：重建 Codeg 静态资源时通过 TypeScript 门禁；补丁删除 ConversationTabView 中失效的外层 details state 引用，并桥接每个 tab 自己的工作目录到 Herdr 消息。
- 2026-11-07：Linux x86_64 首次启动按固定官方 URL/SHA/归档长度单飞后台下载 Codeg，立即返回 installing 状态，状态轮询不重试失败；显式 start 才重试。原子安装 server、codeg-mcp、computer-helper；有效下载缓存到安装成功，部分下载清理。空白运行时首次启动读取并按需开启 delegation，保留其他设置和后续用户偏好。继续复用打包的 Tether Web，不把 Linux 可执行文件加入共享跨平台 Node zip。占用默认端口时选择 `_free_port()` 返回端口，认证就绪后登记真实端口；过期鉴权撤销路由但保留活进程。
- 2026-11-07：AppCatalog 对 `apps.json` 中显式 URL 仅在协议、当前 mesh 主机和 listen_port 完全匹配时复用，避免重复绑定独立 DSH mesh listener；其余应用仍由原单个 Gateway 发布，监听失败保留可重试。Gateway 中途绑定异常时关闭已创建的 socket。
- 2026-11-07：`terminal_start {herdr_project:true}` 按已校验 cwd 得到确定性散列会话；Windows wrapper 接收仅该调用的 session 环境变量，普通 Herdr 继续使用 `tether`。
- 2026-11-07：归档 42 个未跟踪的 Agents Web 构建文件。它们既不在当前 Codeg 导出内，也没有被运行时资源引用。
- 2026-10-29：文件预览/状态/写入返回目标 `device_id` 与 SHA-256 版本；文本识别保留 UTF-8 BOM/UTF-16/GB18030 和 CRLF/LF，完整可解码文本才可编辑；写入使用 `expected_version` 拒绝覆盖目标端外部修改。
- 2026-10-29：P0 WebSocket 稳定性候选修复：Node 控制面连接不再继承桌面通用 HTTP/SOCKS 代理；每个更新请求的结果绑定原接收 WebSocket，断线后的旧任务不得跨重连发送，关闭态发送不再误报为更新器失败。
- 2026-10-28：v0.2.10 候选将 APP 重启代理改为 Explorer→临时 CMD→隐藏 PowerShell worker，避免依赖 Task Scheduler；保留按实际安装根路径匹配 Electron、等待回包和重连日志。

- 2026-10-28：Node 远程更新注册 app 组件，保留 `app_version` 能力上报；APP apply 将更新器的 `restart_required` 结果透传给 Hub。新增 app apply 与能力回归。

- 2026-10-28：console 补 `GET /api/devices/{id}/dsh/sessions/{session_id}` transcript 路由（未知会话 400 `not_found`），修复 v0.2.4 本机设备会话详情轮询 404 `local route not found`；APP 网关白名单本就含 `/dsh/sessions/` 前缀。回归在 `test_node_console_api.py`。
- 2026-10-28：WS 消息循环把 `fs_call`/`dsh_call` 改为有并发上限的任务，慢 DSH transcript 不再阻塞文件请求；断连时统一取消。回归 `test_node_concurrency.py`。
- 2026-10-28：`fs/preview` 的 Office 转换按路径+`mtime_ns`+大小+类型缓存 PDF（`data/preview-cache`，96 个/256 MB），命中不调用 COM；转换串行锁避免多实例冲突。回归 `test_office_preview_reuses_converted_pdf_until_source_changes`。
- 2026-10-28：console 在带 `--local-api-token`/`TETHER_LOCAL_API_TOKEN` 时提供 token 保护的本地设备 API（fs/workspaces/drives/policy/audit/dsh sessions），路由形状与控制端一致；无 token 时仍只读。回归 `test_node_console_api.py`。token 由 APP supervisor 每进程随机生成并经环境变量传入，不写入 argv。
- 2026-10-28：Node runtime 将 `python-dotenv` 作为必需依赖加载，缺包时不再静默忽略 `.env` 中的 Hub/Node 配置。

- 2026-10-27：Node 在与 DSH 共用的 DSH_HOME 下原子发布带 PID、device_id、更新时间的短期身份 descriptor；每 3 秒刷新，正常退出只清理自身匹配记录。

- 2026-10-27：新增原生 DSH surface 服务，通过目标机 descriptor 固定回环地址，内部维护认证 CookieJar，提供受限 HTTP 与 WebSocket 隧道；Node 以异步请求处理器接入 `surface_call`，断连时取消请求并清理通道。
- 2026-10-27：修复 surface 并发锁占用、认证阻塞 event loop、same-origin 请求头与 query 路径判定；限制待处理 surface 请求数，并提高 Node 控制通道接收上限。
- 2026-10-27：将 HTTP body 上限收为 8 MiB，HTTP/WS 请求从受锁保护的 CookieJar 快照取认证 cookie，避免请求期间多线程并发修改 Jar。
- 2026-10-27：原生 HTTP 请求固定请求 gzip 编码响应，使压缩资源在 8 MiB body 上限内透传。
- 2026-10-27：新增 `fs/preview`（MD/文本/图片/PDF；DOCX/PPTX 经 WPS/Office COM 转 PDF），转换写 `preview` 审计；surface 状态区分 descriptor 缺失/无效/主机关闭，并上报 surface_protocol。
- 2026-10-27：`_resolve` 接受 `C:` 盘符根并补 `\`，修复 C 盘根刷新 `path must be absolute`；新增回归测试。
- 2026-10-27：Audit 改 SQLite WAL（100000 行上限、分页、旧 JSONL 一次性迁移），内存不再保存历史；新增 audit 分页回归。
- 2026-10-27：Node capabilities 增加 `os_label`，按 `sys.getwindowsversion().build` 区分 Windows 10/11，避免 `platform.release()` 误报。
- 2026-10-27：原生 surface 转发 HTML 时注入 `#tether-native-surface`，将内嵌 DSH `.sidebarCol` 的右边框置 0（桌面版由 `[data-windows-titlebar]` 隐藏）；gzip HTML 先解压再注入并移除 ETag/Last-Modified，JS/CSS 的 gzip 透传不变。
- 2026-10-28：为原生 surface 的 `GET /plugins/events` 增加有界 SSE 转发：48 KiB 分块、每节点 8 条流、短轮询、90 秒空闲清理，明确 `http_stream_open/read/close` RPC；流关闭时取消异步读取任务并关闭连接。
- 2026-10-28：状态/检查请求绕开 prepare/apply 串行锁；plugin 只读请求使用活动 profile 的独立 manager，避免 profile 共享状态竞争。
- 2026-10-27：Node 宣告缓存的本机版本与 update protocol 1；异步接入 UpdateManager 的 node/plugin check/status/prepare/apply，参数只含白名单组件/动作/暂存 ID。apply 前复核 Node 本地活动 Tether run 与原生 DSH 未结束 turn，状态未知或繁忙时拒绝；下载/应用不阻塞 WS reader。Node 成功换版后优雅关闭并交由 APP supervisor 退出码 75 重启，独立节点保留原 argv 自替换；插件更新只改目标 Node 的 DSH 安装并要求目标 DSH 重启。
- 2026-10-27：远程插件 apply 必须从活动 Host companion descriptor 取得 profile，且 descriptor PID 存活；未升级 companion、profile 缺失或 Host 不在运行时拒绝更新，不再默认写 desktop。
- 2026-10-28：`capabilities` 的 `update_protocol/min_update_protocol` 必须引用 `tether.updates` 常量（新增 `max_update_protocol`），禁止再写字面量 1，避免协议升级时能力上报与实际判断漂移。
- 2026-10-29：本机 console 增加 `GET /api/devices/{device}/dsh/surface`，返回 `NativeSurface.local_url()` 的 `/?token=` 回环地址（descriptor 缺失或 DSH 不可达时 409 `descriptor_missing`）；APP 的本机 surface 因此零公网跳，不再撞 Hub 网关 30 s 超时。
- 2026-10-29：`NativeSurface._http` 遇 DSH 的 401/403 时清空 cookie jar、重新认证并重放一次（DSH 重启后旧会话失效，不能继续用旧 Cookie）；重放仍失败则原样返回 401。
- 2026-10-29：`dsh_restart` 重启时剥离继承的 `ELECTRON_RUN_AS_NODE`（否则 DSH 以纯 Node 启动，窗口永远不出现）；首次启动 20 s 内没有新 descriptor 时再补一次启动，最多两次。
- 2026-10-31：0.2.45 `update_call` 只对 plugin 放开 `restart` 动作，调用 updater 的 `restart()` 重跑 DSH 助手；用于插件文件已到位但运行态未重载后的重试。
- 2026-11-02：设备文件前缀新增 `write_chunk`（POST）供 DSH 侧本地拖入保存到目标 `D:\TetherDrop`；路径仍受 policy `can_write` 与系统保护目录约束，写入前会创建父目录。
- 2026-11-02：新增 `dsh_desktop.py` 与本机 DSH 生命周期：注册表/asar/进程检测安装路径、版本与运行态，`dsh_status`/`dsh_start`/`dsh_install` 走 fs 分发；启动必须剥离 `DSH_HOME`/`TETHER_NATIVE_DSH_HOME` 与 `ELECTRON_RUN_AS_NODE`，安装只接受官方 HTTPS nightly 源并按 SHA-512 校验后 `/S`。start/restart 必须显式传入检测到的 DSH home（本机 `C:\Users\Administrator\.dsh`，LAPTOP `D:\DeepSeek Harness\.dsh`），不能一律剥离成默认 home。
- 2026-11-03：`HTTP_STREAM_MAX_AGE` 与 `_HttpStream.created` 未定义，`/plugins/events` 在已有活跃流时重开会 `NameError`；补齐 30 分钟上限与创建时间，新增“活跃流存在时再开一条”的 SSE 回归。
- 2026-11-03：新增 `dsh_plugin.py` 与 `fs/dsh_install_plugin`：从签名清单下载插件 ZIP（SHA-256 校验）或使用本地包，确保 profile 的 pnpm 使用 hoisted 布局，走官方 `dsh plugin add file:` 安装 4 个插件包和 `@deepseek-ai` UI 依赖；备份/恢复 profile `package.json`，校验完成后再重启 DSH 等新 descriptor。
- 2026-11-03：插件源必须暂存到 `data_dir/plugin-source/<version>` 并使用 `GetShortPathNameW` 的 `file:` 短路径；`D:\DeepSeek Harness\...` 的空格会让 pnpm 把参数拆开并回退 registry 404。安装失败时若原 DSH 在运行，要恢复 profile 后重新拉起 DSH。
- 2026-11-03：`DshDesktop.status()` 增加 `surface`（descriptor pid 存活），供 APP 判断“DSH 在跑但无 surface”；不能用 surface 网关的 200/缓存当健康依据。
- 2026-11-03：新增 `app_gateway.py`：在 EasyTier 虚拟 IP 上做透明 TCP 代理，把本机 `127.0.0.1:<port>` 暴露给白名单网段；只接受回环目标，HTTP/WebSocket/TCP 通用。实测服务器经 `10.144.0.2:18080` 取到本机 HTTP 200（262 ms），真实 DSH 经 `10.144.0.2:18081` 返回 303 并签发虚拟 IP authority 的 cookie。4 条单测。
- 2026-11-03：新增 `terminal.py` 与 `fs/terminal_start|write|poll|stop`：目标机器上的持久 PowerShell/bash 会话，输出按字节增量轮询，走现有 Hub fs 通道；用它在 LAPTOP 上执行命令并测出 100 MB 直连 4.09 MB/s，无需用户输入。终端页面 UI 已随 0.2.96 交付。
- 2026-11-03：新增 `apps.py` 与 `fs/apps_list`：读数据目录 `apps.json`（name/port/path），用 `Gateway` 把本机回环 HTTP 服务挂在 EasyTier 虚拟 IP 的临时端口上；只允许 `10.144.0.0/24`，按文件内容哈希热重建。DSH 不进这个目录，避免通用网关拿不到 DSH 本地票据；任何新增暴露面都要走显式白名单，不做端口扫描。
- 2026-11-03：新增 `acp.py` 与 `fs/acp_*`：ACP 客户端（JSON-RPC 2.0 ndjson/stdio），按白名单拉起本机 Harness；`codex-acp` 在 Windows 上是 `.cmd` shim，必须优先解析 `.cmd/.bat/.exe` 并用 `cmd /c` 启动，否则 `WinError 2`。`start` 必须异步握手（立即返回、`ready/error` 走 poll），否则远程 Hub fs 请求会 504。DESKTOP Codex 与 LAPTOP OpenCode 均已跑通 prompt→流式回复→end_turn。`ready` 事件携带 `agentInfo` 与 `models`，模型切换走 `session/set_model`。
- 2026-11-03：`terminal.py` 增加 `terminal_shells` 与 `terminal_start{cwd,shell}`：Windows 支持 PowerShell/PowerShell 7/cmd/Git Bash，POSIX 预留 bash/zsh/sh/fish；cwd 必须是已存在目录。UI 不传 shell 时按目标机默认选择；不要假设对端一定是 PowerShell。
- 2026-11-03：交互终端优先真 PTY（Windows pywinpty/ConPTY，POSIX pty(3)）；`start` 返回 `pty` 与 cols/rows，新增 `resize`。PowerShell/pwsh 必须 `chcp 65001` + `[Console]::InputEncoding/OutputEncoding=UTF8`，cmd `/K chcp 65001`，Git Bash `-i -l`；无 pywinpty 时退回管道并返回 `pty:false`，UI 显示兼容模式。不要给 PowerShell PTY 传 `-NonInteractive -Command -`（那是管道会话用的）。
- 2026-11-03：`_check_dependencies` 只要发现 `pyproject.toml` 的依赖段变化就返回 `dependency_change_requires_manual_install`，没有 override；0.3.3 新增 pywinpty 后 LAPTOP 的整包更新被拦。过渡做法：在目标机 venv 手动装依赖、把新 pyproject 同步到安装根、覆盖 node ZIP 的 `terminal.py`/`fs_service.py` 后通过 Hub `/node/restart` 重启；长期需让 updater 安装/校验 Python 依赖或提供明确的升级包说明，不能把“自动更新”当作依赖变化后的可用路径。
- 2026-11-03：POSIX 读线程不能在 `stop()` 里继续引用 `session.fd`（stop 会把 fd 设为 `None`，线程抛 `TypeError`）。读线程必须在启动时捕获 fd；stop 先置 `session.closed=True` 再关闭 fd。WSL Ubuntu 已实测 bash PTY、resize、stop 无异常。
- 2026-11-04：文件直传基准：100 MB 用 4 MB 分片 + `/fs/read_raw`/`/fs/write_raw` 为 **42.46 s（2.355 MiB/s）**，目标 SHA-256 与源一致；1 MB 分片时是 46–52 s。`MAX_READ` 必须与 `MAX_WRITE_CHUNK` 同为 4 MB，否则读端会把 4 MB 请求夹回 1 MB。单请求流式 `/fs/write_stream` 实测 49.4 s（更慢，已删除，不要复活）。同日 EasyTier peer laptop 188 ms p2p tcp6；LAPTOP WLAN 10.68.68.241 的 11010/445/3389 均不可达（校园网客户端隔离），直传只能走 EasyTier，应用层已贴住该路径（历史 raw TCP 3.69–4.09 MiB/s）。
- 2026-11-04：`_op_drives` 在 POSIX 只返回 `/`、`/home`、`/srv`、`/var/log`，窗口客户端不再拿 Windows 盘符逻辑处理 Linux；`terminal.start` 的 cwd 失效时先回退 workspace 再回退 home，避免跨设备打开终端直接报错。终端 start 返回 `user`/`privileged`，UI 显示 root/管理员。
- 2026-11-04：`easy_tier_address()` 不能只认 `et_*`/`easytier*` 网卡名；Linux 服务器上的 EasyTier 接口名不同，会返回空主机导致 UI 回退 Hub 中转。改为第二遍扫描任意网卡上的 `10.144.*` IPv4。服务器节点实测：上传 1.318 MiB/s、下载 1.590 MiB/s；4 路并发无聚合，说明是公网路径上限而非连接数。
- 2026-11-04：新增远程维护部署形态：`install-node.sh --systemd --user-token --base-url --workspaces-root --allowed-roots`，独立 unit、内存上限、文件写白名单；服务器首装走一次性 user token 换设备令牌，`device-token.json` 600，随后从 `node.env` 删一次性令牌。不要给该节点开自动更新；升级先用 `--install-only` 落地再 restart，保留上一版本目录作回滚。
- 2026-11-04：传输协议改为 croc 11.6.3，新增 `croc_transfer.py` 薄适配层：只拼 `--relay/--code/--transfers/--no-local/--transport relay`、解析官方 CLI 百分比与速度、维护单任务与取消；code 只经 `CROC_SECRET` 传给接收端，不放进参数。croc 缺失、relay 未配、code 过短、源文件不存在都在 spawn 前拒绝。5 条 pytest 通过。
- 2026-11-04：fs 增加 `transfer_send/receive/status/cancel/finish`：源路径走 read guard，目标目录走 write guard，接收写入 workspace/.tether-incoming/<id>，完成后移动到目标并返回字节数。旧分片 status/cancel 在无 croc 上下文且带 path 时仍兼容，避免现有 APP 传输中断。真实 croc 11.6.3 端到端：8 MiB 经本机 relay 发送/接收，finish 后目标文件 SHA-256 一致。**croc 子进程必须带 `--ignore-stdin`**，否则 Node 管道 stdin 会被当成发送源，产生 0 字节 `croc-stdin-*`。
- 2026-11-04：`tether/node/bin/` 入库 Windows x64 `croc.exe` 与 Linux x64 `croc`，`build_release.py` 打 Node runtime 时包含 `node/bin`；`CrocTransfer` 自带发现可用。Windows 上 `scp` 目标名 `croc` 会覆盖 `croc.exe`，必须用 `file` 校验 PE/ELF；macOS 二进制未收。
- 2026-11-04：Linux DSH Web 的一键安装必须同时装 Tether 插件且路径持久：插件包随 Node 归档放在 `<node_root>/packages/`，`dsh_web.py` 复制到 `/opt/tether-node/dsh-plugin/<version>`，等 `$HOME/.dsh/profiles/web` 初始化后停服执行 `dsh plugin --profile web add file:<abs>`（pnpm 在 DSH 自带 node bin 内，必须把该目录加进 PATH），然后重启。不要再用 `/tmp` 暂存，tmp 清理后 profile 的 `link:` 全部悬空，DSH 侧栏里没有 Tether。
- 2026-11-04：croc 子进程必须剔除 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`（含小写）：croc 11.6.3 会把 `HTTP_PROXY` 当作 `--connect` 代理，系统代理一抖，relay 传输就整段挂死（本机 7890 异常时 1 MB 也传不动，接收端显示 `local discovery failed: i/o timeout`）。剔除后 100 MB 随机数据上传 26 s（峰值 5.5 MB/s），下载 106 s（峰值 1.9 MB/s）。
- 2026-11-04：新增 `dsh_web_repair` fs 操作与 `DshWeb.repair_plugin()`：后台重新执行 `_install_plugin()`（复制随包插件到持久目录 → 停服 → `dsh plugin --profile web add` → 起服）。真机从 APP 点击“修复 DSH Web 插件”，`tether-dsh-web` 在 07:26:13 重启，重开工作区后 `button[aria-label=Tether]` 仍在。修复在后台线程执行，POST 立即返回，UI 的 busy 态只覆盖请求本身。
- 2026-11-04：DirectApi 不能监听 `0.0.0.0`：此前云端 Node 的 18895 暴露在所有网卡，runbook 的“仅 mesh+回环”只是防火墙在兜底。`DirectApi.start()` 改为显式绑定 `127.0.0.1` + `easy_tier_address()`（mesh 地址不存在时仅回环）；`stop()` 关闭全部监听。实测服务器 `ss` 只剩 `127.0.0.1:18895` 与 `10.144.0.1:18895`，本机只剩 `127.0.0.1` 与 `10.144.0.2`；经 mesh 终端的 `id -u` 仍返回 0。
- 2026-11-04：`CrocTransfer()` 默认平台不能用 `os.name`：Linux/macOS 都是 `posix`，会跳过 `croc-linux-*`/`croc-darwin-*` 分支，干净节点上随包二进制形同不存在。默认改为 `sys.platform` 并归一化（linux/darwin/nt）。实测服务器在 `PATH=/usr/bin:/bin` 下 `platform=linux`、`binary=.../tether/node/bin/croc-linux-x64`。
- 2026-11-04：`list` 对无后缀文件增加 `format`（512 字节魔数：ELF/PNG/JPEG/GIF/PDF/ZIP/GZIP/脚本/文本/二进制）；`preview` 的 unsupported 结果带 `format`。Linux 实测 `addr2line` 为 `ELF 可执行`、`NOTES` 为 `文本`，NOTES 可直接预览，ELF 显示不支持预览。
- 2026-11-04：新增 `AgentRegistry`（`tether/node/agent_registry.py`）：内置 Codex/OpenCode/Qoder/Claude/Gemini/Cursor/Copilot/Kimi/DSH 的发现规则，`shutil.which` + 版本探测，手动条目存 `<data_dir>/agents.json`（600 目录），提供 `agents_catalog/agents_save/agents_delete`；DSH Web 运行中由 fs_service 注入为可用“本机服务”。不要在这里执行安装，只登记/探测。
- 2026-11-04：Herdr 0.9.5 随 Node 分发到 `tether/node/bin`（win/linux/macos，含 Windows conpty），TerminalService 增加 `herdr` shell；POSIX 启动前自动 chmod 755；Herdr 状态隔离在 `~/.tether/herdr`（HERDR_HOME/XDG_CONFIG_HOME/XDG_STATE_HOME，Windows 启动时临时设置 APPDATA）。不要用 `HERDR_HOME` 单独隔离 Windows 状态，Herdr 仍会读 APPDATA。
- 2026-11-04：OpenCode 用 `opencode serve`（不是 `web`，`web` 在 LAPTOP 1.18.21 报 `ServeError` 且会开浏览器）并注册到 `apps.json`；`OpenCodeWeb` 负责端口 4096–4195、启动等待、`opencode.json` 状态（pid/port）与重启接管。`status` 发现进程已死会清掉 `apps.json` 里的陈旧条目；`stop` 同时支持自己起的与接管的进程。`fs_service._opencode_surface` 把网关 `url` 拼进 status/start 返回值，UI 才不用知道 mesh 端口。
- 2026-11-04：Agent 目录扩到 21 个（Codeg 20 + DSH + Copilot），`resolve_agent_executable` 先 PATH 后 `TETHER_AGENT_HOME`（默认 `D:\Tether\agents`，POSIX `/opt/tether/agents`）；Windows 必须 `.exe/.cmd/.bat` 优先于无后缀 npm shell 脚本。`agents_install` 只用内置 npm 包名，`--prefix`/`--cache` 都落 Agent Home，system 类返回官网地址不硬装。`terminal_start {agent}` 由 Node 用目录里的 `command+args` 起 PTY，绝不让前端拼命令。DSH 的 CLI 是 `dsh <profile>`（本机无 tui profile），Agents 里用 `workbench` 表面切到原生 DSH 工作台，不要起 `dsh tui`。
- 2026-11-04：目录扫描不能串行跑 `--version`：并行（最多 8 路、单次 1.5 s）+ 节点启动后台预热 + 30 s 缓存；本机缓存命中 0.45 s、强制扫描 1.6 s。DSH 的 `--version` 输出是错误提示（缺 DSH_HOME），版本字段置空，不要把报错当版本显示。
- 2026-11-04：Herdr 必须能看见 Tether 安装的 Agent：Windows 的 winpty 不把改动后的 os.environ 带给 Herdr 服务/子 shell，靠 `_session_env` 注入 PATH 无效。改成 `~/.tether/herdr/herdr.cmd` 包装器（ASCII 路径、复制 `herdr.exe` 到本地、显式设置 `HERDR_HOME/XDG/APPDATA/PATH` 再启动），并把 `D:\Tetheragents` 追加到用户 PATH（安装时也自动追加，含备份）。Herdr 新建 pane 从用户注册表读 PATH，实测 `herdr agent start gemini` 成功。不要依赖 Herdr 进程环境给 pane 传 PATH。
- 2026-11-04：账号快照只允许内置组（codex/claude/gemini/opencode/qoder），文件路径写死、不接收用户路径；profile id 必须 `[a-z0-9]{8,32}`，写入 600，切换前不改动未在 profile 里的文件。`agents_test` 用 `--version` 并带 cwd/env，返回码与输出都回传。
- 2026-11-04：账号 `current` 继续按 live 文件 SHA 指纹判断，不写 active 指针（真实换号后自然只有匹配的那份为当前）；`save` 发现实时指纹与已有档案完全一致时直接返回现有列表，避免同一账号重复生成多份“当前”档案。
- 2026-11-04：账号管理接 Codex app-server：`account/read`/`login/start`（device code）/`logout`/`rateLimits/read`；每个档案是一个独立 `CODEX_HOME`（`<data>/agent-accounts/codex/<id>/home`，只放 auth.json/config.toml），添加/重登在档案内做，切换只覆盖 live `~/.codex` 的 auth/config，不碰 sessions。列表首次自动导入 live 账号，`imported` 标记防止删除后又被自动导入；`current` 优先按 JWT 的 account_id 匹配，fake/旧档案回退 SHA 指纹。非 Codex 用 `login_command` + registry 解析后的 executable 生成 argv，由 UI 直接起 PTY；Codex 之外不提供 logout（避免误删 live 文件）。
- 2026-11-04：`agent_accounts.list(fresh=False)` 只返回已有元数据，不启动 Codex app-server probe；只有 `fresh=true` 才并行探测额度/套餐。UI 打开账号先读缓存，再后台 fresh 刷新；目录和账号都写 localStorage，避免每次进页面重扫。
- 2026-11-07：Agents runtime 状态若缺少目标节点的 APP 网关路由，返回空嵌入地址并移除 token；不再把目标节点的 127.0.0.1 地址暴露给远程 APP 浏览器。
- 2026-11-07：Agents runtime 启动与状态以带 Bearer 的 `/api/health` JSON `status=ok` 作为就绪条件；认证探测失败时保留仍存活的进程句柄，避免瞬态超时造成孤儿进程。
- 2026-11-07：Node apply 及同根 managed APP apply 前通过本机 Codeg HTTP 快照检查 prompting、待交互、运行中委派/后台任务，并检查 Croc running；活动时以 `update_busy` 拒绝。按锁定类型兼容旧快照省略的委派/后台字段；字段错误或查询失败按未知状态拒绝。检查与新任务/传输启动之间仍有竞态；Node CLI 更新路径不在此守卫范围，外置 APP 更新不阻塞独立 Node。
- 2026-11-07：Linux DSH Web 安装生成的 worker unit 将 `MemoryHigh` 从 `300M` 提至 `384M`，硬上限保持 `600M`；网关 unit 的 `80M/160M` 配额保持不变。
- 2026-11-07：Node update check/status 回报启动时缓存的 `runtime_version`；只有其与有效磁盘 `current_version` 相同才清除历史 `restart_required`，apply 仍要求真实重启。

- 2026-11-08：Office Word/PPT 预览接入 `office_preview.office_pdf()`，替代 Windows COM 自动化；沿用现有预览缓存、文件读策略与锁，LibreOffice 独立 profile/临时副本和 45 秒边界保留。节点把 `office_missing`、`office_timeout`、`office_convert_failed`、`office_output_missing` 作为明确 FsError code 回传。LibreOffice CLI 已在隔离开发依赖验证版本；尚未在三平台安装包验证。
- 2026-11-08：新增目的节点持久 rclone 作业与 SFTPGo 短期只读授权业务；Controller→两个隔离 Node→SFTPGo/rclone 已验证目录复制、目录 overwrite、keep-both 指名副本和 move，均在本机回环隔离夹具完成并按内容指纹核对。真实跨设备 Mesh、长任务中途取消/APP重开尚未验收；大目录授权指纹仍同步计算。
- 2026-11-08：SFTPGo 每个作业用户 `max_sessions=16`；rclone SFTP remote `connections=9` 对应 4 transfers + 4 checkers + 1 条控制连接，独立可取消 `check --download` 固定 `--checkers 4`，并为其连接池及余量保留会话槽。rclone 官方文档要求连接限额至少为 transfers+checkers+1；并发保持有界且不串行化。
- 2026-11-08：原生 Codeg 经独立 Caddy worker 的 TLS/bootstrap、HTTP 首页与 `/__tether/view` 在隔离 Node 上实跑成功。首次 `/api/health` 返回 Codeg Bearer challenge，定位为 Caddy header_up 先清除后覆写的操作顺序；已移除冲突删除操作，待目标 Node 重载后复验 API 与 WebSocket。
- 2026-11-08：节点 capabilities 与兼容的 `transfer_info` 改报 `rclone-sftpgo` 为默认传输，并单列真实 rclone binary 与 SFTPGo API/SFTP listener 探测状态；Croc 明确标记 legacy，不再作为默认引擎。
- 2026-11-08：隔离目标 Node 重载后，Codeg Caddy TLS/bootstrap、`POST /api/health`（精确 HTTPS Origin）返回 200/version 0.42.0，`/ws/events` WebSocket handshake 连通。无 Origin 的写请求由回环 manager 拒绝，未放宽 CSRF 检查。
- 2026-11-08：Node 增加短期 `hub_files` 权限根校验；共享文件路径按 `Path.resolve()` 后与本次可信 Hub `read_roots/write_roots` 比较。共享传输分别要求源 read、源 delete、目的 write roots，作业线程复制自己的上下文；隔离真实Controller+Node HTTP联调验证允许路径读写、`..` 与目录junction越界拒绝、只读分享拒绝写入及owner既有访问仍工作。未触正式节点。
- 2026-11-08：确认当前 Windows DSH silent installer 使用 HKCU 注册信息并扫描全机同名进程，缺乏可指定 fixture install/profile 的参数；未执行该安装器，避免修改真实用户安装/注册表。需获得可隔离便携运行时后再验证 DSH HTTP 生命周期。
- 2026-11-08：多选独立文件改为 rclone v1.76.0 原生 `sync/copy` + `operations/check` 异步 RC 作业，逐项名称使用 `_filter.IncludeRule`，字节/文件统计也单次 filter size 查询；loopback 临时 RC 实际验证根/嵌套两文件、含 `[ ]` 的字面文件名、未选中项过滤和下载校验。Controller/双Node最新代码仍待一次整体重载联调；未经性能对照，不宣称速度目标达成。
- 2026-11-08：SFTPGo 从固定组件目录启动为每 Node 私有实例，SQLite、随机本机管理员、Ed25519主机密钥、loopback REST 和 mesh SFTP；owner PID/exe/create_time/config-dir 可跨 Node 重启认领，只停止本节点自己的进程。仅在明确环境配置外部管理API时连接外部服务且不接管进程。隔离 loopback 实跑 v2.7.6 core 启停/认领、临时公钥用户与rclone SFTP登录、撤权后拒绝登录。
- 2026-11-08：SFTPGo临时用户用官方 `filters.file_patterns` 锁定所选项与所选目录树，过滤隐藏未选中同级；仅对所选文件/树做 Node Policy/read guard、hash 与 symlink 拒绝，不扫整个选择父目录。对直接祖先目录仅枚举一级子项，拒绝大小写不敏感pattern可能命中的未选中名称。隔离实跑核对嵌套兄弟隐藏/拒绝下载、带方括号文件名字面匹配、撤权后新登录失败；未触及 QA或正式实例。
- 2026-11-08：传输目的端 SSH 公私钥改用已固定 Python `cryptography` 的 Ed25519 OpenSSH serialization，不依赖用户安装 `ssh-keygen`；实际 SFTPGo+rclone 公钥登录已验证。
- 2026-11-08：服务访问的Caddy CA/worker配置同样落在 `service-access` 独立私有目录中；若该目录 ACL 无法收紧，Node仍可运行但原生服务 catalog诚实返回failed且拒绝签发grant，不让状态显示ready。
- 2026-11-08：Codeg `_binary()` 明确接受随包 Node runtime 目录中的 Windows x64 `.exe`、Linux x64/arm64 与 macOS x64/arm64 无后缀 server，并保留仅 Linux x64 的固定校验下载回退。Supervisor 设置 `TETHER_AGENTS_RUNTIME_DIR` 指向 `resources/tether-source/tether/node/bin/agents-runtime`；当前源码包未分别运行五个平台二进制。
- 2026-11-08：Herdr runtime discovery 先读取 Supervisor 传入的 `TETHER_HERDR_RUNTIME_DIR`（`resources/tether-source/tether/node/bin`）；打包路径缺失时 fail closed，不误启动系统 PATH 中另一份 Herdr。尚未做各平台打包Node启动验证。
- 2026-11-08：选中目录的SFTPGo授权仍同步遍历该选中树做 Node Policy 验证和完整SHA256指纹，适合小文件/普通工作区，但大目录授权仍可能超过Hub RPC预算；Controller需使用持久 authorizing 状态异步协调，且不能降低路径权限/完整性校验。
- 2026-11-08：隔离 Node 启动时观测到约 2 秒 event-loop delay；source Node 还曾约每 10 分钟观测到 1–1.8 秒延迟。根因未定位，作为后续稳定性线索保留，尚未做泛化测压。
- 2026-11-08：SFTPGo 私有实例目录、SFTP 临时授权元数据目录、rclone transfer-grants 目录统一调用 `mesh_runtime.secure_private_directory()`；仅修改精确子目录权限（POSIX 0700；Windows 当前用户与 SYSTEM ACL），目录权限设置失败即拒绝写入秘密，不改父 data 目录。helper 在 integration 下新建的短期临时子目录上通过验证；SFTPGo Node 进程加载后的隔离回归待本轮重载。
- 2026-11-08：Node `service_access`/`agent` 接入 `desktop` service：Catalog返回MeshCentral实际状态，可信Hub open创建MeshCentral原生guest share，Caddy逐grant origin反代本机HTTPS并信任私有证书；close先停Caddy再核MeshCtrl revoke，renew轮换guest路径并回传新descriptor。Node忙闲只查Tether Agent任务、DSH/Codeg活动，不因文件传输繁忙强制只读；descriptor/catalog带view-only原因码。Caddy 2.11.9 `adapt --validate` 与9个Node模块语法检查通过；MeshAgent首次安装/注册、真实服务打开撤销与UI会话尚未实跑，保持诚实stopped/missing。
- 2026-11-08：定位10分钟一次的EventLoop阻塞候选为 `_warm_updates()` 中的同步 `NativeSurface.active_profile()`/`select_profile()`：DSH宿主pid不可用时会遍历本机进程cmdline；profile选择会枚举文件夹。仅将该profile探测移入 `asyncio.to_thread`，周期更新检查原已在线程；代码与其他Node模块语法检查通过。具体观察到的延迟与该定时扫描相关性仍待新日志确认，未宣称稳定性问题已彻底解决。
- 2026-11-08：Node `fs_service` 新增 `hub_mesh`私有RPC `mesh_apply/status/remove`，校验短authority、目标/network/instance/config_revision，mesh配置只从authority接收，实际委托EasyTierRuntime并回传其安全node/peer状态；旧revision和身份不明的进程拒绝remove。未apply新网络、未启动TUN，待Controller端接线后隔离运行。
- 2026-11-08：修正传输Node的Hub RPC expiry合同：每个 `hub_transfer` authority必须含 `issued_at` 且存活≤60秒；SFTPGo grant租期独立通过 `grant_expires_at` args传递，Node限制≤1小时并映射给grant/renew/prepare。Controller已改为每RPC短票据，同时保留长grant租期；此前选中项作业因此失败的结果留作QA记录，恢复分支见下条。
- 2026-11-08：修复同 operation 的传输恢复：若新鲜 Hub 授权与已准备 payload 已存在，但目的节点此前无 SQLite job，`transfer_job_retry` 按首次 start 创建该作业；已有 failed/interrupted 仍显式 retry，已有 active/completed 按原 payload 幂等返回。Node 侧本地隔离链路检查发现并修复 Ed25519 密钥临时文件名碰撞（`with_suffix('.tmp')` 让私钥、公钥共写一个路径）；现在分别以原文件名加 `.tmp` 原子保存，并对本地同作业 prepare/start/retry 加锁。另将 `_connect()` 改成提交/回滚后总是关闭 SQLite 句柄，解决 Windows 临时 data fixture 无法清理并避免轮询泄漏句柄。局部隔离链路验证私钥可导出匹配公钥、重复prepare复用同一公钥、无job的同ID retry只落一条queued记录、重复retry不增加attempt；rclone运行器被局部替身禁用，未运行传输。早期真实 retry 分别停在 Controller `status not_found` 和 Node prepare WinError 2；当前 Node 修复尚待主线程统一QA确认。
- 2026-11-08：目标端传输 keypair 原子落盘、prepare/retry幂等和 SQLite 句柄关闭改动加载后，主线程沿原 Controller→双 QA Node→SFTPGo/rclone operation_id 执行了一次真实 retry：2个文件、3712 bytes completed，源/目的 SHA-256 一致。此证据只覆盖本机隔离目标与该作业，未覆盖正式节点或跨设备 EasyTier。
- 2026-11-08：替换 DSH Web 宿主旧 `/root`、`/opt`、systemd 与 PATH/npm 探测路径，新增固定官方 DSH 0.2.1-rc.5、分开的 bundled Node.js 与冻结插件 0.2.93 检查，单独私有 DSH_HOME、loopback 随机端口、后台启动/健康认领/精确停止；原 NativeSurface 可从 Desktop home 回退到受管 Web home，凭据描述符只在目标私有目录。service_catalog 将受管 runtime 显示为 stopped/starting，首次 service_open 明确触发启动并在异步准备时返回 `service_starting`。第一次Windows宿主实跑发现过滤环境变量时漏传`SystemRoot`，Node crypto随机初始化失败；补入系统根环境映射，并让受管进程排空输出reader后再删日志。最终候选DSH树+冻结插件和bundled Node 24.22.2在临时隔离DSH_HOME中安装插件、启动Web，NativeSurface私有认证后的首页HTTP 200；公开状态未含认证URL，进程按PID/exe/create_time认领并确认停止。相关五模块 `py_compile` 通过。尚未纳入正式安装包，亦未做跨平台页面/模型任务验收。
- 2026-11-08：Node 统一原生 DSH home 解析顺序为 `TETHER_NATIVE_DSH_HOME`、显式 `--dsh-home`、`DSH_HOME`、用户 `~/.dsh`；Node DSH SDK 与 session history/NativeSurface 共用该 home，避免 APP 默认传入源码/包内空目录。受管 Web 继续使用 Node 私有 `data_dir/dsh-web/home`，不复制或覆盖既有 profile。
- 2026-11-08：实现 `tether/node/files_http.py` 固定 HTTP allowlist 与 Starlette/Uvicorn loopback 生命周期；`service_access.py` 接入 files grant 的实际 Caddy upstream，并透传真实 method 检查、共享/owner scope 与撤权回调。JSON metadata 操作复用 FsService；原始 content GET 支持 ETag、Range/offset/limit，PUT 支持空文本、expected SHA/absent 与现有编码换行，binary 采用现有原子 writer；文本/图片/PDF/Office preview 以原始 bytes 返回并由JSON元数据保留目标/路径/版本/类型。读写发布与grant revoke通过per-worker publish lock串行化，防止撤销后仍发布。一次临时scratch ASGI route验证实际FsService授权链：list 200、空文本新建200、raw GET 200、旧版本编辑409且数据不变、上传中撤权403且未发布。该场景使用临时QA worker/mesh stub，不验证Caddy、Controller或原生EasyTier；根线程负责后续真实Caddy入口接线。
- 2026-11-08：Hub 传输authority要求服务端选定的共同 `network_id`，源SFTPGo授权host从对应受管EasyTier实例实际IPv4取得，不再选择首张10.144网卡；准备元数据绑定该network_id，续租和作业start验证网络一致。Node `mesh_status`改用 `status_for_network()`并回报 `busy/busy_reasons`；revision变化会重启EasyTier时，如果有活动service worker、rclone作业、SFTPGo授权或远控share则拒绝 `mesh_busy`，不改配置。SFTPGo如需更换绑定也先检查活跃授权/作业。项目scratch loopback fixture新增固定network/两instance状态stub，仅对QA network返回127.0.0.1；脚本未启动Node且不启动EasyTier，不能替代原生多网络联调。
- 2026-11-08：Node 更新入口读取固定 `TETHER_NODE_UPDATE_OWNER`。当 packaged APP 通过 `app_installer` 拥有 `resources/tether-source` 与 `tether-runtime` 时，Node component 只保留只读 `status`，拒绝 check/prepare/apply，避免 APP installer 与 Node 自更新双写相同资源；capabilities明确回报 `node_update_owner/node_self_update_enabled`。其他独立 Node 环境保持原更新路径。Node源码已完成定向导入检查，APP侧按钮尚未据capability隐藏。
- 2026-11-08：新增完整 headless runtime 的 `bundle_installer` 更新归属；与 `app_installer` 一样只允许 Node 更新状态读取，拒绝旧逐文件 Node 更新，避免混合 Python 源码与原生组件。完整包的本地安装/切换由 `laptop/install-node.sh` 管理；远程 Debian 包更新若要启用，必须由包安装器/更新事务负责，当前 Node UpdateManager 不直接执行 dpkg。
- 2026-11-08：新增 `debian_package_update.py` Node适配器并接入`deb_package_manager`：从UpdateManager签名/哈希校验后的prepared_id加载`tether-node` Debian artifact metadata，Node独立核SHA/size与`dpkg-deb` package/version/amd64；只在Debian/Ubuntu、root、准确`tether-node`包已安装且`tether-node.service` MainPID就是本Node时启用。上一版包须从私有Node缓存或APT cache验证后备份；安装提交到独立 systemd transient unit，marker落在Node持久data目录以便新进程按dpkg版本对账。Node适配器与UpdateManager正式shape已源码对齐，模块import和AST检查通过；尚无Linux候选deb实装、dpkg事务或真实失败恢复证据。
- 2026-11-08：按 MeshCentral 隔离 TLS 握手实测将 Desktop Caddy upstream SNI 的固定值改为 `localhost.`，继续信任 MeshCentral root CA，不改动验证链或跳过 TLS。
- 2026-11-08：Caddy worker 存储键由 actor+service 扩展为 actor+service+grant；不同目标设备/授权的同一服务不再互相冲突，grant 重试复用自身worker，revoke只终止匹配grant并保留其他授权。隔离对象验证覆盖双grant并存、重复issue幂等和A撤销不影响B；未启动 Caddy 或 QA 服务。
- 2026-11-08：同 grant 启动 claim 前移到首次锁内检查，并在 `finally` 释放；同 grant 第二个请求在网络解析/上游探测/Caddy 配置创建前返回 `grant_start_in_progress`，不会创建后再停止竞态worker。隔离阻塞 resolver 验证claim时序与失败后重试可重新claim；未启动 Caddy 或 QA 服务。
- 2026-11-08：Debian Node候选包元数据按dpkg-deb多字段带标签输出逐项解析；在写事务marker/调度systemd transient unit前运行 `apt-get -s --no-download --no-install-recommends install <candidate.deb>`，只接受方案中`tether-node`本身的Install/Configure，额外包变更或依赖缺失即拒绝，维持旧包不动。尚未拿Linux候选实包执行模拟/安装或回滚。
- 2026-11-08：新增 `pair_cli.py` Linux 交互配对入口，复用 Hub `/api/pairing/exchange` 一次性码兑换；只接受配置的 `wss://` Hub URL、默认验证 HTTPS 证书、拒绝重定向，配对码仅由终端隐藏输入。保留既有device_id，重配前提示凭据轮换；兑换成功后原子写 root-only `node.env`（0600），移除旧 user token，再启用并重启 `tether-node.service`。替换前写入失败会保留旧配置；若原子替换后目录fsync失败，则明确报告凭据已写但未确认持久化。配对/服务真实安装流程尚未实跑；headless发行包需包含配套launcher并将模块加入PyInstaller dispatcher。
- 2026-11-08：EasyTier适配增加唯一可信 `service_ip` 映射、静态 TCP ACL（仅 Caddy 52000–52063 与 SFTPGo 20222），Caddy/SFTPGo限制绑定127.0.0.1；RPC whitelist只允许文档保留网段，Node不再通过无认证RPC读取网络状态。Linux root Node将EasyTier子进程降权至`tether-easytier`并使用`setpriv`。本机loopback API新增按device/network受限的SOCKS路由查询，rclone目标作业通过选定网络的本地SOCKS访问源SFTP。官方v2.6.4对实际渲染配置`--check-config`返回0；此前无TUN ACL allow/deny探针只证明隔离核心小范围路径，Caddy+Files与rclone完整叠加路由仍待一次协调联调，peer connectivity仍明确为unknown。
- 2026-11-08：远程桌面ServiceAccess descriptor暴露 `native_session_expires_at`；Hub租约延续时 Node以MeshCentral原生share expiry为上限、保留原guest path，不通过常规续租替换share。原生share过期或撤销时明确返回对应失败码。尚待Control同步接受Node确认的实际lease到期时间。
- 2026-11-08：可信 `hub_mesh` remove 在 Node 已无该实例时，若停机状态明确为 `stopped` 且本地实例身份未冲突，回传受信 authority 的 config revision，允许 Controller 幂等完成旧成员清理；未知/未验证进程仍拒绝。两个定向测试通过。
- 2026-11-08：旧 Controller 行保留连字符UUID，而 Node EasyTier 运行时用32位hex；Node现仅对已校验UUID的内部 network/instance 比较按语义hex规范化，Hub响应仍回显authority原格式。覆盖 mesh_apply/status/remove、service/SFTP地址、rclone SOCKS和本机route；未知/非UUID仍拒绝。两条针对性FS测试通过。
- 2026-11-08：原生 EasyTier + 两节点 QA 实际业务到 Files `service_open` 阶段失败，Controller 返回 `caddy_health_failed`；保留配置显示站点为 `https://10.224.0.4:52000`、Caddy bind 127.0.0.1、TLS internal，已核发叶证书 SAN 与目标服务 IP 一致且根 CA 存在，Caddy stderr按当前实现被丢弃。根因是健康探测用IP literal作为TLS server name，不会提供可用于Caddy站点证书选择的SNI。按官方Caddy `default_sni`全局选项（仅缺失SNI时指定默认TLS server name）在每个worker设置该服务IP；继续使用同一内置CA、客户端IP证书验证与原Host/授权检查。隔离`caddy adapt`退出0；尚未重跑Files/transfer业务。
- 2026-11-08：Caddy每个worker的默认runtime logger改为写在该worker私有目录的 `caddy-runtime.log`，使用Caddy file writer限制1MiB滚动、最多保留2份且最长24小时；未开启HTTP access log。官方Caddy 2.11.9 `adapt --validate`已接受新全局logging配置。该文件可能包含上游错误上下文，读取时只提取错误类别/上游信息，不原样公开日志。
- 2026-11-08：原生两leaf网络诊断中，`mesh_runtime._status_locked()`仍只验证进程身份和本地SOCKS监听，`peers`及`peer_connectivity`保持unknown。v2.6.4 leaf配置加入`disable_relay_data=true`，与Controller发放的allow_relay路由通告配合；保留no-TUN、smoltcp与现有精确服务端口ACL。Caddy已打开但一次curl SOCKS请求以97退出；此前脚本丢弃curl stderr且清理了叶membership，因此具体失败层尚未确认。需统一QA加载后一次最小受控SOCKS→Caddy bootstrap诊断，不能把本地监听ready当作peer联通。
- 2026-11-08：EasyTier配置渲染从受信X25519私钥派生并同时写入Base64 `secure_mode.local_public_key`，保留原私钥字段；修正`--config-dir`加载时依赖公钥字段缺失的问题。仅做源码/密钥派生定向检查，未启动EasyTier服务。
- 2026-11-08：Service catalog 对 Codeg/Herdr 的状态按 bundled 可执行文件区分 `stopped` 与 `missing`；运行中但健康检查失败返回 `failed`。查询仍只读，不隐式启动代理。
- 2026-11-08：EasyTier credential leaf 配置省略 `network_secret`，不写空字符串。EasyTier v2.6.4 `core.rs` credential 分支调用 `NetworkIdentity::new_credential()`，将network secret设为`None`；TOML空字符串会反序列化为`Some("")`，语义不同。尚待本轮原网络 retry 和两leaf业务验证。
- 2026-11-08：MeshCentral私网上游 TLS SNI/证书名称改为 `127.0.0.1`，与新 leaf 的 IP SAN 一致；继续校验来自 Node 私有 MeshCentral root CA 的证书链，不放宽 TLS 验证。定向远控 guest 流尚待实际通过验证。
- 2026-11-08：EasyTier使用官方 `file_logger` 将原生日志写入每个私有实例目录，2MiB、最多2个滚动文件；产品默认warn级，只有隔离诊断环境同时设置 `TETHER_EASYTIER_DIAGNOSTICS=1` 和 `TETHER_EASYTIER_LOG_LEVEL=debug` 才启debug，并将 `RUST_LOG`固定为相同级别。Node公开日志不接收原始EasyTier stderr。静态配置校验通过；本轮active叶在此日志改动前已启动，待原生诊断数据读取完成后才重载。
- 2026-11-08：更正 EasyTier 原生日志接线：v2.6.4 的 `run_main` 从 CLI `LoggingOptions` 初始化全局logger，配置目录内 TOML 的 `[file_logger]` 不会启用文件输出。现在启动受管core时传官方 `--file-log-level/--file-log-dir/--file-log-size/--file-log-count` 参数，默认warn、隔离诊断开关才使用debug，写入私有实例目录且限2MiB/2份；移除无效TOML表与冗余 `RUST_LOG`。尚待重载当前QA leaf并确认原生日志实际生成。
- 2026-11-08：修复 EasyTier credential leaf 未进入 credential mode 的启动参数：v2.6.4 `core.rs` 对配置目录合并依赖 `--network-name` 匹配，并从官方 `ET_CREDENTIAL` 环境变量读取credential；Node现在将经Hub验证的网络名作为非秘密CLI参数传入，将credential仅放入过滤后的子进程环境，不放argv/日志。`--check-config`与实际启动使用同一组合，且所有标准输出/错误仍被抑制。官方 source 明确 `NetworkIdentity::new_from_str` 会把缺失secret默认为空后构造常规identity，只有 `merge_into` 匹配后 `new_credential` 才产生凭据身份。待同network实际reload观察叶认证/route。
- 2026-11-08：原生leaf只有issuer控制连接，Files请求从SOCKS返回remote timeout；私有原生日志显示peer打洞无法取得地址，两个leaf配置的`listeners`为空。按EasyTier v2.6.4原生listener配置给叶实例增加动态TCP/UDP监听（`0.0.0.0:0`），继续credential secure mode、精确proxy CIDR与服务端口ACL、no-TUN/smoltcp及`disable_relay_data=true`。同revision只允许一项窄旧配置迁移：删除旧忽略的file_logger表，并将空listeners换成本固定动态监听对，其他配置必须完全一致。待同身份重启和一次Files SOCKS业务验证。
- 2026-11-08：修复真实单文件传输校验：一次跨EasyTier→SFTPGo→rclone作业已复制41字节到隔离staging，但旧验证把“远端单文件 + 本地单文件”当作rclone check filesystem根路径，返回“is a file not a directory”。单文件现在和多选文件一样通过异步原生RC `sync/copy`与`operations/check`，附精确IncludeRule；继续使用RC job状态/取消，校验成功后再原子发布到用户目标。待目标Node加载后对原operation显式retry，并核源/目的SHA-256。
- 2026-11-08：DSH原生主页401已定位为官方DSH cookie audience按Host绑定：NativeSurface从私有token URL取得的cookie面向127.0.0.1:<native-port>，Caddy此前向上游改写Host为外部请求host，导致原生认证拒绝。DSH分支现在保持Tether forward_auth先校验外部Origin/worker/cookie，再把Host与Origin规范到该DSH loopback host:port；不扩大Origin白名单、不向UI发DSH token。需重载目标Node后实测页面及静态/WebSocket请求。
- 2026-11-08 19:18：原生业务交接（QA保留）：同一隔离team EasyTier网络 `12422c03150d483a9f86c97899d04450` 与 QA-SOURCE-01/QA-DEST-01 memberships 保留。已通过：两个Node真实leaf route lookup 200；经source SOCKS、Caddy内部CA TLS访问目标Files，service open/bootstrap/list通过；创建46字节文件并raw readback一致（`integration/native-mesh-business-results/files-write-aa5e55a9c69d.json`）；原operation的单文件SFTPGo/rclone复制retry完成41字节，源/目标SHA-256一致（`integration/native-mesh-business-results/native-transfer-621f6fe62c0d-retry.json`）。未通过/待验：DSH既有service open/bootstrap曾200/204，但旧Host authority导致原生主页401；`service_access.py` 已按原生cookie authority调整DSH上游Host/Origin与Cookie注入，Caddy 2.11.9 adapt校验exit0，源码加载后的真实页面/静态/WS验证因隔离Hub session已过期而返回401 authentication_required，未创建grant。Codeg service_open曾409 network_not_connected，Controller已定位expired legacy grants（source_device_id/network_id空值）的target service_ip校验分支；尚无修复后成功证据。业务记录：`integration/native-mesh-business-results/files-bootstrap-shape-c5e2aa4c760b.json`、`files-write-aa5e55a9c69d.json`、`native-transfer-621f6fe62c0d-retry.json`、`service-page-native-0ab25fa5.json`、`native-dsh-workbench-final.json`。当前节点：source PID 9224/32103（本agent未持有其exec session id），destination PID 5028/32104/session 80835；各自EasyTier受管实例均identity核验存活，PID分别47076、27724，绑定上述network。当前没有存活的Node自有Caddy worker或DSH Web进程；对应旧process manifest不代表活进程。外部隔离SFTPGo PID41888由root持有，不属Node子进程。未撤销QA整网/成员；本批临时Files service grants已撤销。

- 2026-11-09：对 app_installer owner 的 APP 更新请求走本地 Electron updater 委托，不调用 Node legacy ZIP manager；Node 只在 bridge 可达时报告实际 APP 版本/安装态。HTTP 客户端禁用代理并拒绝重定向，bridge 失败作为 update_result 返回；apply 先向 Controller 确认 accepted 再让 APP 提交安装。
- 2026-11-09：使用单独的 TETHER_NODE_SELF_UPDATE_ENABLED=0 标记隔离 QA Node，capability 与直接 Node 更新写入口都拒绝更新；提示“该节点已禁用自动更新”，保留 TETHER_NODE_MANAGED 的原有 Supervisor/重启语义，未设置自更新标记的独立 Node 保持原策略。
- 2026-11-09：恢复 legacy APP apply 的既有8–160位 prepared ID 字符集合与进程内准备集合校验；Electron 安装提交失败写入既有 update-result 状态，Node status 转交持久 job 诊断并解除更新阻塞，新 prepare/apply 清除此错误。
- 2026-11-11：Node update_call 接入 commit/rollback；两者只处理对应 prepared_id，不触发 Node 重启。协议定向测试通过。
- 2026-11-11：Node commit 继续不重启；成功 rollback 返回 restart_required=true，在响应发送后关闭连接并让主循环执行一次 Node 重启。
- 2026-11-11：将 Codeg Agent 主页接入原生 `agents` workbench route，新增 Sidebar/标题入口，并复用原生 tab API 启动指定 Agent；移除每会话 fixed 覆盖层、250 ms 几何轮询和广域隐藏原生分隔条的 CSS。`agents-runtime-codeg.patch` 已定向再生，clean source 正向与 canonical source 反向 apply check 通过；单次静态构建和实机部署待依赖恢复。

- 2026-11-11：修复 Codeg 初始 ctiveTabId 恢复覆盖显式 gents route；只忽略首次 null→非空 tab 初始化，后续本地切换及 remote activation 保留原行为。tracked Codeg patch 定向加入 layout.tsx hunk，clean forward/canonical reverse apply-check 通过；增量 Next 构建并更新 LAPTOP-01 静态 web，四个入口响应哈希已核对。


- 2026-11-11：LAPTOP-01 原生 Codeg 默认主页修复静态部署后，Terra 实机确认关闭/重开默认 Agent route、既有 nonce 会话返回与 Codeg 文件编辑器分隔条拖动；只读 QA 文件、未输入/保存；保留原始 web rollback。


- 2026-11-12：Herdr terminal dock 可从本机 Agents Runtime 鉴权读取选中 `acp_list_agents` canonical record，只接受 enabled/available agent；复用 Herdr project session 的真实 PTY、CLI workspace/tab 与严格返回的 pane ID启动，shells 响应 flat `herdr_agent_start` 能力标记。Agent env只在本次 CLI 启动内存传递，错误清理本次 tab/PTY，不停止既有 Herdr server；尚待本机 Codeg agent readiness 实测。
- 2026-11-12：Herdr Agent类型对齐UI当前八个 canonical Codeg IDs；POSIX project session也向terminal_start返回专用session元数据，无项目目录时不走普通终端cwd fallback。环境先恢复原`APPDATA/XDG_CONFIG_HOME/XDG_STATE_HOME`（缺省用用户目录标准路径）再叠加Codeg record.env；workspace就绪/create/agent启动预算分别约2/1.5/7秒，以约束同步fs请求不超过20秒。focused Python suite 41项通过，实际Agent readiness待真机验证。
- 2026-11-12：Herdr Agent 启动在认证 Agents Runtime canonical record 后，先尊重其 PATH 与 Node PATH；CLI 未解析时只从现有本机 Agents 安装目录发现八类 vendor CLI 并将所在目录加入本次 pane PATH。找不到 CLI 返回 agent_unavailable；Herdr启动失败仅反馈固定阶段枚举，不透出 CLI stdout/argv/env。focused terminal/runtime suite 待验证。
- 2026-11-12：focused `tests/test_terminal.py` + `tests/test_agents_runtime.py` 53/53 通过，覆盖 canonical eight CLI discovery、双 PATH 保留、缺失 CLI 拒绝和 Herdr safe phase error。实机 Herdr Agent readiness仍待受控重验。
- 2026-11-12：Tether typed CLI start 复用 fresh authenticated Codeg `acp_list_agents` record/env；只接受 Home 支持的 canonical agent type + 有效 cwd，Node Registry 仅用于路径发现；TerminalService 通过现有 agent PTY 启动并返回 `runtime_agent_start` 协议 capability，不经过 Herdr workspace。
- 2026-11-12：typed CLI 先用 Codeg record 配置及 Node PATH 解析可执行文件；仅未命中时才读取 Node Registry 作为路径候选，避免 PATH 已可用时执行昂贵 catalog 版本检测。
- 2026-11-13：Agents Runtime 仍以单次认证 health 控制公开 status；service catalog 复用该结果，避免紧邻的第二个 0.8s health 探测造成 `codeg_health_failed`。typed Herdr/CLI 则以本次真实 Bearer `acp_list_agents` 请求验证运行时和 canonical record，避免先被无关的短 health 请求误拒；死进程、端口/token 缺失或错误凭据仍失败。定向本地 HTTP 行为验证及 `tests/test_agents_runtime.py` 30 项通过，未改目标机。
- 2026-11-13：health readiness 与其他本机 API 请求统一使用显式 `ProxyHandler({})`，确保配置了坏 HTTP_PROXY/缺少 localhost bypass 时仍对 loopback 直连；本机 Desktop Node 代理变量全不存在，健康探测连续 200（4–16 ms），未把代理列为当前实机故障根因。真实双 HTTP server 测试证明默认代理路径返回502、显式无代理 health及认证catalog成功。
- 2026-11-13：F175 分离 APP installer owner 与 Node self-update owner；owner 注册的 APP loopback bridge 需回读匹配 device/controller/semver 后才替换，token 与 endpoint 仅存内存。data_dir 只原子保存 owner、device/controller、最后验证 APP 版本，Node 重启后桥不可用时仍如实报告该版本并等待 APP 刷新注册。
- 2026-11-13：F175 使用现有 `_controller_origin` 统一 WebSocket/HTTP origin 规范；旧 managed/env bridge 在旧 APP status 缺少身份字段时保持版本可用，外部 owner bridge 仍严格要求设备与 controller 匹配。

- 2026-11-12：将 canonical Codeg `tab-store.ts` 的 11 个 Tether 状态 hunk 补进 tracked patch，修复 clean CI 中 `TabItemInternal.forceAgentSelection` 类型与行为缺失；无其他源文件差异遗漏。
- 2026-11-12：Herdr 官方 `agent_not_ready`（例如交互式 Codex 升级提示）现在作为用户可处理的 `blocked` 状态返回并保留本次 PTY/tab；成功启动返回 `ready`。其它启动失败仍关闭本次新建 tab 并停止 PTY，`agent_wait_timeout` 映射为脱敏 `agent_start_timeout`。仅源码与 focused 验证，未部署。
- 2026-11-12：统一 Agent 新建流程：默认只在首次成功空 tab 快照后进入 Agents；重复 New Chat 侧栏项移除，标签/快捷键入口转到 Agent Home 并保留项目上下文；强制选择的结构化草稿隐藏 Codeg 欢迎模板，保留原生 ChatInput、已选 Agent 与连接诊断。简体中文新建操作与草稿 tab 标为“新建任务”。38 个 focused tests、production TypeScript 检查与 Codeg patch 双向 apply-check 通过；Node 24.22.1 单次 Next 静态构建成功，1007 文件 ZIP/manifest 已生成，未部署。完整哈希见 `.scratch/qa/codeg-unified-agent-flow-20261112/manifest.json`。

- 2026-11-13 F154: 仅保留Herdr CLI agent-start JSON timeout的tab/PTY，返回agent_state=unverified；保持真正进程调用超时/其他fatal清理。Root独立36项通过，独立候选QA实际ready；未发布/部署，超时保留分支实机待验。

- 2026-11-13 F164：canonical Codeg patch仅重生成route-context源码与测试两段，其余37段保持；新增Home/会话URL标记同步供重新授权恢复页面。Root独立36项native/4项route测试及完整39段reverse apply-check通过，两个新段在官方e317基线上forward通过；等待preview.2构建、部署与真实重连验收。

- 2026-11-19：Windows Node console默认端口统一为18894，agent argparse与console.start共用默认值；TETHER_CONSOLE_PORT及--console-port覆盖仍有效，其他平台维持18893。
- 2026-11-19：Windows新建受管SFTPGo实例改用Bolt及`sftpgo.bolt`，与随包Windows二进制一致；已有`sftpgo.db`继续使用SQLite且不迁移，其他平台不变。
- 2026-11-19：目标端原生rclone作业优先使用授权源指纹验证本地暂存文件；错误SHA在发布前失败，已授权指纹匹配时跳过rclone二次下载校验。

- 2026-11-21：恢复已配对网络前核对 Hub 授权、现有实例、配置修订和服务地址，保留现有成员 WSS 配置。

- 2026-11-21 Windows 预览使用 DSH 已锁定的本地文档引擎，并兼容原安装的有效外置转换器路径。
- 2026-11-22：Windows APP 自带的冻结 Node 从安装包的 resources/tether-source/version.json 读取版本，避免 PyInstaller 解包目录缺少元数据时上报旧默认版本。
- 2026-11-23：`agents-runtime-codeg.patch` 由锁定干净基线（0.42.0 tarball，与 pristine HEAD 内容一致）→ canonical source 全量 LF 再生：99 文件（42 改/9 增/48 删，全部 src/），9838 行，含 pick_kind/pick_multiple 通用桥与六个新接线文件；干净副本 LF/CRLF 正向、CS 原样副本反向 apply 均通过（脚本见 .scratch/gen/verify_codeg_patch_0510.py）。CS 静态构建部署后两侧 index.html sha256=fdac4e35…5312。CS vitest 补丁相关 9 文件 140/144 通过，4 项失败为 canonical source 既有（sidebar Clone Repository 头动作×2、route-sync 文本×2），未改源码。
- 2026-11-23：`native_surface.py` 在途向本插件 bundle（单文件离线验证）锚点注入 `tether_dsh_directory_flow.js`，tether_native=1 的映射 DSH 目录选择改走 Tether 宿主资源管理器；不写 DSH 磁盘/.dsh，标记已存在或锚点不唯一即放行。需 Node 重启生效；片段每次请求现读，改片段无需再重启。仅重启 Node 未重启 APP 时宿主缺席，选择请求 300 秒后按取消兜底。离线证据：.scratch/dsh-pick/injected-{single,combo}.js 均 node --check 通过。
- 2026-11-23：Node 自管 managed mesh 生命周期：`mesh_supervisor.py` 30 秒单飞巡检（stopped→`restore_stopped_network`，退避 5–60 秒；旧 launch 签名→`relaunch`；unverified 一律不杀），`mesh_runtime.py` 用 record 记录的可执行文件做归属判定、RPC 白名单收紧为 `127.0.0.1/32` 并以 `easytier-cli ... peer list` 读回 peers/cost/tunnel/latency/loss/nat（读不到保持 unknown），console 新增 `/mesh` 摘要且 route 附带 peer 字段。preview 部署表补 `mesh_runtime.py`/`mesh_supervisor.py`/`fs_service.py`。
- 2026-11-24 传输优化（分支 codex/net-transport-opt）：`console.py` 改 HTTP/1.1 保活（同连接 200 次 `/state`：accept 200→1、4.80→2.57 ms/次）；`sftp_relay_client.py` 桥并发 10→32、backlog 8→32（旧上限挡掉换路 challenger）；`transfer_jobs.py` 多分片阈值 32 MiB→8 MiB（24 MiB：1 流 0.53 vs 4 流 1.85 MB/s）。数字与回滚见 docs/NET_TRANSPORT_OPTIMIZATION.md。
- 2026-11-24 工作台首屏 502：Caddy 每个请求都 `forward_auth` 到同一个 loopback Python 服务，默认 accept backlog 5 且每次 `Connection: close`；Codeg/DSH 首屏几十个并行资源在 Windows 被拒连，Caddy 回空 502（LAPTOP-01：串行 20/20 成功，8 并发 2 个、16 并发 8 个、32 并发 22 个 502；Caddy 日志 `dial tcp 127.0.0.1:51474 ... actively refused`，页面停在 spinner）。改 `_ManagerServer`（`request_queue_size=128`）并保持 HTTP/1.1 长连接（`/__tether/view` 先读掉 body、错误路径才 close、idle 75 秒），回归 `tests/test_service_access_manager.py` 4 项通过。

- 2026-11-27 Linux arm64 按本机架构选择 croc 二进制和 Debian 更新包。

- 2026-11-30：DSH 旧未登记会话按 Host 快照 cwd 校验已知工作区，并排除归档、子会话及模糊归属；Herdr 控制转发沿用 Node 会话范围。原生 DSH 继续单一写入者。源码针对性检查通过，后端构建与实机交付另记看板。

- 2026-12-01：Herdr 现有私有 start 允许省略 Agent 创建空工作区，由现有 pane 订阅发现根窗格。能力回执增加 `herdr_empty_workspace`，保留旧调用语义。
- 2026-12-01 · 原生 DSH 会话归档走同一 Host 的 workspace/archiveSession；会话索引附带完整归档集合及唯一项目成员，供 CodeG 刷新归档标记。

- 2026-12-04 · 1.0.2 节点首次注册超时后重新选路，Windows 首份硬件清单不全时下次补采。

- 2026-12-04 · 1.0.3 · 通过目标 DSH 查询网页账号和 API Key 的配置状态，兼容没有账号接口的旧插件。

- 2026-12-04 插件安装和更新复用同一组 DSH 宿主界面组件名称。

## 2026-12-13

- 补充 Antigravity IDE 安装路径，区分桌面应用与可执行的 agy 命令。
