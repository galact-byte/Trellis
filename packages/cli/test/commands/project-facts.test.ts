import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { collectPlatformTemplates } from "../../src/configurators/index.js";
import { buildAgentsMdTemplate } from "../../src/commands/managed-blocks.js";

const cli = resolve("dist/cli/index.js");

let root: string;
function facts(...args: string[]) {
  return spawnSync(process.execPath, [cli, "mem", "facts", ...args], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
  });
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "trellis-facts-"));
  mkdirSync(join(root, ".trellis"));
  writeFileSync(join(root, ".trellis/workflow.md"), "test");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("keeps version and facts output parseable in older projects", () => {
  writeFileSync(join(root, ".trellis/.version"), "0.11.0");
  const version = execFileSync(process.execPath, [cli, "--version"], {
    cwd: root,
    encoding: "utf8",
  });
  expect(version.trim()).toMatch(/^\d+\.\d+\.\d+[^\s]*$/);
  const facts = execFileSync(process.execPath, [cli, "mem", "facts", "list"], {
    cwd: root,
    encoding: "utf8",
  });
  expect(JSON.parse(facts)).toMatchObject({ facts: [] });
});

it("persists only project facts and rejects stale changes", () => {
  const add = ["add", "db", "user", "Fixture network is offline"];
  expect(facts(...add).status).toBe(0);
  expect(facts(...add).status).toBe(0);
  expect(facts("list").stdout).toContain("Fixture network is offline");
  expect(facts("add", "db", "user", "Different").status).not.toBe(0);
});

it("revises provenance only on explicit correction even when text is unchanged", () => {
  expect(facts("add", "db", "confirmed", "offline").status).toBe(0);
  expect(facts("add", "db", "user", "offline").stdout).toContain("Revision 1");
  expect(facts("correct", "db", "1", "user", "offline").stdout).toContain(
    "Revision 2",
  );
  expect(JSON.parse(facts("list").stdout).facts[0].source).toBe("user");
});

it("recovers a terminated writer without accepting stale edits", () => {
  expect(facts("add", "db", "user", "offline").status).toBe(0);
  writeFileSync(
    join(root, "interrupt.cjs"),
    `const fs = require('node:fs');
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (to.endsWith('facts.json')) process.exit(73);
  return rename(from, to);
};
require('node:module').syncBuiltinESMExports();`,
  );
  const interrupted = spawnSync(
    process.execPath,
    [
      "-r",
      "./interrupt.cjs",
      cli,
      "mem",
      "facts",
      "add",
      "ui",
      "user",
      "compact",
    ],
    { cwd: root, windowsHide: true },
  );
  expect(interrupted.status).toBe(73);
  expect(facts("correct", "db", "0", "user", "stale").status).not.toBe(0);
  expect(facts("add", "ui", "user", "compact").status).toBe(0);
  expect(JSON.parse(facts("list").stdout)).toMatchObject({
    revision: 2,
    facts: [{ key: "db", text: "offline" }, { key: "ui" }],
  });
});

it("does not publish an empty lock if owner creation is interrupted", () => {
  expect(facts("add", "db", "user", "offline").status).toBe(0);
  writeFileSync(
    join(root, "owner.cjs"),
    `const fs = require('node:fs');
const mkdir = fs.mkdirSync;
fs.mkdirSync = (path, options) => {
  if (/[.][0-9]+[.][a-f0-9-]{36}$/.test(path)) process.exit(73);
  return mkdir(path, options);
};
require('node:module').syncBuiltinESMExports();`,
  );
  const interrupted = spawnSync(
    process.execPath,
    ["-r", "./owner.cjs", cli, "mem", "facts", "add", "ui", "user", "compact"],
    { cwd: root, windowsHide: true },
  );
  expect(interrupted.status).toBe(73);
  expect(facts("add", "ui", "user", "compact").status).toBe(0);
});

it("leaves an occupied lock and the last snapshot intact", () => {
  expect(facts("add", "db", "user", "offline").status).toBe(0);
  const lock = join(root, ".trellis/.memory/write.lock");
  mkdirSync(lock);
  const result = facts("add", "ui", "user", "compact");
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Project facts busy");
  expect(() => mkdirSync(lock)).toThrow(/EEXIST/);
  expect(JSON.parse(facts("list").stdout)).toMatchObject({
    revision: 1,
    facts: [{ key: "db" }],
  });
});

it("replaces a fact without accepting a stale deletion", () => {
  expect(facts("add", "db", "user", "offline").status).toBe(0);
  expect(
    facts("correct", "db", "1", "confirmed", "Fixture is local").status,
  ).toBe(0);
  expect(facts("forget", "db", "1").status).not.toBe(0);
  expect(facts("context").stdout).toContain("Fixture is local");
  expect(facts("context").stdout).not.toContain("offline");
});

it("disables and restores recall without losing facts", () => {
  expect(facts("add", "db", "user", "offline").status).toBe(0);
  expect(facts("off").status).toBe(0);
  expect(facts("context").stdout).toBe("");
  expect(facts("on").status).toBe(0);
  expect(facts("context").stdout).toContain("offline");
});

it("isolates nested projects", () => {
  expect(facts("add", "db", "user", "offline").status).toBe(0);
  const outer = root;
  try {
    root = join(outer, "nested");
    mkdirSync(join(root, ".trellis"), { recursive: true });
    writeFileSync(join(root, ".trellis/workflow.md"), "nested");
    expect(facts("context").stdout).toBe("");
  } finally {
    root = outer;
  }
  expect(facts("context").stdout).toContain("offline");
});

it("forgets facts without tracking local state", () => {
  execFileSync("git", ["init", "-q"], { cwd: root });
  expect(facts("add", "db", "user", "offline").status).toBe(0);
  expect(facts("forget", "db", "1").status).toBe(0);
  expect(facts("context").stdout).toBe("");
  expect(
    execFileSync("git", ["status", "--porcelain", "-uall"], {
      cwd: root,
      encoding: "utf8",
    }),
  ).not.toContain(".memory");
});

it("rejects unsupported sources, secrets, and oversized input", () => {
  for (const [source, value] of [
    ["web", "fixture"],
    ["user", "password=fixture"],
    ["user", "x".repeat(501)],
    ["user", "postgres://localhost/test"],
  ] as const) {
    expect(facts("add", "test", source, value).status).not.toBe(0);
  }
});

it("ships a standalone startup reader consistent with the CLI", () => {
  const scripts = join(root, ".trellis/scripts");
  mkdirSync(scripts);
  const reader = join(scripts, "project-facts.cjs");
  copyFileSync(
    resolve("dist/templates/trellis/scripts/project-facts.cjs"),
    reader,
  );
  const read = () =>
    execFileSync(process.execPath, [reader], {
      encoding: "utf8",
      windowsHide: true,
    });
  expect(read()).toBe("");
  expect(facts("add", "fixture", "user", "offline fixture").status).toBe(0);
  expect(facts("add", "network", "user", "offline fixture").status).toBe(0);
  expect(read().match(/offline fixture/g)).toHaveLength(1);
  expect(read()).toContain('"network"');
  expect(read()).toContain('"fixture"');
  expect(read()).toBe(facts("context").stdout.trim());
  const launcher = join(scripts, "python.cjs");
  writeFileSync(
    launcher,
    `console.log(JSON.stringify({ overview: 'fixture' }))`,
  );
  const frames = execFileSync(
    process.execPath,
    ["--require", reader, launcher],
    {
      encoding: "utf8",
      windowsHide: true,
    },
  )
    .trim()
    .split(/\r?\n/);
  expect(frames.map((frame) => JSON.parse(frame))).toEqual([
    { facts: read() },
    { overview: "fixture" },
  ]);
  expect(facts("off").status).toBe(0);
  expect(read()).toBe("");
  writeFileSync(join(root, ".trellis/.memory/facts.json"), "{");
  expect(read()).toBe("");
});

it("keeps one guarded memory fallback when updating existing project instructions", () => {
  const file = join(root, "AGENTS.md");
  writeFileSync(
    file,
    "User prefix\n<!-- TRELLIS:START -->\nold\n<!-- TRELLIS:END -->\nUser suffix\n",
  );
  const updated = buildAgentsMdTemplate(root);
  expect(updated).toContain("User prefix");
  expect(updated).toContain("User suffix");
  expect(updated).toContain(".trellis/.memory/facts.json");
  expect(updated).toContain("not already loaded");
  expect(
    updated.match(/node .trellis\/scripts\/project-facts\.cjs/g),
  ).toHaveLength(1);
  writeFileSync(file, updated);
  expect(buildAgentsMdTemplate(root)).toBe(updated);
});

it("delivers project facts through platform startup contracts", () => {
  const scripts = join(root, ".trellis/scripts");
  mkdirSync(scripts);
  copyFileSync(
    resolve("dist/templates/trellis/scripts/project-facts.cjs"),
    join(scripts, "project-facts.cjs"),
  );
  expect(facts("add", "offline", "user", "fixture-only").status).toBe(0);
  for (const [id, file] of [
    ["devin", ".devin/hooks.v1.json"],
    ["antigravity", ".agents/hooks.json"],
    ["reasonix", ".reasonix/settings.json"],
    ["dsh", ".dsh/trellis/hooks.json"],
  ] as const) {
    const config = JSON.parse(
      collectPlatformTemplates(id)?.get(file) ?? "null",
    );
    const event = (config.hooks ?? config["trellis-spec"] ?? config)
      .SessionStart[0];
    const command =
      event.command ?? event.hooks?.[0].command ?? event[0].command;
    const output = execFileSync(process.execPath, command.split(" ").slice(1), {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
    });
    const text =
      id === "reasonix"
        ? output
        : id === "antigravity"
          ? JSON.parse(output).injectSteps[0].systemMessage.systemMessage
          : JSON.parse(output).hookSpecificOutput.additionalContext;
    expect(text).toContain("fixture-only");
  }
  expect(
    collectPlatformTemplates("kilo")?.get(".kilocode/plugin/trellis-spec.js"),
  ).toContain("experimental.chat.system.transform");
  const grok = collectPlatformTemplates("grok");
  if (!grok) throw new Error("Missing Grok templates");
  expect(grok.has(".cursor/hooks.json")).toBe(false);
  const rule = grok.get(".grok/rules/trellis-memory.md");
  expect(rule).toContain("node .trellis/scripts/project-facts.cjs");
  expect(rule).toContain("trellis mem facts add");
  expect(rule).not.toContain("fixture-only");
  expect(grok.get(".grok/commands/trellis-start.md")).toContain(
    "project-facts.cjs window",
  );
  expect(
    JSON.parse(
      execFileSync(
        process.execPath,
        [join(scripts, "project-facts.cjs"), "window"],
        { encoding: "utf8", windowsHide: true },
      ),
    ).additional_context,
  ).toContain("fixture-only");
  expect(
    collectPlatformTemplates("kimi")?.get(
      ".kimi-code/skills/trellis-start/SKILL.md",
    ),
  ).toContain("trellis mem facts context");
});

it("does not overwrite a damaged snapshot", () => {
  expect(facts("add", "test", "user", "fixture").status).toBe(0);
  const file = join(root, ".trellis/.memory/facts.json");
  writeFileSync(file, "{");
  expect(facts("add", "other", "user", "fixture").status).not.toBe(0);
  expect(readFileSync(file, "utf8")).toBe("{");
});
