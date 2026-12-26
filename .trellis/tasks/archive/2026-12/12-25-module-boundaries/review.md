# 大文件职责复核

统计范围为 packages 中手写的 TypeScript、Python、JavaScript 与扩展模板。以下是本次提取之后仍达到 1,500 行的文件。行数用于安排评审，不作为通过条件。

| 文件（相对 packages） | 行数 | 本轮边界及验证入口 |
|---|---:|---|
| cli/src/commands/update.ts | 2750 | 已提取变更分类、配置段和受管区块。迁移、备份、确认与写入顺序仍由入口控制；用 update.integration 检查失败与用户定制保留。 |
| cli/src/commands/init.ts | 1769 | 已提取引导任务生成；保留交互和重新初始化顺序，使用 init.integration。 |
| cli/src/templates/pi/extensions/trellis/index.ts.txt | 2530 | 扩展单文件发放，拆成多个资源涉及安装清单和存量更新；用 templates/pi 验证。 |
| cli/src/templates/shared-hooks/inject-subagent-context.py | 1681 | 多宿主独立运行，新增导入需先定义各宿主部署路径；用 spec-injection.integration、regression-subagent-context 验证。 |
| cli/src/templates/trellis/scripts/add_session.py | 1548 | 日志编号和重试收敛共享写入顺序；本轮不改变事务边界，用 add-session.integration。 |
| cli/src/templates/trellis/scripts/common/task_store.py | 1984 | 任务事务与恢复规则耦合，独立拆分须覆盖崩溃恢复与并发归属；保留原模块并检查任务回归。 |
| cli/test/commands/init.integration.test.ts | 1747 | 初始化场景共用隔离项目；随重新初始化逻辑单独评估场景夹具。 |
| cli/test/commands/update.integration.test.ts | 1880 | 迁移和保留场景是本轮实现拆分的对照，避免同时移动测试与生产逻辑。 |
| cli/test/configurators/platforms.test.ts | 1917 | 保留同一平台注册矩阵，后续可分离任务分流渲染断言。 |
| cli/test/scripts/spec-injection.integration.test.ts | 2663 | 同一 Python 可用性条件和脚本夹具；按注入路径拆分前需验证跳过条件和子进程成本。 |
| cli/test/templates/opencode.test.ts | 2047 | 会话历史与消息变换可独立分组，本轮保留作为平台适配对照。 |
| cli/test/templates/pi.test.ts | 2527 | 分流和路径注入可分别提取，先保持扩展加载、模块缓存与环境恢复一致。 |
| core/test/mem/adapters.test.ts | 3070 | 多适配器属于同一契约矩阵，后续以适配器为单位复用契约测试，避免复制断言。 |
| core/test/mem/recall.test.ts | 1939 | 保留召回排序与扫描上限的组合对照，暂不增加并行文件系统负载。 |

本轮未改变公共命令、迁移格式、扩展加载方式或测试超时。其他仓库仅做本地文件统计，未据行数判断缺陷。正在使用的工作流含项目定制，不以公共模板的哈希覆盖本地差异。
