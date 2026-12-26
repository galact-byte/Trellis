import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { git, pnpmArgs } from "./common.mjs";

export async function verify(sha, dir, log, update) {
  const workspace = fs.mkdtempSync(path.join(dir, "run-"));
  const checkout = path.join(workspace, "src");
  const env = {
    ...process.env,
    HUSKY: "0",
    CI: "1",
    NO_COLOR: "1",
    GIT_TERMINAL_PROMPT: "0",
    COREPACK_ENABLE_NETWORK: "0",
  };
  delete env.FORCE_COLOR;
  // pnpm 不能继承外层仓库的 node_modules/.bin，尤其是 Windows 绝对路径 shim。
  env.PATH = env.PATH.split(path.delimiter)
    .filter((p) => !/node_modules[\\/]\.bin/i.test(p))
    .join(path.delimiter);
  const fd = fs.openSync(log, "a");
  async function run(phase, command, args, cwd = checkout) {
    fs.writeSync(fd, `\n${new Date().toISOString()} ${phase}\n`);
    update({ phase, progress: "" });
    await new Promise((resolve, reject) => {
      // 继承专用隐藏控制台；windowsHide 会让后代失去控制台并重新弹窗。
      const child = spawn(command, args, {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let files = 0;
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding("utf8");
        stream.on("data", (text) => {
          fs.writeSync(fd, text);
          for (const m of text
            .replace(/\x1b\[[0-9;]*m/g, "")
            .matchAll(/(test\/\S+\.test\.ts) \(/g)) {
            update({ progress: `已运行 ${++files} 个文件，最近：${m[1]}` });
          }
        });
      }
      child.once("error", reject);
      child.once("close", (code) =>
        code === 0 ? resolve() : reject(Error(`${phase} 退出码 ${code}`)),
      );
    });
  }
  async function clone(source, target, commit) {
    await run(
      "复制本地仓库",
      "git",
      [
        "clone",
        "--local",
        "--shared",
        "--no-checkout",
        "--quiet",
        source,
        target,
      ],
      workspace,
    );
    await run(
      "检出固定提交",
      "git",
      [
        "-c",
        "core.autocrlf=false",
        "-c",
        "core.hooksPath=.git/disabled-hooks",
        "checkout",
        "--quiet",
        "--detach",
        commit,
      ],
      target,
    );
  }
  try {
    const market = git("rev-parse", `${sha}:marketplace`);
    await clone(process.cwd(), checkout, sha);
    await clone(
      path.resolve("marketplace"),
      path.join(checkout, "marketplace"),
      market,
    );
    const store =
      fs.existsSync("node_modules/.modules.yaml") &&
      /^\s*"?storeDir"?:\s*(.+)$/m.exec(
        fs.readFileSync("node_modules/.modules.yaml", "utf8"),
      )?.[1];
    const storePath =
      store &&
      (store.startsWith('"')
        ? JSON.parse(store.replace(/,$/, ""))
        : store.trim());
    const flags =
      storePath && /[\\/]v\d+$/.test(storePath)
        ? ["--store-dir", path.dirname(storePath)]
        : [];
    await run(
      "离线准备锁定依赖",
      "sh",
      pnpmArgs([
        "install",
        "--offline",
        "--ignore-scripts",
        "--frozen-lockfile",
        ...flags,
      ]),
    );
    await run("构建", "sh", pnpmArgs(["build"]));
    await run("全量测试", "sh", pnpmArgs(["test"]));
  } finally {
    fs.closeSync(fd);
    fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 4 });
  }
}
