import { it, expect } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join, dirname } from "node:path";
import { collectPlatformTemplates } from "../../src/configurators/index.js";
const hooks = resolve("src/templates/shared-hooks");
const python = process.platform === "win32" ? "python" : "python3";
const available = spawnSync(python, ["--version"]).status === 0;
it
  .skipIf(!available)
  .each([
    "session-start",
    "inject-subagent-context",
    "inject-spec-context",
    "inject-shell-session-context",
  ])("exits with open idle stdin: %s (#590)", async (name) => {
  const cwd = mkdtempSync(join(tmpdir(), "idle-hook-"));
  try {
    const child = spawn(python, [join(hooks, name + ".py")], {
      cwd,
      timeout: 2500,
      stdio: ["pipe", "ignore", "pipe"],
    });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    const status = await new Promise((resolve) => child.once("close", resolve));
    expect(status, err).toBe(0);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
it
  .skipIf(!available)
  .each([
    "session-start",
    "inject-subagent-context",
    "inject-spec-context",
    "inject-shell-session-context",
    "inject-workflow-state",
  ])("reads complete JSON without EOF: %s", async (name) => {
  const child = spawn(
    python,
    [
      "-c",
      `import sys, runpy; print(runpy.run_path(sys.argv[1])['${name === "inject-workflow-state" ? "_load_hook_input" : "_read_input"}']().get('value'))`,
      join(hooks, name + ".py"),
    ],
    { timeout: 2500 },
  );
  let text = "";
  child.stdout.on("data", (d) => (text += d));
  child.stdin.write('{"value":42}');
  await new Promise((resolve) => child.once("close", resolve));
  expect(text.trim()).toBe("42");
});
it.skipIf(!available).each(["codex", "claude"] as const)(
  "runs generated %s hook from nested cwd (#667/#546)",
  (id) => {
    const files = collectPlatformTemplates(
      id === "claude" ? "claude-code" : id,
    );
    if (!files) throw new Error(`Missing templates: ${id}`);
    const cwd = mkdtempSync(join(tmpdir(), "hook project "));
    try {
      const sub = join(cwd, "nested");
      mkdirSync(sub);
      mkdirSync(join(cwd, ".trellis"));
      const config = JSON.parse(
        files.get(
          id === "codex" ? ".codex/hooks.json" : ".claude/settings.json",
        ) ?? "",
      );
      const cmd = config.hooks.UserPromptSubmit[0].hooks[0].command;
      expect(cmd).toMatch(/^node -e /);
      expect(cmd).toContain("python.cjs");
      mkdirSync(join(cwd, ".trellis/scripts"));
      writeFileSync(
        join(cwd, ".trellis/scripts/python.cjs"),
        readFileSync("src/templates/trellis/scripts/python.cjs"),
      );
      const filename = join(cwd, `.${id}/hooks/inject-workflow-state.py`);
      mkdirSync(dirname(filename), { recursive: true });
      writeFileSync(filename, `print('found')`);
      const result = spawnSync(cmd, {
        cwd: sub,
        shell: true,
        input: "{}",
        encoding: "utf8",
      });
      expect(result.stdout.trim(), result.stderr).toBe("found");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);
it.skipIf(!available)(
  "finds the Trellis workspace above nested Git and allows research artifacts (#634/#635)",
  () => {
    const cwd = mkdtempSync(join(tmpdir(), "workspace-"));
    try {
      mkdirSync(join(cwd, ".trellis"));
      mkdirSync(join(cwd, "nested/.git"), { recursive: true });
      const r = spawnSync(
        python,
        [
          "-c",
          `import runpy,sys,pathlib; h=runpy.run_path(sys.argv[1]);assert pathlib.Path(h['find_repo_root']('nested'))==pathlib.Path.cwd();print(h['build_research_prompt']('query','ctx'))`,
          join(hooks, "inject-subagent-context.py"),
        ],
        { cwd, encoding: "utf8" },
      );
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("research/");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);
it("ignores local hook configuration in new templates (#633)", () => {
  expect(
    readFileSync(resolve("src/templates/trellis/gitignore.txt"), "utf8"),
  ).toMatch(/^hooks\.local\.json$/m);
});
it("does not require Exa for OpenCode research (#672)", () => {
  expect(
    collectPlatformTemplates("opencode")?.get(
      ".opencode/plugins/inject-subagent-context.js",
    ),
  ).not.toContain("mcp__exa__");
});
