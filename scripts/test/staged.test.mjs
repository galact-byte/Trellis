import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fixture } from "./fixture.mjs";

test("纯文档提交及双包版本提交不调用 pnpm，检查暂存内容而非工作树", (t) => {
  const { git, write, file, env, commit, enable } = fixture(t);
  enable("post-commit");
  for (let i = 1; i <= 3; i++) {
    write("README.md", `文档 ${i}\n`);
    const start = Date.now();
    commit();
    t.diagnostic(`README ${Date.now() - start}ms`);
    for (const pkg of ["cli", "core"]) {
      const target = `packages/${pkg}/package.json`;
      const json = JSON.parse(fs.readFileSync(file(target)));
      write(target, JSON.stringify({ ...json, version: `1.0.${i}` }) + "\n");
    }
    write("CHANGELOG.md", `## 1.0.${i}（发布）\n\n说明\n`);
    const before = Date.now();
    commit();
    t.diagnostic(`version ${Date.now() - before}ms`);
  }
  assert.equal(fs.existsSync(env.TRACE), false);
  assert.equal(fs.existsSync(file(".git/trellis-checks")), false);
  write("README.md", "bad  \n");
  git("add", ".");
  write("README.md", "good\n");
  assert.throws(() => git("commit", "-qm", "bad"), /whitespace|空白/);
  git("add", ".");
  git("commit", "-qm", "ok");
  write(
    "packages/core/package.json",
    '{"version":"1.0.4","name":"@galact-byte/trellis-core","dependencies":{}}\n',
  );
  assert.throws(commit, /版本/);
});

test("Python 暂存语法错误会阻止提交，中文带空格文件名不拆词", (t) => {
  const { write, commit } = fixture(t);
  write("tools/错 误.py", "if :\n");
  assert.throws(commit, /SyntaxError/);
});

test("模板、删除、脚本和未知路径不能按文案跳过；跨模块合并检查", async () => {
  const { plan, riskOf } = await import("../checks/plan.mjs");
  assert.equal(plan(["README.md"]).full, false);
  assert.equal(
    plan(["README.md", "packages/cli/src/templates/a.md"]).full,
    true,
  );
  assert.equal(plan(["foo.yaml"]).full, true);
  assert.equal(plan(["packages/cli/package.json"]).full, true);
  assert.equal(plan(["packages/cli/src/utils/a.ts"], "HIGH").full, true);
  assert.equal(
    plan(["packages/core/src/a.ts", "packages/cli/test/a.test.ts"]).full,
    true,
  );
  assert.deepEqual(plan(["packages/core/test/a.test.ts"]).tests.core, [
    "test/a.test.ts",
  ]);
  assert.equal(riskOf("Risk level: HIGH\n"), "HIGH");
  assert.equal(riskOf("风险等级：CRITICAL\n"), "CRITICAL");
  assert.equal(riskOf("LOW"), "UNKNOWN");
  assert.equal(
    riskOf("PARTIAL RESULT: incomplete\nRisk level: LOW"),
    "UNKNOWN",
  );
  assert.equal(riskOf("风险等级：LOW\n列表已截断：部分符号未列出"), "UNKNOWN");
  assert.equal(riskOf("Risk level: HIGH\nLISTING CAPPED: ..."), "HIGH");
});

test("真实暂存 TS 关联失败会阻断；删除不调用已不存在路径的 ESLint，空提交不启动全量", (t) => {
  const { git, commit, write, file, env } = fixture(t);
  git("commit", "--allow-empty", "-qm", "empty");
  assert.equal(fs.existsSync(file(".git/trellis-checks")), false);
  const src = "packages/core/src/工具 名.ts";
  write(src, "export const answer = 42;\n");
  write(
    ".git/tools/pnpm",
    '#!/bin/sh\necho "$*" >> "$TRACE"\ncase "$*" in *related*) echo related-failed >&2; exit 2;; esac\n',
  );
  assert.throws(commit, /related-failed/);
  assert.match(fs.readFileSync(env.TRACE, "utf8"), /eslint src\/工具 名.ts/);
  write(".git/tools/pnpm", '#!/bin/sh\necho "$*" >> "$TRACE"\n');
  commit();
  const prior = fs.readFileSync(env.TRACE, "utf8");
  git("rm", "-q", src);
  commit();
  assert.equal(fs.readFileSync(env.TRACE, "utf8"), prior);
  assert.ok(
    fs.existsSync(
      file(
        `.git/trellis-checks/pending-${git("rev-parse", "HEAD^{tree}")}.json`,
      ),
    ),
  );
});

test("部分暂存时不把工作树测试当成暂存结果；钩子和测试模板不按普通文档处理", async (t) => {
  const { git, write, file, env } = fixture(t);
  write("packages/cli/test/templates/foo.test.ts", "bad()\n");
  git("add", ".");
  write("packages/cli/test/templates/foo.test.ts", "good()\n");
  git("commit", "-qm", "partial");
  assert.equal(fs.existsSync(env.TRACE), false);
  assert.ok(
    fs.existsSync(
      file(
        `.git/trellis-checks/pending-${git("rev-parse", "HEAD^{tree}")}.json`,
      ),
    ),
  );
  const { plan } = await import("../checks/plan.mjs");
  assert.ok(
    plan(["packages/cli/test/templates/foo.test.ts"]).tests.cli.includes(
      "test/templates/foo.test.ts",
    ),
  );
  assert.ok(
    plan([".claude/hooks/session-start.py"]).tests.cli.includes(
      "test/regression-hook-compat.test.ts",
    ),
  );
  assert.equal(
    plan(["packages/cli/test/simple.test.ts"], "UNKNOWN").full,
    true,
  );
});

test("后台任务在真实提交后运行，离线失败可见，运行期间只启动一次", async (t) => {
  const { run, git, write, file, enable, commit, env } = fixture(t);
  enable("post-commit");
  if (process.platform === "win32") {
    write(
      ".git/tools/console.py",
      `import ctypes as c
c.windll.kernel32.GetConsoleWindow.restype=c.c_void_p
hwnd=c.windll.kernel32.GetConsoleWindow()
print('hidden' if hwnd and not c.windll.user32.IsWindowVisible(c.c_void_p(hwnd)) else 'unattached-or-visible')
`,
    );
    env.CONSOLE_TEST = file(".git/tools/console.py");
    write(
      ".git/tools/pnpm",
      '#!/bin/sh\necho "$*" >> "$TRACE"\nif [ "$1" = test ]; then python "$CONSOLE_TEST" >> "$TRACE"; sleep 1; exit 9; fi\n',
    );
  }
  write("unknown 中文.md", "x\n");
  commit();
  const check = (...args) =>
    run(process.execPath, "scripts/checks/background.mjs", ...args);
  const sha = git("rev-parse", "HEAD");
  assert.match(check("status"), new RegExp(sha.slice(0, 8)));
  check("start");
  write("unknown 中文.md", "unstaged\n");
  const limit = Date.now() + 12000;
  while (Date.now() < limit && !check("status").includes("failed"))
    await new Promise((resolve) => setTimeout(resolve, 200));
  assert.match(check("status"), /failed/);
  const trace = fs.readFileSync(env.TRACE, "utf8").split(/\r?\n/);
  assert.equal(trace.filter((line) => line === "test").length, 1);
  if (process.platform === "win32")
    assert.ok(trace.includes("hidden"), trace.join(";"));
  assert.equal(fs.readFileSync(file("unknown 中文.md"), "utf8"), "unstaged\n");
});

test("中断与缺少离线依赖可见，恢复后只重试失败任务", async (t) => {
  const { git, run, write, file } = fixture(t);
  const check = (cmd) =>
    run(process.execPath, "scripts/checks/background.mjs", cmd);
  const key = "f".repeat(64);
  const dir = ".git/trellis-checks";
  const item = {
    key,
    sha: git("rev-parse", "HEAD"),
    start: Date.now(),
    pid: 2147483646,
    status: "running",
  };
  write(`${dir}/latest.json`, JSON.stringify({ key }));
  write(`${dir}/${key}.json`, JSON.stringify(item));
  assert.match(check("status"), /interrupted/);
  write(
    ".git/tools/pnpm",
    '#!/bin/sh\nif [ "$1" = install ]; then exit 3; fi\n',
  );
  check("start");
  const waitFor = async (status) => {
    const limit = Date.now() + 15000;
    while (Date.now() < limit) {
      const result = check("status");
      if (result.includes(status) && result.includes("队列：0")) return result;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.fail(check("status"));
  };
  assert.match(await waitFor("failed"), /离线准备锁定依赖 退出码 3/);
  write(".git/tools/pnpm", "#!/bin/sh\nexit 0\n");
  check("start");
  await waitFor("passed");
  assert.ok(fs.existsSync(file(`${dir}/${key}.json`)));
});

test("成功结果按提交树复用，内容变化时不复用；重命名与依赖改动不能走文档路径", async (t) => {
  const { write, run, file, git, commit, env } = fixture(t);
  write(".git/tools/pnpm", '#!/bin/sh\necho "$*" >> "$TRACE"\n');
  write("packages/cli/src/templates/custom.md", "template\n");
  commit();
  const check = (cmd) =>
    run(process.execPath, "scripts/checks/background.mjs", cmd);
  write(".git/trellis-checks/worker.json", JSON.stringify({ pid: 2147483646 }));
  check("start");
  const limit = Date.now() + 15000;
  while (Date.now() < limit && !check("status").includes("passed"))
    await new Promise((resolve) => setTimeout(resolve, 200));
  assert.match(check("status"), /最近心跳/);
  assert.match(check("start"), /复用/);
  assert.equal(
    fs
      .readdirSync(file(".git/trellis-checks"))
      .some((f) => f.startsWith("run-")),
    false,
  );
  assert.equal(
    fs
      .readFileSync(env.TRACE, "utf8")
      .split(/\r?\n/)
      .filter((line) => line === "test").length,
    1,
  );
  git("mv", "packages/cli/src/templates/custom.md", "CONTRIBUTING.md");
  commit();
  const pending = () =>
    fs.existsSync(
      file(
        `.git/trellis-checks/pending-${git("rev-parse", "HEAD^{tree}")}.json`,
      ),
    );
  assert.equal(pending(), true);
  const cli = JSON.parse(fs.readFileSync(file("packages/cli/package.json")));
  cli.scripts = { build: "echo build" };
  write("packages/cli/package.json", JSON.stringify(cli));
  commit();
  assert.equal(pending(), true);
});
