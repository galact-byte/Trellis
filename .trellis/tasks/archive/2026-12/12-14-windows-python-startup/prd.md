# Windows 下稳定执行 Trellis 提交回归

## 目标
正常使用 Husky 提交，完整运行 Core、CLI 测试并保留真实 Python 行为与失败拦截。

## 背景
本机 Windows 连续创建空 Python 进程时约 0.18 秒和 1.32 秒交替。`-I -S` 仍能复现，慢调用约 1.3 秒耗在 Node `spawn()` 返回前。系统层原因尚未确定。

## 需求与验收
- R1：`packages/cli/src/templates/trellis/scripts/python.cjs:11` 每次先启动 Python 探测版本，再执行目标；Pi 入口 `packages/cli/src/templates/pi/extensions/trellis/index.ts.txt:106` 的 1500 毫秒预算会被耗尽。验证 Windows 常规路径减少重复启动，实际上下文包含工作流，保留最低版本、标准输入、退出码及脚本失败不重跑的约束。
- R2：`packages/cli/test/scripts/subagent-release-gate.integration.test.ts:196` 和 `packages/cli/test/templates/pi.test.ts:2143` 多个独立场景共用单例时限。按独立行为验证全部原场景，保留状态切换的顺序和原有时间限制。
- R3：从 Pi 正常发起提交时，测试使用隔离的会话数据。验证实际 Husky 全流程、失败传播及现有跳过清单；不得禁用钩子、削减测试或改变系统安全设置。
