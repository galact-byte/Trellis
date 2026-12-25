# 实施顺序

1. 启动前核对上下文清单。确认目标客户端和事件字段，检查受影响符号的上游调用，尤其共享注入脚本。
2. 先写失败用例：对生成配置运行真实 Hook 进程，覆盖 PRD 矩阵、缺失字段、并发与会话隔离。
3. 在 CLI 模板实现 Cursor 判断并同步工作流。对临时项目验证 init/update 及回滚。
4. 运行 pnpm --dir packages/cli test 和 pnpm --dir packages/cli typecheck。用可用的 Cursor 客户端核验拒绝时没有启动子进程、放行时确实执行；无法实测则标明范围。
