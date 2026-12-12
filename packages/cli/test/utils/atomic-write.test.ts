import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeFileAtomic } from "../../src/utils/atomic-write.js";

describe("writeFileAtomic", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-atomic-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("writes new content", () => {
    const f = path.join(dir, "a.json");
    writeFileAtomic(f, '{"x":1}');
    expect(fs.readFileSync(f, "utf-8")).toBe('{"x":1}');
  });

  it("overwrites and leaves no temp file behind", () => {
    const f = path.join(dir, "a.json");
    writeFileAtomic(f, "old");
    writeFileAtomic(f, "new");
    expect(fs.readFileSync(f, "utf-8")).toBe("new");
    expect(fs.readdirSync(dir)).toEqual(["a.json"]);
  });

  it("preserves the original file when the write fails", () => {
    const roDir = path.join(dir, "ro");
    fs.mkdirSync(roDir);
    const target = path.join(roDir, "x.json");
    writeFileAtomic(target, "first");
    // Directory permissions cannot reliably force failure on Windows or as root.
    const rename = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
      throw new Error("rename denied");
    });
    try {
      expect(() => writeFileAtomic(target, "second")).toThrow("rename denied");
      // Original survives; no half-written temp left in the dir.
      expect(fs.readFileSync(target, "utf-8")).toBe("first");
      expect(fs.readdirSync(roDir)).toEqual(["x.json"]);
    } finally {
      rename.mockRestore();
    }
  });
});
