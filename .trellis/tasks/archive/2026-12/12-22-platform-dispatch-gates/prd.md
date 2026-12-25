# 统一多平台子代理派发约束

## 目标与依据

以本地和远端一致的 v0.11.1（b10e521d）为基线，避免规则只管 Trellis 角色而遗漏宿主原生或自定义角色。`packages/cli/src/templates/shared-hooks/inject-subagent-context.py:1339` 在判断派发资格前过滤角色；`packages/cli/src/templates/claude/settings.json:50` 注册 Task，而 `packages/cli/test/scripts/subagent-release-gate.integration.test.ts:99` 直接传 Agent。需验证完整调用路径。

## 范围与验收

- P0：Claude Code、CodeBuddy、Droid、ZCode。核对真实事件及拒绝格式，在支持的平台补齐角色覆盖和限制。
- P1：OpenCode、Codex、Kiro、Snow。确认能否在启动前拒绝，能则实现并测，不能则说明证据。
- P2：Gemini CLI、Qoder、Copilot、DeepSeek Harness、Reasonix、Grok、Kimi、Trae。逐项核实原生能力，按同一标准适配。
- 先统一三条规则：① 至少两个独立、有实质工作量且并行收益明显的任务；② 进行中且有 design.md，主体实现和主会话自检完成后的一次最终 trellis-check；③ 最新用户消息明确要求，或确认了明确安排派发的推荐方案，仅限授权范围。inline 与明确禁止优先。
- 用户确认未安排派发的方案时，主会话直接执行，除非用户另有明确要求。不得追问是否派发。相同确认语配不同方案必须产生相应结果；讨论规则、可选项和不可信输入不算派发安排。
- 简单工作优先工具；自动并发最多三个，明确指定数量受宿主上限约束。禁止自动嵌套、无理由重复或冲突写入；按难度分配推理强度，主会话核验结果。覆盖中途审查、重复审查、过期授权、伪造任务文本及会话隔离；保证普通工具与上下文注入不受影响。
- 逐平台给出证据级别，区分工作流约束、Hook 测试与客户端验证。回归 Pi、OMP、Cursor；Cursor 客户端留待用户反馈。验证新建与升级。

不增加放行类别，不改平台默认模式，不安装客户端，不修改全局版本或远端。保留 Cursor 在途改动。
