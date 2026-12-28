# 更新日志

## 0.12.4（2026-12-29）

- 修复 Windows 下任务归档后路径过长，导致目录已经移动、Git 却无法提交的问题。创建任务时会按归档所需空间缩短过长的自动目录名，完整标题和手动指定的目录名不变。已有任务如果路径超限，会在移动前提示。
- 减少 Claude Code、Pi、Codex 等平台读写文件时不必要的进程启动。没有路径规则，或能确定当前文件不匹配时，跳过多余的检查；可能匹配的文件仍按最新规则注入规范。
- Pi、OMP、OpenCode 和 Kilo 在匹配规范时减少一次 Node.js 启动。Pi 读取会话上下文时也会优先直接调用 Python。

已有项目升级 CLI 后，请在项目根目录运行 `trellis update`，更新项目内的脚本和钩子。已有任务目录不会批量改名。

## 0.12.3（2026-12-27）

- 启动会话和收尾时，Trellis 会提醒你检查自己可能遗漏的任务。即使没有选中当前任务，也能在 `get_context.py --mode record` 中查看核对提示。提醒不会自动归档任务。
- 收尾流程要求在归档前对照实际改动核实规范内容。如果引用的规范文件不存在，或工作提交无法解析，记录视图会提示复核。
- `trellis update` 不再反复检测同一批平台。识别已安装的平台时，先根据项目清单排除无关目录，减少模板文件的读取和处理。

## 0.12.2（2026-12-27）

### 模板更新与恢复

- 覆盖安装模板时先准备新副本，再替换原目录。遇到短暂占用会重试；替换失败时尝试恢复，若恢复也失败，会保留原件并提示位置。
- 取消更新或卸载时，不再提前改写模板清单。卸载 Copilot 集成时会清理指向已删除脚本的钩子，保留用户添加的命令。
- 修复部分旧版本升级时遗漏 Codex 配置示例的问题，已有派发设置保持不变。

### 会话检索与协作

- `trellis mem` 能找到在项目子目录中启动的 Pi 和 Claude 会话。读取损坏记录时会提示异常，批量读取和缩小上下文时减少重复扫描。
- 修复 `mem -h` 失效和 `--json` 吞掉后续查询词的问题。旧项目的版本提醒改写到标准错误，便于脚本直接解析标准输出。
- 频道命令按目标项目查找会话，避免不同项目的同名频道互相干扰。Windows 上停止频道工作进程时会一并处理子进程。

### 平台与工作流

- OpenCode 启动和每轮提示使用同一份工作流。OpenCode 和 Oh My Pi 在内联模式下不再提示派发子代理。关联 Git 工作树也能读取主工作树中的开发者工作流偏好。
- 修复仅启用 Snow 或 Reasonix 时新任务缺少上下文清单的问题，更新内置技能中的频道、会话检索和任务操作示例。

升级 CLI 后，在需要同步平台脚本和技能的项目中运行 `trellis update --dry-run` 查看变化，确认后执行 `trellis update`。

[完整变更](https://github.com/galact-byte/Trellis/compare/v0.12.1...v0.12.2)

## 0.12.1（2026-12-26）

- `trellis --version`、`trellis mem facts list` 等命令只加载所需模块，减少启动等待，尤其是在 Windows 上。
- 修复 `trellis update` 仅修复模板记录时，把项目自行添加的内容误记为模板的问题。涉及 `AGENTS.md`、`.github/copilot-instructions.md` 和 `.trellis/config.yaml`。正常更新托管区块时仍会记录实际写入结果。
- 补齐历史版本的更新说明，跨版本升级时可以查看中间版本的变化。

参与 Trellis 仓库开发时，提交检查会按暂存内容选择检查范围。普通文档修改不再等待全量测试，Windows 后台验证也不再反复弹出控制台窗口。可运行 `pnpm check:status` 查看进度。

[完整变更](https://github.com/galact-byte/Trellis/compare/v0.12.0...v0.12.1)

## 0.12.0（2026-12-25）

新增项目记忆。比如，登录测试只能使用本地样本，这类长期约束现在可以保存在项目里，换会话后继续使用，不必每次重新交代。记录只保存在本机，默认不进入 Git。

- 用 `trellis mem facts list` 查看已保存的内容，用 `trellis mem facts context` 预览启动时会提供的约束。纠正或删除记录时会核对版本，避免两个会话互相覆盖。
- Pi 合并了首轮的项目概览和工作流读取。恢复会话或压缩上下文后，不再重复要求助手确认加载；上下文用量达到 75% 时提醒一次，不增加状态栏。
- 项目记忆的读取方式因客户端而异。Pi 已验证跨会话保存与召回。Kimi 通过启动工作流读取，Grok 终端由项目规则引导读取，DeepSeek Harness 需要启用 Hook 桥接。

已有项目请先运行 `npm install -g @galact-byte/trellis@0.12.0`，再到项目根目录运行 `trellis update --dry-run`，确认后执行 `trellis update`。重新打开会话以加载新版入口。

[查看完整变更](https://github.com/galact-byte/Trellis/compare/v0.11.3...v0.12.0)

## 0.11.3（2026-12-25）

修复了 Grok Build 创建任务后无法在下一轮找到当前任务的问题。即使外层终端带有 Codex 的会话信息，Trellis 也会优先使用 Grok 提供的有效会话标识。详见 [#2](https://github.com/galact-byte/Trellis/issues/2)。

- Pi、Oh My Pi 和 OpenCode 在扩展未传入上下文时，可以使用客户端提供的原生会话标识。
- Cursor、Gemini、Qoder、CodeBuddy、Droid、Trae 和 ZCode 在创建任务时也能关联当前会话。多个窗口同时创建任务时，Trellis 会核对命令参数；无法区分窗口时，不会猜测任务归属。
- 补充 Antigravity、Devin、Reasonix、Copilot 和 Kiro 的会话钩子。Kimi 需要手动启用可选配置，Kilo 需要宿主提供会话标识。
- 同一进程向同一 Channel 并发写入时改为排队，减少争抢文件锁导致的发送失败。记录会话时合并 Git 查询，减少等待时间。

已有项目请在升级 CLI 后运行 `trellis update`，检查自定义钩子的合并提示，再重启客户端。使用 `--no-start` 创建任务仍不会自动切换当前任务。

## 0.11.2（2026-12-23）

Trellis 默认由主代理完成工作。简单检索、读文件和机械修改不再作为并行派发的理由。只有多项工作相互独立、工作量足够且并行收益明显时，才考虑自动并行，默认最多同时派发 3 个子代理。

- 同意推荐方案时，只有方案明确安排了子代理，才按约定范围派发。方案没提子代理，就由主代理继续。明确禁止派发或使用 `inline` 模式时，不启动子代理。
- 有 `design.md` 且正在进行的任务，在主代理完成实现和自检后，才允许自动发起一次最终独立审查。中途检查不占用这次名额。
- 修复 Claude Code、Oh My Pi 等平台部分原生或自定义角色绕过检查的问题。新增或调整 Pi、Cursor、OpenCode、Codex、CodeBuddy、Factory Droid、ZCode、Kiro、Gemini CLI、Qoder 和 GitHub Copilot 的派发检查。

已有项目请在升级 CLI 后运行 `trellis update`，并重启客户端以加载新配置。各客户端能提供的会话信息不同，部分平台无法自动识别对上一轮方案的批准，此时请直接说明要使用子代理。Reasonix 如已自定义 `.reasonix/settings.json`，请在更新时合并新增的 `UserPromptSubmit` 和 `PreToolUse` 配置。启用项目 Hook 后，可检查 `task`、`fleet` 等工具和通过 `run_skill` 启动的项目子代理技能。Snow、Grok 终端、Kimi、Trae 和 DeepSeek Harness 仍依靠工作流约束派发。

## 0.11.1（2026-12-18）

修正同一处问题时，即使需要同时改源码、补测试和更新说明，也可以直接处理。需要规划的工作会先查找匹配的已有任务，避免重复建任务。无需建任务的小改动也会提示在编辑前检查适用规范，切换目录时重新核对。

### 任务与验收

- Antigravity CLI 现在可以发现 `trellis-start`、`trellis-continue` 和 `trellis-finish-work` 三个技能。IDE 原有的工作流入口仍然可用。
- OMP 的每轮阶段提示优先使用任务指定的工作流，其次是个人配置、项目默认配置，最后回退到基础工作流。
- Reasonix 新增 `trellis-self-check`，主会话可以自行验收。原来的 `trellis-check` 仍用于独立检查。独立检查代理会逐项对照任务的验收条件给出证据，区分已满足、未满足和未验证。

### 客户端钩子

- Cursor、Kiro CLI、Trae、Gemini CLI、Qoder、CodeBuddy 和 Factory Droid 从项目子目录执行钩子时也能找到启动脚本。
- Copilot 的启动结果兼容 CLI 读取的顶层上下文字段，并保留旧版 VS Code 集成使用的嵌套字段。CLI 不采用命令型逐轮提示钩子的输出，切换任务后请主动核对阶段。
- Qoder 在 `Edit`、`Write` 后，Gemini CLI 在 `read_file`、`replace`、`write_file` 后，通过钩子回传匹配的项目规范。
- CodeBuddy 和 Factory Droid 新增按路径回传规范的 `PostToolUse` 钩子。开启 `inline` 后，`Task` 钩子会限制派发 Trellis 角色。Factory Droid 的 `ApplyPatch` 没有单一文件路径，启用 `Edit` 规范注入后，补丁完成时会提示按变更目录复核规范。

以上钩子需要客户端启用相应事件并接收返回值。各平台的验证范围见 [README](https://github.com/galact-byte/Trellis/blob/v0.11.1/README.md)。

### 升级已有项目

升级 CLI 后，在项目根目录运行 `trellis update --dry-run` 预览变更，再运行 `trellis update` 更新项目文件。如果维护了自定义工作流，请核对本地改动后再合并。更新后重新打开客户端会话。

[查看完整变更](https://github.com/galact-byte/Trellis/compare/v0.11.0...v0.11.1)

## 0.11.0（2026-12-15）

Pi 交互会话派发子代理后，可以继续对话或处理其他工作。任务完成时会收到通知，也可以按任务标识查看、取消或收取结果。需要等到任务结束再继续时，指定 `background: false` 即可。非交互模式仍然前台等待。重载扩展或切换会话前，请先收取需要保留的结果。

新增 `TRELLIS_HOME`，可将工作区登记、模板来源与缓存、频道、规范注入状态和消融数据集中存放在指定的绝对路径。未设置时仍使用 `~/.trellis`，项目里的 `.trellis` 不受影响。

升级时先执行 `npm install -g @galact-byte/trellis@0.11.0`，再进入各项目运行 `trellis update --dry-run`，确认后执行 `trellis update` 并重启 Pi。要更换全局目录，请先停止写入、备份并复制旧目录，核对文件后再设置环境变量。已有数据不会自动搬迁。

[完整变更](https://github.com/galact-byte/Trellis/compare/v0.10.2...v0.11.0)

## 0.10.2（2026-12-14）

- 修复 Pi 同时发现旧版私有技能和共享技能时的重复加载警告。`trellis update` 会核对共享技能和备份，再移除可确认的旧副本，避免旧规则优先于新规则。修改过的技能、额外文件和链接会保留；如果仍有警告，请按提示核对对应目录。
- Windows 上使用 `python` 运行 Trellis 脚本时，版本检查和脚本执行合并到同一个进程，减少 Pi 读取工作流上下文时因启动过慢而超时的情况。
- README 增加了跨会话继续任务的示例，模板管理、项目记录同步和恢复步骤集中到进阶用法。

升级全局 CLI 后，在每个已有项目的根目录运行 `trellis update --dry-run` 预览，再执行 `trellis update`。重新启动 Pi 以加载更新后的技能。

[完整变更](https://github.com/galact-byte/Trellis/compare/v0.10.1...v0.10.2)

## 0.10.1（2026-12-14）

- Pi 的规范注入脚本移入 Trellis 扩展内部，避免启动时出现旧版 `.pi/hooks/` 目录警告。已有项目运行 `trellis update` 即可迁移原版脚本，无需 `--migrate`。如果旧目录中有自定义文件，Trellis 会保留这些文件并提示手动处理。
- 修复 `trellis update --dry-run` 在部分情况下改写项目版本号或模板哈希清单的问题。

[完整变更](https://github.com/galact-byte/Trellis/compare/v0.10.0...v0.10.1)

## 0.10.0（2026-12-13）

### 把工作记录和项目代码分开管理

给上游项目提 PR 时，个人任务记录不一定适合跟着代码提交。现在可以把规范、任务文档和开发日志同步到单独的目录，多个项目也可以共用一个工作记录仓库。项目里的 `.trellis/` 仍在原处，原有项目默认沿用之前的管理方式。

在项目根目录运行以下命令，将记录同步到相邻的 `records` 目录。把 `demo` 换成项目名：

```bash
trellis workspace init --mode external --root ../records --name demo
trellis workspace status
trellis workspace sync
```

同步只写入本地快照，不会自动推送。换机时，`trellis workspace restore` 默认先预览，加 `--apply` 才会补齐缺失文件。遇到同名文件内容不同，或中断后无法确认文件归属时，Trellis 会停下来让你核对。

如果记录只需留在本机，可选 `local` 模式。`external` 和 `local` 都会停用归档和写开发日志时的自动提交，但不会改变 Git 已经跟踪的文件。

### 从 0.9.0 升级

```bash
npm install -g @galact-byte/trellis@0.10.0
trellis update --dry-run
trellis update
```

请在项目根目录更新脚本后再启用新模式。已有自定义脚本的项目，请核对更新提示并合并需要保留的修改。

[完整变更](https://github.com/galact-byte/Trellis/compare/v0.9.0...v0.10.0)

## 0.9.0（2026-12-13）

### 从模板开始新项目

用 `trellis templates` 浏览[模板市场](https://github.com/galact-byte/trellis-templates)。首批提供 14 套项目规范，涵盖 Python、TypeScript、Rust、.NET、游戏测试和文档自动化等场景。规范和工作流可以分开选。例如，为 Pi 项目安装 Python 命令行工具规范并启用测试驱动开发：

```bash
trellis init --pi -t market:python-cli --workflow market-tdd
```

首次访问默认市场需要 Git 和网络。下载后可离线使用，运行 `trellis templates --refresh` 刷新缓存。刷新不会改写已有项目。团队也可以用 `trellis templates --add <目录>` 登记本地模板库，原有的上游模板 ID 和 `--registry` 仍然可用。

### 任务与会话

- 新建任务不再抢占正在进行的任务。原来依赖创建后自动切换的脚本，需要显式调用 `task.py start`。归档提交不再夹带无关的暂存文件。
- 修复从 Claude 启动 Codex 时可能误用外层任务的问题。Pi 子代理报错或中断时会返回失败原因，避免把事件流当成完成结果。
- `trellis mem recall` 现在会按 `--since` 和 `--until` 筛选记录，并拒绝不存在的日期。
- 修复频道中上一轮结束记录可能晚于下一轮开始记录写入的问题，避免查看历史时出现错序。
- 修复部分项目路径导致的频道目录重名。旧目录不会自动迁移，无法确认归属时请核对原目录。

### 升级已有项目

```bash
npm install -g @galact-byte/trellis@0.9.0
trellis update
```

在每个项目根目录分别执行 `trellis update`，检查变更后再合并自定义配置。新生成的命令会在运行时查找 Python 3.9 及以上版本，更新时请一并保留启动脚本和引用它的配置。修复了 Claude Code、Codex 从子目录启动时找不到钩子，以及部分宿主不关闭输入流时钩子等待不退出的问题。

[完整变更](https://github.com/galact-byte/Trellis/compare/v0.8.0...v0.9.0)

## 0.8.0（2026-12-11）

`@galact-byte/trellis` 的首个版本，基于 Trellis 0.6.17 及其 0.7.0-beta.4 测试线修改。命令名仍是 `trellis`。

### 新增

- `trellis mem recall`：检索项目文档（`.trellis/spec`、`.trellis/research`、`.trellis/workspace`、根目录 README、`AGENTS.md`、`CLAUDE.md`、`docs/`），加 `--source history` 或 `--source all` 时同时检索历史会话。结果附带引用，用 `trellis mem read <ref>` 展开原文。
- `trellis mem` 新增 Factory Droid 与 Antigravity 会话读取。
- 按路径注入规范：规范文件头声明 `paths:` 后，AI 编辑匹配文件时自动注入该规范。支持 Claude Code、Codex、OpenCode 和 Pi。
- 规范可在文件头标记 `status: superseded` 或 `superseded_by: <新文件>`，被取代的规范不再注入，`mem recall` 会标出取代它的文件。
- `.trellis/config.yaml` 新增全平台通用的 `dispatch_mode`。设为 `inline` 时完全不派子代理，Pi 不注册子代理工具。原有的 `codex.dispatch_mode` 仍可单独覆盖 Codex。
- 可以按任务、个人、团队选择不同的 workflow，`trellis workflow create <id>` 新建自定义 workflow。

### 变更

- **任务分流**：小改动直接完成，不再询问是否建任务；复杂需求直接建任务并写需求、设计和实现计划，开工前仍需你审阅。
- **子代理默认不用**：实现和检查在主会话完成。只有带 `design.md` 的任务收尾检查、两个以上独立子任务并行、或你明确要求时才开子代理。Pi、Oh My Pi 在工具层拦截，Claude Code 在 PreToolUse 钩子拦截（不含并行一条），其他平台靠工作流说明约束。
- **会话启动注入精简**：开场只给当前任务状态、规范目录和阶段索引，各阶段细则在需要时读取；每轮的阶段提醒不变。在新初始化的项目中，Claude Code 的开场注入由约 7.9 KB 降到 5.5 KB。
- **初始化**：不再生成前端/后端占位规范。已有代码的项目会建 bootstrap 任务，让 AI 按真实模块写规范；空仓库不建该任务。
- **收尾**：finish-work 只在本次归档了任务时写工作日志。规则变化时直接修改对应规范，不再追加到日志里。
- **检查**：检查阶段逐条对照 `prd.md` 的验收标准，报告中列出已满足和未满足的项及证据。

### 修复

- 归档一个从未提交过的任务时，自动提交不再报 `did not match any file(s) known to git` 并把归档留在未提交状态。
- `.trellis/config.yaml` 中的 `spec_injection.tools: []` 这类行内列表可以正常解析。

### 升级说明

- 从 `@mindfoldhq/trellis` 切换：先 `npm uninstall -g @mindfoldhq/trellis`，再 `npm install -g @galact-byte/trellis`。两个包提供同名的 `trellis` 命令，不能同时全局安装。
- 已有项目不运行 `trellis update` 也能继续使用会话启动和 `trellis mem`。需要新行为时在项目里运行 `trellis update`，你改过的文件会单独询问。
- 同一个项目不要交替使用两个包执行 `trellis update`：未修改过的模板文件会被改成执行命令那一方的版本。
