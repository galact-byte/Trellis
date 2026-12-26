# Release Process

> Release, versioning, docs, and npm publishing rules for the Trellis monorepo.

---

## Overview

Trellis publishes two npm packages from one git tag:

| Package | Role | Published by |
|---|---|---|
| `@galact-byte/trellis` | 用户使用的 CLI | GitHub Actions |
| `@galact-byte/trellis-core` | CLI 与外部集成使用的核心 API | GitHub Actions |

The package pair is version-locked. Every published version must exist for both packages with the exact same version and npm dist-tag.

---

## CI-only publishing

Official npm publishing must happen through `.github/workflows/publish.yml`.

Do not run `npm publish` or `pnpm publish` locally for official Trellis packages. Local machines may run `pnpm pack`, `release-preflight`, tests, lint, typecheck, and dry-run checks, but not package publication.

If a CI publish looks partial or inconsistent:

1. Inspect the GitHub Actions publish run.
2. Verify public npm visibility:
   ```bash
   npm view @galact-byte/trellis@<version> version dist-tags --json --registry=https://registry.npmjs.org/
   npm view @galact-byte/trellis-core@<version> version dist-tags --json --registry=https://registry.npmjs.org/
   ```
3. Fix the workflow or release scripts.
4. Re-run the CI path or move the tag after the fix when the same version is still the intended release artifact.

Do not compensate by publishing one missing package locally. That creates a release artifact without CI provenance and hides the workflow failure from the next release.

The publish workflow must verify both packages after publish with:

```bash
node packages/cli/scripts/release-preflight.js verify-npm --package all
```

---

## Version invariants

| Invariant | Rule |
|---|---|
| Shared version | `packages/cli/package.json` and `packages/core/package.json` must have the same `version`. |
| Shared tag | Git tag `v<version>` must match both package versions. |
| Shared npm dist-tag | `beta` for `-beta.N`, `rc` for `-rc.N`, `alpha` for `-alpha.N`, `latest` for GA. |
| Source dependency | CLI source depends on core with `workspace:*`. |
| 打包依赖 | CLI 发布包必须依赖相同精确版本的 `@galact-byte/trellis-core`。 |

`packages/cli/scripts/release-preflight.js` is the source of truth for these checks.

Required gates:

```bash
node packages/cli/scripts/release-preflight.js check-versions
node packages/cli/scripts/release-preflight.js verify-packed-cli
node packages/cli/scripts/release-preflight.js publish-plan
```

---

## Branch and release tracks

| Track | Branch pattern | Version pattern | npm tag | Notes |
|---|---|---|---|---|
| Stable | `main` | `X.Y.Z` | `latest` | Patch/minor/major GA releases. |
| Beta | `feat/vX.Y.Z-beta` or equivalent long-lived beta branch | `X.Y.Z-beta.N` | `beta` | Feature incubation. CLI and core both publish beta versions. |
| RC | release candidate branch or the stabilized beta branch | `X.Y.Z-rc.N` | `rc` | Pre-GA validation. CLI and core both publish rc versions. |
| GA promotion | stable release branch / `main` | `X.Y.Z` | `latest` | Promote the release candidate into the stable docs and latest npm tag. |

A new beta cycle starts from the current stable/release baseline and uses the next minor or major version, for example `0.6.0-beta.0` after `0.5.x`. It does not continue an older beta line after that line has moved to RC or GA.

Stable fixes normally flow from `main` to beta/rc by cherry-pick. Beta-only features do not flow back to `main` by cherry-pick; rewrite them as stable-ready commits when needed.

---

## Docs-site lifecycle

The docs-site root path holds the current stable docs. Beta and RC content live under `beta/` and `rc/`.

| Transition | Script | When |
|---|---|---|
| Start a new beta | `docs-site/scripts/docs-beta-start.sh` | Before the first `pnpm release:beta` for a new minor/major, for example `0.6.0-beta.0`. |
| Beta to RC | `docs-site/scripts/docs-beta-to-rc.sh` | Before the first `pnpm release:rc`, for example `0.6.0-rc.0`. |
| RC to GA | `docs-site/scripts/docs-promote.sh` | Before `pnpm release:promote`. |

Per-patch beta, RC, or GA releases do not run these lifecycle scripts. They add changelog MDX files, update `docs-site/docs.json`, commit the docs-site submodule first, then bump the submodule pointer in the main repo.

Full docs details live in `.trellis/spec/docs-site/docs/release-lifecycle.md`.

---

## Submodule commit ordering

When a release touches `docs-site` or `marketplace`, commit and push the submodule first, then commit the submodule pointer in the main repo.

Correct order:

```bash
cd docs-site
git add . && git commit -m "docs: changelog v<version>" && git push origin main

cd ..
git add docs-site
git commit -m "chore: bump docs-site for v<version>"
git push origin <branch>
```

`packages/cli/scripts/release.js` excludes `docs-site` and `marketplace` from its automatic pre-release staging so submodule pointer changes cannot be hidden inside a generic release commit.

### Contract: every modified submodule must be pushed before the version tag

The tag-triggered `publish.yml` CI runs `git submodule update --init --recursive` against the tagged commit. If **any** submodule pointer references a SHA that doesn't exist on the submodule's remote, CI fails at checkout with:

```
fatal: remote error: upload-pack: not our ref <SHA>
fatal: Fetched in submodule path '<name>', but it did not contain <SHA>. Direct fetching of that commit failed.
```

This is per-submodule. Pushing `docs-site` but forgetting `marketplace` (or vice versa) still fails. Verify all submodules before `pnpm release`:

```bash
git submodule foreach 'git fetch origin -q; sha=$(git rev-parse HEAD); \
  git merge-base --is-ancestor $sha origin/main \
    && echo "ok $name" || echo "FAIL $name $sha not on remote"'
```

### Don't: test submodule reachability with `ls-remote`

**Problem**:

```bash
git submodule foreach 'sha=$(git rev-parse HEAD); git ls-remote origin $sha | grep -q $sha && ...'
```

**Why it's bad**: `ls-remote` matches **ref names**, not commits. It finds a SHA
only when that SHA is itself a branch or tag tip. A submodule pointer at any
earlier commit on `main` — which is the normal case, since pointers are bumped
after the submodule moves on — reports `FAIL` while CI fetches it without
trouble. Observed 2026-08-06 while preparing v0.6.13: both submodules reported
`FAIL`, both were reachable.

A check that fails on healthy input is worse than no check. It trains you to
ignore it, which is how the v0.6.4 incident below happens a second time.

**Instead**: fetch, then ask whether the SHA is an ancestor of the remote branch
— that is the same question CI answers when it materialises the pointer.

Any `FAIL` line means: `cd <submodule> && git checkout -B main && git push origin main` before tagging. If the tag was already pushed when you discover the miss, recover by pushing the submodule then re-running the failed CI jobs (`gh run rerun <id> --failed`) — no new tag is needed.

> **Incident note (2026-06, v0.6.4).** `marketplace/workflows/native/workflow.md` was touched as a parity mirror for a bundled template edit, committed in-submodule, and pointer-bumped in the main repo — but the submodule itself was never pushed to its `origin/main`. `pnpm release` happily tagged `v0.6.4`; CI fetched the new tag, tried to materialise the marketplace pointer `680bcbb`, and died at checkout. Fix took two commands (`git -C marketplace push origin main` + `gh run rerun --failed`) but the failure mode is invisible from main-repo `git status` (the submodule is "clean" locally), which is exactly why the verify step above is mandatory and not advisory.

### 发布提交的暂存边界

先单独提交发布内容和根目录 `CHANGELOG.md`，保留形如 `## 1.2.3（日期）` 的唯一标题和非空正文。`release.js` 检查已有暂存内容和待发布的跟踪文件，拒绝带入无关修改。脚本仅从 `packages/cli` 运行 `git add package.json ../core/package.json`，不得自动收集未跟踪文件、`.trellis/`、`docs-site` 或 `marketplace`。

`.trellis/tasks/` is not gitignored, so a blanket `git add -A` sweeps in any
dirty in-progress task dirs, workspace journal drafts, and runtime artifacts
that happen to be present in the release session. Staging `.trellis/` is only
ever allowed through `common/safe_commit.py`'s precise allowlist (see the
"unscoped `.trellis` staging" bug class in `script-conventions.md`) — never
through a release-time blanket stage.

> **Incident note (2026-06, #303).** A `release.js` pre-release `git add -A`
> that excluded only `docs-site`/`marketplace` swept 6 unrelated in-progress
> community-governance task files into the pre-release commit twice
> (`5ee43ecc`, `ec123deb`). The maintainer had to `git rm --cached` three
> times (`d66405d9`, `81960120`, `3c3219cf`) before finally tracking the
> drafts to stop the bleed (`e83233c9`). The same staging-scope defect also
> lives in `add_session.py` (the #303 body) and in ad-hoc human/AI
> `git add -A`. This contract exists so the release route can never re-open
> that escape hatch. See `script-conventions.md` → "Absolute prohibition:
> never blanket-stage" for the full bug-class writeup.

---

## Manifest continuity across branches

Each release branch maintains its own `packages/cli/src/migrations/manifests/<version>.json`. The CLI update logic walks the manifest chain between `fromVersion` and `toVersion`, so every published version that a user can upgrade through must have a local manifest on the release branch.

When a stable patch manifest is missing from a beta branch:

```bash
git show main:packages/cli/src/migrations/manifests/<version>.json \
  > packages/cli/src/migrations/manifests/<version>.json
git add packages/cli/src/migrations/manifests/<version>.json
git commit -m "chore: restore manifest <version> from main"
```

Restore published manifests deliberately. Do not auto-merge whole manifest directories across release branches, because branch-specific manifests can mention files that do not exist on the other branch.

---

## Release command sequence

The root release scripts delegate to the CLI package:

```bash
pnpm release
pnpm release:beta
pnpm release:rc
pnpm release:promote
```

### 本地与远端验证契约

- **适用范围**：根目录 Husky 钩子处理日常提交；正式版、预发布、手工标签及 GitHub Release 发布必须取得同一提交的远端 CI 证据。`publish.yml` 的手动触发只演练。
- **入口**：`pnpm check:staged` 检查索引，`pnpm check:full` 在独立快照验证 HEAD，`pnpm check:status` 查看结果。`pnpm release` 或对应版本命令检查迁移连续性、预发布文档和版本说明，同步调整双包、校验并提交，仅推当前分支。`main` 用于正式版和转正，beta/rc 使用非 main 分支。
- **数据与状态**：按索引路径、文件模式和内容分级。仅明确列出的根目录说明及纯版本元数据走快速路径。TS 静态关联、Python 编译与模板回归失败阻断提交。GitNexus 只能扩大检查；重型套件、部分暂存和不确定覆盖交给后台。`.git/trellis-checks/` 按树和运行环境记录队列、心跳、日志与结果；同树包含锁文件和子模块指针。只复用成功结果或等待正在运行的同一任务。失败或中断后检查日志，补齐本地依赖和子模块再重试。
- **继续发布**：在原版本提交执行 `pnpm release:resume`，使用已认证的 `gh` 查看 `galact-byte/Trellis` 的 `ci.yml`。远端分支头、HEAD、双包版本和 CI 提交必须一致；只推 `v<version>`。若未自动触发，在 Actions 选择该分支手动运行 **CI**。推标签后，发布工作流再次核对提交，不信任本地缓存。
- **通过与例外**：Linux `build`、Windows 和 macOS 两个 `platform-hooks` 作业均成功为通过。唯一例外：macOS 为 `cancelled`、`runner_id=0`、机器名为空、步骤为空、创建到结束至少 900 秒，且检查注释明确报告托管机器未分配。标记“跳过（未验证）”，其余作业仍须成功。按提示可单独补跑 macOS；多次尝试取各作业最新记录。
- **失败处理**：PR、缺失证据、人工取消、实际超时、测试失败、访问 GitHub 出错均不能放行。修复后重查同一提交；误用 `pnpm release` 会再升版，续发应使用 `pnpm release:resume`。禁止用 `git push --tags` 一并推送其他标签。
- **必测**：`pnpm test:checks` 在临时仓库验证真实提交、后台重试、双包升版、精确推标签，并覆盖 899/900 秒边界、分支与 SHA 错位、部分重跑和手动演练。

---

## Publish workflow sequence

`.github/workflows/publish.yml` runs on `v*` tag push and GitHub Release publication. It is idempotent for reruns on the same tag.

Required order:

1. 实际发布运行 `node scripts/checks/release-ci.mjs`，再执行 `release-preflight check-versions --require-tag`。
2. 锁定安装依赖，检查 TypeScript、Python，构建后分别跑 Core、CLI 全量测试。
3. `release-preflight verify-packed-cli`，打包，生成 `publish-plan --github`，演练并校验产物。
4. 按缺失状态先发布 `@galact-byte/trellis-core`，再发布 `@galact-byte/trellis`。
5. `release-preflight verify-npm --package all`，标签推送触发时按 `CHANGELOG.md` 创建 GitHub Release。

Core publishes first because the CLI package depends on the exact core version in the packed artifact.

---

## Artifact verification for release-claimed assets

Any changelog, docs page, or marketplace entry that says a feature is "bundled",
"installed automatically", or "included with Trellis" must be verified against
the built package artifact, not only against the source tree.

Before tagging a release that adds or changes a bundled template, skill,
workflow, hook, script, or generated platform asset:

1. Run the CLI build.
2. Run `npm pack --dry-run --json` from `packages/cli/` and check the expected
   `dist/templates/**` paths are present.
3. Use the built binary (`node packages/cli/bin/trellis.js`) in a fresh temp
   git repository and run the user-facing command that should install the
   asset.
4. Check both the generated files and `.trellis/.template-hashes.json` for the
   expected paths.
5. Run `trellis update --dry-run` from the temp repository and confirm it
   reports the project is already up to date.

This gate is required when docs are updated before or separately from the code
branch that actually adds the distributable files. A source file existing on
another branch, in `marketplace/`, or in a docs submodule is not evidence that
the npm package contains it.

Example for a built-in multi-file skill:

```bash
pnpm --filter @galact-byte/trellis build

cd packages/cli
npm pack --dry-run --json | grep 'dist/templates/common/bundled-skills/<skill>/SKILL.md'
cd ../..

tmpdir=$(mktemp -d /tmp/trellis-release-smoke-XXXXXX)
printf '{"name":"trellis-smoke","version":"0.0.0"}\n' > "$tmpdir/package.json"
git -C "$tmpdir" init -q
(
  cd "$tmpdir"
  node /path/to/Trellis/packages/cli/bin/trellis.js init -u smoke --yes --claude --codex
  test -f .claude/skills/<skill>/SKILL.md
  test -f .agents/skills/<skill>/SKILL.md
  grep -q '<skill>' .trellis/.template-hashes.json
  node /path/to/Trellis/packages/cli/bin/trellis.js update --dry-run
)
```

---

## Pre-release checklist

- [ ] Worktree is clean except intentional release changes.
- [ ] Relevant coding specs have been read.
- [ ] Manifest exists for the target version.
- [ ] English and Chinese docs-site changelogs exist and match 1:1.
- [ ] `docs-site/docs.json` points to the new changelog.
- [ ] Submodule commits are pushed before main repo pointer commits.
- [ ] `node packages/cli/scripts/release-preflight.js check-versions` passes.
- [ ] `node packages/cli/scripts/release-preflight.js verify-packed-cli` passes.
- [ ] Release-claimed bundled assets are verified in `npm pack --dry-run --json` and a fresh temp-directory `trellis init` / `trellis update --dry-run` smoke test.
- [ ] `pnpm lint && pnpm typecheck && pnpm test` pass or the blocker is recorded.
- [ ] Breaking releases include `migrationGuide` and `aiInstructions` in the manifest.
- [ ] Official package publication is left to CI.

---

## Cross-references

- Core/CLI code ownership and package boundaries: `trellis-core-sdk.md`
- Manifest format and migration types: `migrations.md`
- Docs lifecycle: `.trellis/spec/docs-site/docs/release-lifecycle.md`
- Native dependency policy: `quality-guidelines.md`
