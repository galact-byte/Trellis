import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { channelKill } from "../../src/commands/channel/kill.js";
import { channelRm } from "../../src/commands/channel/rm.js";
import { createChannel } from "../../src/commands/channel/create.js";
import {
  workerFile,
  eventsPath,
} from "../../src/commands/channel/store/paths.js";
import { pidAlive, sleep } from "../../src/commands/channel/runtime.js";

it.skipIf(process.platform !== "win32").each(["kill", "rm", "create"])(
  "%s stops the Windows supervisor and its worker",
  async (action) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "channel-tree-"));
    vi.stubEnv("TRELLIS_CHANNEL_ROOT", root);
    vi.stubEnv("TRELLIS_CHANNEL_PROJECT", "test");
    const parent = spawn(
      process.execPath,
      [
        "-e",
        `const w=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},15000)'],{stdio:'ignore'});console.log(w.pid)`,
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    let pid = 0;
    try {
      pid = Number((await once(parent.stdout, "data"))[0]);
      expect(pid).toBeGreaterThan(0);
      expect(pidAlive(pid)).toBe(true);
      await createChannel("demo", { by: "main" });
      fs.writeFileSync(workerFile("demo", "w", "pid"), String(parent.pid));
      fs.writeFileSync(workerFile("demo", "w", "worker-pid"), String(pid));
      if (action === "kill") await channelKill("demo", { as: "w" });
      else if (action === "rm") await channelRm("demo", { force: true });
      else await createChannel("demo", { by: "main", force: true });
      await sleep(100);
      if (!parent.pid) throw new Error("Missing supervisor PID");
      expect(pidAlive(parent.pid)).toBe(false);
      expect(pidAlive(pid)).toBe(false);
      if (action === "kill")
        expect(fs.readFileSync(eventsPath("demo"), "utf8")).toContain(
          '"killed"',
        );
    } finally {
      parent.kill();
      if (pid && pidAlive(pid)) process.kill(pid);
      vi.unstubAllEnvs();
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);
