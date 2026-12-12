# 更新日志

## 0.8.0（2026-12-11）

`@galact-byte/trellis` 的首个版本，基于 Trellis 0.6.17 及其 0.7.0-beta.4 测试线修改。命令名仍是 `trellis`。

### 新增

- `trellis mem recall`：检索项目文档（`.trellis/spec`、`.trellis/research`、`.trellis/workspace`、根目录 README、`AGENTS.md`、`CLAUDE.md`、`docs/`），加 `--source history` 或 `--source all` 时同时检索历史会话。结果附带引用，用 `trellis mem read <ref>` 展开原文。
- `trellis mem` 新增 Factory Droid 与 Antigravity 会话读取。
- 按路径注入规范：规范文件头声明 `paths:` 后，AI 编辑匹配文件时自动注入该规范。支持 Claude Code、Codex、OpenCode 和 Pi。
- 规范可在文件头标记 `status: superseded` 或 `superseded_by: <新文件>`，被取代的规范不再注入，`mem recall` 会标出取代它的文件。
- `.trellis/config.yaml` 新增全平台通用的 `dispatch_mode`。设为 `inline` 时完全不派子代理，Pi 不注册子代理工具。原有的 `codex.dispatch_mode` 仍可单独覆盖 Codex。
- 可以按任务、个人、团队选择不同的 workflow，`trellis workflow create <id>` 新建自定义 workflow。

### 变更

- **任务分流**：小改动直接完成，不再询问是否建任务；复杂需求直接建任务并写需求、设计和实现计划，开工前仍需你审阅。
- **子代理默认不用**：实现和检查在主会话完成。只有带 `design.md` 的任务收尾检查、两个以上独立子任务并行、或你明确要求时才开子代理。Pi、Oh My Pi 在工具层拦截，Claude Code 在 PreToolUse 钩子拦截（不含并行一条），其他平台靠工作流说明约束。
- **会话启动注入精简**：开场只给当前任务状态、规范目录和阶段索引，各阶段细则在需要时读取；每轮的阶段提醒不变。在新初始化的项目中，Claude Code 的开场注入由约 7.9 KB 降到 5.5 KB。
- **初始化**：不再生成前端/后端占位规范。已有代码的项目会建 bootstrap 任务，让 AI 按真实模块写规范；空仓库不建该任务。
- **收尾**：finish-work 只在本次归档了任务时写工作日志。规则变化时直接修改对应规范，不再追加到日志里。
- **检查**：检查阶段逐条对照 `prd.md` 的验收标准，报告中列出已满足和未满足的项及证据。

### 修复

- 归档一个从未提交过的任务时，自动提交不再报 `did not match any file(s) known to git` 并把归档留在未提交状态。
- `.trellis/config.yaml` 中的 `spec_injection.tools: []` 这类行内列表可以正常解析。

### 升级说明

- 从 `@mindfoldhq/trellis` 切换：先 `npm uninstall -g @mindfoldhq/trellis`，再 `npm install -g @galact-byte/trellis`。两个包提供同名的 `trellis` 命令，不能同时全局安装。
- 已有项目不运行 `trellis update` 也能继续使用会话启动和 `trellis mem`。需要新行为时在项目里运行 `trellis update`，你改过的文件会单独询问。
- 同一个项目不要交替使用两个包执行 `trellis update`：未修改过的模板文件会被改成执行命令那一方的版本。
