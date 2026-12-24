import { afterEach, describe, expect, it, vi } from "vitest";
import { pidAlive, sleep } from "../../src/commands/channel/runtime.js";

describe("Channel runtime", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("probes with signal zero without stopping the process", () => {
    const probe = vi.spyOn(process, "kill").mockReturnValue(true);
    expect(pidAlive(123)).toBe(true);
    expect(probe).toHaveBeenCalledWith(123, 0);
  });

  it.each(["ESRCH", "EPERM"])(
    "returns false when probing fails with %s",
    (code) => {
      vi.spyOn(process, "kill").mockImplementation(() => {
        throw Object.assign(new Error(code), { code });
      });
      expect(pidAlive(123)).toBe(false);
    },
  );

  it("waits for the complete polling interval", async () => {
    vi.useFakeTimers();
    const done = vi.fn();
    const waiting = sleep(50).then(done);
    await vi.advanceTimersByTimeAsync(49);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(done).toHaveBeenCalledOnce();
  });
});
