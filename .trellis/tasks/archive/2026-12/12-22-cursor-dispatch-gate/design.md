# Cursor 派发判断

优先验证 subagentStart 的拒绝响应，覆盖所有角色，不依赖注入角色白名单。保留 preToolUse 注入，避免两个事件重复消费一次性审查。参考 https://docs.grok.com/build/agents-window/hooks 和 https://docs.arantic.com/cursor/hooks ，不能替代目标版本验证。

使用父会话关联当前轮用户意图和任务；只从可信用户事件提取授权，缺失或过期不算授权。先检查禁令与 inline，再匹配放行依据。复用已有原子审查标记。is_parallel_worker 不能单独证明数量或独立性，缺乏可靠批次依据时不自动放行。不能可靠拒绝的版本不宣称支持。

只调整 Cursor 模板及相应工作流说明。验证更新时保留自定义钩子。回滚恢复原注册和模板，不删除用户配置。
