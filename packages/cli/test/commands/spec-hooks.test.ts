import { afterEach, beforeEach, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { specHooks } from "../../src/commands/spec-hooks.js";
import { collectPlatformTemplates } from "../../src/configurators/index.js";
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "spec opt "));
  for (const id of ["grok", "kimi"] as const) {
    for (const [file, body] of collectPlatformTemplates(id) ?? []) {
      if (!file.includes("/trellis/inject-spec-context.py")) continue;
      const dest = path.join(root, file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, body);
    }
  }
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
it.each(["kimi", "grok"] as const)(
  "preserves unrelated %s hooks and supports repeated registration",
  (id) => {
    const run = (action: "enable" | "disable" | "status") =>
      specHooks(id, action, root, root);
    const file = path.join(
      root,
      id === "kimi" ? ".kimi/config.toml" : ".cursor/hooks.json",
    );
    const original =
      id === "kimi"
        ? '[[hooks]]\nevent="Stop"\ncommand="other"'
        : '{"version":1,"hooks":{"postToolUse":[{"command":"other"}]}}';
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, original);
    expect(run("status")).toBe(false);
    expect(run("enable")).toBe(true);
    const first = fs.readFileSync(file, "utf8");
    expect(first).toContain("other");
    expect(run("enable")).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toBe(first);
    expect(run("status")).toBe(true);
    expect(run("disable")).toBe(false);
    expect(run("disable")).toBe(false);
    const result = fs.readFileSync(file, "utf8");
    if (id === "kimi") expect(result).toBe(original);
    else expect(JSON.parse(result)).toEqual(JSON.parse(original));
  },
);
it.each(["kimi", "grok"] as const)("refuses invalid %s config", (id) => {
  const file = path.join(
    root,
    id === "kimi" ? ".kimi/config.toml" : ".cursor/hooks.json",
  );
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, "[[broken");
  expect(() => specHooks(id, "enable", root, root)).toThrow();
  expect(fs.readFileSync(file, "utf8")).toBe("[[broken");
});
