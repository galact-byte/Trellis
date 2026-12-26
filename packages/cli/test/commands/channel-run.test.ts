import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { channelRun } from "../../src/commands/channel/run.js";
import { channelSpawn } from "../../src/commands/channel/spawn.js";
import {
  eventsPath,
  projectKey,
  channelDir,
} from "../../src/commands/channel/store/paths.js";
vi.mock("../../src/commands/channel/spawn.js", () => ({
  channelSpawn: vi.fn(),
}));
let root: string;
const prior = process.exitCode;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "run-channel-"));
  vi.stubEnv("TRELLIS_CHANNEL_ROOT", path.join(root, "channels"));
  vi.stubEnv("TRELLIS_CHANNEL_PROJECT", "original");
});
afterEach(() => {
  process.exitCode = prior;
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});
it.each(["error", "killed", "done"])(
  "reads early %s in the target project only",
  async (kind) => {
    const cwd = path.join(root, "target");
    fs.mkdirSync(cwd);
    fs.mkdirSync(path.join(cwd, ".git"));
    const key = projectKey(cwd);
    const other = channelDir("demo", "original");
    fs.mkdirSync(other, { recursive: true });
    vi.mocked(channelSpawn).mockImplementationOnce(async (name) => {
      const by =
        kind === "error"
          ? "supervisor:w"
          : kind === "killed"
            ? "cli:kill"
            : "w";
      fs.appendFileSync(
        eventsPath(name, key),
        JSON.stringify({
          kind,
          seq: 2,
          by,
          worker: "w",
          message: "stopped",
          reason: "explicit-kill",
        }) + "\n",
      );
      return { worker: "w", pid: 1, log: "" };
    });
    const run = channelRun({
      name: "demo",
      cwd,
      as: "w",
      message: "test",
      timeoutMs: 500,
    });
    if (kind === "done") await run;
    else
      await expect(run).rejects.toThrow(
        kind === "error" ? /reported error: stopped/ : /killed before done/,
      );
    expect(fs.existsSync(other)).toBe(true);
    expect(fs.existsSync(channelDir("demo", key))).toBe(kind !== "done");
  },
);
