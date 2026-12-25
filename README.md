<p align="center"><img src="./assets/header.png" alt="Trellis · AI 编程工作流" width="100%"></p>

<p align="center"><strong>换一个会话，接着上次的任务做。</strong><br>把开发规范、任务计划和进度留在项目里，让 Claude Code、Codex、Pi 等编程助手接手时有据可查。</p>

<p align="center"><a href="#快速开始">快速开始</a> · <a href="#接着上次的任务做">继续任务</a> · <a href="#升级已有项目">升级</a> · <a href="https://github.com/galact-byte/trellis-templates">模板市场</a> · <a href="https://github.com/galact-byte/Trellis/releases">版本记录</a></p>

<p align="center">
<a href="https://www.npmjs.com/package/@galact-byte/trellis"><img src="https://img.shields.io/npm/v/@galact-byte/trellis.svg?style=flat-square&amp;color=2563eb" alt="npm 版本"></a>
<a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-16a34a.svg?style=flat-square&amp;color=2563eb" alt="AGPL-3.0"></a>
</p>

## 快速开始

需要 **Node.js 18.17+** 和 **Python 3.9+**。如果已经安装了提供同名 `trellis` 命令的其他 npm 包，请先确认包名并卸载旧包，避免全局命令冲突。

**1. 安装 CLI**

```bash
npm install -g @galact-byte/trellis
trellis --version
```

**2. 在项目根目录初始化**

```bash
trellis init -u alice
```

把 `alice` 换成你的开发者名称，按提示选择正在使用的编程助手。第一次使用可以选空白规范和默认工作流，无需联网下载模板。已有 `.trellis/` 的项目请看[升级已有项目](#升级已有项目)。

<details>
<summary>直接指定编程助手或从模板开始</summary>

下面是交互式初始化的替代方式，任选一条即可：

```bash
# 同时配置 Claude Code、Codex 和 Pi
trellis init --claude --codex --pi -u alice

# 为 Pi 选用 Python CLI 规范和测试驱动工作流
trellis init --pi -u alice -t market:python-cli --workflow market-tdd
```

用 `trellis init --help` 查看平台参数，`trellis templates` 查看可用模板。`-t` 选择规范，`--workflow` 选择工作流，默认使用内置的 `native`。

</details>

**3. 在项目里开启新会话**

初始化会生成 `.trellis/` 和所选平台的配置。已有代码的项目会创建一项初始任务，你可以对助手说：

> 先看项目里已有的代码和测试，把实际用到的目录约定、错误处理和测试命令整理到项目规范里。每条约定给一个现有文件作为例子。

空仓库不会创建这项任务，直接从第一个需求开始即可。

## 接着上次的任务做

假设你正在修复登录重试。小改动可以直接让助手修改并验证；如果涉及多个模块，先审阅 `.trellis/tasks/` 下的需求和计划，再让助手实施。

| 阶段 | 可以直接对助手说 |
| --- | --- |
| 规划 | 登录失败后最多重试两次。先区分网络超时和凭证错误，列出验收条件，等我确认。 |
| 换会话或换工具 | 读取当前任务和已有改动，告诉我哪些验收条件还没验证，从第一项继续。 |
| 收尾 | 逐条对照需求给出测试结果，把这次确定的重试规则补进项目规范。 |

任务目录里的 `prd.md` 记录需求和验收条件，复杂任务还会有 `design.md` 和 `implement.md`。收尾时，Claude Code 可运行 `/trellis:finish-work`，Pi 可运行 `/trellis-finish-work`。归档任务后再写开发日志。

### 让新会话记住项目约束

例如，告诉助手：“这个项目的登录测试只能用本地样本，不能连接生产库。”助手可以把这条长期约束保存在本机。以后在同一项目里开新会话，支持启动注入的客户端会收到已保存的约束。想确认助手有没有记下来，或希望自己管理，可以在项目根目录运行：

```bash
trellis mem facts list
trellis mem facts add login-test user "登录测试只能用本地样本，不能连接生产库。"
trellis mem facts context
```

`list` 查看全部记录和当前版本号，`context` 预览新会话能收到的内容。纠正时用 `trellis mem facts correct <键> <版本号> user "新内容"`，删除时用 `trellis mem facts forget <键> <版本号>`。每次修改前先用 `list` 查最新版本号，避免覆盖其他会话的修改。

记录保存在 `.trellis/.memory/`，默认不提交到 Git，也不会同步到其他电脑。不要写入密码、令牌或连接串。项目记忆不能代替访问授权。

Kimi 需要通过启动工作流读取；Grok 终端由项目规则引导助手读取；DeepSeek Harness 的自动注入依赖 Hook 桥接。已有项目请先按[升级说明](#升级已有项目)更新项目文件。

### 找回当时的决定

```bash
trellis mem recall "登录重试"
```

默认查当前项目的文档，返回最相关的 3 条结果。要找当时的讨论，可以把本机历史会话也纳入检索：

```bash
trellis mem recall "登录重试" --source all
```

用 `trellis mem read <ref>` 展开结果，把 `<ref>` 替换为返回的引用。只查会话关键词可用 `trellis mem search "登录重试"`。

<details>
<summary>检索范围与平台支持</summary>

文档来源包括 `.trellis/spec/`、`.trellis/research/`、`.trellis/workspace/`、根目录的 README、`AGENTS.md`、`CLAUDE.md`，以及 `docs/`、`doc/`。已被取代的规范会标明替代文件。

会话检索支持 Claude Code、Codex、Devin、Grok、OpenCode、Pi、ZCode、Factory Droid 和 Antigravity。默认只查当前项目，`--global` 扩展到全部项目。更多参数见 `trellis mem help`。

</details>

### 让规范只在相关文件里生效

在 `.trellis/spec/` 下新建 Markdown 文件，用 `paths` 指定适用路径。例如，下面这条规范只针对 API 模块：

```markdown
---
name: api-errors
description: API 错误处理
paths:
  - src/api/**
---

仅对网络超时重试，最多两次。凭证错误直接返回，不自动重试。
```

首次编辑前或换到新目录时，如果规范尚未载入，请用 `trellis-before-dev` 检查适用规则。编辑后的提示不能替代首次编辑前的检查。

- Claude Code、Codex、OpenCode 和 Pi 支持按路径自动载入规范。
- Gemini CLI 的 `AfterTool` 处理 `read_file`、`replace` 和 `write_file`。Qoder 的 `Edit`、`Write` 以及 CodeBuddy 和 Factory Droid 支持的读写工具通过 `PostToolUse` 回传规范。客户端必须启用钩子并接收附加上下文。
- Factory Droid 的 `ApplyPatch` 不提供单一文件路径。启用 `Edit` 规范注入时，补丁执行后会提示逐目录复核，不会自动匹配补丁中的文件。

<details>
<summary>客户端差异与验证范围</summary>

Kiro CLI 2.x 和 V3 共用 `agentSpawn` 启动入口。V3 兼容旧名称，不需要再注册 `SessionStart`。Kiro IDE 使用独立钩子。

Copilot CLI 从 `SessionStart` 结果的顶层 `additionalContext` 读取上下文，旧版 VS Code 集成可读取嵌套字段。CLI 不采用命令型 `userPromptSubmitted` 的输出；恢复会话或切换任务后，请运行 `python .trellis/scripts/get_context.py --mode phase` 核对当前阶段。

以下按已验证的最高层级分组。每一级只代表列出的验证范围，不代表客户端的所有功能均已测试。

| 层级 | 平台 | 验证范围 |
|---|---|---|
| L3 | Pi、Antigravity | Pi 客户端的任务分流样例；Antigravity CLI 的技能发现 |
| L2 | Claude Code、Codex、Cursor、Kiro、Gemini CLI、Qoder、CodeBuddy、Copilot、Factory Droid、Trae、Oh My Pi | 执行生成的钩子或扩展逻辑，使用模拟输入；未确认客户端实际接收上下文 |
| L1 | OpenCode、Kilo、Devin、DeepSeek Harness、Reasonix、ZCode、Grok、Kimi、Snow CLI | 生成配置、更新预检及阶段查询 |

尚未在客户端完成从规划到归档的全流程验证（L4）。

</details>

规则变化时直接更新原文；整份替换时，在旧文件头写入 `status: superseded` 和 `superseded_by: <新文件>`，避免继续注入旧规则。

## 更改全局数据目录

默认使用 `~/.trellis`。要把工作区登记、模板来源与缓存、频道、规范注入状态和消融数据放在其他磁盘，请将 `TRELLIS_HOME` 设为绝对路径，例如 `D:\Tools\TrellisData`。项目内的 `.trellis` 不会移动。`TRELLIS_CHANNEL_ROOT`、`TRELLIS_SPEC_STATE_DIR` 和 `TRELLIS_ABLATION_STATE_ROOT` 仍优先于全局设置。

已有数据不会自动迁移。先升级 CLI 和各项目脚本，停止正在写入的任务，备份并完整复制原目录到空目标目录，核对文件后再设置用户环境变量。重启终端和编辑器，用 `trellis workspace list` 核对登记信息。旧版工具仍会写入默认目录，确认没有旧版在用前请保留备份。

## 升级已有项目

先升级全局 CLI，再进入每个项目根目录预览变更：

```bash
trellis upgrade
trellis update --dry-run
```

确认预览符合预期后，运行 `trellis update`。遇到本地修改过的模板，按提示逐项处理。**升级 CLI 不会自动改写已有项目。** 从其他发行版切换时，也可以先用 `trellis mem` 查询记录，再决定是否更新项目文件。

## 进阶用法

<details>
<summary><strong>把开发记录留在本机，或单独保存到另一个目录</strong></summary>

| 模式 | 适用场景 | 归档和写日志时的自动提交 |
| --- | --- | --- |
| `project`（默认） | 沿用项目现有的 Git 策略 | 按项目设置执行 |
| `local` | 仅在本机工作，不创建快照 | 停止 |
| `external` | 向上游贡献代码，或把项目记录另存到本地目录 | 停止 |

**切换模式不会修改 `.gitignore`，也不会阻止手动提交。** 如果不希望记录进入公开仓库，仍需检查 Git 跟踪状态和暂存区。

新项目可在 `trellis init` 时选择模式，非交互初始化可加 `--workspace-mode external --workspace-root ../records --workspace-name demo`。已有项目先更新脚本，再在项目根目录运行：

```bash
trellis workspace init --mode external --root ../records --name demo
trellis workspace list
trellis workspace status --json
trellis workspace sync
```

快照位于 `../records/demo/`。同步只写本地，不执行 Git 操作。快照包含配置、工作流、Markdown 规范、任务元数据、需求、设计、实施计划、上下文清单和开发日志，不含原始日志、截图和运行时数据。仅支持不超过 1 MiB 的 UTF-8 文件。上传前请人工审核内容。

**首次关联。** 关联已有快照时，项目独有的文件会列入 `excluded`。先用 `trellis workspace status --include spec/example.md` 预览，再用 `trellis workspace sync --include spec/example.md` 纳入。新建快照时可用 `workspace init` 的 `--exclude` 排除路径，路径相对于 `.trellis/`。

**处理冲突。** 两边内容冲突或文件意外消失时，同步会停止。先备份并核对差异，手动合并至两端一致后再同步。正常归档会迁移已纳管的任务文件，不会移走未知附件。

**换机恢复。** 取得快照并在目标项目初始化脚本后，先预览：

```bash
trellis workspace restore --root ../records --name demo --project ./demo
```

加 `--apply` 只补缺失文件。同名文件内容不同时，先处理冲突，再恢复并重新关联。

**中断恢复。** 关联、基线和事务记录仅保存在当前用户的 `~/.trellis/`。先检查事务文件和锁，确认没有任务运行，再给原 `sync` 或 `restore` 命令加 `--recover` 回滚。不要同时用其他工具写同一快照。

**切回其他模式。** `trellis workspace init --mode local` 切为仅本机，`trellis workspace init --mode project` 恢复项目原有策略。两者都保留已有快照。

</details>

<details>
<summary><strong>管理模板市场和个人模板库</strong></summary>

交互初始化支持[默认模板市场](https://github.com/galact-byte/trellis-templates)、个人目录、上游市场和自定义源。也可以使用不带前缀的上游模板 ID，或通过 `--registry` 指定来源。

首次获取市场模板需要 Git 和网络，无需登录 GitHub。快照保存在 `~/.trellis/market/`，之后可离线使用。`trellis templates --refresh` 刷新快照，不改写已有项目；刷新失败会保留上次可用的版本。

已有个人模板仓库时，运行 `trellis templates --add "本地仓库目录"`，之后初始化时可以选择 `local:` 开头的模板。仓库根目录的 `index.json` 需包含 `templates` 数组，每项提供 `id`、`type: "spec"`、`name` 和相对目录 `path`。规范目录只放 Markdown 文件，入口是 `index.md`。

来源路径保存在 `~/.trellis/templates.path`。下次初始化会读取本地仓库的最新内容，并把选中的规范复制到 `.trellis/spec/`。提交前请确认内容适合共享。

</details>

<details>
<summary><strong>控制子代理的使用</strong></summary>

默认在主会话实现和检查。带 `design.md` 的复杂任务可在收尾时进行一次独立检查；多个互相独立的子任务可以并行处理；你也可以在最近一条消息中明确要求使用子代理。

在 Pi 交互终端里，获准派发的子任务默认在后台运行。你可以继续提问，也可以让主代理查看进度或取消指定任务。任务结束后，Pi 会通知主代理收取结果。独立调查可以并行，可能改动同一工作区的实现和检查按顺序执行。退出、重载或切换会话会停止后台任务，请先收取需要保留的结果。

自动化调用 `trellis_subagent` 时，使用 `background: false` 可直接等待最终结果。非交互模式默认前台运行。后台调用返回 `job` 标识；`action: status` 列出任务，`action: wait` 或 `action: cancel` 配合 `job` 收取结果或取消任务。

Pi 和 Oh My Pi 由子代理工具判断是否满足条件。Claude Code 由 PreToolUse 钩子判断，单次钩子无法识别同批并行调用，因此不能仅凭并行条件放行。CodeBuddy 和 Factory Droid 的 `Task` 钩子仅在 `inline` 模式下阻止 Trellis 角色派发，不限制其他角色。其余情况由工作流说明约束。

要始终在主会话工作，在 `.trellis/config.yaml` 中设置：

```yaml
dispatch_mode: inline
```

新任务不再生成子代理用的 `implement.jsonl` 和 `check.jsonl`，Pi 也不会注册子代理工具。

</details>

<details>
<summary><strong>临时停用、恢复或卸载</strong></summary>

想比较有无 Trellis 的效果，先用 `trellis ablate --dry-run` 预览。`trellis ablate` 临时移除项目中的 Trellis 文件，恢复数据保存在项目外。开启新会话完成对比后，用 `trellis restore` 恢复。

`trellis uninstall` 会永久移除项目中的 Trellis 文件，包括 `.trellis/`。请先备份需要保留的规范、任务和日志。

</details>

<details>
<summary><strong>从源码构建与测试</strong></summary>

在仓库根目录使用项目指定的 pnpm 版本运行：

```bash
pnpm install
pnpm build
pnpm test
node packages/cli/dist/cli/index.js --version
```

</details>

## 许可

本项目基于 [mindfold-ai/Trellis](https://github.com/mindfold-ai/Trellis) 修改，自 2026 年 12 月起由 [galact-byte](https://github.com/galact-byte/Trellis) 维护，按 [AGPL-3.0](./LICENSE) 发布。原项目版权归其作者所有。
