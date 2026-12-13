# 变更记录
- 2026-12-14 Antigravity 终端首次提供有效授权链接时，由操作者的桌面端打开，失败仍可手动重试。
- 2026-12-14 1.0.6 设置页刷新与按钮检查分开，合并并发检查，目标桌面尚未连接时仍可检查节点和插件。
- 2026-12-14 登录会话限定在当前工作台，移除旧登录面板。普通链接可以选择内置或系统浏览器，隐藏网页保留状态。
- 2026-12-13 按住外围设备时保留其对中心的反向拉力，避免松手前整组无响应。
- 2026-12-13 提取 APP 原有设备弹簧与缩放档位供管理台同步。目标文件选择器接收内置 Agent 的候选文件名，支持撤销手选。
- 2026-12-13 向当前选中目标请求目录时同步已安装的 Codex，保留旧节点响应兼容。
- 2026-12-13 登录终端按来源和回调检查完整的 Google 验证地址，用户点击后才从当前桌面打开链接。
- 2026-12-13 多智能体认证页通过现有目标终端桥打开 Antigravity 临时登录终端。不要求先选项目，关闭标签结束登录进程。
- 2026-12-13 统一 DSH 启动和升级的等待层，复用 DeepSeek 图标与玻璃样式。按设备跟踪更新，恢复后重新打开一次。未配本机访问的独立节点不再离线假报本机可用。
- 2026-12-04 网页版设置按目标设备显示 APP、独立节点和 DSH 插件，保留当前选中的设备，避免套用桌面本机状态。
- 2026-12-04 更新页区分 APP、节点和插件的完成状态，补齐本机及远端单独更新 DSH 插件的入口。
- 2026-12-04 需要重启 DSH 才生效的插件更新跳过在线重载，保留原有自动重启及提示。
- 2026-12-04 本机已下载的 APP 包以实时更新器状态确认，准备和安装继续校验包标识与版本。点击更新无需重复查新，收尾只读本机 APP 状态。
- 2026-12-04 APP 查新等待时间对齐 Hub 的 45 秒检查上限，保留短时状态读取。
- 2026-12-04 手动刷新同步读取设备版本。检查发布源失败时优先显示设备上报的运行版本，保留检查失败提示。
- 2026-12-04 远端设备更新以 Hub 任务显示重启、回连验收和完成进度，组件下载百分比仅在下载阶段显示。
- 2026-12-03 更新失败显示原任务原因，不可重试时隐藏重试，服务器接受请求后才收起弹窗。
- 2026-12-03 设置的更新页直接展示对应版本的更新说明，升级后仍能读到，独立窗口不重复弹出通知。
- 2026-12-03 修正空任务隐藏更新入口、已更新仍可点下载、重复进度圈和本机假在线。远端优先联动更新 APP 和 Node，桌面检查失败时保留独立节点入口，设备页接入本机恢复。
- 2026-12-03 本机更新独立于远端桌面连接状态，设置页更新期间显示进度，避免提示用户启动当前正在使用的 APP。

- 2026-12-03 · 设备卡与详情统一调用节点硬件接口，当前页每 30 秒刷新余量，手动重查规格。旧节点仅展示带采集时间的静态资料。

- 2026-12-03 设置正文恢复居中单列，导航和内容随窗口平滑缩放。权限表单下方的审计列表沿用设备列表的翻页控件，设备详情补齐关闭图标。

- 2026-12-03 · 互联设备卡采用现有玻璃主题和共享侧栏控件，跨行等高。旧节点和共享节点显示已知平台、服务、节点版本与最近在线，硬件仅在已授权时读取。退出登录同步收起设备数据。

- 2026-12-03 · 未登录时可从顶栏、账号头像或账号设置进入 Tether 登录。身份查询超时支持重试，页面等待确认后再显示账号和设备。

- 2026-12-03：CLI 文件选择器可粘贴目标设备的绝对文件或目录路径，按目标 Node 返回的目录定位文件。附件选择仍沿用原入口。

- 2026-12-03：常规设置按窗口内容宽度排布分组。权限表单和审计在宽窗并排、窄窗依次排列，审计优先给路径留空间并保留滚动表头和分页。

- 2026-12-03：终端、提及与提醒、字体和委派使用系统设置原窗的二级内容，返回恢复滚动位置和焦点。终端显示所选设备实际值。

- 2026-12-03 整页设备卡改为四至一列响应网格，对已存在卡片使用实际位置的可中断过渡。硬件详情按设备和账号缓存，预留读取位置并展示资源容量和可用量。

- 2026-12-03 · 多 Agent 工作台传递目标设备的 CLI 安装信息，以当前设备和已有目录能力限制路径选择。

- 2026-12-03 互联设备列表支持普通、折叠及整页卡片，并保留拖宽和宽度还原。整页卡片展示已有权限的当页节点硬件，节点详情保留连接编辑以及 DSH／多 Agent 入口。

- 2026-12-03 资源管理器目录树、右侧列表、传输目录与文件选择器复用 CodeG 空心文件夹和按文件名着色的图标，文件名采用同一字号与字体。

- 2026-12-03 文件树及目标文件选择器复用 CodeG 的图形和样式，连接按钮收为图标。工作台和终端从共用的标签样式读取进出动效。

- 2026-12-01：共享下拉复用菜单层，菜单指针事件停在浮层内，外部点击结束后再收起遮罩。

- 2026-12-01：仅应用 Herdr 主题补丁的 app.js 部分，宿主设置初始快照带入 `tether.herdrTheme`。

- 2026-12-01：外编文件标签接回共享 Motion 布局投影，保留原裁切、形状和关闭区。

- 2026-12-01：CodeG 宿主分别读取目标节点的 Herdr 安装状态和受管窗格能力，避免仅凭二进制可用就启用入口。
- 2026-12-01：`app.js` NetworkGraph 连线只保留右键 TetherMenu 断开；移除左键选线、蓝光、中点按钮与 Delete/Backspace 快捷断线，线样式回常态。`node --check` 通过，未构建/未实机。

- 2026-11-21 互联页允许为个人网开启或关闭本设备自动转发，读取节点保存的设置。
- 2026-11-21：Windows APP 向 Linux Node-only 发送 32 MiB 起的单个新文件时按双方能力尝试有 SHA 校验的 Croc。已有权限、原生随访、安全回退和方向缓存沿用。

## 2026-11-13

- 原生 APP 的 Agents 冷启动在服务目录读取成功后自动打开 Codeg 主页，仅作一次尝试；已有 pane、登录等待或不可用状态不触发自动导航，失败继续使用现有重试入口。未构建或部署。

- keepalive Agents 仅在当前页面和目标 pane 可见时自动打开 Codeg；隐藏挂载不消耗一次性尝试，后续首次显示可打开。catalog、pane 保活和设备选择逻辑保持不变。未构建或部署。

## 2026-11-12

- `agents-page.js` / `terminal-dock.js`：Codeg Home 的传统 CLI 通过与 Herdr 相同的无凭据哈希桥启动，按设备、项目路径和 canonical Agent 类型固定 pane；新 Node capability 门禁后只发送 typed Agent 请求，Node 复用已鉴权 catalog 的配置环境与既有 PTY，旧 Node 明确提示升级。源码/构建已通过，实际部署验收另记。

- `app.js`：桌面 Files Explorer 恢复通过既有 OAuth `hubRequest` 调用 Controller 文件 API，移除强制转入 Native Files/Caddy-EasyTier 的请求拦截；保留主进程 Native Files IPC 与 DSH 入口。用 `D:\Tether\work` 中唯一 QA 文本文件实测 Hub list/write/preview 可用，Native Files legacy preview 返回 HTTP 409；QA 文件已删除。Node 0.2.3 preview 尚不返回现代编辑标记，需在候选 Node 激活后经 APP 实际编辑复验。
- `transfer-page.js`：恢复满意版双栏传输页及既有 Croc/分块 transport 分支；标准 OAuth APP 的 `hubOnly` 路径只用 Hub `read`/`write_chunk`，跳过 Croc/raw direct/status/cancel，并通过 AbortSignal 停止后续分块、如实显示取消；非 Hub-only direct/Croc 条件保持原样。0.5.2 Node `write_chunk` 实机小文件传输待激活后验收。

## 2026-11-10

- `agents-page.js`：APP 的 legacy Codeg ready 状态使用专用主进程 opener 和 token-free native webview；legacy stopped/missing/failed 均禁用，并显示未运行、未安装或状态异常，不触发旧 `agents_runtime_start`。
- 2026-11-13：Codeg guest 页面重试先由 `openNativeCodeg` 在通过入口门禁后显示加载态；fresh open 失败时显式恢复错误态，保留原 pane 并让重试按钮继续可用。未构建或部署。
- `app.js`：Electron 托管 OAuth 下，远端 DSH surface descriptor 通过既有 `hubRequest` IPC 请求，保留 HTTP 状态/body，并在 IPC 前后尊重取消；本机、Web、DSH 与显式 legacy 路径不变。`/app-context` 的本机设备 ID 仅在当前设备快照中存在时才可自动选中，用户手选仍优先。r2 在在线 REMOTESTITCH-HUB 上观察约 45 秒，设备选择保持且无新增 CORS/404/HTTP 400，截图已保存；旧工作区协议仍待兼容。

## 2026-11-10

- `app.js`：桌面 UI 先读取主进程认证状态，未认证时显示登录入口并暂停工作台状态请求；认证后再加载原设备工作台。25 项 Node 定向测试及 portable 未登录页通过，正式 r7 dual audience 已部署；真实用户登录与原设备列表仍待验收。

## 2026-11-08

- `settings-panel.js`：设置→关于增加开源组件版本、许可证、官方源码与 SFTPGo NOTICE 入口；明确只用 SFTPGo 核心，不含其专有 WebAdmin/WebClient 页面，并提示随包完整第三方声明。
- `app.js` / `agents-page.js`：Agents 工作台首次进入时挂载，此后在 `chat/files/network/transfer` 间导航只隐藏、不卸载；按目标设备保留独立的 Codeg/Herdr 实例。移除 ACP 会话的组件卸载停止副作用；新账号/authority 使用新工作区实例。
- `agents-page.js`：把 Herdr/其他终端 pane 的“返回 Codeg”按钮移到内容区上方的独立工具栏，消除按钮覆盖终端内容的问题。
- `transfer-page.js`：常规双栏 copy/move 使用接收端 Controller 持久 transfer job；keep-both 文件/目录提交相对 POSIX destination_path，文件/目录覆盖确认后从目标 Node 读取 destination_fingerprint 并提交 destination_version；取消、恢复、状态查询和显式 retry 绑定创建时的接收设备；移除前端旧 Croc/分块传输执行回退。
- `app.js`：只记住用户明确选择的设备，并按当前 API authority 与认证用户 ID 隔离；有效状态快照中的匹配设备恢复时标记为手动选择，避免本机身份同步抢回。当前页面复用 `usePersisted` 保存，Hub 配置切换清空恢复标记。现有目录路径逻辑未改。
- 本机 UI bundle 以已加载 dist 为基线做局部对应改动并加载，SHA-256：`f9d5857a52d94d812482191d901c812e589c406a69de5d3d19880152cd8ca5a1`。加载后在新页面明确选择 `LAPTOP-01`、文件资源管理器及 QA 目录，再从父页面正常刷新一次；最终截图仍显示相同设备、页面、路径及原有文件。截图见 `.runtime/qa-upstream/ux01-recovery-20261107/device-context-after-verified-refresh.jpeg`。未模拟离线或验证 049 无效快照错误。
- 2026-11-08：app.js 网络图使用 Cytoscape.js 3.34.4；支持拖动位置记忆、弹簧连线、缩放/回中、节点详情和显式连接；连线状态仅在后端确认后更新。
- 2026-11-08：transfer-page 冲突处理已改为 Controller job item 的 destination_path/destination_version；目录可保留两者，覆盖确认后取 Node 指纹；去除前端legacy直接传输循环。
- 2026-11-08：桌面 APP JSON API 与设备/会话事件订阅改用 Electron 主进程 OAuth Cookie session；显式选择旧 Hub 才启用旧 token API。默认 APP 传输/目标文件操作不向 renderer 暴露 Node bearer token，并通过 Hub Controller 转发。
- 2026-11-08：APP 设置/顶栏登录退出统一使用主进程 OAuth session；OAuth 账号不显示本地密码表单，退出先由主进程处理 workbench 授权撤销与会话清理。
- 2026-11-08：身份未绑定页提供“创建新账号”和“关联已有账号”两个明确动作；新建只调用无身份参数的主进程注册方法，绑定仍由用户显式选择。Agents 页接入目标桌面原生 guest 会话，展示 prompt/只读状态并提供显式撤销；主进程工作台适配器严格校验 `/sharing` guest path、授权状态与同 origin TLS/bootstrap。
- 2026-11-08：`oidc_identity_unbound` 显示旧账号一次性绑定表单，并通过主进程IPC传递 credentials；仅组件内存临时持有，提交结束或退出后清空密码。
- 2026-11-08：网络拓扑图新增全部/我的/共享给我筛选，以 Controller `/api/state` `owner_id` 权威区分共享设备，图表、列表和计数一起过滤。
- 2026-11-08：新增 team-management.js，按私有Controller冻结API做团队创建、成员/一次性邀请令牌、接受/离队、设备能力+allowed_roots共享及撤销；组件API失败明确显示，不乐观伪报。
- 2026-11-08：remote_desktop.use暂未有可用授权入口，团队共享选择器禁用该项并标注未启用；网络图提示共享可见性不代表团队网络可达。
- 2026-11-08：Office 预览的明确转换错误（缺少LibreOffice、45秒超时、转换失败、输出缺失）不做快速自动重试，交由预览面板显示原错误并手动重试。
- 2026-11-08：设备更新失败的“重试”固定使用原`job_id`调用`POST /api/devices/{device_id}/update/retry`；任务缺少ID时明确拒绝重发，不再启动新apply作业。
- 2026-11-08：互联页读取Controller私有网络列表，在`failed`或可恢复的`provisioning`状态展示真实状态；只有`can_retry=true`时开放重试，并复用网络ID调用Controller重试接口。

- 2026-11-09：更新中心远程组件通过既有 MinimalUpdateButton 创建/呈现持久 Update Job，保留组件选择并按 APP/Node owner 合约分流；取消仅显示服务端真实状态，不承诺后端未提供的取消操作。
- 2026-11-09：若受管 APP 安装器拥有更新但目标桌面暂未运行，设备卡与更新中心明确提示先启动目标桌面 APP；不暴露 loopback、token 或队列内部信息。

- 2026-11-10：打包 Electron 远端 NativeSurface 改走受控 DSH guest，renderer 只接收 token-free endpoint/partition/grant；空文档与 did-fail-load 显示可重试错误，重试重新申请授权。
- 2026-11-11：Electron 远端 NativeSurface 严格验证 main 返回的 HTTPS endpoint：默认端口、根路径、无 userinfo/hash，且唯一查询必须精确为 `tether_native=1`；guest 完成加载时再次与批准 endpoint 精确比对。
- 2026-11-11：Node 更新在版本/在线/重启状态通过后，继续验收 `service_catalog`，并在目标声明 `dsh_surface` 时验收 DSH running/surface 与原生 surface descriptor；通过后携带 `prepared_id` commit。验收或重启超时会 best-effort rollback，并显示回滚结果；APP 重启后的 Node watcher 只对本轮有 `preparedId` 的更新提交。
- 2026-11-11：Node 持久事务 apply 后以 `awaiting_acceptance`、匹配的 `prepared_id` 作为 service health/commit 门禁；commit 前允许 `restart_required=true`，事务缺失或不匹配继续等待并最终回滚。
- 2026-11-11：联合更新中 Node 已 apply 并等待 APP 重启验收时，APP apply 失败/异常、安装未 settle 或重连失败会回滚本轮 Node 事务；记录 watcher 已执行的回滚结果，避免重复 rollback，并将回滚结果保留为最终更新错误。
- 2026-11-11：修复本机 UI 重启后的 Node 持久事务接管：仅识别有效 `awaiting_acceptance` 事务，卡片提供“待验收”入口；先完成 Node health/commit，再继续本轮 APP 更新，验收失败沿用 watcher 自动回滚。

- 2026-11-11：修复 layered 原生 DSH guest 容器在 native-document 状态下被 position:relative 覆盖绝对定位的问题；保留非 layered guest 所需的相对定位，避免 DSH 页面收缩到约 300px。
- 2026-11-11：切换页面时保留同设备、同来源的 native-document-loading/native-document-loaded 状态，避免重复获取描述符销毁当前原生 guest 和授权。
- 2026-11-11：OIDC Electron APP 的本机 DSH 也走主进程 `openDshSurface` managed gateway；不再因与本机 Node identity 相同而落入 renderer direct Hub/CORS 路径。
- 2026-11-11：Codeg guest readiness 在 load 监听注册后，以同 endpoint origin 且主框架停止加载的一次快照覆盖 late-listener 竞态；same-document in-place 导航不重置 loading，失败事件与文档导航事件继续驱动状态。
- 2026-11-12：统一 Agent 入口后，About 的客户端版本优先读取 Electron 现有 `tetherApp.info()` 结果；启动时将持久化的 Herdr 主导航值显示并归一为 Agents。Tether UI Web 与 DSH bundle 已从共享源码重建，未部署。
- 2026-11-12：桌面 auth-status 暂时无法续期时保留当前界面数据与认证状态，不引导重复登录；每 15 秒重查，effect 卸载时清理唯一重试计时器。永久未认证状态仍进入原登录提示流程。
- 2026-11-13：Codeg 工作台显式重试重新走主进程授权/状态读取，并递增本地打开版本以重建同 partition guest（即使 endpoint 未变化）；仅同 endpoint 的页面加载状态可标记 ready，避免错误页伪装成功。
- 2026-11-13：仅当 Codeg 成为可见活动 pane（Agents 页回到 Codeg，或从 Herdr/CLI 返回 Codeg）时，才对保留的 legacy guest 做一次新鲜打开；endpoint/bootstrapRevision 未变时不重挂，保持原 pane/草稿，切回 Agents 时不抢占仍活动的 Herdr/CLI pane。
- 2026-11-12：Codeg native `codeg:home` pane 不再保留无按钮内容的 42px header 空槽；返回按钮和远程桌面状态/结束操作仍显示在需要的 pane 上。
- 2026-11-12：native Codeg 主页不渲染空白顶部 header；`codeg:home` 内容从 guest 顶部开始，其他带返回/桌面操作的工作台 pane 保留 42px 工具栏。
- 2026-11-12：显式点击“打开 Codeg”时，UI 将主进程返回的 endpoint 复制为同源 `/workspace?tether_home=1`，使缓存 guest 也回到智能体主页；不改 main 授权记录，切换 pane 和打开历史会话不触发此导航。
- 2026-11-13：修复常规 OAuth Hub-only 分块互传取消：即使已停止后续 chunk 请求，也向目标 Node 发送无 AbortSignal 的 `transfer_cancel`，清理本 transfer_id 的临时分块；保留既有 Croc/direct/status 分支与界面。
- 2026-11-13：传输页保留仍在设备目录中的离线电脑和目录选择，恢复在线时不自动切换目标；设备真正移除或首次加载时才选择在线默认项，当前离线设备仍可在下拉框中识别。

- 2026-11-21：在互联和文件转移中提供本机临时中转，只选同一已配对网络的同账号设备，显示 30 分钟授权及单项停止。

- 2026-11-21：退出登录移到设置账号页；连接入口直达设置。左右目录树独立调整宽度，按 Escape 可关闭修改密码对话框。

- 2026-11-21：已登录用户可明确选择接入尚无身份的本机，完成后同一窗口立即使用新的设备身份。

- 2026-11-22 Verify the restarted Node through its authenticated DSH surface before committing a one-click update.

- 2026-11-22 设备更新默认在后台执行。不同设备可以分别启动，同一设备的开始和重试请求去重。标题栏依据选中设备选择 APP 或 Node，保留 DSH 插件入口。有新发行时忽略指向旧发行的失败作业。Windows 本机正式 App 检查到 0.5.12 或以上且支持随包接管时，只准备 App 安装包。保留旧版本和独立 Node 的更新流程。
- 2026-11-23：NativeSurface 承接映射 DSH（tether_native=1）的目录/文件选择：webview hash 与 iframe postMessage 双通道闭集校验，复用 agents-page 导出的 TetherFolderPickDialog，应答原路返回；iframe 监听对无 addEventListener 的宿主环境（测试 mock）直接跳过。

- 2026-11-23：跨节点阶段 1 落地。NativeSurface 远端目标先试 mesh（目录 dsh=ready 才 open('dsh')，15s 上限，失败/超时回 Hub 网关并打 `[dsh-surface]` 降级日志，5 分钟降级窗口由手动重连清除）；本机仍直连快路。Codeg 无 Hub 兜底，mesh 失败给可读原因不白屏。会话正文与 run events 轮询改为签名比对免重渲染、events 走 after_seq 增量、空闲退避 1→2→3→5s。

- 2026-11-25 DSH 首帧回归：本机 DSH web 已运行但 `native-surface.json` 描述符滞后时，renderer 本机 `/dsh/surface` 返回 409 后会立即回退 Hub 网关并挂载 `native surface request failed` 死页。`fetchSurfaceDescriptor` 的本机快路现在把 409/`surface_error` 作为有界重试（最多 6 次），描述符就绪后直接挂 `127.0.0.1` 页面；不再永久降级 Hub。测试 `tests/test_native_surface_effects.mjs` 16 passed。
- 2026-11-24 Agents fallback：Codeg 内嵌页在项目未激活或 OpenCode<2.x 时把“终端/结构化”渲染成 disabled，用户误认为功能阉割。`agents-page.js` 恢复 `AgentHome` 入口，Agent 主页用 Tether catalog/harness/shell：结构化走 `/fs/acp_start`，终端按 catalog id 映射 runtime agent type（`opencode→open_code`）走 `/fs/terminal_start`。LAPTOP/DESKTOP 真机点测通过；已安装 WebUI 是热替换，重装会丢，源码修复待下一版。
- 2026-11-24 远程更新静默化：更新入口一律 28px 图标（无“一键更新”文字按钮），进度用环形百分比而非无解释 spinner。`MinimalUpdateButton` 只认本页发起的 job（`markUpdateJobStarted`/`updateJobStartedHere`），其他机器发起的 job 在本机页面完全不渲染、不占全屏，进度只在发起端；目标端 0.5.11 的旧 `detailsOpen=true` 无法热修，新版本不再复现。APP 0.5.14 载荷 quarantine（`updatePayloadQuarantined`），远程优先 Node，本机一键更新只跑 Node；0.5.15 打包修复后移除该版本号即可恢复。设置“更新”分区打开或窗口获焦即重查，不依赖重启或 legacy localStorage。

- 2026-11-27 Hub 状态尚未就绪时保留本机目标和 DSH 工作台。

- 2026-11-30 资源管理器文件 Tab 与 CodeG 共用分隔线拖动的动效参数。节点详情挂在画布内浮层，打开时保留节点投影。
- 2026-11-30：资源管理器、互联、文件转移与 Agents 页面统一为 200ms 进入、150ms 退出的可中断页面动效；文件转移右键菜单和终端类型浮层改用共享 `TetherMenu`，继承液态玻璃、视口避让、失焦/Esc 收起和退出后卸载。独立连接管理、自动中转在 OS 窗口中不再叠加会露底的网页淡出。

- 2026-11-30：资源管理器标签接入同一宽度跟随实现；节点详情保留退出过程，连线可右键断开；共享菜单适配明暗字体与边界。移除宿主默认委派配置自动写回，设置入口转到当前目标 CodeG，补齐超时和登录 Hook 顺序。旧 Herdr 整页入口提示刷新，不再创建覆盖页。

- 2026-11-30 · 网络详情按真实传入设备完成退出卸载；Shell 设备和表单选单改走共享玻璃及 CodeG 菜单阴影。

- 2026-11-30 · CodeG 分屏和外部资源编辑器标签共用 CodeG 凹角形状及双边界跟随，关闭和新增操作位于裁切区外。Chromium 几何夹具验证通过，待主控集成后实窗复核。

- 2026-11-30 · CodeG iframe／Electron webview 在访客就绪后读取外壳当前主题、主题色、字号和缩放，沿用现有通道，实窗待验收。记录见 .scratch/agent-status-theme-result.md。

- 2026-12-01 · 清理三个无效设置入口，复用独立设置窗口通道打开 CodeG 终端与编辑器设置。外部 Monaco 接入同一字体、字号、换行和主题预设。见 .scratch/settings-editor-unification-result.md。

- 2026-12-04 · 1.0.2 DSH 页面就绪后才发送会话刷新，设置页可重看版本说明，主窗及设置窗协调版本提醒。

- 2026-12-04 · 1.0.3 · 分开显示 DSH 网页登录和密钥配置，改进 Codex、Qoder 登录，补上插件更新和硬件重试。
- 2026-12-04 · 1.0.3 · 切换节点时复用预加载，阻止旧页面迟到结果覆盖当前映射，按来源恢复启动失败。

## 2026-12-13

- 按本机设备获取更新范围。同版同通道优先展示管理台编辑的说明，CLI 文件选择器明确目录仅用于浏览。
