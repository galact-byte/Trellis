import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { projectFacts } from "../../src/commands/project-facts.js";
import { copyDirectoryWithStrategy } from "../../src/utils/template-fetcher.js";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-lifecycle-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it("retries a transient directory lock during template replacement", async () => {
  const src = path.join(root, "source");
  const dest = path.join(root, "spec");
  fs.mkdirSync(src);
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(src, "new"), "replacement");
  const rename = fs.promises.rename;
  const spy = vi
    .spyOn(fs.promises, "rename")
    .mockImplementationOnce(rename)
    .mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "EBUSY" }));
  try {
    await copyDirectoryWithStrategy(src, dest, "overwrite");
    expect(fs.readdirSync(dest)).toEqual(["new"]);
  } finally {
    spy.mockRestore();
  }
});

it.each(["EPERM", "EACCES"])(
  "retries transient %s after a facts lock disappears",
  (code) => {
    const base = path.join(root, ".trellis");
    fs.mkdirSync(base);
    fs.writeFileSync(path.join(base, "workflow.md"), "");
    const spy = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
      throw Object.assign(new Error("busy"), { code });
    });
    try {
      syncBuiltinESMExports();
      projectFacts(root, ["add", "db", "confirmed", "offline"]);
      expect(projectFacts(root, ["list"])).toContain("offline");
    } finally {
      spy.mockRestore();
      syncBuiltinESMExports();
    }
  },
);

it("rejects invalid facts commands before creating state", () => {
  const base = path.join(root, ".trellis");
  fs.mkdirSync(base);
  fs.writeFileSync(path.join(base, "workflow.md"), "");
  expect(() => projectFacts(root, ["unknown"])).toThrow();
  expect(fs.readdirSync(base)).toEqual(["workflow.md"]);
});

it("retains the previous template if staging fails and replaces it on success", async () => {
  const dest = path.join(root, "spec");
  const src = path.join(root, "source");
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(dest, "old"), "original");
  await expect(
    copyDirectoryWithStrategy(src, dest, "overwrite"),
  ).rejects.toThrow();
  expect(fs.readFileSync(path.join(dest, "old"), "utf8")).toBe("original");
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, "new"), "replacement");
  await copyDirectoryWithStrategy(src, dest, "overwrite");
  expect(fs.readdirSync(dest)).toEqual(["new"]);
  expect(fs.readdirSync(root).sort()).toEqual(["source", "spec"]);
});
