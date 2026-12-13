# 实施顺序

1. GitNexus impact 与调用点复查。隔离临时用户目录，先用真实故障窗口和旧日志建立失败测试，再修改事务与恢复逻辑，验证重复执行及冲突后保全。
2. 复现 GNU tar 盘符错误与带空格路径，修改后用两种 tar 跑 release-preflight.js verify-packed-cli，保留依赖错误的失败分支。
3. 复现宿主 Pi 环境与 python3 存根，修复测试入口，分别在原环境和隔离环境串行运行 Pi、OMP、Claude 钩子测试。
4. pnpm build、pnpm typecheck、pnpm lint、Core/CLI vitest run --maxWorkers=1、Python 模板编译、五平台初始化升级预检、git diff --check。更新规范和本地变更记录。失败时保留隔离证据，不用旧程序处理未完事务。
