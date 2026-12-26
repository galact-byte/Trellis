# 实施与验证

Spec review: .trellis/spec/cli/backend/commands-update.md、.trellis/spec/cli/backend/commands-workspace.md；沿用数据恢复和用户修改保护约定。主仓 5fe60574、80129e7d，模板市场 1d5bc37，外部工作区迁移说明已独立提交。10 轮复查后，主仓 3139 通过、48 跳过，模板安装 15/15，工作区 5/5。Linux、Windows CI 通过，macOS 未分配机器，未验证。

1. 基线：主仓 3b2b938f，模板 ca4d515。差异与两套未跟踪测试已作本地备份。不整树还原。
2. 启动后加载 before-dev 与领域规范，核对 GitNexus 索引覆盖，逐符号执行 upstream impact，先报告高风险。对现有修改按用户可观察行为追踪，并登记报告编号、证据与结论。
3. 按 R1–R5 分组先写失败测试、最小修改、局部复测。跨入口使用相同夹具，分别测正常、取消、错误与恢复。禁止在主仓执行 trellis update。
4. 串行运行 pnpm test、pnpm test:checks、pnpm lint、pnpm typecheck、pnpm build，验证 Python 编译、模板市场、隔离打包安装及 Pi 实际加载；按平台注明缺口。更新 CHANGES.md。
5. 通过 Pebrel 新标签页发起 Gemini 只读功能复核。保留意见、反例与裁决，修复确认问题后重跑受影响检查和全量门禁。对照基线核对工作区。