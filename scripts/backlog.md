# 修改记录
- 2026-12-14 发布计划、打包调度和清单统一按本轮选择的平台执行。保留 Mac 双架构显式开关和失败或取消后的按需复用。
- 2026-12-14 GitHub 查询进度时遇到断流，继续跟踪原任务。不会再次触发构建。
- 2026-12-14 ZIP 带入 DSH 目录脚本，检查冻结归档内容。版本更新沿用插件生成格式，离线检查加入资源与工作流。
- 2026-12-03 后续签名清单默认 GitHub 优先，Hub 只作为备用。保留用户主动设置的下载镜像。
- 2026-12-03 在正式发布清单签名前声明下载顺序，沿用用户自设镜像，其次使用已预热的 Hub，最后回退源站，让旧节点也能优先从 Hub 取包。
- 2026-12-03 发布后若最新版链接仍是旧包，等待首尔发现目标版本。切换后再匿名读取签名清单、版本和通知，避免把接口成功当作用户已收到。
- 2026-12-03 更正未公开草稿的提交时一并保留版本号并回读。公开时也校验返回的版本、提交和公开状态，异常时不切换设备更新源。
- 2026-12-03 发布清单用 installers 保存各平台完整安装包，保留原有 ZIP 更新路径。签名后必须通过真实客户端校验才可上传。
- 2026-12-03 发布矩阵在签名前写入统一说明，核对 Windows、Linux 和两种 Mac 更新文件的内容校验值与长度。

- 2026-11-30 · 新增 `build_codeg_server.py`，将固定 Codeg 上游源码和 Tether 原生 DSH 补丁构建为独立的 Windows 服务端；已于 2026-12-02 移除，桌面全平台改用官方 `v0.42.0` 预构建 `codeg-server`，不再维护自定义 Rust 补丁。
- 2026-11-27 · 矩阵装配合并双架构制品与签名清单，Hub pin 按需准备缓存。
- 2026-11-22：Node 运行时 ZIP 包含随附 Tomli 的 MIT 许可证。
- 2026-11-07：Codeg 构建使用完整上游补丁，并支持输出到全新的独立目录供发行任务使用。
- 2026-11-07：Codeg 构建从指定的源导出目录识别 Git 边界，补丁检查兼容 Windows CRLF 导出。
- 2026-11-07：`build_release.py` 默认维持三组件锁步；仅显式提供已签名冻结插件 manifest 和匹配归档时，允许 APP/Node 独立同版本并复用冻结插件包及 Node 修复输入。
- 2026-11-07：新增 `build_codeg_runtime.ps1`，按锁定 Codeg 版本/提交应用可重放 cwd 补丁并构建、复制 Agents 静态资源。
- 2026-11-07：构建脚本改为直接调用已安装的 Next CLI，避免 pnpm 对只读共享 node_modules 执行 reconcile；静态导出后恢复 token bootstrap 页面。
- 2026-10-31：新增 `bench_relay.py`：控制 P50/P95、surface 首屏、分块传输吞吐；同一命令用于 overlay 前后对比。公网 relay 基线：控制 P50 109 ms / P95 113 ms，2 MiB 传输 22.1 秒（约 90 KB/s，哈希一致）。
- 2026-10-30：`build_release` 插件包映射 `tether/node/dsh_restart.py`，并同步 updater 允许文件集。
- 2026-10-28：原生 UI bridge 从当前安装的 MIT `dsh-client-ui-attachment@0.2.1-rc.2` factory 单独导出 ComposerAttachments，供原生附件 slot 包装器复用；保留上游 factory hash。

- 2026-10-28：更新清单最低 updater 版本与制品版本解耦，构建拒绝版本元数据不一致；Node 独立安装说明要求配置 Hub WebSocket 地址与 Node token，不再暗示本地开放 Controller。

- 2026-10-28：Controller 部署、重启及 native surface 服务端验收脚本迁入私有 `tether-harness-server/scripts`；公开保留客户端构建与验证工具。
- 2026-10-28：发布 ZIP 插件安装说明统一指向连接页配置服务，移除过期 Hub 页面入口及本地 Controller 说明。

- 2026-10-27：提取工具词典引用的 `PLAN_NEXT_ACTION_ZH` 常量，保持其与 locale 对象同一词法作用域。
- 2026-10-27：桥接生成器增加原生工具卡片、过程分组标题/CSS及工具行所需的简体中文词典导出。
- 2026-10-27：新增 `build-native-ui-bridge.mjs`，校验上游版本和 MIT 元数据、提取原生组件作用域、记录源哈希并输出可安装的桥包。
- 2026-10-27：新增 `qa_native_ui.mjs`，在隔离 DSH Web + Edge 中验证真实只读 Controller 数据、原生渲染、文件树、明暗主题和拖拽；仅测试路由处理 CORS，不修改生产配置。
- 2026-10-27：新增 `qa_native_surface.py`，提供只读、无模型的本机 iframe harness，直接以同 Host NativeSurface + NativeSurfaceGateways 验收原生页面；此直连路径不替代真实 Node WebSocket 隧道验收。
- 2026-10-27：新增 `restart-local-services.ps1`，提供默认 DryRun 的 workspace-scoped Tether Controller/Node 服务重启预览与显式 Apply 流程，检查活动运行、健康探测、日志隔离和目标进程树。
- 2026-10-27：`restart-local-services.ps1` 增加 `-NodeOnly`，保留现有 Controller，仅按原活动 run gate 和健康检查重启目标 workspace Node。
- 2026-10-27：新增 `qa_native_surface.mjs`，使用隔离 Edge/Playwright 在本机原生 surface QA harness 中检查完整原生 UI、模型/权限/引用/轨迹菜单；网络仅允许 loopback，阻断所有写请求，不登录、不发送、不选文件上传，并为 URL 日志脱敏。
- 2026-10-27：按 Electron 实机标签修正原生预览说明的“继续”确认、折叠侧栏与 “Use the bash tool to” 历史项、访问模式菜单、renderer 重复注册日志匹配；仅拦截明确的消息/运行提交端点，核心控件缺失或菜单未打开时测试失败。
- 2026-10-27：原生预览说明改为可选（说明弹窗或 Composer 任一先就绪），移除非必需轨迹 History 子标签门禁，改验轨迹表格与 timeline；报告注明本机 harness 不覆盖目标 Node WebSocket 隧道。
- 2026-10-27：将原生对话标签验收移至侧栏展开并选择 Use the bash tool to 历史会话之后，避免欢迎新任务页上提前检查尚未出现的会话标签。
- 2026-10-27：修复多行 Python helper 直接传给 `-c` 被引号截断的问题，改用临时 `.py` 文件执行；DryRun/Apply 均实测通过。
- 2026-10-27：插件独立发布包包含桥生成脚本；发布安装器在缺少本地上游源码包时校验并采用包内预生成桥。
- 2026-10-27：发布脚本生成0.2.1 APP/插件/Node压缩包及包含大小、SHA-256、协议和最低更新器版本的统一更新清单。
- 2026-11-07：新增 Herdr v0.9.5 固定资产 hydration helper；发布流程只下载并校验官方四个平台资产 SHA-256/大小，Windows ZIP 仅提取受校验的 `herdr.exe` 与四个 ConPTY 文件，冲突文件不覆盖。

- 2026-10-28：将 qa_native_* 临时 harness 源码归档到仓库外维护备份；正式回归测试源码继续保留在 tests/。

# 变更记录

- 2026-11-07：Node release ZIP 中仅 `laptop/install-node.sh` 被规范为 LF，避免 Windows checkout 的 CRLF 导致 Linux Bash 解析失败。

- 2026-10-28：修正独立插件安装说明，统一引导至 Tether 连接页配置服务，移除旧 Hub 页面入口和本地 Controller 说明。

- 2026-11-08：0.4.11候选打包仅在Windows APP过滤六个已确认的非Windows顶层Herdr/Croc二进制；通用Node保持原样。

- 2026-11-12：release packager 可接收已 hydration 的 Herdr 目录；从固定校验表验证后，仅写入 Windows Herdr/ConPTY 五个文件至 Node ZIP，拒绝重复成员。候选 workflow 只 hydration 这五个文件，不复制 APP 的整棵 node-bin。

- 2026-11-13：release builder 的 preview tag 校验改为精确匹配当前 APP/Node 版本与正整数序号；保留 stable 规则。

- 2026-11-19：scripts/up.py显示的本地Node console端口跟随平台默认值（Windows 18894、其他平台18893），并尊重TETHER_CONSOLE_PORT。
- 2026-11：`release_pipeline.py` 的 `status`/`plan` 只读校验版本与矩阵，`bump --version X.Y.Z` 默认 dry-run、`--write` 同步 version.json、APP package.json、package-lock 两处 version、pyproject.toml 并自检，`build`/`promote` 仍明确拒绝；不触发 workflow、不发布。

- 2026-11-27 发布检查收敛为五项，补入 Node 回滚工具。构建输出包含两个 LF 安装脚本。
- 2026-12-04 · 发布自动化按 GitHub 调度返回的任务编号轮询，同名重试不再替代原构建。

- 2026-12-04 校验草稿时同时检查提交和说明，只有未公开、无同名标签的本次草稿才能纠正，并回读确认。

## 2026-12-13

- 公开发布核对 APP、节点、插件、渠道和公告。补做分发前校验已公开版本对应的提交。
