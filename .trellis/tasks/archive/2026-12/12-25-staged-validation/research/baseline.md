# 提交及发布检查基线

- 本机 Git 的 `core.hooksPath` 为 `.husky/_`。`.husky/pre-commit` 依次执行 lint-staged、更新 marketplace、清理 Git 环境变量、根目录 `pnpm test`，不区分路径。`.lintstagedrc` 只匹配 CLI 的 TS 源码。根 `package.json` 串行跑 Core 和 CLI；两包 Vitest 在 Windows 都设 `maxWorkers: 1`，不是在同一个线程内完成所有工作。
- 本机 0.11.2 历史日志 `issue2.gbsqGT/test.log`：Core 85.85 s，CLI 1257.41 s，合计 1343.26 s。CLI 有两项文件失败，这是耗时参考，不是 0.12.0 成功基线。
- `packages/cli/scripts/release.js:138-158` 从 CLI 目录分别跑 Core 和 CLI，随后最多两次提交并推送分支与全部标签。两条显式测试不是两次 Core；重复来自提交钩子。`ci.yml` 仅 main 的指定路径与面向 main 的 PR 自动触发；Ubuntu 全量，Windows/macOS 跑三组平台测试。`publish.yml` 另跑 Ubuntu 全量，不要求先有同一 SHA 的三平台结果。
- 直接查询 GitHub Checks annotations，三个 macOS 作业 [159362482089](https://github.com/galact-byte/Trellis/actions/runs/51562968089/job/159362482089)、[159833431379](https://github.com/galact-byte/Trellis/actions/runs/51644585116/job/159833431379)、[160110071725](https://github.com/galact-byte/Trellis/actions/runs/51790366319/job/160110071725) 均报告 `The job was not acquired by Runner of type hosted even after multiple attempts`，并提示 macOS arm64 容量紧张。未获得 runner 不等于通过，也不能把所有 cancelled 归为容量问题。`gh run rerun --help` 支持针对 `jobs[].databaseId` 的 `--job`，需核对实际重跑结果。
- 本机 GitNexus 1.6.12 支持 `detect-changes --scope staged`，本次 `status` 所在命令在 14 秒超时，仅输出版本。不能在文档路径引入索引查询，不能用自然语言猜风险，不能在钩子里自动安装或重建索引。
