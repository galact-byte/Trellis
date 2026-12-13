<p align="center"><img src="https://raw.githubusercontent.com/galact-byte/Trellis/main/assets/header.png" alt="Trellis · AI 编程工作流" width="100%"></p>

<p align="center"><strong>换一个会话，接着上次的任务做。</strong><br>把规范、任务计划和进度留在项目里，供 Claude Code、Codex、Pi 等 22 个编程工具使用。</p>

<p align="center"><a href="#安装">安装</a> · <a href="#快速开始">快速开始</a> · <a href="https://github.com/galact-byte/trellis-templates">模板市场</a> · <a href="#已有项目与升级">升级</a> · <a href="https://github.com/galact-byte/Trellis/releases">版本记录</a></p>

<p align="center">
<a href="https://www.npmjs.com/package/@galact-byte/trellis"><img src="https://img.shields.io/npm/v/@galact-byte/trellis.svg?style=flat-square&color=2563eb" alt="npm version" /></a>
<a href="https://github.com/galact-byte/Trellis/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-16a34a.svg?style=flat-square" alt="license" /></a>
</p>

| 你要做什么 | Trellis 如何配合 |
| :--- | :--- |
| 修一处文案 | 在主会话直接修改和验证，不必先建任务。 |
| 做一个跨模块功能 | 先审阅需求与计划，完成后按验收条件逐项核对。 |
| 换工具继续开发 | 从项目文件恢复进度，用 `trellis mem` 查找之前做决定的原因。 |

## 安装

需要 Node.js 18.17 及以上、Python 3.9 及以上。

```bash
npm install -g @galact-byte/trellis
trellis --version
```

命令名是 `trellis`。如果电脑上已经全局安装了另一个提供 `trellis` 命令的包（例如 `@mindfoldhq/trellis`），先用 `npm uninstall -g <包名>` 卸载，否则 npm 会因命令重名拒绝安装。

## 快速开始

在项目根目录运行：

```bash
# 交互式选择平台
trellis init -u 你的名字

# 或直接指定平台
trellis init --claude --codex --pi -u 你的名字
```

`trellis init --help` 列出全部平台参数。初始化后会生成 `.trellis/`（规范、任务、工作区记录、脚本）和所选平台的配置文件。

项目里已有代码时，init 会建一个 bootstrap 任务：在第一次会话里让 AI 读真实代码，按模块写出 `.trellis/spec/` 下的规范。空仓库不会建这个任务，规范随项目增长再补。

### 选择规范模板

交互运行 `trellis init` 时，可以从空白规范开始，也可以选择[默认模板市场](https://github.com/galact-byte/trellis-templates)、个人目录、上游市场或自定义源。空白规范和默认工作流不需要联网。

```bash
trellis templates
trellis init --pi -t market:python-cli --workflow market-tdd
```

`-t` 选择项目规范，`--workflow market-tdd` 启用测试驱动流程。省略 `--workflow` 使用内置的 `native`。不带前缀的上游模板 ID 和 `--registry` 自定义源仍可使用。

默认市场提供 14 套规范，涵盖 Python、TypeScript、Rust、.NET、游戏测试和文档自动化等场景。首次获取需要 Git 和网络，不需要登录 GitHub。CLI 将市场快照保存在 `~/.trellis/market/`，之后可离线使用。运行 `trellis templates --refresh` 更新快照；更新失败时保留上次可用版本。刷新不会改写已有项目。

<details>
<summary>使用自己的本地模板库</summary>

已有个人模板仓库时，运行一次 `trellis templates --add "本地仓库目录"`，之后初始化时就能看到 `local:` 开头的模板。仓库根目录的 `index.json` 需要包含 `templates` 数组，每项提供 `id`、`type: "spec"`、`name` 和相对目录 `path`。规范目录只放 Markdown 文件，入口为 `index.md`。

个人来源路径保存在本机 `~/.trellis/templates.path`。更新本地仓库后，下次初始化会读取新内容。选中的规范会复制到项目 `.trellis/spec/`，提交前请确认适合共享。

</details>

## 日常使用

1. **直接说需求。** 单处文案、局部修正这类小改动，AI 直接改并验证，不建任务。
2. **复杂需求自动建任务。** AI 在 `.trellis/tasks/` 下写 `prd.md`，需要时再写 `design.md` 和 `implement.md`，写完请你审阅后才开工。
3. **实现与检查。** 实现在主会话完成，按规范跑 lint、类型检查和测试；检查时逐条对照 `prd.md` 的验收标准，列出已满足和未满足的项及证据。
4. **收尾。** 运行 finish-work（Claude Code 为 `/trellis:finish-work`，Pi 为 `/trellis-finish-work`）。本次归档了任务时才写工作日志；做出了新的规则约定时，AI 用 update-spec 直接修改对应规范。

## 单独保存项目记录（开发版）

默认的 `project` 模式沿用项目现有的 Git 和自动提交设置。如果你向上游提交代码，或者几个仓库共用一套规范，可以把开发记录保存在另一个本地目录。`external` 和 `local` 都会停止归档、写日志时的自动提交；`local` 不创建快照。切换模式不会改写 `.gitignore`，也不会阻止你手动提交文件。

新项目运行 `trellis init` 时可以选择模式；非交互初始化可加 `--workspace-mode external --workspace-root ../records --workspace-name demo`。已有项目先更新脚本，再在项目根目录运行：

```bash
trellis workspace init --mode external --root ../records --name demo
trellis workspace list
trellis workspace status --json
trellis workspace sync
```

快照保存在 `../records/demo/`。同步只写本地，不执行 Git 操作。它会保存配置、工作流、Markdown 规范、任务元数据、需求、设计、实施计划、上下文清单和开发日志，不收集原始日志、截图和运行时数据。只支持不超过 1 MiB 的 UTF-8 文件。上传前请自行检查内容，敏感信息筛查不能替代人工审核。

- 第一次关联已有快照时，只在项目中存在的文件会列入 `excluded`。确认内容后，可用 `trellis workspace status --include spec/example.md` 预览，再用 `trellis workspace sync --include spec/example.md` 纳入。新建快照时可用 `workspace init` 的 `--exclude` 指定排除路径，路径相对于 `.trellis/`。
- 如果两边内容冲突或文件意外消失，同步会停止。请先备份并核对差异，手动合并至两端一致，再执行同步。正常归档会迁移已纳管的任务文件，不会移走未知附件。
- 换机后先取得快照，在目标项目初始化脚本。执行 `trellis workspace restore --root ../records --name demo --project ./demo` 预览；加 `--apply` 只补缺失文件。遇到同名不同内容时先处理冲突，再恢复并重新关联。
- 关联、基线和事务记录仅保存在当前用户的 `~/.trellis/`。操作中断后，先检查事务文件和锁，确认没有任务运行，再给原 `sync` 或 `restore` 命令加 `--recover` 回滚。不要同时用其他工具写同一快照。
- `trellis workspace init --mode local` 切为仅本机，`trellis workspace init --mode project` 恢复项目原有策略。两者都保留已有快照。

## 规范

规范是 `.trellis/spec/` 下的 Markdown 文件。在文件头声明适用路径后，Claude Code、Codex、OpenCode 和 Pi 会在编辑匹配文件时自动注入这份规范：

```markdown
---
name: api-errors
description: API 错误码与返回格式
paths:
  - src/api/**
---
```

规则改变时直接修改原规范。整份规范被新文件取代时，在旧文件头写 `status: superseded` 和 `superseded_by: <新文件>`，旧文件不再注入。

## 会话记忆与检索

```bash
trellis mem recall "登录重试"                  # 检索项目文档，默认返回 3 条
trellis mem recall "登录重试" --source all     # 同时检索历史会话
trellis mem read <ref>                         # 展开 recall 结果里的引用
trellis mem search "关键词"                    # 按关键词找历史会话
trellis mem help                               # 全部子命令和参数
```

文档检索范围包括 `.trellis/spec`、`.trellis/research`、`.trellis/workspace`、根目录的 README、`AGENTS.md`、`CLAUDE.md`，以及 `docs/`、`doc/` 目录；已被取代的规范会标注取代它的文件。会话检索支持 Claude Code、Codex、Devin、Grok、OpenCode、Pi、ZCode、Factory Droid 和 Antigravity，默认只看当前项目，`--global` 查看全部项目。

## 子代理

默认情况下实现和检查都在主会话完成。只有以下情况会开子代理：

- 带 `design.md` 的复杂任务，收尾时开一次独立检查；
- 有两个及以上互相独立的子任务需要并行；
- 你在最近一条消息里明确要求使用子代理。

不同平台的执行方式：

| 平台 | 判定方式 |
| --- | --- |
| Pi、Oh My Pi | 子代理工具自行判定，不满足条件的调用会被拒绝并提示改为主会话自检 |
| Claude Code | PreToolUse 钩子判定；单次钩子看不到同批并行调用，因此不支持「并行」这一条 |
| 其他平台 | 由工作流说明约束 |

如果希望完全不用子代理，在 `.trellis/config.yaml` 中设置：

```yaml
dispatch_mode: inline
```

此时建任务不再生成子代理用的 `implement.jsonl` / `check.jsonl`，Pi 也不会注册子代理工具。

## 已有项目与升级

```bash
trellis upgrade        # 升级全局 CLI
trellis update         # 把当前项目的 Trellis 文件更新到 CLI 对应版本
```

`trellis update` 会先列出变更；你改过的文件会单独询问，不会直接覆盖。用其他 Trellis 版本初始化的项目可以继续使用本 CLI 运行会话和 `trellis mem`，运行 `trellis update` 后项目文件才会换成本版本。

## 移除与临时对照

- `trellis uninstall`：从项目中永久移除 Trellis 文件。
- `trellis ablate` / `trellis restore`：临时移除全部 Trellis 文件，用新会话对比有无 Trellis 的效果，再原样恢复。恢复数据保存在项目外，可先加 `--dry-run` 预览。

<details>
<summary><strong>从源码构建</strong></summary>

```bash
pnpm install
pnpm build
pnpm test
node packages/cli/dist/cli/index.js --version
```

</details>

## 许可

本项目基于 [mindfold-ai/Trellis](https://github.com/mindfold-ai/Trellis) 修改，自 2026 年 12 月起由 [galact-byte](https://github.com/galact-byte/Trellis) 维护，按 [AGPL-3.0](./LICENSE) 发布。原项目版权归其作者所有。
