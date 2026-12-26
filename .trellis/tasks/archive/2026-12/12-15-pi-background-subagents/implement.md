# 实施与验证

Spec review: .trellis/spec/cli/backend/platform-integration.md；本次归档不改变宿主协议。9c7633f3，Pi SDK 受控模型实测主会话 1352 ms 回复、后台 4432 ms 完成，重载清理验证通过，详见 CHANGES.md 12-15。

1. 审阅批准后启动。核查 GitNexus 对模板与安装副本的覆盖，修改函数前做 impact；核对 SDK、任务完成检查与既有测试。保留原有 CHANGES.md 内容。
2. RED：可控子进程验证 R1 返回顺序；加入 R2 通知竞态、失败、取消与完成检查，R3 生命周期、授权、并发和兼容测试。
3. GREEN：Pi 模板、仓库安装副本与 Pi 工作流同步；复用前台执行器，增加会话托管、收取、清理。全绿后重构。
4. 隔离 Pi 实机前后台对照，记录派发、主会话回复和退出时间，检查进程残留及通知次数。执行 pnpm --filter @galact-byte/trellis-core test、pnpm --filter @galact-byte/trellis test --maxWorkers=1、pnpm lint、pnpm typecheck、pnpm build、Python 模板 py_compile、五平台隔离初始化与 trellis update --dry-run、git diff --check。复核实际差异并记录验证结果。
