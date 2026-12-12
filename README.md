<p align="center">
<img src="assets/trellis.png" alt="Trellis" width="420">
</p>

<p align="center">
<strong>给 AI 编程助手用的项目工作流框架</strong><br/>
<sub>把项目规范、任务计划和会话记忆存进仓库，让每次新会话都按同一套工程规则工作。</sub>
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@galact-byte/trellis"><img src="https://img.shields.io/npm/v/@galact-byte/trellis.svg?style=flat-square&color=2563eb" alt="npm version" /></a>
<a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-16a34a.svg?style=flat-square" alt="license" /></a>
</p>

## 能做什么

- **项目规范自动注入**：规则写在 `.trellis/spec/`，会话开始时给出规范目录；规范声明了 `paths:` 的，AI 编辑匹配文件时再注入正文。
- **按需建任务**：小改动直接做；复杂需求建任务，写好需求、设计和实现计划，开工前交给你审阅。
- **主会话完成实现**：默认不把实现派给子代理，只在少数明确场景开独立审查或并行子任务。
- **项目记忆**：`trellis mem` 检索项目文档和各平台的历史会话，新会话可以找回之前的决定。
- **多平台**：同一套 `.trellis/` 结构可用于 Claude Code、Codex、Cursor、OpenCode、Pi 等 22 个 AI 编程工具。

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

## 日常使用

1. **直接说需求。** 单处文案、局部修正这类小改动，AI 直接改并验证，不建任务。
2. **复杂需求自动建任务。** AI 在 `.trellis/tasks/` 下写 `prd.md`，需要时再写 `design.md` 和 `implement.md`，写完请你审阅后才开工。
3. **实现与检查。** 实现在主会话完成，按规范跑 lint、类型检查和测试；检查时逐条对照 `prd.md` 的验收标准，列出已满足和未满足的项及证据。
4. **收尾。** 运行 finish-work（Claude Code 为 `/trellis:finish-work`，Pi 为 `/trellis-finish-work`）。本次归档了任务时才写工作日志；做出了新的规则约定时，AI 用 update-spec 直接修改对应规范。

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
