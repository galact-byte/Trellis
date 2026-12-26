/**
 * File-based advisory lock primitive.
 *
 * Uses `open(path, "wx")` (O_EXCL) for atomic creation across processes.
 * Each lockfile stores the holder's pid for forensic + stale-lock
 * recovery. If a lock file exists but the owning pid is no longer alive,
 * the next `acquireLock` will steal it.
 */

import fs from "node:fs";
import path from "node:path";

const DEFAULT_RETRY_INTERVAL_MS = 25;
const DEFAULT_MAX_WAIT_MS = 5000;
const EMPTY_LOCK_GRACE_MS = 1000;

interface AcquireOptions {
  retryIntervalMs?: number;
  maxWaitMs?: number;
}

export async function acquireLock(
  lockFile: string,
  opts: AcquireOptions = {},
): Promise<void> {
  const interval = opts.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS;
  const deadline = Date.now() + (opts.maxWaitMs ?? DEFAULT_MAX_WAIT_MS);

  fs.mkdirSync(path.dirname(lockFile), { recursive: true });

  while (true) {
    try {
      const fd = fs.openSync(lockFile, "wx");
      try {
        fs.writeSync(fd, String(process.pid));
      } finally {
        fs.closeSync(fd);
      }
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }

    if (await checkAndStealStale(lockFile)) continue;

    if (Date.now() >= deadline) {
      throw new Error(
        `Failed to acquire lock ${lockFile} within ${opts.maxWaitMs ?? DEFAULT_MAX_WAIT_MS}ms`,
      );
    }
    await sleep(interval);
  }
}

export function releaseLock(lockFile: string): void {
  try {
    const content = fs.readFileSync(lockFile, "utf-8").trim();
    if (content === String(process.pid)) {
      fs.unlinkSync(lockFile);
    }
  } catch {
    // already gone
  }
}

// Each tail resolves only after every earlier writer has left the file lock.
const localTails = new Map<string, Promise<void>>();

export async function withLock<T>(
  lockFile: string,
  fn: () => Promise<T> | T,
  opts?: AcquireOptions,
): Promise<T> {
  const resolved = path.resolve(lockFile);
  const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  const previous = localTails.get(key);
  const budget = opts?.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const deadline = Date.now() + budget;
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  // A timed-out waiter must not let its successor overtake the current owner.
  const tail = previous ? previous.then(() => done) : done;
  localTails.set(key, tail);
  void tail.then(() => {
    if (localTails.get(key) === tail) localTails.delete(key);
  });
  try {
    if (previous) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Error(
        `Failed to acquire lock ${lockFile} within ${budget}ms`,
      );
      try {
        await Promise.race([
          previous,
          new Promise<never>((_, reject) => {
            timer = setTimeout(reject, budget, timeout);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw timeout;
      opts = { ...opts, maxWaitMs: remaining };
    }
    await acquireLock(lockFile, opts);
    try {
      return await fn();
    } finally {
      releaseLock(lockFile);
    }
  } finally {
    finish();
  }
}

async function checkAndStealStale(lockFile: string): Promise<boolean> {
  let raw = "";
  try {
    raw = fs.readFileSync(lockFile, "utf-8").trim();
  } catch {
    return false;
  }
  if (!raw) {
    // A freshly created lock file is briefly empty between open("wx") and write(pid).
    try {
      const ageMs = Date.now() - fs.statSync(lockFile).mtimeMs;
      if (ageMs < EMPTY_LOCK_GRACE_MS) return false;
    } catch {
      return false;
    }
  }
  const holderPid = Number(raw);
  if (!holderPid || !pidAlive(holderPid)) {
    try {
      fs.unlinkSync(lockFile);
      process.stderr.write(
        `[channel lock] stale lock from dead pid ${holderPid} stolen at ${lockFile}\n`,
      );
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
