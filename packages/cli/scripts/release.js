#!/usr/bin/env node
/**
 * Release orchestrator for the CLI + core pair.
 *
 * This keeps package.json as a thin command table while the release sequence
 * stays in one place:
 *   manifest/docs guards -> synchronized bump -> version commit -> push branch
 *   resume -> verify the same commit in CI -> push only its version tag
 */
import { execFileSync, execSync } from "node:child_process";
import { pushVerifiedTag } from "../../../scripts/checks/release-ci.mjs";
import { requireNotes } from "../../../scripts/checks/plan.mjs";
import { computeNext } from "./bump-versions.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_DIR = path.resolve(__dirname, "..");

const RELEASE_TYPES = new Set([
  "patch",
  "minor",
  "major",
  "beta",
  "rc",
  "promote",
]);

function fail(message) {
  console.error(`x ${message}`);
  process.exit(1);
}

function run(command, options = {}) {
  execSync(command, {
    cwd: options.cwd ?? CLI_DIR,
    env: process.env,
    stdio: options.capture ? ["pipe", "pipe", "pipe"] : "inherit",
    encoding: "utf-8",
  });
}

function output(command, options = {}) {
  return execSync(command, {
    cwd: options.cwd ?? CLI_DIR,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
    encoding: "utf-8",
  }).trim();
}

const git = (...args) =>
  execFileSync("git", args, {
    cwd: CLI_DIR,
    encoding: "utf8",
    windowsHide: true,
  }).trim();

function docsGuard(type) {
  if (type === "beta" || type === "rc" || type === "promote") {
    run(`node scripts/check-docs-changelog.js --type ${type}`);
  }
}

const PRERELEASE_TYPES = new Set(["beta", "rc"]);

function currentBranch() {
  return output("git rev-parse --abbrev-ref HEAD");
}

/**
 * Refuse to release from a branch whose name does not match the release type.
 *
 * Both push forms used here are silent when the branch is wrong, which is why
 * this runs before any commit or tag:
 *
 * - Stable pushed `main`, meaning the *local main ref*. Releasing from any
 *   other branch pushed an unchanged `main` while still publishing the tag —
 *   the tag exists, the code never lands.
 * - Prerelease pushed `HEAD`, which git resolves to a remote branch of the
 *   same name. Releasing from a sync or topic branch created that branch on
 *   the remote and left the real release line without its version bump, so
 *   the next release from it computed the wrong next version. Hit for real on
 *   v0.7.0-beta.2, released from `sync/v0.7-beta-0.6.13`.
 */
function assertBranchMatchesType(type, branch) {
  if (branch === "HEAD") {
    fail("detached HEAD: check out the release branch before releasing");
  }
  if (PRERELEASE_TYPES.has(type)) {
    if (branch === "main") {
      fail(`${type} releases do not come from main (on "${branch}")`);
    }
    return;
  }
  if (branch !== "main") {
    fail(
      `${type} releases come from main, not "${branch}". ` +
        `Merge this branch into main first, or use release:beta / release:rc.`,
    );
  }
}

function assertPushLanded(branch, sha) {
  const ref = `refs/heads/${branch}`;
  if (git("ls-remote", "--refs", "origin", ref) !== `${sha}\t${ref}`) {
    fail(`远端 ${ref} 未指向版本提交 ${sha}，请核对后再继续。`);
  }
}

function main() {
  const [type = "patch"] = process.argv.slice(2);
  const branch = currentBranch();
  if (type === "resume") {
    const version = JSON.parse(
      git("show", "HEAD:packages/cli/package.json"),
    ).version;
    if (git("log", "-1", "--format=%s") !== version) {
      fail("请回到准备阶段生成的版本提交再续发。");
    }
    assertBranchMatchesType(
      /-(beta|rc)\./.exec(version)?.[1] ?? "stable",
      branch,
    );
    pushVerifiedTag(CLI_DIR, version, branch);
    return;
  }
  if (!RELEASE_TYPES.has(type)) {
    fail(`usage: release.js <patch|minor|major|beta|rc|promote|resume>`);
  }

  assertBranchMatchesType(type, branch);
  console.log(`releasing ${type} from branch "${branch}"`);

  run("node scripts/check-manifest-continuity.js");
  docsGuard(type);
  // 只收录已确认的版本字段，避免把本地任务、打包副本或其他暂存内容推到远端。
  if (
    git("diff", "--cached", "--name-only") ||
    git(
      "diff",
      "--name-only",
      "--",
      ":/",
      ":(exclude,top).trellis",
      ":(exclude,top)docs-site",
      ":(exclude,top)marketplace",
    )
  ) {
    fail("请先单独提交发布内容与 CHANGELOG.md，并清空暂存区。");
  }

  const current = JSON.parse(
    git("show", "HEAD:packages/cli/package.json"),
  ).version;
  requireNotes(git("show", "HEAD:CHANGELOG.md"), computeNext(current, type));
  const version = output(`node scripts/bump-versions.js ${type}`);
  run("node scripts/release-preflight.js check-versions");
  git("add", "package.json", "../core/package.json");
  git("commit", "-m", version);
  const sha = git("rev-parse", "HEAD");
  git("push", "--no-follow-tags", "origin", `${sha}:refs/heads/${branch}`);
  assertPushLanded(branch, sha);
  console.log(
    `分支已推送：${sha}。如未触发 CI，请在该分支手动运行 ci.yml。检查结束后运行 pnpm release:resume。`,
  );
}

main();
