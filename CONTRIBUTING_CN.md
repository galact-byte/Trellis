# 贡献指南

感谢你对 Trellis 的关注！本文档提供参与项目贡献的指南。

## 贡献方式

### 报告 Bug

提交 Bug 前，请先查看 [已有 Issues](https://github.com/mindfold-ai/Trellis/issues) 避免重复。

报告 Bug 时请包含：
- Trellis 版本 (`trellis --version`)
- Node.js 版本 (`node --version`)
- 操作系统
- 复现步骤
- 预期行为 vs 实际行为
- 相关日志或截图

### 功能建议

欢迎提交功能请求！请开一个 Issue 并包含：
- 功能的清晰描述
- 使用场景 / 解决的问题
- 实现思路（可选）

### 改进文档

文档改进永远受欢迎：
- 修复错别字或表述不清的地方
- 添加示例
- 改进 README 或指南文档

### 贡献代码

欢迎以下类型的代码贡献：
- Bug 修复
- 新功能（请先在 Issue 中讨论）
- 性能优化
- 测试覆盖

## 开发环境设置

### 前置要求

- Node.js 18.0.0+
- pnpm
- Python 3（用于 hooks）
- Bash（用于脚本）

### 开始开发

1. **Fork 仓库** 到你的 GitHub 账号

2. **克隆你的 Fork**
   ```bash
   git clone https://github.com/YOUR_USERNAME/Trellis.git
   cd Trellis
   ```

3. **安装依赖**
   ```bash
   pnpm install
   ```

4. **构建项目**
   ```bash
   pnpm build
   ```

### 运行检查

```bash
# 在仓库根目录运行
pnpm lint
pnpm --filter @galact-byte/trellis lint:py
pnpm typecheck
pnpm check:staged    # 检查暂存内容；CLI 的 TS 源码会自动修复格式
pnpm check:status    # 查看提交号、阶段、耗时、心跳和日志路径
pnpm check:full      # 后台验证当前 HEAD，不包含尚未提交的修改
pnpm test:checks     # 验证提交钩子和发布流程
```

只改根目录的 README、贡献指南或更新日志时，提交前检查新增空白和更新日志标题。只调整双包版本时还会校验版本号、依赖和对应的发布说明。工作流、Skill 和模板里的 Markdown 不按普通文档处理。

代码提交会按路径选择语法检查和关联测试。改动风险高、关联覆盖不确定或工作树与暂存内容不一致时，提交后还会在独立副本中构建并跑完整测试。Windows 后台验证需要 `python` 和 Git Bash。`queued`、`running`、`interrupted` 都不表示通过。

若离线准备失败，请根据日志检查本地 `marketplace` 是否有指定提交、pnpm 缓存是否已具备锁文件对应的依赖，补齐后运行 `pnpm check:full`。同一环境和提交树已通过时会复用结果。需要直接验证工作树时，在前台运行 `pnpm build && pnpm test`。

## 项目结构

```
Trellis/
├── src/                    # TypeScript 源代码
│   ├── cli/                # CLI 入口
│   ├── commands/           # CLI 命令 (init, update)
│   ├── configurators/      # 模板应用逻辑
│   ├── templates/          # 安装到用户项目的模板 ←
│   └── utils/              # 工具函数
├── .claude/                # Claude Code 配置（项目自用）←
│   ├── agents/             # Agent 定义
│   ├── commands/           # 斜杠命令
│   └── hooks/              # Python Hook 脚本
├── .trellis/               # Trellis 工作流（项目自用）←
│   ├── scripts/            # Bash 脚本
│   └── spec/               # Spec 文件模板
└── docs/                   # 文档
```

> **重要：** 修改 `.claude/`、`.trellis/` 或 `.cursor/` 时，请检查是否需要同步更新 `src/templates/`。项目使用自己的配置文件，但模板才是安装到用户项目的内容。

## 提交规范

我们使用 [Conventional Commits](https://www.conventionalcommits.org/)：

```
type(scope): description
```

**类型：**
- `feat` - 新功能
- `fix` - Bug 修复
- `docs` - 文档变更
- `refactor` - 代码重构
- `test` - 添加或更新测试
- `chore` - 维护任务

**示例：**
```
feat(cli): add --dry-run flag to init command
fix(hooks): resolve context injection for nested tasks
docs(readme): update quick start instructions
```

## Pull Request 流程

1. **从 `main` 创建分支**
   ```bash
   git checkout -b feat/your-feature-name
   ```

2. **进行修改**，遵循提交规范

3. **确保检查通过**
   ```bash
   pnpm lint && pnpm typecheck
   ```

4. **推送到你的 Fork**
   ```bash
   git push origin feat/your-feature-name
   ```

5. **向 `main` 分支发起 Pull Request**
   - 提供清晰的变更描述
   - 关联相关 Issue
   - UI 变更请附截图

6. **根据反馈进行修改**

## 感谢

每一份贡献都让 Trellis 变得更好。感谢你的付出！
