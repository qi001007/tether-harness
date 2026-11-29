# Tether 更新跨版本兼容矩阵

2026-11-29 18:39–18:45（北京时间）· T3。冻结判据沿用工作区 `docs/UPDATE_SYSTEM_STABLE_CORE.md` §2–4 和[跨节点兼容铁律](TECHNICAL.md#跨节点版本兼容性契约5-条铁律)。

**本轮结论**：Node 0.5.11 到 0.5.17 的 v1 全量包事务在隔离环境闭环。线上笔记本 APP 0.5.11 的正常更新入口未通过，停在 Electron 更新桥。两项回归实测不符合冻结契约：新 Hub 向协议无交集的样本发出 v1 RPC，0.5.17 下载器接受终点或总长度错误的 HTTP 206。

## 判定口径

- 每格由**客户端及安装归属 × Hub/清单版本 × 动作**组成。**通过**表示该格列出的判据均有证据。**未通过**表示有可复核的反例。**未知**表示该动作缺少适用样本、前置链路不可用，或证据只来自相邻层。拒绝用例得到预期拒绝算通过。
- **线上**使用既有节点与真实签名清单。**隔离**使用 Hub `f7275ad` 或历史 v1 Hub `33d82e7`、Node 源码 `b1af243`（0.5.11）与 `3886ee2`（0.5.17）。复用 usersim 的环境白名单，Hub 和 Node 使用独立 SQLite、更新状态和测试身份，仅连回环。隔离进程运行真实 Hub HTTP/WS 路由、Node `_update_call` 与 `UpdateManager`，用空闲服务替身提供 DSH/传输等前置状态。完整 Node 初始化在本机沙箱遇到 Windows 私有目录 ACL 拒绝，因此该格覆盖更新协议和事务，服务启动、真实业务流及正式安装器仍待实机覆盖。
- 隔离签名使用临时 Ed25519 测试公钥，明确关闭无签名许可。循环演练的 ZIP 由 `3886ee2` Python 源发布快照与版本元数据组成，共 **343,762 B**。Hub 回送原签名清单，旧端实际下载全包、替换文件并写入事务。重启由测试进程管理器启动更新后的代码，重用同一隔离身份、数据目录和事务 ID。

## 矩阵与结果

| 格 | 客户端 × Hub/清单 × 动作 | 通过判据 | 本轮实测与判定 | 证据 |
|---|---|---|---|---|
| A1 | 线上 APP 0.5.11 / Node 0.5.17 × 新 Hub / Electron preview × 正常入口的 check、summary API | 两请求经原 APP 进程完成检查，并给出可安装目标版本 | **未通过**。18:39 既有 bridge status 读到 0.5.11 → 0.5.17，已有 1 个 prepared 项。独立救援于 18:42 安全停止且未启动安装器。18:44 原身份在线、APP 仍为 0.5.11，bridge 标记不可用，两请求均 HTTP 400 `app_update_bridge_unavailable`，各 2.500 秒 | L1、L3、R |
| A2 | 同 A1 × 旧 APP 重新发现 feed、prepare、apply、重开 | 旧 APP 从正常入口读 preview feed，完整包验摘要后启动受管 NSIS，重开后版本、身份与应用可用性一致 | **未知**。A1 未到达 fresh feed。18:39 曾读到的 prepared 项是存量状态 | L1、L3、R |
| A3 | 线上 APP 0.5.17 × 新 Hub × APP status | 更新桥返回当前、候选和重启状态 | **通过**。台式机 bridge status HTTP 200，当前与候选均为 0.5.17。fresh check 会自动下载，fresh check 与安装留作未知 | L1 |
| N1 | 隔离 Node 0.5.11 × 新 Hub / 签名 v1 × check、summary | 旧 HTTP 入口及 v1 WS 载荷返回从 0.5.11 到 0.5.17 的候选 | **通过**。两入口 HTTP 200，`update_available=true`。check 帧仅 `type/action/component/req_id` | I `old_check`、`old_summary`、`old_normal_wire` |
| N2 | 同 N1 × 全量 prepare、apply、重连、commit | 同一 `prepared_id` 贯穿验摘要、原子替换、运行态接受与提交 | **通过**。两请求 HTTP 200，apply 为 `awaiting_acceptance`。旧进程按重启信号退出，更新后 `agent.py` 哈希匹配目标，新进程回连上报 0.5.17。同一事务 commit 为 `committed`，再次 status 已无待接受事务 | I `old_prepare` 至 `post_commit_status`。`restarted.log` |
| N3 | Node 0.5.17 × 新 Hub / v1 × check、summary、status | 已在目标版时返回一致版本、无可用更新和待安装事务 | **通过**。隔离新进程及线上 PI-01 check/summary 均 HTTP 200，当前与候选为 0.5.17。PI-01 的 Node check/summary 分别为 0.750/0.734 秒 | I `new_recent_*`、L1 |
| N4 | 隔离 Node 0.5.17 × 历史 v1 Hub `33d82e7` × check、summary、status | 通过历史 Hub 注册，按 v1 读清单与版本状态 | **通过**。回环真实历史 Hub 三路 HTTP 200，当前和目标均为 0.5.17。后继发布的 prepare/apply 仍未知 | I `hub_history`、`new_legacy_*` |
| P1 | Node 0.5.11 × 新 Hub × 旧 WS 白名单 | 正常 v1 帧可执行，污染单个新字段或动作时明确拒绝 | **通过**。分别注入 `job_id`、`source`、`prepare_v2`，三个实际 WS 往返均返回 `ok=false/invalid_update_request`。正常 prepare 维持旧字段，apply 只多 `prepared_id` | I `old_ws_reject`、`recent_wire_after_update` |
| P2 | 旧 HTTP 请求 × 新 Hub × 路由、拒绝与未接单 | 额外写入参数、非法事务 ID、未知路由、未知设备和鉴权失败在 Hub 侧分别拒绝，转发数为 0 | **通过**。prepare 带新键两个样本均 400 `invalid_update_request`，非法 apply ID 为 400 `invalid_prepared_id`，未注册动作路径为 404。缺失设备同为 404，但有 `device_not_found`。错误凭据为 401。每例 WS 发出数为 0 | I `hub_http_reject`、`unknown_device`、`invalid_token` |
| P3 | Node 0.5.11 / 0.5.17 × 新 Hub / 真实 v1 × 验签及解析 | 保留旧 URL/大小/摘要，组件协议 1、最低协议 1，两个客户端按正式公钥验签 | **通过**。两个源码版本通过真实 HTTPS Hub 单源解析，关闭无签名许可，分别耗时 0.234/0.250 秒。三个组件均为 `protocol=1`、`min_protocol=1`、`min_updater=0.2.1` | L2 |
| P4 | Node 0.5.11 / 0.5.17 × 已签协议 2 清单 × 解析 | 两版拒绝超上限协议，即使 `min_protocol=1` | **通过**。同一签名夹具只改 Node 子项 `protocol=2`，两版均 `client_update_required` | I `parser_old`、`parser_new` |
| P5 | Node 0.5.11 / 0.5.17 × v1 Debian 子项 × 解析 | 接受七键结构。增加或删除一个键即拒绝 | **通过（解析）**。签名后逐一送正常、加键和删 `sha256` 三份样本。两版接收七键结构，拒绝其余两份并返回 `invalid_manifest`。现网清单无 Debian 子项，真实 `.deb` 安装未知 | I `parser_*`、L2 |
| P6 | Node 0.5.11 / 0.5.17 × v1 × 签名负例 | 解析器拒绝返回签名缺失或无效的清单 | **通过（解析）**。两版返回 `signature_missing` / `signature_invalid`。从用户入口发起直至确认安装器启动次数为 0 的整链断言留作门禁 | I `parser_*` |
| P7 | 旧、新客户端 × 带签名 v1/v2 双清单的 Hub × 选择 | 同一版本两份清单独立签名。缺新能力时给 v1，支持 v2 时取交集并返回对应清单 | **未知**。旧端拒绝高协议的能力已覆盖。缺可运行的 v2 客户端及双清单选择链证据 | P4、Hub `/releases/manifest` 源码核对 |
| C1 | 旧形状/增强能力样本 × 新 Hub × 探测和交集 | 旧端声明协议 1、缺可选字段仍发 v1。Hub v1 与设备 [1, 2] 只走 v1。无任何协议声明时明确要求一次性更新 | **通过（v1 路径）**。前两例均只发一次旧形状 check，HTTP 200。无协议声明返回 409 `node_update_required`、转发 0。新增能力启用仍未知 | I `capability_core`、`capability_overlap`、`capability_noproto`、`capability_forward` |
| C2 | 合成 v2-only 能力 × 新 Hub / v1 × 无交集 | 只支持 [2, 2] 时拒绝发 v1。标量与范围冲突时明确处理 | **未通过（隔离）**。一致的标量 2 + [2, 2] 和冲突的标量 1 + [2, 2] 均走 v1 RPC，转发各 1 次，返回 200。远端执行器为 0.5.17 v1 处理器，能力字段是受控输入 | I `capability_v2only`、`capability_disjoint`、`capability_forward` |
| F1 | 新客户端 × 历史 v1 Hub × 自动降级 | 明确拒绝未知且未接单才允许旧动作。资源不存在、鉴权、冲突、断连分别处理。apply 超时先查原事务 | **未知（自动选择）**。P2 已测拒绝与零转发。本轮 Hub 既有重连、APP 避免重下发、Node 恢复验收回归 4 项通过。缺真实新版调用端从新动作选择旧动作的完整轨迹 | I、J |
| R1 | 线上制品服务 × 签名清单指定的 136,065,253 B ZIP × Range | 首尾区间为真实 206，边界及长度与签名整包一致。越界返回 416 | **通过**。首尾各 4,096 B 的 `Content-Range`、长度和已验整包切片一致，越界为 416 `bytes */136065253` | L1 |
| R2 | 0.5.17 下载器 × Range 返回 206/200 × .part 续传 | 只接受完整匹配的 206。200 从零重读并验 SHA。错误边界保留原 .part | **未通过**。正确 206、200 从零、错误起点拒绝均符合判据。终点错误 `bytes 4096-8190/8192` 或总量错误 `bytes 4096-8191/8449` 均接受并写 verified。两例实际字节正确且通过完整 SHA | D |

## 缺口与发布门禁建议

1. **保留可工作的旧 APP 样本。** 在仍可用的 0.5.11 安装上，从正常设置入口逐阶段记录 bridge、preview feed 发现、准备、安装器接管、重开和原身份。校验 preview 与 stable 指向相同的目标版本、EXE 与 blockmap。使用当前版本 APP 做同一入口的复验。局域网、校园隔离和高丢包各保留真实耗时，180 秒体验线沿冻结规则单独裁决。A1 的 bridge 失败应保留在报告中。
2. **把签名 v1 全链设为可重跑回归。** 保留可运行的 0.5.11 Node 基线和历史 Hub 镜像。用真实路由断言 v1 字段、协议上限、Debian 七键与无签名/错签拒绝，并以同一事务 ID 校验 apply→重连→验收→commit。用正式候选包补充 Win Node 完整安装和真实 Debian 安装。签名或内容校验失败时断言安装次数为 0。
3. **能力交集与双清单一起验。** 断言协议 1 旧形状、[1, 2] 有交集、[2, 2] 无交集及标量/范围冲突的实际发包数。交集为空须明确报不兼容且发包数为 0。引入增强能力的版本需有同版本 v1/v2 两份独立签名清单，测试选择、旧清单仍可取与不支持的新动作确实未接单。R2 和 C2 应按当前不通过项登记。
4. **区分未接单与结果丢失。** 在调用方记录请求、接单状态和原事务 ID。明确未知且未接单时只发一次旧动作。对制品 404、401/403、冲突、断连和不明确的 404 分别断言旧动作发出数为 0。apply 超时先查同一事务，已接单则断言 apply 总次数仍为 1。复用本轮已跑的 Hub 重连和恢复回归。
5. **续传门禁覆盖响应头与完整字节。** 使用带错误前缀的 .part 验证 200 从零覆盖并验摘要。对 206 分别断言起点、终点、已签总长度与实收长度。任一不匹配时本次响应不得转正，原先的前缀可复用。保留正确区间和越界 416 作为分发服务检查。受控断网后再验证真正的下载进度保留与回连恢复。

## 证据位置

以下以工作区 `.scratch/track1-update-rescue/` 为根。仅保存采样日志和隔离夹具。本轮只读线上状态与下载切片，线上变更类用例只在隔离 Hub 执行。

| 索引 | 文件 |
|---|---|
| L1 | `t3-live-20261129T103917Z.json` |
| L2 | `t3-live-20261129T104038Z.json` |
| L3 | `t3-live-20261129T104402Z.json` |
| R | `codex-laptop-install2-answer.md`，独立直装终态回执 |
| I | `t3-iso-184437-46356/evidence.jsonl` 和同目录 `restarted.log`。复跑入口为 `python -B .scratch/track1-update-rescue/t3-isolated.py` |
| D | `t3-live-range-client-20261129T104210Z/receipt.json` |
| J | `t3-iso-184437-46356/hub-regression.log`，4 passed |
