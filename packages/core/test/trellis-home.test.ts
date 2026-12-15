import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { channelRoot } from "../src/channel/internal/store/paths.js";
import { trellisHome } from "../src/index.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

it("uses the global directory unless the channel root is explicit", () => {
  vi.stubEnv("TRELLIS_CHANNEL_ROOT", undefined);
  expect(trellisHome()).toBe(path.join(os.homedir(), ".trellis"));
  const root = path.resolve("全局 data");
  vi.stubEnv("TRELLIS_HOME", root);
  expect(channelRoot()).toBe(path.join(root, "channels"));
  vi.stubEnv("TRELLIS_HOME", "relative");
  expect(channelRoot).toThrow(/TRELLIS_HOME/);
  vi.stubEnv("TRELLIS_CHANNEL_ROOT", root);
  expect(channelRoot()).toBe(root);
});
