# 执行与验证

Spec review: .trellis/spec/cli/backend/platform-integration.md；按宿主实际能力识别会话。7c03883f，七个钩子、22 平台双会话模拟与 Pi Bash 验证见 CHANGES.md 12-24、12-25。

1. 核对 GitNexus 读写两端影响范围和脚本约定；在 regression.test.ts 的平台注册驱动套件中加入 create → current 失败测试，另测带空格、中文、Windows 启动器、参数不同、身份冲突和 --no-start。
2. 同步扩展钩子和读取端，验证不误认相邻命令；保留 start/current/finish、旧票据和已有绑定行为。更新相关规范和变更记录。
3. 复跑七平台及 Grok 回归，运行 pnpm test、lint、typecheck、build，编译 Python 模板，隔离初始化及 update --dry-run，检查 git diff --check 和工作区。仅在隔离目录操作测试数据。
