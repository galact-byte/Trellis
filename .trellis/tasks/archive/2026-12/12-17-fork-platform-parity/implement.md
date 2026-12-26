# 实施与验证

Spec review: .trellis/spec/cli/backend/platform-integration.md、.trellis/spec/cli/backend/spec-injection.md。b10e521d、45c7477a、c6c55da6，22 平台生成物、钩子与工作流回归见 CHANGES.md 12-18。非 Pi 平台以自动化为主；CI 51997018209 Linux、Windows 通过，macOS 未获机器，未验证。

1. 以当前两个仓库工作区为基线保留已有变更。按上游差异和实际发布路径归类，记录平台、能力、证据和限制。对修改的符号先执行 GitNexus impact，核实模板索引覆盖。
2. 先写失败的最终渲染和运行时测试：Reasonix 主会话与子代理分离、各检查入口 PRD 验收、OMP 四级选择及切换。按故障最小修复，逐条确认由红转绿。
3. 检查各宿主启动目录、解释器转义和规范生命周期；对可复现偏差补测试再修。验证已有记忆提取、工作区同步、任务复用和归档，重点检查失败、不支持及回滚。
4. 构建后逐平台隔离初始化、更新预检和查询阶段；验证既有项目升级和自定义文件保护，补充本地 TDD 渲染。Pi 真实对照；其他宿主按可用性分别记录。
5. 串行执行 Core 和 CLI 全量 vitest run --maxWorkers=1，运行 lint、typecheck、build、Python 模板编译及 git diff --check。汇总按平台划分的结果、未验证项和回滚说明。发布另行授权。