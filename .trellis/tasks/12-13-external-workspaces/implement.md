# 实施与验证清单

- [ ] 计划审阅通过后启动任务。核对当前分支、主仓库自用升级差异及已有未跟踪文件。修改函数前跑 GitNexus impact，未覆盖的 Python/模板以调用点和真实 CLI 测试补足。
- [ ] 每组先写失败用例，记录失败原因，再最小实现和重构：模式与本地绑定 → 选择规则、路径和敏感检查 → 三方差异与归档移动 → 并发、故障恢复及恢复命令 → init、CLI 帮助与归档、journal 提示。每组运行聚焦 Vitest。
- [ ] 使用临时 HOME 与独立目录演练新建、切换、断开、重连、外部盘离线、两台机器分别修改、批量同名冲突、含附件的归档移动和写入中断；比对业务 Git 索引和文件哈希。验证重复执行零写入，失败后基线不推进。
- [ ] 在本地隔离副本验证既有两套快照及排除清单；创建任务、写规范、归档、记录日志、同步、恢复，逐文件对照。测试夹具入库仅用合成数据。检查未绑定项目、local 和手动关闭自动提交的兼容性。
- [ ] 更新中文使用文档及变更记录。运行 `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm --filter @galact-byte/trellis-core exec vitest run --maxWorkers=1`、`pnpm --filter @galact-byte/trellis exec vitest run --maxWorkers=1`，各包完整串行，不放宽超时；逐个 py_compile 全部模板 Python；五平台隔离初始化及 update --dry-run，Pi 实机验证。检查 npm pack 文件和内容、git diff --check。
- [ ] 逐条对照 PRD，自检与独立检查分开记录。失败按事务清单恢复隔离副本；不回滚他人改动。未获授权不推送、发版、替换全局或迁移在用项目。
