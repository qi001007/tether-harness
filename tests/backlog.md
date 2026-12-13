# 修改记录
- 2026-12-14 覆盖 Windows 与 Linux 默认组合、选做 Mac、缺件及更新清单的校验。
- 2026-12-14 覆盖终端登录能力、重复登录链接只打开一次及手动重开。
- 2026-12-14 复现打开、回到窗口与刷新导致三次重复查询，加入一次查询及桌面未连接时跳过检查的回归测试。
- 2026-12-14 将 DSH 升级测试时钟限定在被测模块，后台服务不再推进模拟时间。
- 2026-12-14 分项检查更新服务的启动参数和分发入口，复现构建跟踪中途断流及错任务。
- 2026-12-14 补充 APP、节点、冻结归档、插件生成和安装包运行资源回归。
- 2026-12-14 覆盖登录终端隔离、网页切换保留、主动外链与偏好同步。
- 2026-12-13 复现系统暂时无法解密、续期保存失败后重开，覆盖按住外围设备时中心响应。
- 2026-12-13 覆盖设备档位与回弹、Agent 目录和账号分离、手选失效与恢复自动识别、目标平台文件提示。
- 2026-12-13 验证已有后台接收新版 Codex 路径后不重复写入，保留其他配置、供应商与用户自选路径。
- 2026-12-13 回归账号重复保存、保留实时配置、授权与启用分离、版本发现、结构化服务接管及 Antigravity 登录。
- 2026-12-13 增加 DSH 0.3 入口、新旧宿主交替、延迟恢复、跨窗口更新、代理线路和账号续期测试，核对独立节点离线行为。
- 2026-12-04 复现完整安装包和差量包中途断开、两条线路接力及拒绝按范围下载时的回退。
- 2026-12-04 补网页首次登录地址回归检查，避免占位文字被当作服务器。
- 2026-12-04 覆盖登录及续期的慢响应、丢响应及下一轮线路恢复。
- 2026-12-04 核验本机和远端待更新组件的显示及操作，逐项核对隐藏窗口禁止脚本、图片和 Node 集成。
- 2026-12-04 覆盖本机工作台不等待组网、DSH 单次入口、网关主文档就绪、受限节点、同设备启动回执、插件重启与 Windows 短路径解压。
- 2026-12-04 覆盖本机已下载 APP 继续安装，核对缓存、撤回、目标版本变化与收尾状态读取。
- 2026-12-04 复现系统代理在公开 GitHub 查新时断开，核对直连重试、安装包下载、签名校验与网络还原。
- 2026-12-04 覆盖笔记本已升到 1.0.1、检查发布源失败仍显示旧版 0.5.17 的回归。
- 2026-12-04 验证桌面 APP 暂时无响应时节点仍保持心跳，恢复后补报版本。
- 2026-12-04 验证桌面端下载准备和短时状态查询分别使用 Hub 下载时限、原有五秒时限。
- 2026-12-04 覆盖组件安装已到 100% 但 Hub 仍在重启或等待回连的设备更新进度，以及 Hub 确认完成后的文案。
- 2026-12-04 用 Windows 真实文件读锁复现更新记录替换失败，核对未变文件免写、安装失败回滚及脱敏错误信息。
- 2026-12-03 检查命中缓存和从源站下载的回执，节点提交后仍能查到下载来源。
- 2026-12-03 核对服务器拒绝重试时弹窗仍可见，原任务被接受后才收起。
- 2026-12-03 验证 GitHub 和 Hub 同时可用时只向源站取包，源站失败才回退，并检查发布清单的顺序。
- 2026-12-03 用本地 HTTP 传输和模拟计时复现慢下载，核对有备用地址时从新断点续传、单地址时继续原下载。
- 2026-12-03 覆盖更新说明在安装前后、版本不符、旧缓存和渠道不符时的展示。
- 2026-12-03 用 Intel Mac 打包机实际的镜像卸载失败信息验证双架构重试条件，签名失败和缺少应用均不重试。
- 2026-12-03 发布回归按实际版本核对各组件，Hub 请求测试只执行目标处理器，避免被后注册的入口覆盖。
- 2026-12-03 覆盖空任务、单一进度入口、同版不可重复更新、旧设备恢复条件和签名清单下载源顺序。
- 2026-12-03 复测旧安装器与更新缓存同前缀、下载中百分比和完成后清除进度。
- 2026-12-03 复测分发等待旧缓存过期、通知版本不符时不报成功。
- 2026-12-03 覆盖同版本重打、已有标签、草稿归属、发布返回值与阻止错误切换更新源。
- 2026-12-03 复测深路径静态资源解压、重启后回退和安装包与组件选择，覆盖发布草稿实测发现的两项不兼容。
- 2026-12-03 增加汇总前置检查和两份下载来源一致性的验证。
- 2026-12-03 验证无证书打包省略证书路径，签名打包保留原始配置。
- 2026-12-03 先解析 macOS 临时根目录的系统别名，再测试候选目录归属，保留禁止跨链接清理的检查。
- 2026-12-03 网页服务启动测试避开主机名解析，DSH 账号检查复用真实接收请求的回环服务并关闭监听端口。
- 2026-12-03 终端关闭限时验证，从 Mac 复核读线程和子进程确实退出。DSH 登录和握手共享一个测试期限，给慢速运行器保留连线时间。
- 2026-12-03 覆盖真实工作模式注入与关闭偏好、安装版更新说明、双渠道签名清单和跨平台更新源。

- 2026-12-03 · 硬件接口测试覆盖所有者主动刷新、普通读取及无效参数。

- 2026-12-03 · 核对设置窗禁用最大化和全屏，并验证跳过最大化指令。

- 2026-12-03 · 设置窗回归按 Electron 隐藏绘制条件触发首帧，核验首次显示、从主窗唤回、最小化恢复和离屏保持隐藏。

- 2026-12-03 · 覆盖桌面登录入口、代理正常等待时限和 Hub 暂时不可用时的身份重查。

- 2026-12-03 · 增加 macOS 两种芯片的 Homebrew 顺序、npm 自定义目录、nvm 默认版本和无后缀启动器检查。原生 POSIX 的绑定与执行测试在 Windows 自动跳过。

- 2026-12-03 · 验证 CodeG 审计观察只读、源时间、增量去重及旧库兼容。

- 2026-12-03 · 验证 Agent 自动识别与绑定不执行程序，宿主限定目标和字段，Copilot 未识别时提供真实入口。

- 2026-12-03 硬件查询覆盖回环鉴权、设备身份、Hub 所有者链路及直接文件接口隔离。

- 2026-12-03 文件图标回归覆盖大写脚本后缀与锁文件的优先识别，文件树继续覆盖旧目录重复数据。

- 2026-12-03 共享 UI 回归检查构建后的 DSH 插件包含连接按钮和文件树的完整实现。

- 2026-12-01 · 校验通用 IPC 对原始账号挑战的隔离，更新原生改名白名单、选定 Host 的 session/list 读取及四个 surface RPC 注册断言。

- 2026-12-01 · 定向覆盖 DSH owner 登记的权限、原 ID 幂等和排除条件，以及原生改名回执和 Host 标题写回对旧索引的影响。
- 2026-11-30 · 定向覆盖 DSH 原生会话冷启动、RPC 就绪前等待、并发共用启动、已运行复用、启动错误原样返回和后台枚举不启动。
- 2026-11-30 · CodeG 服务端构建校验固定源归档与干净补丁应用。

- 2026-11-30 · 覆盖 DSH Host 自分配 ID、注册部分失败回执、同 ID 冷续聊、分页与有序增量、项目绑定、权限和升级提示，以及实际回环 WebSocket 协议。

- 2026-11-29 · 回归覆盖 206 终点或总长错误、响应体过短或过长，断言原暂存前缀保留且制品未转正。
- 2026-11-27 · 覆盖签名清单、arm64、后台下载、venv 回滚、Linux 服务身份、目录保护和重连退避。

- 2026-11-21 覆盖本机持久偏好、多个批准节点选路、断线偏移、持续慢路重选和 DSH 故障备路。
- 2026-11-21：真实 TLS 1.3 夹具验证 Node 本机确认、固定 SOCKS 出站目的、续用原任务授权及停止撤回。
- 2026-11-21：限时 mTLS 测试增加监听就绪发布、退出撤回和过期活性忽略。
- 2026-11-21：回环 mTLS 夹具验证仅单张证书可透传、同 CA 的其它证书不能接触上游、到期断开连接。
- 2026-11-21：覆盖通用 Croc 方向、老 Hub 能力协商和共享文件授权禁止 Croc 操作。
- 2026-11-13：原生 Agents 自动打开行为回归覆盖 hidden mount 不打开、首次显示自动打开、隐藏/显示现有 pane 不重建，以及 modern/legacy runtime 门禁和失败后的手动重试。
- 2026-11-13：将 Herdr pane 测试改为从当前 Agents 源提取 openHerdr 实际闭包执行，覆盖项目/Agent pane key、路径归一化、目标与 Agent 透传，以及缺少项目和不支持 Agent 的拒绝。
- 2026-11-12：desktop preview workflow validation asserts the isolated 0.5.4 branch/version/tag and draft aggregation while retaining 0.5.2/0.5.3 mappings.
- 2026-11-13：更新候选版本同步及 desktop preview workflow 测试期望至 0.5.6 / `codex/tether-056-reconnect-20261113` / `v0.5.6-preview.1`；冻结插件 0.2.93、旧候选映射与 draft prerelease 门禁保持。
- 2026-11-12：signed-release workflow validation asserts that `v*-preview.*` tags are excluded from the stable release trigger.
- 2026-11-12：candidate build tests now expect the 0.5.4 scratch output root alongside synchronized APP/Node/Python metadata.
- 2026-11-11：记录 Actions run 42937706743 的 build jobs 全绿但首个 preview 标签错误导致发布失败；将工作流回归断言改为精确要求 preview.1 两处且 preview.2 不出现。
- 2026-11-11：覆盖 external Node local API 桥未配置/错误 port 与 token 拒绝、正确 Bearer+设备 route 验证、错误凭据/设备与不匹配 route 回包拒绝、snapshot/log 无 token；保留 external 不 spawn/stop 和 managed route 的既有回归。
- 2026-11-10：覆盖 legacy Files list 冷/热缓存固定 POST、path-only 请求、强制只读、现代 service_open 保持，以及 401/403/device_not_found/网络/畸形/错设备/代际变化失败关闭；补充旧 Codeg 空或无 ready 网络的准确错误回归。
- 2026-11-10：增加 Electron legacy guest 初始 `about:blank` 回归：唯一隔离 session 可加载主进程私密 token URL，错误 HTTP origin 被拒绝，同时保留首次加载失败后的安全重试覆盖。
- 2026-11-10：补充 legacy Codeg 生产契约回归：仅接受网络 `devices`、拒绝 `members` 别名；冷缓存和 60 秒过期缓存均先以 `service_catalog bad_op` 重新分类且零 `service_open`；guest token URL 首次加载失败后可重试，成功后只加载一次。
- 2026-11-10：覆盖 legacy Codeg 状态映射与目录脱敏、严格 URL/网络/`service_ip` 校验、token-free 公开结果和一次性 guest 准备、HTTP/WS origin 门禁、legacy lifecycle 本地清理、窄 IPC 桥及 Agents 非 ready 禁用。
- 2026-11-10：`test_native_workbench_catalog.mjs` 覆盖仅 `bad_op` 缓存、actor/target/generation 隔离、冷缓存 drives 先 catalog 后固定 GET 且零 service_open、workspaces 响应校验、非根操作保留原生路径，以及 legacy 根请求失败后不二次回退。
- 2026-11-10：覆盖 Electron OAuth 远端 DSH descriptor 走 `hubRequest` 且保留 HTTP 404/body 状态，以及 localDeviceId 不在设备快照时不覆盖当前设备、存在时可自动选择、手选优先。
- 2026-11-07：新增 RootApp hook renderer 回归，覆盖合法 snapshot 后 2xx 空对象/错误结构和 HTTP 409 不覆盖设备上下文、合法空设备数组及恢复合法 snapshot；结构验证防止 malformed devices/sessions/runs/edges 集合进入渲染。
- 2026-11-07：Node update protocol 覆盖 Codeg 活跃委派/Croc 运行时先返回 update_busy 且不 stop/apply、空闲时继续；AgentsRuntime 使用本机 fake HTTP 覆盖 Bearer、loopback直连、prompting/idle/active delegation/paused/completed/background outstanding/pending interaction 与格式异常 fail closed。
- 2026-11-07：实机 0.4.7 复现已缓存目录的后台 `/fs/list` 失败时仍显示旧行、没有错误/重试（证据 `tether-047-directory-cached-background-failure.png`）；显式刷新会显示原有错误，验证后已恢复自有 QA 目录。源码增加缓存失败提示并保留旧行、空缓存失败显示错误重试态，待 0.4.8 用同一路径实机复验。现有 hook renderer 对 MinimalUpdateButton 覆盖远端完成不整页重载、本机身份匹配仍重载和目标切换时忽略迟到完成回调；该行为测试不替代目录失败的实机验收。
- 2026-11-07：新增APP安装绑定记录与凭据/root/过期PID校验、Node同根/外置/无APP状态、APP磁盘更新但旧运行版本保持待重启及同版本重试、缺少历史from_version时运行版本未知、组件版本隔离和UI安装能力门禁回归。
- 2026-11-07：验证更新器读取带 UTF-8 BOM 的 version.json，并覆盖 Hub APP 外部 Node 模式不 spawn 第二个 Node、localApi token 仅注入自管 Node。
- 2026-11-07：覆盖其他有效安装快捷方式保护与失效链接修复，更新中心隔离 Electron 测试禁用系统快捷方式写入。
- 2026-11-07：核对 Herdr 项目能力字段、失效目录拒绝以及 APP 的旧节点启动门禁。
- 2026-11-07：安装器 HTTP 测试按 UTF-8 读取 Git Bash 路径和输出，用 LF 写入测试脚本，并启用 Git Bash 原生符号链接模式以覆盖 Windows 中文临时目录。
- 2026-11-07：本地 HTTP fixture 覆盖 Node installer 短响应重试、失败保留原归档且不安装、显式镜像 latest 解析和 ZIP 内 installer LF 归一化。
- 2026-11-07：覆盖 DSH Web guest timeout/abort/late finish/reload/close stale event、凭据同源门禁、首个私网 origin 与同源 303/跨源 redirect 拒绝。
- 2026-11-07：覆盖当前 Node 仍有 restart_required/进程版本落后时不报完成、APP 同轮恢复检查和手动重启提示。
- 2026-11-07：UI performance 更新检查改为验证 watch 使用 prepare 固定的 `expectedVersion`。
- 2026-11-07：更新链路回归覆盖使用 prepared `to_version`、APP 重启后仅等待本次已应用的 Node 更新，以及无 APP 可恢复时的 deferred Node retry 状态。
- 2026-11-07：release archive 与 updates 集成测试使用显式临时锁步版本夹具；另测分离版本 metadata 必须由匹配冻结插件输入授权。
- 2026-11-07：工作流回归覆盖 APP/Node 版本不一致拒绝、插件冻结版本通过和冻结模式仅选择 APP/Node 上传。
- 2026-11-07：覆盖显式冻结插件构建：不生成新插件 ZIP、Manifest 保留签名插件条目、Node 修复包来自冻结归档，并拒绝不成对的参数。
- 2026-10-31：新增 `test_app_enrollment.mjs` 覆盖设备令牌/账号注册/他人设备拒绝/普通错误；全量 216 mjs。
- 2026-10-31：新增 18892 代理“显式用户令牌优先、缺省注入 owner”回归；全量 212 mjs。
- 2026-10-31：新增分块传输服务端用例（续传、冲突、偏移错误、取消、审计）与 `test_transfer_engine.mjs`（顺序分块、续传、冲突、取消、源变化、空文件）；全量 211 mjs / 135 pytest。
- 2026-10-31：附件选择器新增面包屑/搜索/排序回归，`test_dsh_target_attachments.mjs` 13 passed；全量 205 mjs / 6 cjs / 133 pytest（4 skipped）。
- 2026-10-31：新增 `test_electron_security.mjs`（导航拦截、新窗口拒绝、IPC senderFrame/origin、iframe sandbox）和 `test_web_local_api.mjs` 的代理鉴权/同源/路径/畸形 URL 回归。全量 204 mjs / 6 cjs / 133 pytest（4 skipped）通过。
- 2026-10-30：修正 `test_native_surface_client` 对 VM realm 返回对象的断言，按键和值验证注入 sessionId，保留 Proxy 对未注入 `ctx.fileDrag` 访问抛错的回归。
- 2026-10-30：新增 DSH attachment wrapper 行为回归：Composer 隐藏 file input click 被路由到目标会话文件列表，点击远端文件读回原始字节并调用 `onAddFiles(File[])`；本机上传按钮保留原生文件选择器行为；覆盖无会话回退、多 Composer/session 隔离、无关 input 不拦截和重复 busy 请求去重。
- 2026-10-30：新增 NativeSurface 组件 effect harness，覆盖设备请求取消、隐藏轮询中止/恢复、同来源切面板保留 iframe、iframe onLoad watchdog 清理以及一次错误重试后停止；更新 NativeSurface 状态与 effect contract 断言。
- 2026-10-30：新增 0.2.27 更新一致性回归：latest 归一化、`updateNeededFor`、跳过当前 Node 的产品更新；全量 125 pytest / 175 mjs / 6 cjs 通过。
- 2026-10-30：新增更新运行态、profile 版本优先、`restart_scheduled`、`dsh_restart` 打包回归；全量 125 pytest / 172 mjs / 6 cjs 通过。
- 2026-10-29：F79 第五版回归固定行号区与代码区无人工边线、13px 留白保留，以及亮暗行号区新灰阶 `#f7f7f8` / `#232325`；定向代码视图 8/8、全量 167 mjs / 6 cjs / 123 pytest（1 skipped）通过。
- 2026-10-29：F79 第四版回归固定 Monaco 22px 装饰区、13px 分界/留白层、行号栏独立灰阶以及 `renderLineHighlight='line'`，防止当前行矩形覆盖行号；定向 8/8、全量 167 mjs / 6 cjs / 123 pytest（1 skipped）通过。
- 2026-10-29：F79 第三版回归固定资源树/行号栏灰阶、扩展名徽标标签、无通用文件图标及 Monaco 16px 装饰区；定向 8/8、全量 167 mjs / 6 cjs / 123 pytest（1 skipped）通过。
- 2026-10-29：F79 第二版回归覆盖中性白灰黑 chrome、无蓝色状态条/彩色标签线、普通代码直接使用唯一 Monaco 路径、Markdown 专属切换、常见语言注册及 VSCode 式语法色板；定向 29/29、全量 167 mjs / 6 cjs / 123 pytest（1 skipped）通过。
- 2026-10-29：新增资源管理器分层工作台与可见命令组回归，断言各区域色差 token、无常驻 1px pane 边线、Monaco minimap/连字，以及新建/复制/粘贴/重命名/删除接线；原生 surface 顺序断言同步识别 `tether-workbench`，全量 166 mjs / 6 cjs / 123 pytest（1 skipped）通过。
- 2026-10-29：`test_native_surface_client` 固定内嵌 DSH 去硬分界线契约，继续保留 embedded 守卫与不注册嵌套 Tether 面板断言。
- 2026-10-29：新增目标文件身份/编码/换行/SHA-256 版本与冲突回归；共享 UI 覆盖 Monaco 按设备+路径 model、固定目标保存、DSH 本机/目标文件双入口和状态圆点映射。
- 2026-10-29：新增 `test_explorer_navigation.mjs`：历史栈前进/后退/新导航清空 forward、目录优先的三种排序与升降序、搜索大小写与空查询过滤，以及工具栏/列头/搜索空态接线断言。
- 2026-10-28：新增本机 DSH 更新确认流程回归，覆盖 owner 在线重载、重载后运行版本核对，以及 no-HMR/运行版本未追平时停止自动操作并明确提示。
- 2026-10-28：新增原生目标设备附件与 surface owner RPC 回归，覆盖 owner identity、session workspace API、路径 capability、readBytes 二进制跨块无损、超限/拒绝及设备/会话切换后不 attach。
- 2026-10-28：共享 UI 回归断言新建文件固定当前 target device、设置 `overwrite:false` 且设备变化后丢弃旧目录 UI 更新。
- 2026-10-28：新增 DSH 本机 surface 重载回归，覆盖唯一启用项、重复匹配拒绝及 `restart-required` 状态透传。
- 2026-10-28：回归覆盖 FilesPane 在当前目标目录显示新建文件按钮，且调用目标设备文件写入接口。
- 2026-10-28：发布流水线新增 `test_*.cjs` 测试发现步骤，避免遗漏 CommonJS renderer 诊断回归。
- 2026-10-28：新增 `test_app_startup_readiness.mjs`，覆盖 supervisor 有界等待、本机 Node API 带身份/token 的只读就绪探测、以及探测超时。
- 2026-10-28：新增 `file:` 插件依赖漂移回归：profile 版本较新但源码依赖较旧时仍报告可更新；成功时同步 profile/source，源码写入失败时两处都回滚且保留无关用户文件。
- 2026-10-28：更新 APP 重启 helper 回归，覆盖 Explorer wrapper、Worker 路径、版本候选失败处理及隔离启动契约。
- 2026-10-28：新增 Node 远程 APP 更新回归，覆盖 app manager 注册、app_version 保留与 apply 的 restart_required 返回。
- 2026-10-28：新增 `test_ui_performance.mjs`（abort 不换 base、缓存/预取/停止/设备门禁/悬浮卡/本地路由断言）、`test_web_local_api.mjs`（APP 网关只转发本机设备路由）、`test_node_console_api.py`（token/设备/策略/审计/DSH 路由）、`test_node_concurrency.py`（fs 与 dsh 并发）、Office 缓存回归。
- 2026-10-28：工作区错误回归覆盖同设备失败保留列表/选择及切设备后才使用 legacy fallback。
- 2026-10-28：新增共享 UI 工作区响应验证用例，覆盖缺失/错误列表与合法空列表；Electron QA 可注入无效 workspaces 响应，验证更新中心可见且错误提示保留。

- 2026-10-28：验证当前 updater 可暂存协议不变的下一版本 manifest；构建归档验证版本元数据一致、Node 包无旧占位 Hub/token/API-key 指引，并使用实际 hostname 默认设备名。
- 2026-10-28：增加 Python dotenv 对 UTF-8 无 BOM `.env` 中中文路径和设备名的临时配置回归；Node runtime 显式依赖 python-dotenv。
- 2026-10-28：新增 Release workflow 实际 PowerShell 校验段回归，覆盖无 tag 成功、版本错配失败和 tag 指向其他提交失败，并模拟 Actions 的 `exit $LASTEXITCODE` 包装。
- 2026-10-28：Electron 更新中心 QA 修复 panel 选择器与 stub Controller 响应契约；现断言无 renderer 异常、更新中心 DOM 和 Controller online，并将截图及隔离运行日志保存到指定维护目录。此前错误 stub 缺少 `workspaces` 字段触发 React TypeError，且旧 panel 名称不匹配实际按钮标题，导致空白截图仍以 exit 0 通过。

- 2026-10-28：将 Controller 状态更新、设备名存储与 native surface gateway 测试迁入私有 `tether-harness-server/tests`；公开新增缺少私有服务组件时的 Supervisor 提示与 APP/Node 发布 ZIP 服务实现排除回归。

- 2026-10-27：回归覆盖 DSH Hub 状态探测只向已配置 URL 发起带凭据的单次请求；包括认证失败不触发本机 fallback。

- 2026-10-27：互联本机身份回归覆盖桌面/笔记本置顶及身份未知时不推断 Hub 本机。
- 2026-10-27：补 Node 隔离身份 descriptor 原子写/刷新/自清理与 DSH owner RPC→客户端 bridge 测试；覆盖过期、PID 不存活、多个设备身份冲突、APP 优先及手动节点选择保护。

- 2026-10-27：覆盖自动更新提示的可用/无更新、检查失败、选中目标切换隔离及组件范围。

- 2026-10-27：为共享更新 UI 增加一键更新顺序、无更新跳过和设备切换中止的定向覆盖。

- 2026-10-27：更新 API 认证与路由测试，直接通过导出的 `fetchApiJson` 验证 Hub 凭据隔离、本机回退及 401/403 短路，移除对旧 `api(path, options)` 源码签名的脆弱查找。
- 2026-10-27：新增干净 VM 执行生成 bridge factory 的启动 smoke，检查原生组件导出与词典常量依赖。
- 2026-10-27：调用真实 `runConversation` 回归 DSH tool/result 的 `message.isError` 到 `is_error/status` 映射。
- 2026-10-27：增加原生工具卡片适配、错误结果/畸形参数保留及折叠过程分组顺序回归检查。
- 2026-10-27：新增 `test_file_tree.mjs`，验证文件树节点身份、路径缓存隔离、工作区标题与目录名，以及异步设备切换保护。
- 2026-10-27：扩展 `test_file_tree.mjs`，用 VM 中的 React createElement stub 调用真实 `FileTree`，覆盖旧路径 key 冲突复现、workspace/drive 同路径兄弟 key 唯一、循环条目去除，以及十轮展开/收起稳定渲染。
- 2026-10-27：增加发送目标解析回归，覆盖 native DSH 精确链接、`tether-` 前缀关联、未关联历史阻止、current run 设备/工作区校验和新 session ID 唯一性。
- 2026-10-27：增加 App 选择状态回归，执行同一 workspace 的 select→toggle→toggle 及跨 workspace 显式选择非首 session 后 effect 顺序，验证展开可恢复且 session id 保留。
- 2026-10-27：新增 ProcessGroup 状态切换 hook 顺序回归测试，覆盖 live running → completed 渲染。
- 2026-10-27：新增 native DSH surface 测试，覆盖 descriptor loopback 校验、路径 SSRF 拦截、凭据/响应头隔离及 WebSocket 二进制往返和关闭。
- 2026-10-27：新增更新后端离线测试：Controller update check/status/prepare/apply 参数白名单、超时、legacy 节点提示、active Tether run 拦截、update_result 与 queued run 恢复；Node 异步准备不阻塞消息处理、原生 DSH 未结束 turn 与本地 Tether run 双重阻止 apply、成功安装后 restart 标志不因回包断连丢失、managed exit 75 和独立进程 argv 自替换。fake node 与 isolated JSONL fixture，13 项通过。
- 2026-10-27：补充认证 303 Set-Cookie、原生 same-origin 校验和 pending WebSocket receive 期间同时 send/HTTP 调用的并发回归。
- 2026-10-27：新增以 MAX_BODY 常量为准的请求大小限制测试，不构造大体积样本。
- 2026-10-27：新增 gzip 响应透传测试，验证 content-encoding 与原始压缩 bytes 保持一致。
- 2026-10-27：增加原生 client 的安全 loopback URL、child-frame recursion VM 回归，以及 companion descriptor 的权限、活 Host 防覆盖、stale Host 接管和 lifecycle cleanup 测试。
- 2026-10-27：新增原生 iframe loopback URL 与子页面防递归 VM 回归，以及 companion descriptor 发布、权限、活 Host 防覆盖、陈旧 Host 替换和卸载清理检查。
- 2026-10-27：原生页面 ready 状态绑定 deviceId，验证切设备时旧 iframe URL 不可渲染；通过客户端结构契约验证文件/日志视图只隐藏、不卸载 iframe。
- 2026-10-27：新增 preview 回归（文本/Markdown/图片/PDF/unsupported）；沿用 surface 客户端契约测试；Python 26、JavaScript 20 全过。
- 2026-10-27：新增盘符根 `_resolve("C:")` 回归；Python 27、JavaScript 20 全过。
- 2026-10-27：新增 audit SQLite 分页/迁移回归；权限/互联页契约由 JS 20 项覆盖。
- 2026-10-27：新增 HTML 原生页注入回归：gzip HTML 解压后包含 `#tether-native-surface`，去掉 content-encoding/ETag 并设 `no-store`；JS 的 gzip 字节与头保持不变；Python 29、JavaScript 20 全过。
- 2026-10-27：新增 Hub 凭据不泄露给本机回退、401/403 短路、Hub device ID 精确状态和插件 ZIP 解压后离线预检回归。
- 2026-10-27：新增更新引擎回归：SemVer边界、缺失清单/坏hash/路径穿越、保留APP用户数据、事务失败回滚、插件profile映射及0.2.1三组件发布清单。
- 2026-10-27：新增 `test_device_names.py`：显示名在节点重连后保留、旧 devices 表自动补 `display_name`、缺失设备抛 `NotFound`；Python 32、JavaScript 20 全过。
- 2026-10-27：新增更新服务 mock CLI/preload IPC/UI 契约测试及隔离临时目录 helper 测试，验证staged Python activity/apply共用prepared state目录并重启入口可启动；新增 Supervisor 真实子进程退出码75串行重启测试。
- 2026-10-27：新增 `qa_updates_electron.mjs` 隔离 UI 验收入口：临时 APP root、独立 userData、stub Controller 和不可用本地 manifest 测试源，只截取错误可重试状态，不调用发布源或安装更新。
- 2026-10-27：更新客户端定向回归增加 DSH authenticated RPC envelope/payload白名单、Electron IPC错误文案净化、设备切换epoch stale-response丢弃与旧Hub 404迁移提示检查。
- 2026-10-27：更新API authority回归验证Hub请求失败时不回退到本机Controller，且状态/检查/准备/安装继续固定在同一控制面。
- 2026-10-27：补充 APP 同源空 base 回归，确认空字符串是有效 authority，失败时只请求相对 `/api` 路径，不落到 loopback Controller。
- 2026-10-27：新增三组件真实发布 ZIP 的离线暂存/应用、插件独立 updater 文件映射、ZIP路径/符号链接、暂存哈希和版本漂移、事务锁与原生/Node忙碌保护回归。
- 2026-10-27：新增纯插件本机更新桥测试：白名单 logical endpoint、固定 CLI路径和环境、拒绝请求路径参数、活动 DSH 会话保护、非 owner 403 且不启动子进程、缺少随包 updater 安全失败；本机 companion 测试断言仅注册 `/tether-updates` channel。
- 2026-10-27：增加 Host profile 来源与远端更新保护回归：descriptor profile 仅在 PID 存活时可信；未知 profile 的远端插件 apply 不调用更新器；已知 profile 绑定到该次 apply。
- 2026-10-27：以已核实 SHA-256 的本地 0.2.0 APP/插件官方发行 ZIP 做真实基线升级；临时 APP `.env`/data 保留，并继续升级同一旧 APP 里的 Node 与旧插件 profile；缺包时只 skip，不下载。
- 2026-10-27：增加连接与服务面板行为回归：独立探测不重启受管服务、成功/失败时间与请求时延、重复设备条目移除及地址脱敏。APP supervisor 用例通过；共享 UI 用例除既有子进程 build --check 被 sandbox EPERM 阻止外通过。
- 2026-10-27：补充 401/403 凭据错误与不可达/超时提示映射、DSH auth 状态码测试及 APP 不回传敏感 URL 测试。定向 supervisor 6/6、API auth 8/8；共享 UI 功能用例通过，内部子进程检查在 sandbox EPERM，改用独立 bundle check 验证。
- 2026-10-27：增加 Hub 地址编辑输入的空配置、正常路径保留、敏感附加参数隐藏提示及断开按钮可用状态回归。
- 2026-10-28：修复更新服务 helper CLI 集成测试对仓库 `.venv/Scripts/python.exe` 的硬编码，按显式环境变量、有效项目虚拟环境和 PATH 顺序探测可运行 Python，保留真实 helper activity/apply/relaunch 断言。
# 变更记录
- 2026-11-12：desktop preview workflow validation 覆盖 0.5.5/native-mode 分支与 preview tag，并保留旧版映射和 draft 行为。

- 2026-10-29：Node P0 连接回归覆盖控制面 WSS 禁用环境代理、更新结果不跨重连 WebSocket 发送、Node apply 在断线后仍关闭当前连接请求重启，以及 closing socket 的 `InvalidStateError` 只按传输中断收敛；定向 Node 更新/并发测试 21 项通过。
- 2026-10-28：附件目标读取回归覆盖跨 chunk 版本变化拒绝、PNG MIME、SDK slot priority 胜者顺序及原生 `fileDrag.read`/locale props 透传。
- 2026-10-28：增加 DSH 源码依赖与 profile 双路径插件更新及回滚测试、运行版本提示测试，以及 renderer 网络范围/日志脱敏/只读即时与稳定 frame 状态测试。
- 2026-10-28：更新 native iframe 契约回归为只允许附件 slot，并验证其 fileDrag/remote 上下文；仍断言不注册嵌套 Tether main/sidebar。
- 2026-10-28：新增当前 SDK `register(ctx, channel, handler)` 无 `rpc` 属性的 companion 回归，并验证 dirty file: Git 工作树阻止插件写入。
- 2026-10-28：surface descriptor 发布回归改用现代连接注册 API，并断言两条 owner RPC 均被注册。
- 2026-10-28：回归验证 profile 中 surface 包旧于 client 时按旧 surface 版本报告更新，且不会采用缓存安装版本掩盖差异。
- 2026-10-28：验证更新检查 5 分钟缓存/强刷/过期重查、明确超时失败，并保留只检查不安装的行为。
- 2026-10-28：新增真实本机 SSE fixture 回归，验证首字节不等 EOF、间隔事件分块读取及 close 中断上游；新增 Controller 流式转发/客户端取消关闭 RPC 回归。
- 2026-10-28：Node 更新协议回归确认 prepare 期间仍可及时回复 status/check；manifest 测试覆盖同 URL 并发 singleflight 与 prepare 新鲜读取。
- 2026-10-28：附件回归改以仓库 `build.mjs` 的 fileDrag injection contract 验证，移除对未跟踪 `.runtime/dsh-src` SDK 源码的依赖；共享 UI 增加刷新 busy/旋转、稳定更新入口圆点和 toast 4 秒收敛断言。
- 2026-10-28：新增 `test_preview_open`/`test_code_view`：预取在飞时首开复用请求体、无效/失败预取回退重试且不毒化缓存、中断不被吞；代码页标签栏/当前行/分隔条与暗色变量不变量。
- 2026-10-29：新增 `test_csv_preview`：RFC4180 引号/转义/字段内换行、CRLF/CR、BOM、空单元格、行/列上限、源截断丢弃半行、TSV/XLSX 分支、数字列右对齐与表格/纯文本切换接线。
- 2026-10-29：新增 `test_update_version_line`（版本元组/两条固定格式/无旧文案）；`test_node_console_api` 增加本机 `dsh/surface` 200/401/404/409，`test_web_local_api` 与 `test_ui_performance` 改为断言 `/dsh/surface` 走本机节点；`test_native_surface_client` 覆盖同机 token URL 与 Hub-loopback 防护豁免。
- 2026-10-29：`test_native_surface` 增加 401 后重新认证并重放一次的用例（第二次仍失败则保留 401）；`test_native_surface_client` 增加插件 `surfaceBase` 快路径与 `localDeviceId` 接线断言。
- 2026-10-29：`test_code_view` 改为断言满高行号槽、无硬分界线和蓝/绿/紫配色，新增代码编辑（Tab/Ctrl+S/脏改动确认）断言；`test_csv_preview` 增加 `serializeDelimited` 往返测试与表格就地编辑/Ctrl+S 接线断言。
- 2026-10-29：`test_explorer_navigation` 增加预取返回响应体、`loadDir` 空值回退和覆盖式加载遮罩断言（防止再出现“双击快就报目录读取失败”与加载挤行）。
- 2026-10-29：`test_tether_ui_shared` 增加更新灯与卡片同源、离线设备不染色、瞬时错误重试/失败不缓存、旧节点 `device_id` 缺省兼容与不匹配拒绝的用例。
- 2026-10-29：`test_dsh_local_updates` 增加“源码 updater 与安装脚本必须带齐 `UPDATER_FILES`（含 release/ed25519）”的回归；`test_release_archive` 的源码预检 fixture 同步补齐这两个文件。
- 2026-10-30：新增更新响应迟到仲裁、失败/缓存组件在跨组件 latest 归一化时保留陈旧状态的行为回归。
- 2026-10-30: Added regressions for post-apply update availability and obsolete status snapshots.

- 2026-10-30：DSH 附件回归覆盖 session-maybe 注入、新草稿单击创建空会话后自动续开 picker、跨会话使用新 onAddFiles 回调，以及无上下文不打开本机 file dialog。

- 2026-10-30：native surface 插件回归用 Cordis Proxy 对未声明的 fileDrag 属性访问抛错；确认 slot 注册只注入 sessionId，未访问未注入 service。

- 2026-10-31：0.2.45 覆盖 descriptor pid 失效时的 `dsh-desktop-host` 扫描（排除提到标记的 shell），以及 Hub 等待 restart_required、`restart_timeout` 报错和已更新版本的重试重启。
- 2026-10-31：0.2.46 用两个乱序完成的强制检查复现共享清单 Future 二次完成，锁定只有 leader 能完成 flight。
- 2026-11-01：共享 UI 契约新增“慢加载提示只在 `document-loading` 存在”和“`/app-context` 必须走 `BASE` 而非 `ACTIVE_BASE`”，防止提示残留与跨源 Hub 请求回归。
- 2026-11-02：0.2.54 契约改为标题“资源管理器”、原生加号唯一入口、转移页完整操作/冲突、共用 `file-cache.js`、`SurfaceDeck` 常驻；Electron QA 隔离壳补拷 `startup-readiness.js`/`renderer-diagnostics.js`/`enrollment.js` 并加独立 `--user-data-dir`（当前仍被登录态挡在更新中心外）。
- 2026-11-02：0.2.55 契约新增：`SurfaceDeck` 固定挂载顺序、预加载 frame 保持真实尺寸、非聊天页 deck 绝对定位；选择器无 22px 状态条、错误浮层可重试/关闭、加载叠层 `tether-dir-loading`；设置页含 `extraSections`、头像上传和 `role: 'switch'`，不再含解释性文案与重复入口。全量 mjs 222 / cjs 6 / pytest 142+1 通过。
- 2026-11-02：0.2.56 补叠层断言：`.tether-dir-loading` 必须有内联 `position:absolute; inset:0; z-index:4` 和 SVG `animateTransform`，不能只靠可能不存在的全局 CSS；否则 DSH 内嵌页会退回 static 并落到底部。
- 2026-11-02：0.2.57 新增选择器树统一控件、`revealTree`、文件夹“确定”递归上传、设备分组标签、本地拖入写入 `D:\TetherDrop` 的测试；native surface 覆盖 `/tether-device-fs/write_chunk`。全量 mjs 224 / cjs 6 / pytest 142+1。
- 2026-11-02：0.2.58 断言转移页每栏传入 `deviceName` 并在设备切换时清空 `roots`/`entries`；防止同名 `default-workspace`/`Tether 工作目录` 被误读成共享树。
- 2026-11-02：0.2.59 新增显式边契约：画布只画 `edges`、节点详情/连接管理/画布连边共用 `/api/edges`；本地代理允许 `/api/edges`；活动栏选中态断言改为蓝色底/蓝图标。全量 mjs 225 / cjs 6 / pytest 142+1。
- 2026-11-02：0.2.60 新增账户页契约：`CROP_VIEW=240`、`AVATAR_OUTPUT=256`、裁剪指针/缩放/保存、8 MB 图片上限、昵称行内编辑、密码三栏与 `passwordRules` 行内校验；表单无效提交不得发请求。全量 mjs 225 / cjs 6 / pytest 142+1。
- 2026-11-02：0.2.61 新增权限抽屉契约：`auditCacheRef`/`permissionInflightRef`、设备切换并行预取策略与审计、`openSettings` 先套缓存再 `Promise.all` 刷新、无缓存时“正在读取审计…”。全量 mjs 226 / cjs 6 / pytest 142+1。
- 2026-11-02：0.2.62 新增设置更新页（边过滤、下载图标、本机/远程更新）、DSH 状态/启动/安装与 surface 覆盖层、`pythonw.exe`/隐藏启动器契约；新增 `test_dsh_desktop.py`，`dsh_restart` 增加清 `DSH_HOME` 断言。全量 mjs 228 / cjs 6 / pytest 147+1。
- 2026-11-02：0.2.63 新增登录契约：登录页不再有服务器地址输入、默认服务器常量、DSH `host.exitPanel`/“返回 DSH”、双栏视觉类名。全量 mjs 229 / cjs 6 / pytest 147+1。
- 2026-11-02：0.2.64 新增互联图契约：`tether.network.positions.v2`、两远端 `[210,330]`、无 `animate()`、卸载保存、节点附近隐藏断开按钮、>12 台圆点。全量 mjs 230 / cjs 6 / pytest 147+1。
- 2026-11-02：0.2.65 新增详情浮层契约：`position:absolute; top/right/bottom:8px; width:300`、画布容器 `position:relative`、根样式不再 `flex:0 0 auto`。全量 mjs 231 / cjs 6 / pytest 147+1。
- 2026-11-02：0.2.66 新增力导向/接力契约：`function animate()` 必须存在、`tether.network.positions.v3` 存 `vx/vy`、布局读取保存速度、远端无中心拉力。全量 mjs 231 / cjs 6 / pytest 147+1。
- 2026-11-02：0.2.67 新增启动无窗口契约：UpdateService` 使用 `supervisor.childPython`，serverCheck 使用 `childPython`，禁止启动更新检查再走 `python.exe`。全量 mjs 231 / cjs 6 / pytest 147+1。
- 2026-11-02：0.2.68 新增更新页版式契约：不再有 `versionText`/` → `；组件胶囊 `chips`、行 `borderTop`、固定 28px 操作位；有/无更新行尺寸一致。全量 mjs 231 / cjs 6 / pytest 147+1。
- 2026-11-03：0.2.90 热重载契约：`_runtime_loaded` 用 descriptor 的 `plugin_version` 清 `restart_required`；`apply` 以 8 秒宽限+期望版本安排重启助手，助手握手成功即退出；重载桥只启用、禁止停用（DSH 持久化 `enabled:false`），客户端 watcher 2 秒轮询并去重。新增 surface/助手/桥测试；全量 mjs 243 / cjs 8 / pytest 160+4 skipped。
- 2026-11-03：0.2.91 新增 Windows 8.3 短路径回归（`_file_dependency_path` 展开短名）；`_hot_reload_capable` 只对带 `plugin_version` 的 surface 给宽限。全量 mjs 243 / cjs 8 / pytest 161+5 skipped。
- 2026-11-03：0.2.93 新增 Hub 更新镜像契约（`apply` 写 surface state 的 `applied-plugin.json`）与宿主扫描按 `dsh_home` 过滤；删掉禁用→启用的两条桥测试。全量 mjs 241 / cjs 8 / pytest 162+5 skipped。
- 2026-11-03：新增 `test_app_gateway.py` 4 条：HTTP 转发、拒绝非回环目标、拒绝白名单外客户端、`--app` 解析；全量 pytest 166+5 skipped。
- 2026-11-04：新增 `test_posix_paths.mjs`：POSIX/Windows `joinPath`、面包屑、根目录上级；`test_transfer_engine.mjs` 增加“下一块读取与当前块写入重叠”断言。与 `test_file_tree.mjs` 合计 22 条通过。
- 2026-11-04：新增 `test_croc_transfer.py` 5 条：send 的 `--relay/--code/--transfers/--no-local/--transport relay` 参数、receive 的 code 只走 `CROC_SECRET`、缺 relay/短 code/缺源文件拒绝、取消状态；真实 croc 11.6.3 在本机 relay 上 16 MiB 收发成功，仅证明引擎可用，不作为链路速度验收。
- 2026-11-04：新增 `test_fs_croc.py` 5 条：send 校验源路径、receive+finish 移出暂存、未完成/无任务拒绝、cancel 清暂存、缺 croc 报错；与 adapter 合计 10 条通过。真实端到端 8 MiB 经 Node fs API 完成，SHA-256 一致；`--ignore-stdin` 必须有，否则管道 stdin 会被 croc 当发送源。
- 2026-11-04：`test_transfer_engine.mjs` 增加 `transferFileCroc` 编排断言：一次性 `tether-` code、send→receive→status→finish 顺序、finish 改名；mjs 23 条通过。
- 2026-11-07：新增 Agents runtime authenticated readiness、网关路由缺失时不回传节点 loopback、网关 URL 生效路径回归。
- 2026-11-07：覆盖 Linux 固定归档校验/只提取 server+mcp+computer-helper/坏 SHA 拒绝、默认端口占用回退、apps.json 实际端口注册和 stale-auth route cleanup；覆盖单飞后台安装失败可见、空白 runtime 开启 delegation、原有设置保留及 opt-out 不变。
- 2026-11-07：覆盖已占用的 DSH mesh listener 只在可信显式 mesh URL 匹配时复用、Agents route 同时发布、Gateway 部分绑定异常清理 socket，以及 runtime status 在 apps.json 被替换后重新登记自身路由并保留 DSH 项。
- 2026-11-07：覆盖 cwd 到 Herdr pane key/opt-in 标记的传递，以及 Linux/Windows Herdr session scope 的稳定性和默认终端兼容。
- 2026-11-07：transfer engine 覆盖 direct read/write 应用错误不得重试 Hub/base64 路径。

- 2026-11-07：`test_tether_ui_shared.mjs` 锁定 direct HTTP/JSON 应用错误与 read_raw 元数据校验约束。

- 2026-11-07：transfer engine 保留 direct transport 不可用时回退 Hub chunk 的回归覆盖。
- 2026-11-07：transfer engine 覆盖 direct read/write 挂起时 AbortSignal 取消、按准确 transfer id 清理、禁止 Hub 重试，以及已确认完成的最终写入在取消竞态下仍成功。
- 2026-11-07：`test_dsh_web_unit.py` 锁定 DSH Web worker `384M/600M` 阈值及网关 `80M/160M` 阈值，避免安装模板回退。
- 2026-11-07：新增 Herdr hydration 校验：固定资产 hash/size、精确 Windows ZIP 成员、现存冲突文件拒绝覆盖和全资产验证完成前不安装；release 校验覆盖候选分支、任意分支拒绝与既有 tag。

- 2026-11-07：解除 NativeSurface 设备切换/可见性测试的跳过；DSH 桌面状态测试覆盖 start 后最多 4 秒的 surface 快照缓存。
- 2026-11-07：更新 Node update protocol 旧用例契约：外置 Node 的 APP 更新必须调度绑定 APP root 的重启 helper、Node 连接保持可用；只有 managed Node 与同 ROOT 的 APP 待更新时才延迟 Node 重启。
- 2026-11-07：更新协议回归覆盖 runtime/disk Node 版本不符时保留重启待办、版本匹配时清除历史待办及 unknown 保守处理；更新下载路由覆盖 Hub 同源直连、GitHub 系统代理和显式代理 opt-in；全包集成测试用 fixture 管理的短 `release-state` staging 根，避免 Windows 长临时根超过 MAX_PATH。
- 2026-11-07：更新协议回归覆盖 Node apply 与同根 managed APP apply 遇 Tether/DSH/Codeg 活动或 Croc 传输时先拒绝且不 stop/apply/调度重启，空闲 APP apply 保持原流程；AgentsRuntime 活动快照覆盖认证直连、idle/prompting/委派/后台任务/旧快照省略字段和未知响应。
# 回归测试变更记录
- 2026-11-10：增加 0.5.2 桌面登录、PKCE/固定回调、public client 无 secret、主进程令牌边界、一次 401 刷新、退出清理、旧 cookie 探测失败干净回登录页、认证门控及 portable 构建契约定向回归；25/25 通过。冻结 `tether-python` 的 `tether.node.agent --help` 与 `tether.node.pair_cli --help` 两条真实入口均通过；Windows runtime 已装配，最终 portable 冷启动退出码 0、renderer/console 错误均为 0。真实登录与原设备列表另行验收。

- 2026-11-07：MinimalUpdateButton 覆盖远端活动更新转后台后的持续轮询、顶栏恢复不重复 apply、失败关闭后仍可恢复/重试，以及设备切换后忽略旧 scope 的迟到启动响应。

- 2026-11-08：既有Croc默认传输断言同步改为auto；未新增测试工程。

- 2026-11-08：既有更新来源测试覆盖manifest正式URL优先及Hub、配置mirror依次回退，使用本地HTTP服务。

- 2026-11-10：增加远端 DSH surface ticket 隔离、窄 IPC、Hub route 拦截与空文档错误状态契约回归。
- 2026-11-10：新增动态回归，证明 `dsh-native prepareGuest` 返回 managed 且不调用 `loadURL`，避免重复加载或暴露一次性 ticket。
- 2026-11-10：DSH gateway 动态测试改用生产形态 `https://g25800.<trusted-host>/...`，并覆盖非默认公网 HTTPS 端口在 ticket 兑换前被拒绝。
- 2026-11-11：覆盖 main-owned 隐藏 DSH bootstrap 安全偏好、真实 ticket document navigation、精确安全落点与 Cookie 成功，以及跨源、错误落点、缺 Cookie、非默认公网端口的销毁和隔离 session 清理；继续证明 managed guest 不重复加载 ticket。
- 2026-11-11：OIDC 集成回归断言 hidden bootstrap 跨源、错误 endpoint、缺 Cookie 分别记录固定脱敏阶段，且日志载荷不含 ticket、gateway host 或原始错误内容。
- 2026-11-11：OIDC hidden bootstrap 回归固定 Cookie 查询过滤器为 `{}`，成功夹具带 gateway domain，并证明其他 domain 的同形安全 Cookie 在 `validate-cookie` 阶段被拒绝和清理。
- 2026-11-11：覆盖 `dsh-native` 空 URL attach、无秘密同步 policy、精确 endpoint 顶层导航、同源错误路径/额外查询/fragment/跨源拒绝、子框架放行，以及错误 session 和已关闭 record 失败。
- 2026-11-11：对齐更新器回归断言与源码：artifact 顺序验证同源 Hub → 配置镜像 → manifest URL；Node ZIP heartbeat 精确保留 owner 与 bridge availability 字段。
- 2026-11-11：Added a lightweight regression check that Linux headless Node and Debian artifact names/paths/runtime metadata follow `version.json`, including the generated post-install version; no candidate build is run.

- 2026-11-11：补充旧 Codeg legacy EasyTier opener 回归和陈旧 stopped 目录状态的 fresh-ready 开门回归，覆盖 Controller 认证快照/IP 精确匹配、本机 EasyTier 私网同网段准入及快照不匹配拒绝；21 项 `test_native_workbench_catalog.mjs` 全通过。
- 2026-11-11：真实 `prepareGuest` 断言覆盖 legacy token bootstrap 固定 `next=/workspace?tether_home=1`；`test_native_workbench_catalog.mjs` 定向运行 21/21 通过。

- 2026-11-12：覆盖 Herdr 同机 Agent 启动链的 authenticated Codeg agent record 检查、disabled拒绝、八个 canonical agent type、POSIX project session metadata、无效cwd拒绝、用户XDG/AppData回退、同步CLI预算与真实CLI root pane/workspace create pane绑定；Python focused suite 42项通过。

- 2026-11-12：更新 0.5.3 版本/候选输出门禁；定向候选测试 16/16、预览 workflow validation 1/1 通过。
- 2026-11-12：Node ZIP Herdr 行为回归使用临时 ZIP 验证五个精确成员、载荷校验、重复拒绝和哈希失败不写入；ZIP、hydrator 与 workflow 定向验证共 6 项通过。

- 2026-11-12：现代远端 Codeg direct gateway 行为回归覆盖 owner+EasyTier、共同 ready network 优先、非 owner/无路由沿用 service_open、账号或目录错误拒绝、URL host 精确匹配及凭据不出 renderer。
- 2026-11-12：Herdr Agent CLI 路径发现覆盖八个 canonical 类型、保留 Codeg/Node PATH、忽略 Node registry 启用状态作为第二真相、缺失 CLI 拒绝，以及 Herdr 失败不透出原始输出的安全阶段码；focused terminal/runtime suite 待验证。
- 2026-11-12：Herdr CLI discovery 与安全阶段错误 focused suite 53/53 通过（`test_terminal.py` + `test_agents_runtime.py`）。
- 2026-11-12：typed CLI 用 Codeg Home Vitest 验证 `open_cli` hash 仅含 request id、canonical Agent type 和项目 cwd；Node focused suite 验证共享 authenticated record/env、旧客户端 capability、严格 cwd/混参拒绝、现有 agent PTY 与 Windows `.cmd` shim。Codeg focused 1/1、Node runtime/terminal 57/57 通过。
- 2026-11-12：新增 PATH 可解析时不调用 Node Registry catalog 的 spy 行为测试；terminal/runtime focused suite 58/58 通过。

- 2026-11-12：候选 workflow 回归验证汇总 job 构建共享 UI、下载并校验 pinned Codeg web artifact，且在 `build_release.py` 之前替换 checkout 内旧静态树。
- 2026-11-12：候选 workflow 对 Codeg web artifact 使用本次运行的动态摘要；临时目录行为测试验证四入口缺失时保留旧树、完整产物替换后无 stale 文件（2 项 focused workflow 测试通过）。
- 2026-11-12：候选构建合约测试实际调用 `builderTargetArgs` 验证 Windows NSIS 及 Linux/macOS 原 target 不变。
- 2026-11-13：真实本地 HTTP server 覆盖运行时 Catalog 在短 health 超时后仍必须由 Bearer `acp_list_agents` 成功确认，错误 token 拒绝；另覆盖 service catalog 复用 status 的单次健康结果、不发第二个短探测。`tests/test_agents_runtime.py` 30 项通过。
- 2026-11-13：真实本机health server+坏HTTP代理覆盖loopback健康检查绕过代理，仍强制Bearer且保持其它认证catalog请求直连；current Node环境代理变量presence也以只读布尔检查，未输出值。
- 2026-11-13：`test_native_workbench_catalog.mjs` 覆盖 cached legacy Codeg 显式重开后 endpoint/token bootstrap 刷新且 grant、partition 与存储保留、刷新失败不清空原活动授权，以及 fresh ready mesh 出现后回到既有 `service_open` 路径；focused suite 34/34 通过。
- 2026-11-13：legacy Codeg 新鲜打开的 `bootstrapRevision` 只在私有 bootstrap URL 变化时递增；Agents native auto-open 行为覆盖 Codeg 可见时回页刷新、Herdr 活动时回 Agents 不切 pane、返回 Codeg 后刷新、endpoint变化重挂和凭据未变时保留 guest；两个 Node focused 文件 38/38 通过。
- 2026-11-12：覆盖 Herdr `agent_not_ready` 时保留新建 tab/PTy 并返回 session + `agent_state=blocked`，同时覆盖 fatal cleanup、成功 ready 和 `agent_wait_timeout` 安全阶段码；`test_terminal.py` + `test_agents_runtime.py` 61/61 通过。
- 2026-11-12：`test_app_installation.mjs` 覆盖已登录/已登出的有效 external OIDC profile 原样保留，以及缺认证模式、缺节点模式、无效 Hub origin、空 device 仍拒绝迁移合并。
- 2026-11-12：OIDC 行为用例覆盖新实例恢复不重开浏览器且 close 保留会话、临时 safeStorage 失败后恢复、到期续期/轮换后重开、503/网络失败保留原加密文件、永久失效清理、并发 401 单次刷新及 logout 竞态；Electron integration 检查 auth-status 先 ensureSession 且 token 不出主进程。
- 2026-11-13：新增 `test_hub_transfer_cancel_removes_only_the_requested_partial`，经 Hub Node dispatch 取消后验证目标文件未落盘、指定 `.tether-part` 被清除且另一个 transfer_id 的分块保留。
- 2026-11-13：F175 定向验证 Hub app-bridge owner-only 注册与无 APP 版本门槛、Node 对 bridge identity/semver 的验证及失败保留、重启仅从无秘密元数据恢复版本，和 UpdateService status 不回传桥 token；focused 测试通过，部署待独立审核。
- 2026-11-13：F175 增加注册刷新去重/Node 离线后重连行为、APP 新进程可重新绑定、旧 managed bridge 缺身份字段兼容、WSS 默认端口与大小写规范化及 Hub owner 查询单次断言。
- 2026-11-13：`test_electron_oidc_integration.mjs` 用实际 main 函数 VM 验证同 actor 复用 SSE、closed/actor-change 重建顺序，以及重连事件仍触发桥刷新。

- 2026-11-13：Windows packaged UpdateService 回归覆盖两份安装器缓存+512 MiB 的下载预检阈值、安装前一份+余量重验、缺少 size/statfs 失败不下载，以及低空间 apply 不回执/停 Node/退出且保留 prepared 可重试；tests/test_update_service.mjs 与 node --check 通过。

- 2026-11-13：候选版本测试同步到 APP/Node 0.5.7、plugin 0.2.93，并在 workflow 校验中保留 0.5.6 兼容断言及新增 0.5.7 branch/tag/publish gate。

- 2026-11-13：packaged APP 与 bundled managed Node 均由 APP installer 更新的归属保护回归：APP bridge 注册不改局部 Node owner；独立 external Node 不继承该 APP env，Node协议测试确认其注册后仍为 node owner。

- 2026-11-13 F154: 扩展Herdr就绪等待超时保留PTY/tab、unverified状态、秘密不泄漏及真正subprocess超时仍fatal测试，Root与实现代理各36passed；测试临时目录均在D。

- 2026-11-13 058候选：版本同步断言更新APP/Node为0.5.8，插件维持0.2.93；Root独立候选构建17项、workflow校验12项通过，未把CI或源码候选计为实机安装。

- 2026-11-13 F164：新增同runtime不重载已准备guest、runtime轮换后恢复会话/Home及无效guest路由回退验证。Root独立native-workbench 36项及Codeg route-provider 4项通过；canonical39段反向apply-check通过，正式APP尚未包含该修补。
- 2026-11-13：新增 preview.2 tag 进入归档阶段及无效序号/版本拒绝测试；候选重组 workflow 的固定 run、分支门禁和 runtime 路径拒绝 guard 定向测试通过（21 passed）。

- 2026-11-19：覆盖设备码登录轮询/拒绝/过期与公开user_code边界、安装版--device-sign-in入口，以及Node console API。
- 2026-11-19：设备码用例断言公开 expiresIn 字段，防止 CLI JSON 的 expires_in 缺失。
- 2026-11-19：SFTPGo存储配置定向测试覆盖Windows新Bolt、旧SQLite文件保留和非Windows SQLite默认。
- 2026-11-19：新增native作业启动/进度/取消回归，以及rclone暂存文件错误SHA必须在发布前失败的回归。
- 2026-11-19：候选版本同步约束更新为APP/Node 0.5.9、冻结插件0.2.93。

- 2026-11-21：覆盖中转 IPC 所有者、顺序、失败补偿、读取失败及传输页设备带入，并同步 Electron 测试壳所需文件。

- 2026-11-21：记录 0.5.10 四平台草稿分支与更新桥接断言，覆盖保存的配对网络恢复、拒绝错误授权和旧目录联接迁移。

- 2026-11-21：覆盖已有身份拒绝、一次性配对交换、切换账号阻断及同一窗口刷新本机代理。

- 2026-11-22 Exercise authenticated DSH verification for available and unavailable services after a Node update.

- 2026-11-22：Windows 更新服务用例模拟 D 盘安装入口指向 E 盘实际 EXE，验证退出并启动安装器时 TEMP/TMP 都使用 E 盘，调用后恢复原环境。

- 2026-11-22 验证采用原数据的节点使用随包运行时，保留本地服务和数据库路径。

- 2026-11-22 覆盖设置页和标题栏使用的三个设备更新按钮并行提交、同设备去重、新发行忽略旧失败任务、Headless Node 分派，以及 Windows 随包接管版本和旧发布的选择。
- 2026-11 `test_release_workflow_validation.py` 的 candidate 断言改为 dispatch 驱动契约（inputs、concurrency、test job、draft）；新增 `test_release_pipeline.py` 覆盖 bump dry-run/写入/CRLF/非法版本。

- 2026-11-27 覆盖发布门禁失败与部分执行、Node 回滚、Hub 离线时的本机会话和安装脚本制品。

- 2026-11-30 核对 CodeG 与文件编辑器的共享 Tab 动效参数，并验证节点详情浮层开启前后的节点投影。

- 2026-11-30：共享标签动效导入断言随同源菜单构建调整；委派桥接回归改为确认不读取/覆盖目标委派配置。Qoder Flash 更新 Herdr 标签与分屏菜单用例及原生 DSH 非 ACP 契约，Agent 主页 26 项通过，未删除或跳过用例。

- 2026-12-01：覆盖 Claude Code 缺独立 CLI 和 DeepSeek Harness 仍能发起打开 Herdr 的主页行为，并用实际 Herdr 二进制验证空工作区根窗格进入待选列表。

- 2026-12-04 · 1.0.2 覆盖下载换路续接、NSIS 升级和回退、自动代理、迁移重试、DSH 就绪保护、通知去重和硬件补采。
- 2026-12-04 · 全量升级回归用短期工作目录，避开 Windows 解压字体文件时超出路径限制，测试后自动回收。
- 2026-12-04 · 发布任务标识回归覆盖取消重试、错误任务号和缺少调度回执。

- 2026-12-04 · 1.0.3 · 覆盖账号投影、工作台重连、节点接管、硬件补读、插件更新及打包文件筛选。
- 2026-12-04 · 1.0.3 · 增加并发打开、延迟回调、网关切换回归。给 CI 上的 PowerShell 冷启动留出 60 秒，保留原有断言。

- 2026-12-04 复现同版本草稿已替换附件、说明仍旧的情况，验证同步正文且重复检查不再写入。

- 2026-12-04 验证初始登录暂不可用时能恢复接管，登出后不会发起接管。

- 2026-12-04 补测更新后延迟登录、配置变化和旧版 DSH 界面残留，核对正常热加载与需完整重启两条路径。

## 2026-12-13

- 覆盖旧配置登录、公告优先级、分发标签和撤回、GitHub 检查失败保留安装回执、断点续传、Antigravity 程序识别。
