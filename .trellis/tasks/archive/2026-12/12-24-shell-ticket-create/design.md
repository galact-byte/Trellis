# 共享票据扩展

在 shared-hooks/inject-shell-session-context.py 和 trellis/scripts/common/active_task.py 同步支持 create。复用原票据目录、有效期、仓库校验、唯一身份判定和原有平台命名。创建时任务目录还不存在，不按 start 的目录引用匹配；用可可靠解析的创建参数摘要约束匹配，避免只按 create 认领其他窗口的命令。不新增描述明文字段。无法可靠匹配时不写会话。

保持 task_store.py 的已有任务保护与 --no-start 语义。核对同一命令内多次解析的一致性；不把旧票据放宽为通配票据。不改变环境优先级，不引入全局当前任务。对应规范：.trellis/spec/cli/backend/{script-conventions,platform-integration}.md。
