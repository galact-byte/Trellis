# 实施与验证顺序

Spec review: .trellis/spec/cli/backend/release-process.md。0d50be70，实际 Husky 说明提交 2.443～2.756 秒，版本提交 2.978～3.089 秒，14 项门禁测试通过。CI 51986229680 与发布 51991163238 同一提交；macOS 未分配机器，按约定跳过。

- [x] 核对 `task.py current --source`、上下文清单和审批状态，确认现有未跟踪任务与 CLI 文件不在修改范围。审阅通过后再 `task.py start`，加载 before-dev、TDD 与受影响规范。
- [x] R1/R2：先在临时 Git 仓库构造真实提交测试，确认旧钩子对纯文档也调用全量。补齐暂存与未暂存冲突、空提交、中文和空格、增删改名、模板、版本与依赖混合、零匹配、GitNexus 异常及失败阻断，再实现分级脚本。
- [x] R3：先覆盖后台进程退出、重复启动、锁恢复、状态心跳、切换提交、旧快照、缺依赖和缓存失效，再接入提交后钩子。在隔离副本用真实全量任务验证终端提前释放、状态跟踪、失败可见和资源清理。复用同轮同快照验证证据，不重复跑第二次全量。
- [x] R4：先用本地 bare 仓库和固定 GitHub 响应覆盖 main、beta/rc、手工标签、演练、SHA 不符、遗漏平台、部分重跑、容量不足和真实失败，再修改发布脚本和工作流。核对只推指定标签，验证失败不触发发布；禁止连接真实发布目标。
- [x] 分层执行 `node --test`（指定新增脚本测试文件）及受影响的 `pnpm -C packages/cli exec vitest run <测试路径>`。自检、`pnpm lint`、`pnpm typecheck`、`pnpm build`、`pnpm test`，记录失败原文并对照基线。检查 YAML 语法、入口和权限。Windows 比较至少 3 次真实文档提交及版本提交的耗时、前后台命令清单。记录未在 GitHub 实机验证的部分。
- [x] 更新维护者使用方式、相关 spec 和 `CHANGES.md`，执行 `git diff --check`，复核工作区、临时资源及回退点。远端操作另行授权。

风险集中在 `.husky/`、`packages/cli/scripts/release.js` 与 `.github/workflows/{ci,publish}.yml`。回退边界见 `design.md`。Spec review：已更新 `release-process.md` 与 `script-conventions.md`，明确清单白名单、同 SHA 的平台证据和调度例外。主会话自检，验证明细见 `research/verification.md`。
