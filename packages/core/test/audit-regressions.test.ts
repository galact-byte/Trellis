import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { projectDir } from "../src/channel/internal/store/paths.js";
import { withLock } from "../src/channel/internal/store/lock.js";
import { sameProject } from "../src/mem/filter.js";
import { analyzeQuery } from "../src/mem/lexical.js";
import { readJsonl } from "../src/mem/internal/jsonl.js";
import type { MemWarning } from "../src/mem/types.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("audit regressions: core security, concurrency, and mem", () => {
  it("rejects path traversal in projectDir / TRELLIS_CHANNEL_PROJECT", () => {
    expect(() => projectDir("../../victim")).toThrow(/Invalid project name/);
    expect(() => projectDir("..")).toThrow(/Invalid project name/);
    expect(() => projectDir("a/b")).toThrow(/Invalid project name/);
  });

  it("does not steal a freshly created 0-byte lock file within grace window", async () => {
    const dir = makeTempDir("trellis-lock-");
    const lockFile = path.join(dir, "channel.lock");
    fs.writeFileSync(lockFile, "");

    await expect(
      withLock(lockFile, () => "should-not-run", {
        retryIntervalMs: 15,
        maxWaitMs: 80,
      }),
    ).rejects.toThrow(/Failed to acquire lock/);
    expect(fs.existsSync(lockFile)).toBe(true);
  });

  it("serializes same-process lock acquisitions across case-variant paths on Windows", async () => {
    const dir = makeTempDir("trellis-lock-case-");
    const lockA = path.join(dir, "Channel.Lock");
    const lockB =
      process.platform === "win32"
        ? path.join(dir, "channel.lock")
        : lockA;

    const order: string[] = [];
    const p1 = withLock(lockA, async () => {
      order.push("start-1");
      await new Promise((r) => setTimeout(r, 40));
      order.push("end-1");
    });
    const p2 = withLock(lockB, () => {
      order.push("start-2");
    });
    await Promise.all([p1, p2]);
    expect(order).toEqual(["start-1", "end-1", "start-2"]);
  });

  it("handles root paths and Windows drive-letter casing in sameProject", () => {
    const dir = makeTempDir("trellis-same-proj-");
    const child = path.join(dir, "sub");
    fs.mkdirSync(child);
    if (process.platform === "win32") {
      const lowerDir = dir[0]?.toLowerCase() + dir.slice(1);
      const upperChild = child[0]?.toUpperCase() + child.slice(1);
      expect(sameProject(upperChild, lowerDir)).toBe(true);
      const driveRoot = path.parse(dir).root;
      expect(sameProject(child, driveRoot)).toBe(true);
    } else {
      expect(sameProject(child, "/")).toBe(true);
    }
  });

  it("strips trailing punctuation from non-CJK query tokens in analyzeQuery", () => {
    const analyzed = analyzeQuery("What is the retry policy?");
    expect(analyzed.required).toContain("policy");
    expect(analyzed.required).not.toContain("policy?");
    expect(analyzed.terms).toContain("policy");
  });

  it("parses first JSONL record even when prefixed with UTF-8 BOM", () => {
    const dir = makeTempDir("trellis-jsonl-bom-");
    const file = path.join(dir, "session.jsonl");
    fs.writeFileSync(file, `\uFEFF{"type":"header","id":"s1"}\n{"type":"msg","text":"hi"}\n`, "utf-8");

    const rows: { type: string }[] = [];
    const warnings: MemWarning[] = [];
    readJsonl<{ type: string }>(file, (obj) => {
      rows.push(obj);
    }, warnings);

    expect(rows).toHaveLength(2);
    expect(rows[0]?.type).toBe("header");
    expect(warnings).toHaveLength(0);
  });
});
