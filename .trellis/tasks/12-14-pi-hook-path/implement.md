# 实施顺序

- [x] 审阅批准后启动任务，核对 CLI 规范、迁移清单与 0.10.0 原版脚本哈希；用锁文件安装依赖。
- [x] 先补 Pi 模板、初始化和升级失败用例，复现旧目录警告与 dry-run 清单副作用。
- [x] 修改生成器和调用路径，落实安全清理、跳过与失败保护，同步本仓库自用文件。
- [x] 执行 `pnpm --filter @galact-byte/trellis test`、`pnpm --filter @galact-byte/trellis typecheck`、`pnpm --filter @galact-byte/trellis build`。
- [x] 用构建后的 CLI 隔离验证新建、旧版升级、重复执行、手工迁移、用户改动及预演。用 Pi 1.10.0 启动和实际规范匹配校验，避免用已打补丁的全局 CLI 代替构建产物。
- [x] 核对版本清单、其他平台和 Git 差异。升级写入失败时检查旧依赖和备份，并验证可重试。

## 自检结果

- CLI 全量测试：在 `packages/cli` 运行 `pnpm exec vitest run --maxWorkers=3`，2295 项通过，37 项跳过，0 项失败。Windows 测试进程使用本机 Python 3.14 的临时 `python3` 命令及锁定版本的 marketplace 子模块。类型检查、构建、改动文件 ESLint 和 `git diff --check` 通过。
- 从 `71b7dfb9` 构建原版 CLI，使用新构建验证普通升级、重复更新、预演、手动迁移、脚本冲突、目录链接和自定义内容保护。旧入口只读时触发 EPERM，旧文件内容与备份核对通过，恢复写权限后重试成功。
- Pi 实际启动与规范匹配通过。仓库自身和另五个项目的扩展与构建模板一致，Pi 迁移检查均未报告警告。
