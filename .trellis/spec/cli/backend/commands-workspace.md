# 本机工作区绑定与快照契约

## 使用范围

改动 `workspace` 命令、初始化、任务归档、会话自动提交或快照选择规则时，同时核对 CLI、Python 模板与仓库自用脚本。未绑定项目保留当前行为。

## 命令签名

- `trellis init --workspace-mode project|local|external [--workspace-root PATH --workspace-name ID]`
- `trellis workspace init --mode project|local|external [--root PATH --name ID] [--exclude KEY...]`
- `trellis workspace list [--json]`、`trellis workspace status [--include KEY...] [--json]`
- `trellis workspace sync [--include KEY...] [--recover]`
- `trellis workspace restore --root PATH --name ID --project PATH [--apply|--recover]`

## 跨层数据契约

`~/.trellis/workspaces.json` 为本机绑定数组：`{project,mode,mirror?,base,excluded}`。项目与镜像使用绝对路径；`base` 将以 `/` 分隔的相对路径映射到原始字节的 SHA-256。`project` 模式在数组中无记录。Node 使用 `os.homedir()`，Python 使用 `Path.home()`；隔离测试必须同时指定 `HOME` 与 `USERPROFILE`。不在 `config.yaml` 中写入本机路径。

`skip_workspace_commit(repo_root, notify=True)` 控制脚本自动提交入口，独立于 `get_session_auto_commit`。`external` 和 `local` 都不自动暂存，只有前者提示同步。镜像离线不能影响归档和日志写入。更新 `scripts/common/config.py`、`scripts/common/task_store.py`、`scripts/add_session.py` 时同步维护模板与自用文件。

## 校验与错误

| 输入或状态 | 结果 |
|---|---|
| 未绑定、只读查询 | `project`，不建立索引 |
| 旧脚本缺少模式检查 | 拒绝绑定，提示先升级 |
| 已有快照漏掉某个本地文件 | 加入 `excluded`，由用户审查后显式接纳 |
| 无基线且同名不同内容、镜像单边改动或意外删除 | `conflicts`，应用前停止 |
| 非法路径、链接、二进制、超过 1 MiB、疑似敏感内容 | 拒绝，禁止输出正文 |
| 事务中断 | 保留本机日志和进度，检查 PID 与目标后显式恢复；不得自动清锁 |

## 正常、基准与失败场景

- 正常：已同步任务归档后，以任务目录名、任务 ID 和唯一归档目标识别移动。仅移除基线一致的已纳管旧路径，保留附件。
- 基准：第二次同步无内容变动时不重写快照与基线。`restore` 默认预览，`--apply` 只补缺失文件。
- 失败：两个设备各自修改同一个文件时，不得用时间戳选择胜者。用户合并到两边一致后才可推进基线。

## 测试要求

运行 `vitest run test/commands/workspace.test.ts`。隔离端到端检查需要核对业务仓库 HEAD 和索引、任务移动、日志、恢复哈希、历史排除项以及两种非项目模式。禁止使用私有样本作为入库夹具。

## 反例与正确做法

错误：写入失败后对整个计划执行逆操作。另一个进程可能刚好写入计划中尚未处理的同名同内容文件。正确：记录本次实际完成的写入，按逆序逐个核对内容后回滚；不同内容停止并保留恢复依据。
