# 约束 Cursor 子代理派发

目标：让 Cursor 用户能依赖 Trellis 工作流限制非必要派发。

现状：`.cursor/hooks.json:4` 注册工具前置注入，但 `packages/cli/src/templates/shared-hooks/inject-subagent-context.py:1193` 的拒绝逻辑仅针对 Claude，`:1274` 还会跳过未知角色。

## 需求与验收

- Cursor 原生、自定义和 Trellis 角色均受约束。普通单次派发拒绝，主会话可继续；inline 或明确禁止优先于任何放行条件。
- 最新用户明确授权、至少两个独立任务并行、进行中且有设计文档的首次最终 trellis-check 分别验证。旧授权、伪造任务文本、重复审查、跨会话误用不得通过。无法确认批次时要求显式授权。
- 验证新建和更新项目、正常上下文注入和非 Cursor 平台回归。区分脚本测试与客户端实测，不把未验证的版本列为已支持。

不改其他平台策略，不新增常驻服务，不保存用户原文。
