# desktop 变更记录
- 2026-10-30：`install-plugin.ps1` 在源码存在时刷新旧 updater（含 `node/dsh_restart.py`），不再只判文件存在。

- 2026-10-28：LAN 与 Tailscale Controller 启动脚本迁入私有 `tether-harness-server/scripts`，公开 desktop 目录只保留客户端安装与启动入口。

## 2026-10-27

- 插件安装前加入可复现的 DeepSeek 原生 UI 桥生成步骤；源版本与许可证校验失败时中止安装。
- 独立插件压缩包包含桥生成器；没有上游源码时验证随包桥的生成完整性，并支持离线包预检。
- 2026-10-27：插件安装前从可信仓库源码复制固定七个 updater 文件（含 `release.py`/`ed25519.py`），完整发布 ZIP 则验证内嵌资源；目标限制在 surface package 内并拒绝 junction/symlink。
- 2026-10-29：补齐源码 updater 的 `release.py`/`ed25519.py` 并同步安装脚本清单，修复源码安装的 DSH 本机插件卡永远“检查失败/插件 -(-)”；回归 `test_dsh_local_updates` 与 `test_release_archive` 预检。
- 2026-11-11：修正 Linux headless Node tar/Deb 版本号硬编码导致产物落入 0.5.0 目录的问题；构建产物路径和 Debian runtime 版本统一读取 `version.json`。
- 2026-11-22：新增 Windows 旧 Node 一次性接管工具。默认只读核对当前用户的旧任务、监听进程、既有配对、工作区和数据库。0.5.12 起由安装版 APP 经正常退出握手接管，保留原任务和配置供回滚，并在新版 APP 与 Node 在线后确认。两台 0.5.11 实机的只读计划分别覆盖桌面默认数据库和笔记本显式数据库。

- 2026-12-04 · 1.0.3 · 接管独立节点失败时恢复原任务，核对进程归属。
