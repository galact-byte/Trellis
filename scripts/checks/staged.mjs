import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { cleanEnv, git, pnpmArgs, read, save, stateDir } from "./common.mjs";
import { manifests, plan, requireNotes, riskOf } from "./plan.mjs";

function diff() {
  // 禁止重命名合并，旧路径和新路径都要参与判定。
  const fields = git("diff", "--cached", "--raw", "--no-renames", "-z").split(
    "\0",
  );
  const rows = [];
  for (let i = 0; i < fields.length - 1; i += 2) {
    const [before, after, , , kind] = fields[i].slice(1).split(" ");
    rows.push({
      file: fields[i + 1],
      removed: kind === "D",
      regular: after === "100644" && (before === after || kind === "A"),
    });
  }
  return rows;
}
const staged = (file) => git("show", `:${file}`);
function versionOnly(rows) {
  const changes = rows.filter((r) => manifests.includes(r.file));
  if (!changes.length || changes.some((r) => !r.regular)) return false;
  const packages = new Map(
    manifests.map((file) => [file, JSON.parse(staged(file))]),
  );
  const [cli, core] = packages.values();
  if (
    cli.version !== core.version ||
    !/^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/.test(cli.version)
  )
    throw Error("双包版本不一致或格式错误");
  if (
    !changes.every(({ file }) => {
      const old = JSON.parse(git("show", `HEAD:${file}`));
      const next = packages.get(file);
      return (
        old.version !== next.version &&
        isDeepStrictEqual({ ...old, version: next.version }, next)
      );
    })
  )
    return false;
  if (cli.dependencies?.["@galact-byte/trellis-core"] !== "workspace:*")
    throw Error("CLI 对 Core 的依赖不正确");
  requireNotes(staged("CHANGELOG.md"), cli.version);
  return true;
}
function risk() {
  const meta = ".gitnexus/meta.json";
  if (!fs.existsSync(meta)) return "UNKNOWN";
  try {
    if (read(meta)?.lastCommit !== git("rev-parse", "HEAD")) return "UNKNOWN";
    const result = spawnSync(
      "sh",
      ["-c", "exec gitnexus detect-changes --scope staged"],
      { encoding: "utf8", timeout: 3500, windowsHide: true },
    );
    if (result.status === 0)
      return riskOf(`${result.stdout}\n${result.stderr}`);
  } catch {
    /* 无有效索引时不缩小覆盖范围。 */
  }
  return "UNKNOWN";
}
function pnpm(args, env = process.env) {
  const command = ["sh", ...pnpmArgs(args)];
  if (process.platform === "win32")
    command.unshift("python", "scripts/checks/hidden-console.py", "wait");
  execFileSync(command[0], command.slice(1), {
    env,
    stdio: "inherit",
    windowsHide: true,
  });
}
function main() {
  const dir = stateDir();
  const last = read(path.join(dir, "latest.json"));
  if (last && read(path.join(dir, `${last.key}.json`))?.status === "failed")
    console.warn("上次后台全量失败，详见 pnpm check:status");
  let rows = diff();
  if (
    rows.some((r) => /^packages\/cli\/src\/.+\.ts$/.test(r.file) && !r.removed)
  ) {
    pnpm(["lint-staged"]);
    rows = diff();
  }
  execFileSync("git", ["diff", "--cached", "--check"], {
    stdio: "inherit",
    windowsHide: true,
  });
  const version = versionOnly(rows);
  const files = rows
    .map((r) => r.file)
    .filter((f) => !version || !manifests.includes(f));
  if (
    files.includes("CHANGELOG.md") &&
    !rows.find((r) => r.file === "CHANGELOG.md").removed &&
    !/^## \d+\.\d+\.\d+/m.test(staged("CHANGELOG.md"))
  )
    throw Error("更新日志缺少版本标题");
  const level = files.some((f) => /\.(ts|py|m?js)$/.test(f))
    ? risk()
    : "UNKNOWN";
  const task = plan(files, level);
  const deleted = new Set(rows.filter((r) => r.removed).map((r) => r.file));
  if (rows.some((r) => !r.regular)) task.full = true;
  // 删除仍扩大验证范围，但不能将已经不存在的文件作为命令行输入。
  task.lint = task.lint.filter((f) => !deleted.has(`packages/core/${f}`));
  for (const pkg of ["core", "cli"]) {
    task.related[pkg] = task.related[pkg].filter(
      (f) => !deleted.has(`packages/${pkg}/${f}`),
    );
  }
  for (const file of task.python) {
    if (rows.some((r) => r.file === file && r.removed)) continue;
    execFileSync(
      process.platform === "win32" ? "python" : "python3",
      [
        "-c",
        'import sys; compile(sys.stdin.buffer.read(),sys.argv[1],"exec")',
        file,
      ],
      {
        windowsHide: true,
        input: execFileSync("git", ["show", `:${file}`], { windowsHide: true }),
        stdio: ["pipe", "inherit", "inherit"],
      },
    );
  }
  const active = ["cli", "core"].filter(
    (pkg) => task.tests[pkg].length || task.related[pkg].length,
  );
  if (active.length) {
    const env = cleanEnv();
    const run = (...args) => pnpm(args, env);
    const dirtyWorktree =
      git(
        "diff",
        "--name-only",
        "--",
        "packages",
        "package.json",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        "marketplace",
        "scripts",
        "pyrightconfig.json",
        ".trellis/scripts",
      ) ||
      git(
        "ls-files",
        "--others",
        "--exclude-standard",
        "--",
        "packages",
        "scripts",
        ".trellis/scripts",
      );
    if (dirtyWorktree) {
      console.warn("工作树与暂存区不同，关联测试转入独立提交快照");
      task.full = true;
    } else {
      if (task.lint.length)
        run("-C", "packages/core", "exec", "eslint", ...task.lint);
      if (
        active.includes("cli") &&
        (active.includes("core") ||
          !fs.existsSync("packages/core/dist/index.js")) &&
        fs.existsSync("packages/core/src/index.ts")
      )
        run("build:core");
      for (const pkg of active) {
        const vitest = (...args) =>
          run("-C", `packages/${pkg}`, "exec", "vitest", ...args);
        const heavy =
          /(?:\.integration|\/regression|\/platforms|\/recall)\.test\.ts$/;
        const light = task.tests[pkg].filter(
          (f) => !heavy.test(f) && fs.existsSync(`packages/${pkg}/${f}`),
        );
        if (light.length !== task.tests[pkg].length) task.full = true;
        if (light.length) {
          console.log(`${pkg} 定向测试：${light.join(", ")}`);
          vitest("run", ...light);
        }
        if (task.related[pkg].length) {
          console.log(
            `${pkg} 静态关联：${task.related[pkg].join(", ")}；动态导入及零匹配由后台全量覆盖`,
          );
          vitest(
            "related",
            "--run",
            "--passWithNoTests",
            "--exclude",
            "**/*.integration.test.ts",
            "--exclude",
            "**/{regression,platforms,recall}.test.ts",
            ...task.related[pkg],
          );
          // related 只能分析静态导入；无匹配和动态加载仍由提交后的完整快照覆盖。
          task.full = true;
        }
      }
    }
  }
  if (task.full) {
    const tree = git("write-tree");
    save(path.join(dir, `pending-${tree}.json`), { tree });
    console.log("后台套件：固定提交构建 + Core、CLI 全量测试");
  }
  console.log(
    task.full
      ? `关联检查结束，提交后后台全量（GitNexus: ${level}）`
      : "暂存检查通过",
  );
}
try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
