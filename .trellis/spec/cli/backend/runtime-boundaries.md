---
name: runtime-boundaries
description: 全局数据目录、宿主后台结果、工作区恢复和跨项目隔离
paths:
  - packages/core/src/trellis-home.ts
  - packages/core/src/channel/**
  - packages/core/src/mem/**
  - packages/cli/src/commands/channel/**
  - packages/cli/src/commands/project-facts.ts
  - packages/cli/src/commands/workspace*
  - packages/cli/src/templates/pi/extensions/**
  - packages/cli/src/templates/trellis/scripts/common/config.py
  - packages/cli/src/templates/shared-hooks/inject-spec-context.py
  - .pi/extensions/trellis/**
---

# 运行时边界

## 全局目录与迁移

`packages/core/src/trellis-home.ts` 的 `trellisHome()` 只决定机器级数据根，不能改变当前项目 `.trellis` 的发现。Channel 和消融状态各自的 `TRELLIS_CHANNEL_ROOT`、`TRELLIS_ABLATION_STATE_ROOT` 优先于通用根；未指定专用根时，`TRELLIS_HOME` 去除首尾空白，空值使用用户主目录下的 `.trellis`。非空值必须是绝对路径，Windows 拒绝 `C:state` 与缺盘符的根相对路径。无效输入报错，不静默写回默认目录。

`common/config.py` 的 `workspaces.json` 与共享注入钩子的 `spec-inject` 必须和 Node 采用同一根。切换变量不会搬运已有文件。迁移前停止相关写入、备份并记录源和目标清单，遇到同名差异先解决；切换后比较内容及绑定项目的同步预演。回退先核对切换后新增写入，再恢复旧根，不整目录覆盖。回归：`test/trellis-home.test.ts` 同时验证 Python、空白、相对路径及独立覆盖。

## 宿主和会话

Pi 的 `backgroundJobs` 以会话所有者隔离结果。交互 TUI 有事件和消息接口且未设 `background=false` 时返回作业号；其他模式走前台。通知不是收取，`status` 只查看，`wait` 收取，`cancel` 对运行项发出中止并收取结果。失败和取消不能算验收通过；收取被中断时重新检查待收取项，关闭时清理。存在待收取项时，Pi 工具钩子阻止通过 Bash 运行 `task.py finish`、`archive`；这不是独立 CLI 的跨进程锁。

平台验收分三层：生成物含入口、宿主能解析并触发、实际上下文到达。只验证前一层不能声称后一层通过。无事件入口的宿主保留手动工作流，不模拟 Pi 的后台行为。`inline` 不得被阶段提示覆盖。会话归属参照 [平台集成](./platform-integration.md) 的 shell ticket 顺序；显式票据不能被外层继承的 Pi 身份覆盖，歧义时不猜测。用同项目两个会话交叉验证任务指针。

## 写入和读取隔离

- 模板先暂存再替换。暂存失败旧内容必须仍可读。工作区恢复时无法证明文件归属就保留文件与事务记录，不能仅因字节一致而删除。参见 [工作区](./commands-workspace.md)。
- `acquireFactsLock` 发布含所有者的目录，再在所有者目录准备 pending 文件。瞬态占用有限重试，失败不能覆盖其他写者；释放时先移出共享锁名，再清理自己的目录。用 `test/commands/write-lifecycle.test.ts` 验证失败与竞争。
- Channel 的查找、发送和等待完成都以目标项目为界。两个项目使用同名频道时，另一项目的事件不得结束当前等待。Windows 终止要检查工作进程树。回归：`channel-run.test.ts`、`channel-windows.test.ts`。
- Mem 搜索须在同一轮内匹配全部词，不依赖词序。转义后超出预算时从已提取内容缩窗，不重复读取整批会话；存在精确项目仍需发现受支持的嵌套目录。损坏的活动记录要报告告警，CLI 将告警写入 stderr，不污染 JSON。回归见 `packages/core/test/mem/` 和 CLI 的 `mem-helpers.test.ts`。
