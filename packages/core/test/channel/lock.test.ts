import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withLock } from "../../src/channel/internal/store/lock.js";
import { setupChannelTmp, type TmpEnv } from "./setup.js";
let env: TmpEnv;
let key: string;
beforeEach(() => {
  env = setupChannelTmp();
  key = path.join(env.tmpDir, "a.lock");
});
afterEach(() => {
  vi.restoreAllMocks();
  env.cleanup();
});
it("queues local writers without polling the same file", async () => {
  const open = vi.spyOn(fs, "openSync");
  const order: number[] = [];
  await Promise.all(
    Array.from({ length: 8 }, (_, i) => withLock(key, () => order.push(i))),
  );
  expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  expect(open.mock.calls.filter(([p]) => p === key)).toHaveLength(8);
});
it("expires a queued writer without letting later writers bypass the owner", async () => {
  const expired = vi.fn();
  await withLock(key, async () => {
    await expect(withLock(key, expired, { maxWaitMs: 15 })).rejects.toThrow(
      "within 15ms",
    );
    await expect(withLock(key, expired, { maxWaitMs: 10 })).rejects.toThrow(
      "within 10ms",
    );
    expect(await withLock(key + "2", () => 42)).toBe(42);
  });
  expect(expired).not.toHaveBeenCalled();
  await expect(
    withLock(key, () => {
      throw new Error("owner");
    }),
  ).rejects.toThrow("owner");
  expect(await withLock(key, () => 7)).toBe(7);
});
it("honors an existing file lock and releases the local queue on acquisition failure", async () => {
  fs.writeFileSync(key, String(process.pid));
  await expect(withLock(key, () => 0, { maxWaitMs: 0 })).rejects.toThrow(
    "within 0ms",
  );
  expect(fs.readFileSync(key, "utf8")).toBe(String(process.pid));
  fs.unlinkSync(key);
  expect(await withLock(key, () => 1)).toBe(1);
});
