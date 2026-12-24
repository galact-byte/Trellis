import { it, expect } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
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

it.skipIf(!available).each(["session-start", "inject-workflow-state"])(
  "ignores an ancestor containing only spec injection state: %s",
  (name) => {
    const home = mkdtempSync(join(tmpdir(), "spec-state-"));
    try {
      const cwd = join(home, "unrelated");
      mkdirSync(cwd);
      mkdirSync(join(home, ".trellis/spec-inject"), { recursive: true });
      const result = spawnSync(python, [join(hooks, `${name}.py`)], {
        cwd,
        input: JSON.stringify({ cwd, prompt: "hello" }),
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

it.skipIf(!available).each(["codebuddy", "droid", "qoder", "gemini"] as const)(
  "delivers matching specs and checks supported inline gates for %s",
  (id) => {
    const files = collectPlatformTemplates(id);
    if (!files) throw new Error(id);
    const dir = id === "droid" ? ".factory" : `.${id}`;
    const cwd = mkdtempSync(join(tmpdir(), "hook parity "));
    try {
      mkdirSync(join(cwd, dir, "hooks"), { recursive: true });
      mkdirSync(join(cwd, ".trellis/spec"), { recursive: true });
      cpSync("src/templates/trellis/scripts", join(cwd, ".trellis/scripts"), {
        recursive: true,
      });
      writeFileSync(
        join(cwd, ".trellis/config.yaml"),
        "dispatch_mode: inline\n",
      );
      writeFileSync(
        join(cwd, ".trellis/spec/demo.md"),
        "---\npaths: [src/**]\n---\nPARITY_RULE\n",
      );
      const { hooks: events } = JSON.parse(
        files.get(`${dir}/settings.json`) ?? "{}",
      );
      for (const [p, text] of files)
        if (p.startsWith(`${dir}/hooks/`) && p.endsWith(".py"))
          writeFileSync(join(cwd, p), text);
      const run = (
        event: string,
        tool: string,
        input: Record<string, string>,
      ) => {
        const entry = events[event].find((item: { matcher: string }) =>
          new RegExp(item.matcher).test(tool),
        );
        const result = spawnSync(entry.hooks[0].command, {
          cwd,
          shell: true,
          encoding: "utf8",
          env: { ...process.env, TRELLIS_HOME: join(cwd, "state") },
          input: JSON.stringify({
            cwd,
            session_id: "test-session",
            hook_event_name: event,
            tool_name: tool,
            tool_input: input,
          }),
        });
        expect(result.status, result.stderr).toBe(0);
        return JSON.parse(result.stdout || "{}").hookSpecificOutput;
      };
      if (id === "gemini") {
        for (const tool of ["read_file", "replace", "write_file"]) {
          writeFileSync(
            join(cwd, ".trellis/spec/demo.md"),
            `---\npaths: [src/**]\n---\nRULE_${tool}\n`,
          );
          const input = { file_path: "src/example.ts" };
          expect(run("AfterTool", tool, input)).toMatchObject({
            hookEventName: "AfterTool",
            additionalContext: expect.stringContaining(`RULE_${tool}`),
          });
          expect(run("AfterTool", tool, input)).toBeUndefined();
          expect(
            run("AfterTool", tool, { file_path: "docs/a.md" }),
          ).toBeUndefined();
        }
        return;
      }
      if (id !== "qoder") {
        const role = id === "droid" ? "subagent_type" : "subagent_name";
        expect(
          run("PreToolUse", "Task", {
            [role]: "trellis-research",
            prompt: "query",
          })?.permissionDecision,
        ).toBe("deny");
        expect(
          run("PreToolUse", "Task", { [role]: "unrelated", prompt: "query" })
            ?.permissionDecision,
        ).toBe("deny");
      }
      expect(
        run("PostToolUse", "Edit", { file_path: "src/example.ts" })
          ?.additionalContext,
      ).toContain("PARITY_RULE");
      if (id === "droid") {
        expect(
          run("PostToolUse", "ApplyPatch", {})?.additionalContext,
        ).toContain("trellis-before-dev");
        writeFileSync(
          join(cwd, ".trellis/spec/create.md"),
          "---\npaths: [new/**]\n---\nCREATE_RULE\n",
        );
        expect(
          run("PostToolUse", "Create", { file_path: "new/a.ts" })
            ?.additionalContext,
        ).toContain("CREATE_RULE");
        writeFileSync(
          join(cwd, ".trellis/config.yaml"),
          "dispatch_mode: inline\nspec_injection:\n  tools: [Edit]\n",
        );
        writeFileSync(
          join(cwd, ".trellis/spec/create.md"),
          "---\npaths: [new/**]\n---\nUPDATED_RULE\n",
        );
        expect(
          run("PostToolUse", "Create", { file_path: "new/b.ts" }),
        ).toBeUndefined();
        expect(
          run("PostToolUse", "Edit", { file_path: "new/b.ts" })
            ?.additionalContext,
        ).toContain("UPDATED_RULE");
      }
      // The same session must not pay for the same rule twice within the refresh window.
      expect(
        run("PostToolUse", "Edit", { file_path: "src/example.ts" }),
      ).toBeUndefined();
      expect(
        run("PostToolUse", "Edit", { file_path: "docs/example.md" }),
      ).toBeUndefined();
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);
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
it
  .skipIf(!available)
  .each([
    "codex",
    "claude",
    "gemini",
    "droid",
    "qoder",
    "codebuddy",
    "kiro",
    "trae",
    "cursor",
  ] as const)("runs generated %s hook from nested cwd (#667/#546)", (id) => {
  const files = collectPlatformTemplates(id === "claude" ? "claude-code" : id);
  if (!files) throw new Error(`Missing templates: ${id}`);
  const cwd = mkdtempSync(join(tmpdir(), "hook project "));
  try {
    const sub = join(cwd, "nested");
    mkdirSync(sub);
    mkdirSync(join(cwd, ".trellis"));
    const dir = id === "droid" ? ".factory" : `.${id}`;
    const config = JSON.parse(
      files.get(
        id === "kiro"
          ? ".kiro/agents/trellis.json"
          : id === "codex" || id === "trae" || id === "cursor"
            ? `${dir}/hooks.json`
            : `${dir}/settings.json`,
      ) ?? "",
    );
    const events =
      config.hooks.UserPromptSubmit ??
      config.hooks.BeforeAgent ??
      config.hooks.userPromptSubmit ??
      config.hooks.sessionStart;
    const cmd = (events[0].hooks ?? events).find((entry: { command: string }) =>
      entry.command.includes(
        id === "cursor" ? "session-start.py" : "inject-workflow-state.py",
      ),
    ).command;
    expect(cmd).toMatch(/^node -e /);
    expect(cmd).toContain("python.cjs");
    mkdirSync(join(cwd, ".trellis/scripts"));
    writeFileSync(
      join(cwd, ".trellis/scripts/python.cjs"),
      readFileSync("src/templates/trellis/scripts/python.cjs"),
    );
    const filename = join(
      cwd,
      dir,
      id === "cursor"
        ? "hooks/session-start.py"
        : "hooks/inject-workflow-state.py",
    );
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
});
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
          `import runpy,sys,pathlib; h=runpy.run_path(sys.argv[1]);root=pathlib.Path(h['find_repo_root']('nested'));assert root.samefile(pathlib.Path.cwd()), (root,pathlib.Path.cwd());print(h['build_research_prompt']('query','ctx'))`,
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
