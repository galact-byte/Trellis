import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { cleanEnv, git, read, save, stateDir } from "./common.mjs";
import { verify } from "./snapshot.mjs";

const dir = stateDir();
const latest = path.join(dir, "latest.json");
const lock = path.join(dir, "worker.json");
const state = (key) => path.join(dir, `${key}.json`);
const log = (key) => path.join(dir, `${key}.log`);
const ticket = (key) => path.join(dir, `${key}.queue`);
function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== "ESRCH";
  }
}
function show(item) {
  const elapsed = Math.floor(((item.end || Date.now()) - item.start) / 1000);
  const interrupted = item.status === "running" && !alive(item.pid);
  console.log(
    `${item.sha.slice(0, 12)} ${interrupted ? "interrupted" : item.status} ${elapsed}s ${item.phase || ""} ${item.progress || ""}`,
  );
  console.log(`日志：${log(item.key)}${item.error ? `\n${item.error}` : ""}`);
}
function enqueue(post) {
  if (
    post &&
    (!fs.existsSync(dir) ||
      !fs.readdirSync(dir).some((name) => name.startsWith("pending-")))
  )
    return;
  const [sha, tree] = git("rev-parse", "HEAD", "HEAD^{tree}").split(/\r?\n/);
  const pending = path.join(dir, `pending-${tree}.json`);
  if (post && !fs.existsSync(pending)) return;
  const env = cleanEnv();
  // Git 和 pnpm 会改变 PATH，比较实际解释器而非启动器注入的搜索目录。
  const python = spawnSync(
    process.platform === "win32" ? "python" : "python3",
    ["-c", "import sys; print(sys.executable, sys.version)"],
    { env, encoding: "utf8", timeout: 2000, windowsHide: true },
  );
  const runtime =
    python.status === 0 ? python.stdout.trim() : `unknown-${process.pid}`;
  const input = [
    tree,
    process.platform,
    process.arch,
    process.execPath,
    process.version,
    runtime,
    git("--version"),
    env.NODE_OPTIONS,
    env.PYTHON,
    env.PYTHONPATH,
  ];
  const key = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const existing = read(state(key));
  save(latest, { key });
  if (
    existing?.status === "passed" ||
    (existing?.status === "running" && alive(existing.pid))
  ) {
    console.log("复用同一快照的验证");
    show(existing);
  } else {
    const item = { key, sha, start: Date.now(), status: "queued" };
    const tmp = `${ticket(key)}.${process.pid}`;
    save(tmp, item);
    try {
      fs.linkSync(tmp, ticket(key));
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    } finally {
      fs.unlinkSync(tmp);
    }
    // 先入队再看锁；运行中的 worker 释放锁后会复查剩余队列。
    if (!alive(read(lock)?.pid)) launch(env);
    console.log(`已排入后台全量 ${sha.slice(0, 12)}，查看：pnpm check:status`);
  }
  if (post) fs.unlinkSync(pending);
}
function launch(env) {
  const fd = fs.openSync(path.join(dir, "worker.log"), "a");
  const args = [fileURLToPath(import.meta.url), "worker"];
  const stdio = ["ignore", fd, fd];
  try {
    if (process.platform === "win32") {
      const hiddenHelper = path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "hidden-console.py",
      );
      const result = spawnSync(
        "python",
        [hiddenHelper, "detach", process.execPath, ...args],
        { env, stdio, windowsHide: true },
      );
      if (result.status !== 0)
        throw result.error ?? Error("无法启动隐藏控制台，请检查 worker.log");
    } else {
      spawn(process.execPath, args, { env, detached: true, stdio }).unref();
    }
  } finally {
    fs.closeSync(fd);
  }
}
function acquire() {
  const owner = read(lock);
  if (owner && alive(owner.pid)) return false;
  if (owner) {
    const stale = `${lock}.stale.${process.pid}.${Date.now()}`;
    try {
      fs.renameSync(lock, stale);
      fs.unlinkSync(stale);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  const tmp = `${lock}.${process.pid}`;
  save(tmp, { pid: process.pid });
  try {
    fs.linkSync(tmp, lock);
    return true;
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    return false;
  } finally {
    fs.unlinkSync(tmp);
  }
}
const queued = () =>
  fs.readdirSync(dir).filter((f) => /^[a-f0-9]{64}\.queue$/.test(f));
async function work() {
  do {
    if (!acquire()) return;
    try {
      for (const name of queued()) {
        const file = path.join(dir, name);
        const item = read(file);
        if (
          !item ||
          name !== `${item.key}.queue` ||
          !/^[a-f0-9]{40,64}$/.test(item.sha)
        )
          throw Error("无效的快照任务");
        const prior = read(state(item.key));
        if (prior?.status === "passed") {
          fs.unlinkSync(file);
          continue;
        }
        Object.assign(item, {
          pid: process.pid,
          status: "running",
          start: Date.now(),
        });
        const update = (patch) =>
          save(
            state(item.key),
            Object.assign(item, patch, { heartbeat: Date.now() }),
          );
        update({ phase: "创建快照" });
        const timer = setInterval(() => update({}), 10000);
        try {
          await verify(item.sha, dir, log(item.key), update);
          update({ status: "passed", end: Date.now() });
        } catch (error) {
          update({ status: "failed", end: Date.now(), error: error.message });
        } finally {
          clearInterval(timer);
        }
        fs.unlinkSync(file);
      }
    } finally {
      fs.unlinkSync(lock);
    }
  } while (queued().length);
}
const command = process.argv[2];
if (command === "worker") await work();
else if (command === "post" || command === "start") enqueue(command === "post");
else if (command === "status") {
  const last = read(latest);
  if (!last) console.log("尚无后台任务");
  else {
    const current = read(state(last.key));
    const waiting = read(ticket(last.key));
    const item = current?.status === "running" ? current : (waiting ?? current);
    if (item) show(item);
    else console.warn("没有找到对应的任务记录，请用 pnpm check:full 重试");
    if (current?.heartbeat)
      console.log(`最近心跳：${new Date(current.heartbeat).toLocaleString()}`);
    const active = queued();
    for (const name of active) {
      const key = name.split(".")[0];
      if (key !== last.key) {
        const other = read(state(key)) ?? read(path.join(dir, name));
        if (other) show(other);
      }
    }
    console.log(`队列：${active.length}（含运行中）`);
  }
} else throw Error("请指定 start 或 status");
