# 兼容性检查入口

- CLI 在 `packages/cli/src/cli/index.ts` 延迟加载命令；本地市场工具已有用户目录 `.trellis` 用法，不把工作区索引写进模板。
- Python 模板 `common/task_store.py` 的 `_auto_commit_archive`、`add_session.py` 的 `_auto_commit_workspace` 均读取 `common/config.py` 的 `get_session_auto_commit`。保留原开关语义，区分跳过与失败。变动前按涉及行为检索 `.trellis/spec/cli/backend/script-conventions.md` 的归档、会话和 Git 章节，并核对仓库自用脚本与模板。
- 初始化与升级兼容检查先读 `.trellis/spec/cli/backend/commands-update.md` 相关哈希、备份和跳过规则。实测主仓库升级时 config.yaml 含项目独有包映射，不能整份替换；工作流模板中的 python3 在落盘时会改写为 Node 启动器。
- 检查前按变更路径检索 `.trellis/spec/cli/backend/quality-guidelines.md` 中相关测试和错误处理约定。上述长文档超过单文件注入上限，实施和检查时按章节读取。
- 旧独立快照只有选择性文档，没有统一可移植基线。首次绑定先预览差异，禁止把本地全部资料当成待新增文件。原型对归档路径变化报删除冲突，需以唯一任务移动测试覆盖。
