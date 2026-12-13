# 变更记录
- 2026-12-14 发布默认只跑 Windows x64、Linux x64 和 Linux arm64。手动勾选后才加入两种 Mac。支持从同版本已取消的构建复用全部目标通过的包，核对签名模式和产品代码。
- 2026-12-14 两个桌面构建核验冻结包内网页与目录脚本。独立归档任务重新生成和检查 APP 与 DSH 前端。
- 2026-12-03 上传后按草稿编号复核版本和提交，重打时阻止新包沿用旧提交。选择缺少产品源码的分支时在开头提示。
- 2026-12-03 汇总任务安装项目依赖，下载前检查更新组件可以导入。五个平台都通过且产品内容未变时，允许复核来源并继续组装同一次的产物。
- 2026-12-03 Apple Silicon 与 Intel Mac 前置验收增加真实临时目录下的候选包归属和清理检查。
- 2026-12-03 两种 Mac 发版前复核网页服务启动及 DSH 宿主选择，相关源码和测试变更时自动执行。
- 2026-12-03 在 Apple Silicon 和 Intel Mac 上单独检查终端关闭。发布回归列出具体测试名并报告长时间等待位置。
- 2026-12-03 发布前检查版本说明，Windows 等待无控制台入口退出。GitHub 与安装包采用同一份更新说明。

- 2026-11-29 · `release-candidate/vX.Y.Z` 验签通过后也创建或刷新 stable 草稿，候选 ZIP 仍保留为 Actions 产物。Preview 草稿沿用桌面发布流程。
- 2026-11-27 · 发布矩阵增加原生 Linux ARM64 Node，装配签名清单。
- 2026-11-22：0.5.13 的 Windows 安装器修正仅重建 Windows；其余制品按原构建和源码差异校验后汇总。
- 2026-11-22：加入 0.5.13 签名预览版的四平台正常构建与草稿汇总入口。
- 2026-11-22：四平台制品已完成。单个 Windows 制品解压时明确指定其子目录；汇总任务按固定提交复用成功产物，并检查本次只修改发布流程及其记录。
- 2026-11-22：Windows 安装器第二次修订后仍按最初四平台构建的提交校验差异，再复用同一版本的非 Windows 产物。
- 2026-11-13：新增 `codex/tether-056-reconnect-20261113` desktop candidate 触发，映射 APP/Node 0.5.6 与 `v0.5.6-preview.1`；保留旧版本映射，聚合结果为 draft prerelease 且 `make_latest: false`。
- 2026-11-12：增加 `codex/tether-055-native-mode-20261112` desktop candidate 触发与 0.5.5/`v0.5.5-preview.1` 选择，并纳入 preview draft 汇总；旧候选映射保持不变。
- 2026-11-11：Actions run 42937706743 的 build jobs 全绿，但因首个 preview 标签错误为 preview.2 而被发布脚本拒绝；已改回首个合法标签 preview.1。
- 2026-11-11：将 `v0.5.2-preview.2` 作为公开 prerelease 发布，使 Hub 可按固定 tag 无认证拉取；继续使用 preview channel 且 `make_latest: false`，不影响 stable/latest。
- 2026-11-11：为避开已运行的旧候选任务，将 manifest 与 draft 发布 tag/name 统一到 `v0.5.2-preview.2` / Preview 2；0.5.2 artifact 与预览分支保持不变，并同步测试期望。
- 2026-11-11：desktop preview workflow 按 workflow 与 ref 稳定分组并启用并发取消，避免旧提交与新提交竞争固定 preview tag；测试增加对应最小断言。
- 2026-11-11：desktop preview candidate workflow 对齐 APP/Node 0.5.2、专用预览分支及 `v0.5.2-preview.1`；汇总 job 校验四平台与 Linux Node artifact、SHA256 清单和 macOS 更新元数据版本。
- 2026-11-09：修复 preview 发布聚合 job 缺少 psutil 导致 build_release.py 导入失败，固定安装 psutil 7.2.2；四个平台的上一轮安装包构建已成功。本次连同正常安装登录、Codeg 数据迁移和 Linux LibreOffice 系统依赖修复重新冻结构建。
- 2026-11-08：候选打包工作流将 macOS x64 package job 时限提高到 65 分钟，其他平台保持 35 分钟；preview draft 汇总 job 限时 20 分钟。
- 2026-11-07：发行先从固定 Codeg 提交重建前端。候选分支保留验签后的 Actions 构建产物，版本标签和 main 手动流程生成发行草稿。

- 2026-11-07：Draft release 与 POSIX Node smoke workflow 接受 APP/Node 同版本和官方签名冻结插件分离；下载固定 GitHub 版本资产交由构建器验签/核 hash，Draft 冻结模式仅上传 APP、Node 与统一 manifest。
- 2026-10-28：发布门禁增加独立 `test_*.cjs` Node 回归测试步骤，覆盖 CommonJS renderer 诊断模块。
- 2026-10-28：允许从 main 输入新版本号生成首个 Draft Release；验证组件版本与本次提交，构建验证通过后才创建缺失 tag，并拒绝不同提交的已有 tag 及已发布 Release 覆盖。
- 2026-10-28：成功校验路径显式以退出码 0 结束，避免无 tag 时 `git show-ref` 的预期退出码 1 泄漏到 GitHub Actions PowerShell 包装层。
- 2026-11-07：release workflow 仅接受精确 `release-candidate/vX.Y.Z` 分支创建缺失 tag；手动 main 与既有 tag 校验保留。构建前通过固定 SHA/大小的 Herdr runtime hydration 补齐干净 checkout。

- 2026-11-12：新增 `codex/tether-053-business-20261112` 候选触发，APP/Node 0.5.3、插件冻结 0.2.93；预览产物使用 version-specific scratch/artifact/tag，GitHub Release 保持 draft prerelease 且 `make_latest: false`。
- 2026-11-12：候选发布聚合 job 通过现有 Herdr hydrator 仅暂存 Windows Herdr/ConPTY 五个固定文件，并传给 Node ZIP 打包；不复制完整运行时目录，仍仅生成草稿预览。

- 2026-11-12：候选发布汇总 job 在 isolated checkout 构建共享 UI；从本次 pinned Codeg web artifact 动态计算四个入口 SHA、文件数和总字节数，复制后比较实际摘要再替换 checkout 内旧 web，之后组装 APP/Node ZIP。无本机产物固定哈希或大小门禁。
- 2026-11-12：增加独立 0.5.4 登录会话修补候选分支和 `v0.5.4-preview.1` 草稿 tag；0.5.2/0.5.3 分支版本、tag 和 draft 行为保持原样。
- 2026-11-12：签名 stable 发布工作流排除 `v*-preview.*` tags，避免 preview tag 同时触发旧 signed release job。

- 2026-11-13：候选 workflow 新增 `codex/tether-057-recovery-20261113` / `v0.5.7-preview.1` 映射及发布门禁，保留 0.5.2–0.5.6 既有分支、tag 和 draft 条件。

- 2026-11-13 058候选：沿用057流程增加codex/tether-058-herdr-20261113的push、版本/tag、签名装配作业准入和draft映射；保留draft/prerelease/make_latest=false及posix-only门禁。Root独立workflow验证12项通过，未自动公开。

- 2026-11-13：新增 `codex/tether-058-route-recovery-20261113` 独立候选映射到 APP/Node 0.5.8 与 `v0.5.8-preview.2`；保留 `codex/tether-058-herdr-20261113` 的 preview.1 映射，preview release 仍为 draft prerelease 且 `make_latest: false`。
- 2026-11-13：为固定 0.5.8 preview.2 重新组装分支复用 43410891693 已成功的产物；guard 限定父提交与发行文件白名单，普通候选仍要求 package 成功，draft/prerelease 与 POSIX-only 门禁保留。

- 2026-11-19：为codex/tether-059-local-acceptance-20261119配置0.5.9-preview.1候选版号与tag，复用签名manifest；要求普通四平台package job成功后直接发布公开prerelease（draft=false、prerelease=true、make_latest=false）。

- 2026-11-21：为 0.5.10 独立分支启用四平台构建和签名组装，成功后生成 Preview 1 草稿。

- 2026-11-21：Intel macOS 从源码构建 cryptography 50.0.2 并静态链接 Homebrew OpenSSL，附带许可证。打包前用 otool 核对绑定没有动态 OpenSSL 依赖，打包后继续运行已有冻结入口检查。原 CI 44916646225 在该入口加载 _rust 时缺少 SSL_get0_group_name。

- 2026-11-22：Windows 草稿构建自动查找同渠道最近公开 Windows 安装器，只下载并校验旧元数据与 blockmap。单文件差分与原 preview.yml 一并纳入 CI 资产摘要；缺旧基包时照常生成整包。

- 2026-11-22：Windows 草稿构建通过共享入口固定 NSIS 压缩线程。Linux 和 macOS 沿用各自原打包命令。

- 2026-11-22 Build the signed 0.5.11 preview and include the bundled TOML license.

- 2026-11-22 增加 Windows 原位升级与单包节点的 0.5.12 预览发行。

- 2026-11-22 Rebuild the corrected Windows preview from the verified platform build parent and reuse matching Linux and macOS outputs.

- 2026-11 新增 `release-matrix.yml`（仅手动 dispatch；P0 四平台各跑 pytest/node 测试后打包；SIGN=0 产 unsigned + SHA256SUMS + signing-status；schema 1 清单 + GitHub draft；无 publish、无 Hub）。`tether-desktop-candidate.yml` 补 test job 并让 package 依赖它，保留手动触发与草稿属性。
- 2026-11-29：Windows 冻结构建从当前 Conda Python 的 `Library/bin` 解析 SQLite 和 OpenSSL DLL，避免 APP 下载完成后在活动检查中因 `_sqlite3` 加载失败被拒。

- 2026-12-04 草稿上传后从已签名清单取本次说明，避免同版本重新构建时残留原说明。
