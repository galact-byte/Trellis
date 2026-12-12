import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { channelRoot, projectKey } from "../../src/channel/internal/store/paths.js";
import { setupChannelTmp } from "./setup.js";

it("isolates colliding names and keeps an existing project bucket with its owner", () => {
  const env = setupChannelTmp();
  try {
    const first = path.join(env.projectDir, "team_app");
    const other = path.join(env.projectDir, "team-app");
    expect.soft(projectKey(first)).not.toBe(projectKey(other));
    expect.soft(projectKey("测试")).not.toBe(projectKey("项目"));
    const legacy = first.replace(/[^A-Za-z0-9.-]/g, "-");
    const dir = path.join(channelRoot(), legacy, "planning");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "events.jsonl"), JSON.stringify({ kind: "create", cwd: first }) + "\n");
    expect(projectKey(first)).toBe(legacy);
    expect(projectKey(other)).not.toBe(legacy);
  } finally { env.cleanup(); }
});
