import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { fixture } from "./fixture.mjs";

const repo = "galact-byte/Trellis";
const sha = "a".repeat(40);
const reason =
  "The job was not acquired by Runner of type hosted even after multiple attempts";
function records() {
  const run = {
    id: 12,
    event: "push",
    head_branch: "main",
    head_sha: sha,
    status: "completed",
    conclusion: "failure",
    run_attempt: 1,
    head_repository: { full_name: repo },
  };
  const jobs = [
    "build",
    "platform-hooks (windows-latest)",
    "platform-hooks (macos-latest)",
  ].map((name, i) => ({
    id: i + 1,
    run_id: 12,
    run_attempt: 1,
    head_sha: sha,
    name,
    status: "completed",
    conclusion: "success",
  }));
  const mac = jobs[2];
  Object.assign(mac, {
    conclusion: "cancelled",
    runner_id: 0,
    runner_name: "",
    steps: [],
    created_at: "2026-12-25T13:11:46Z",
    completed_at: "2026-12-25T13:26:48Z",
    check_run_url: `https://api.github.com/repos/${repo}/check-runs/3`,
  });
  return { run, jobs, mac };
}

test("只豁免 15 分钟未分配机器的 macOS，人工取消、实际失败、证据缺失均阻止推标签", async () => {
  const { gate } = await import("../checks/release-ci.mjs");
  const { run, jobs, mac } = records();
  const validate = (overrides, annotations = [{ message: reason }]) =>
    gate(run, [...jobs.slice(0, 2), { ...mac, ...overrides }], annotations);
  assert.equal(validate({}), "mac-skipped");
  assert.equal(
    validate({ completed_at: "2026-12-25T13:26:46Z" }),
    "mac-skipped",
  );
  for (const patch of [
    { completed_at: "2026-12-25T13:26:45Z" },
    { created_at: null },
    { runner_id: 1 },
    { runner_name: "hosted" },
    { steps: [{}] },
    { steps: null },
    { conclusion: "timed_out" },
    { conclusion: "failure" },
    { status: "queued" },
    { head_sha: "old" },
  ])
    assert.throws(() => validate(patch));
  assert.throws(() => validate({}, []));
  assert.throws(() => validate({}, [{ message: "cancelled by user" }]));
  assert.throws(() => gate(run, jobs.slice(0, 2), []));
  assert.throws(() =>
    gate(
      run,
      [...jobs, { ...jobs[0], name: "extra", conclusion: "failure" }],
      [{ message: reason }],
    ),
  );
  jobs[1].conclusion = "failure";
  assert.throws(() => validate({}));
});

test("同一 SHA 的三平台完整成功与部分重跑；不使用 PR、旧提交、错误分支和旧成功结果", async () => {
  const { checkCI } = await import("../checks/release-ci.mjs");
  const { run, jobs, mac } = records();
  const runs = [run];
  const api = (route) => {
    if (route.startsWith(`repos/${repo}/actions/workflows/ci.yml/runs?`))
      return { workflow_runs: runs };
    if (route.startsWith(`repos/${repo}/actions/runs/12/jobs?`))
      return { jobs, total_count: jobs.length };
    if (route === `repos/${repo}/check-runs/3/annotations`)
      return [{ message: reason }];
    throw Error(route);
  };
  const check = (branch = "main") => checkCI(sha, branch, api);
  assert.equal(check(), "mac-skipped");
  for (const patch of [
    { event: "pull_request" },
    { head_sha: "old" },
    { status: "in_progress" },
    { head_repository: { full_name: "other/repo" } },
    { head_branch: "other" },
  ]) {
    runs[0] = { ...run, ...patch };
    assert.throws(() => check());
  }
  runs[0] = run;
  run.run_attempt = 2;
  assert.throws(() => check(), /作业清单不完整/);
  run.conclusion = "success";
  jobs.push({ ...mac, id: 4, run_attempt: 2, conclusion: "success" });
  assert.equal(check(), "passed");
  runs.unshift({ ...run, id: 13, status: "in_progress" });
  assert.throws(() => check());
  runs.shift();
  run.head_branch = "rc";
  run.event = "workflow_dispatch";
  assert.equal(check("rc"), "passed");
  jobs[3].conclusion = "failure";
  assert.throws(() => check("rc"));
});

test("正式标签走同 SHA 检查，手动发布仅演练；按分支补跑 CI", () => {
  const load = (name) =>
    fs.readFileSync(
      new URL(`../../.github/workflows/${name}.yml`, import.meta.url),
      "utf8",
    );
  const ci = load("ci");
  assert.match(ci, /workflow_dispatch:/);
  for (const path of ["scripts/**", ".husky/**"])
    assert.equal(ci.split(`'${path}'`).length, 3);
  assert.match(ci, /run: pnpm test:checks/);
  const publish = load("publish");
  assert.match(
    publish,
    /if: github.event_name != 'workflow_dispatch'[\s\S]*?GH_TOKEN: [^\n]+\n +run: node scripts\/checks\/release-ci.mjs/,
  );
  assert.ok(
    publish.indexOf("release-ci.mjs") <
      publish.indexOf("publish-plan --github"),
  );
  assert.match(
    publish,
    /needs: build\s+if: >-\s+github.event_name != 'workflow_dispatch'/,
  );
});

test("准备版本只推分支；续发必须对应原始版本提交，不依赖本机缓存", (t) => {
  const { run, git, file, write, env } = fixture(t);
  const script = "packages/cli/scripts/release.js";
  for (const name of ["release", "bump-versions", "release-preflight"]) {
    const fileName = `packages/cli/scripts/${name}.js`;
    write(
      fileName,
      fs.readFileSync(new URL(`../../${fileName}`, import.meta.url)),
    );
  }
  write("packages/cli/scripts/package.json", '{"type":"module"}');
  write("packages/cli/scripts/check-manifest-continuity.js", "");
  write("packages/cli/scripts/check-docs-changelog.js", "");
  write("CHANGELOG.md", "## 1.0.1（测试）\n\n说明\n");
  git("add", ".");
  git("commit", "-qm", "release fixtures");
  git("init", "--bare", "-q", file(".git/remote.git"));
  git("remote", "add", "origin", file(".git/remote.git"));
  assert.throws(
    () => run(process.execPath, script, "rc"),
    /do not come from main/,
  );
  run(process.execPath, script, "patch");
  assert.match(
    git("ls-remote", "origin", "refs/heads/main"),
    new RegExp(git("rev-parse", "HEAD")),
  );
  assert.equal(git("ls-remote", "--tags", "origin"), "");
  assert.equal(fs.existsSync(env.TRACE), false);
  assert.throws(
    () => run(process.execPath, script, "patch"),
    /缺少 1.0.2 版本说明/,
  );
  assert.equal(git("status", "--porcelain"), "");
  git("commit", "--allow-empty", "-qm", "moved");
  assert.throws(() => run(process.execPath, script, "resume"), /版本提交/);
});

test("版本脚本在 Windows 路径下实际更新两个包", (t) => {
  const { file, run, write } = fixture(t);
  write(
    "packages/cli/scripts/bump-versions.mjs",
    fs.readFileSync(
      new URL("../../packages/cli/scripts/bump-versions.js", import.meta.url),
    ),
  );
  assert.equal(
    run(process.execPath, "packages/cli/scripts/bump-versions.mjs", "patch"),
    "1.0.1",
  );
  for (const pkg of ["cli", "core"])
    assert.equal(
      JSON.parse(fs.readFileSync(file(`packages/${pkg}/package.json`))).version,
      "1.0.1",
    );
});

test("本地 bare 远端：验证失败不推送，成功只推当前版本，远端分支变化后不能续发", async (t) => {
  const { pushVerifiedTag } = await import("../checks/release-ci.mjs");
  const { cwd, git, file } = fixture(t);
  git("init", "--bare", "-q", file(".git/remote.git"));
  git("remote", "add", "origin", file(".git/remote.git"));
  git("push", "-q", "origin", "HEAD:main");
  git("tag", "unrelated");
  const publish = (verify) => pushVerifiedTag(cwd, "1.0.0", "main", verify);
  assert.throws(
    () =>
      publish(() => {
        throw Error("CI failed");
      }),
    /CI failed/,
  );
  assert.equal(git("tag", "-l", "v1*"), "");
  publish((id, branch) => {
    assert.equal(id, git("rev-parse", "HEAD"));
    assert.equal(branch, "main");
    return "passed";
  });
  assert.deepEqual(git("ls-remote", "--tags", "origin").split(/\s+/).slice(1), [
    "refs/tags/v1.0.0",
  ]);
  git("commit", "--allow-empty", "-qm", "moved");
  assert.throws(() => publish(() => "passed"), /远端/);
});
