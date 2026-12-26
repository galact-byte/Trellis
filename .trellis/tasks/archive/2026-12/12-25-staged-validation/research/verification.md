# 暂存检查和发布流程验证（2026-12-26）

主会话自检。验证日志按 `staged-validation` 归档在本地。本地源码基线 `66550a21`，隔离仓库的测试提交不是发布提交。

| 检查 | 证据与结果 |
| --- | --- |
| Windows 实际 Husky | `final-husky.log`，含 `git add` 和 `git commit`。README 2.443、2.505、2.756 秒；版本和更新日志 3.089、2.978、3.089 秒。六次提交均未新增后台任务。`checks-final.log` 中直接调用钩子的计时不含 Husky 启动成本。 |
| 隐藏控制台 | `console-probe.log`：已连接控制台，窗口不可见；`pnpm test:checks` 另从后台模拟测试子进程断言窗口不可见。未对其他应用或所有系统窗口做观测。 |
| 后台全量 | `full-result/100*.{json,log}`，隔离快照 `91ce9982`，含离线安装、构建和测试，共 1095 秒。Core 534 通过、11 跳过；CLI 2536 通过、37 跳过。后续修改检查脚本与发布流程，Core/CLI 源码和 Vitest 用例未变，单独复测最终脚本。 |
| 最终检查脚本 | `checks-final.log`：`pnpm test:checks` 14/14，Prettier 通过。包含暂存冲突、删除、中文空格路径、失败重试、缓存、离线失败和本地 bare 远端。`partial-red.log` 复现 GitNexus 不完整结果被当作低风险，已加回归。 |
| 质量 | `quality.log`：根目录 lint、typecheck、build、release:check。`validate-tools.log`：CLI Python 检查 0 错误、68 警告，隐藏控制台脚本编译通过。`gitnexus-final.log`：已索引部分中风险，索引滞后且不覆盖新增未跟踪文件，不作为全量依据。 |
| 发布 | `final-yaml.log` 核对触发路径、权限和门禁。`historical-gate.log` 实际查询 v0.12.0；后一次请求 EOF，保留 `gate-final.log`。分三次读取 GitHub 运行、作业、注释，在 `gate-replay.log` 回放最终判定：Linux、Windows 成功，macOS 等待 902 秒、无机器、零步骤、明确调度注释，跳过未验证。未推送或实际触发新工作流。 |
| 收尾 | `cleanup-verified.log`：对照保存全量日志与状态，回收 37 个本轮临时副本和缓存。工作仓库未暂存；不包含既有任务和 CLI 的 README、LICENSE。 |

回退时成组恢复根目录脚本、Husky、CI 和发布脚本，不改 GitHub 设置、历史标签、用户工作树中其他文件或全局 CLI。
