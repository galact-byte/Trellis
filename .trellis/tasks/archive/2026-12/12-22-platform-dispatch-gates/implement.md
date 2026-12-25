# 实施顺序

1. 核对清单与 0.11.1 基线，记录 Cursor 在途改动。修改既有符号前执行 GitNexus upstream impact。
2. 先调整共用工作流及其测试：同一句确认分别配合明确派发、未提派发、仅讨论规则、可选项、旧方案、跨会话、用户撤销及 inline；验证授权范围和主会话默认行为。再核对各宿主可用证据。
3. P0 先验证生成配置能匹配真实派发工具，再测共享 Hook。补原生、自定义、Trellis 角色及非派发工具反例，先红后绿。
4. P1 核查插件、启动事件与实际可否取消；P2 逐个平台核查公开协议和已安装版本。按证据逐个接入，记录不支持或尚未证实的能力。
5. 通过生成配置运行 Hook 进程、插件测试、跨会话与并发占用测试。执行 pnpm --dir packages/cli typecheck、pnpm --dir packages/cli build、pnpm --dir packages/cli test、git diff --check。检查临时项目 init/update、备份与自定义配置保留。
6. 核对工作流与实现，回归 Pi、OMP、Cursor；区分宿主实测与协议输入测试。未获另行授权不提交、推送或发布。
