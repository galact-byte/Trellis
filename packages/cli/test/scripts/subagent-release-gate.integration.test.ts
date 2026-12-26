/**
 * Sub-agent release gate for hook-based hosts (Claude Code).
 *
 * The Task/Agent tool is always registered on these hosts, so the
 * PreToolUse hook decides each Trellis dispatch: it is released for a check
 * on a task that has design.md, or when the user's latest message asks for a
 * sub-agent. Everything else is denied with a reason that sends the work back
 * to the main session. A parallel batch cannot be seen from a single hook
 * call, so it is not a release condition here.
 *
 * Runs the real hook script end to end through the shipped Python launcher.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { refusals, reviewRequest } from "../dispatch-cases.js";
import { pristineProject } from "../fixtures/pristine.js";
import os from "node:os";
import path from "node:path";

const TEMPLATE_SCRIPTS = path.resolve(
  __dirname,
  "../../src/templates/trellis/scripts",
);
const HOOK_PATH = path.resolve(
  __dirname,
  "../../src/templates/shared-hooks/inject-subagent-context.py",
);

const TASK = "12-11-gate-demo";
const CONTEXT_ID = "gate-ctx";

const launcher = path.join(TEMPLATE_SCRIPTS, "python.cjs");
// Resolve once: spawning Node and probing again for every transcript is expensive.
function resolveInterpreter(): string {
  try {
    return execFileSync(
      process.execPath,
      [
        launcher,
        "-c",
        "import sys;print(sys.executable if sys.version_info.major == 3 else '')",
      ],
      { encoding: "utf8" },
    ).trim();
  } catch {
    return "";
  }
}
const python = resolveInterpreter();

function hostEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.endsWith("_PROJECT_DIR") || k.startsWith("TRELLIS_")) continue;
    env[k] = v;
  }
  return { ...env, TRELLIS_CONTEXT_ID: CONTEXT_ID, ...extra };
}

interface HookResult {
  status: number | null;
  stdout: string;
  json: Record<string, unknown> | null;
}

describe.skipIf(!python)(
  "inject-subagent-context.py: sub-agent release gate",
  () => {
    let repo: string;
    let taskDir: string;

    function writeTranscript(lines: unknown[]): string {
      const file = path.join(repo, "transcript.jsonl");
      fs.writeFileSync(
        file,
        lines.map((l) => JSON.stringify(l)).join("\n") + "\n",
        "utf-8",
      );
      return file;
    }

    function userLine(text: string): unknown {
      return { type: "user", message: { role: "user", content: text } };
    }

    function runHook(
      toolInput: Record<string, unknown>,
      opts: {
        transcript?: string;
        env?: Record<string, string>;
        extra?: Record<string, unknown>;
      } = {},
    ): HookResult {
      const payload = {
        session_id: "s-1",
        hook_event_name: "PreToolUse",
        cwd: repo,
        tool_name: "Agent",
        tool_input: toolInput,
        ...(opts.transcript ? { transcript_path: opts.transcript } : {}),
        ...(opts.extra ?? {}),
      };
      const r = spawnSync(python, ["-X", "utf8", HOOK_PATH], {
        cwd: repo,
        input: JSON.stringify(payload),
        encoding: "utf-8",
        env: hostEnv(opts.env ?? { CLAUDE_PROJECT_DIR: repo }),
      });
      let json: Record<string, unknown> | null = null;
      if (r.stdout.trim())
        json = JSON.parse(r.stdout) as Record<string, unknown>;
      return { status: r.status, stdout: r.stdout, json };
    }

    function decision(r: HookResult): string | undefined {
      const out = r.json?.hookSpecificOutput as
        | { permissionDecision?: string }
        | undefined;
      return out?.permissionDecision;
    }

    function reason(r: HookResult): string {
      const out = r.json?.hookSpecificOutput as
        | { permissionDecisionReason?: string }
        | undefined;
      return out?.permissionDecisionReason ?? "";
    }

    const prepareActiveTask = pristineProject((repo) => {
      execFileSync("git", ["init", "-q", repo]);
      const trellis = path.join(repo, ".trellis");
      const taskDir = path.join(trellis, "tasks", TASK);
      fs.mkdirSync(taskDir, { recursive: true });
      fs.writeFileSync(
        path.join(taskDir, "task.json"),
        JSON.stringify({
          id: TASK,
          name: TASK,
          title: TASK,
          status: "in_progress",
          meta: {},
          children: [],
        }) + "\n",
      );
      fs.writeFileSync(path.join(taskDir, "prd.md"), "GATE PRD\n");
      fs.cpSync(TEMPLATE_SCRIPTS, path.join(trellis, "scripts"), {
        recursive: true,
      });
      fs.writeFileSync(path.join(trellis, ".developer"), "name=tester\n");
      const start = spawnSync(
        python,
        [
          "-B", // Keep the seed free of bytecode referencing the original checkout.
          "-X",
          "utf8",
          path.join(".trellis", "scripts", "task.py"),
          "start",
          TASK,
        ],
        { cwd: repo, encoding: "utf-8", env: hostEnv({}) },
      );
      expect(start.status, start.stderr).toBe(0);
    });

    beforeEach(() => {
      repo = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-gate-"));
      taskDir = path.join(repo, ".trellis", "tasks", TASK);
      return prepareActiveTask(repo);
    });

    afterEach(() => {
      fs.rmSync(repo, { recursive: true, force: true });
    });

    it("denies an unreleased dispatch and asks for a labelled self-check", () => {
      const r = runHook(
        { subagent_type: "trellis-implement", prompt: "Implement it" },
        { transcript: writeTranscript([userLine("继续实现这个功能")]) },
      );
      expect(r.status).toBe(0);
      expect(decision(r)).toBe("deny");
      expect(reason(r)).toContain("自检");
      expect(r.stdout).not.toContain("GATE PRD");
    });

    const finalPrompt = `Active task: .trellis/tasks/${TASK}\nFinal trellis-check`;

    it("gates native and custom dispatches, not unrelated tools", () => {
      for (const role of ["Explore", "custom", ""]) {
        const input = { subagent_type: role, prompt: "用子代理" };
        expect(decision(runHook(input))).toBe("deny");
        expect(runHook(input, { extra: { tool_name: "Read" } }).stdout).toBe(
          "",
        );
      }
    });

    it.each([
      "CODEBUDDY_PROJECT_DIR",
      "FACTORY_PROJECT_DIR",
      "ZCODE_PROJECT_DIR",
    ])("%s binds a Task to its latest submitted turn", (key) => {
      const env = { [key]: repo };
      const submit = (prompt: string) =>
        runHook(
          {},
          {
            env,
            extra: {
              hook_event_name: "UserPromptSubmit",
              prompt,
              message_id: "m1",
            },
          },
        );
      const task = (session_id = "s-1") =>
        runHook(
          { subagent_type: "Explore" },
          { env, extra: { session_id, tool_name: "Task", message_id: "m1" } },
        );
      expect(decision(task())).toBe("deny");
      expect(submit("请用子代理调研").status).toBe(0);
      expect(task().stdout).toBe("");
      expect(decision(task("s-2"))).toBe("deny");
      submit("按你推荐的来");
      expect(decision(task())).toBe("deny");
    });

    it("binds approval to the immediately preceding recommendation and role", () => {
      const plan = {
        type: "assistant",
        message: {
          role: "assistant",
          content: "推荐方案：使用子代理独立审查。",
        },
      };
      const agree = userLine("按你推荐的来");
      const check = (lines: unknown[], role = "trellis-check") =>
        decision(
          runHook(
            { subagent_type: role, prompt: finalPrompt },
            { transcript: writeTranscript(lines) },
          ),
        );
      expect(check([plan, agree])).toBe("allow");
      expect(check([plan, agree], "trellis-implement")).toBe("deny");
      fs.writeFileSync(path.join(taskDir, "design.md"), "design");
      expect(check([plan, userLine("换个方案"), agree])).toBe("deny");
      expect(check([agree])).toBe("deny");
      expect(check([plan, userLine("不用子代理")])).toBe("deny");
    });

    it("requires a final check marker on a task that has design.md", () => {
      fs.writeFileSync(path.join(taskDir, "design.md"), "GATE DESIGN\n");
      expect(
        decision(
          runHook({ subagent_type: "trellis-check", prompt: "Check it" }),
        ),
      ).toBe("deny");
      const r = runHook({
        subagent_type: "trellis-check",
        prompt: finalPrompt,
      });
      expect(decision(r)).toBe("allow");
      expect(r.stdout).toContain("GATE PRD");
    });

    it.each(refusals)("rejects non-affirmative intent: %s", (text) => {
      const result = runHook(
        { subagent_type: "trellis-check", prompt: "Check it" },
        { transcript: writeTranscript([userLine(text)]) },
      );
      expect(decision(result)).toBe("deny");
    });

    it("requires affirmative intent and prioritizes refusal over design", () => {
      const check = (text: string) =>
        decision(
          runHook(
            { subagent_type: "trellis-check", prompt: "Check it" },
            { transcript: writeTranscript([userLine(text)]) },
          ),
        );
      expect.soft(check(reviewRequest)).toBe("allow");
      expect.soft(check("为什么又派了子代理？")).toBe("deny");
      expect.soft(check("不需要独立检查")).toBe("deny");
      expect.soft(check("使用子代理有什么问题？")).toBe("deny");
      expect.soft(check("请独立审查这次改动")).toBe("allow");
      fs.writeFileSync(path.join(taskDir, "design.md"), "# Design");
      expect.soft(check("不要派发子代理")).toBe("deny");
    });

    it("limits automatic checks across processes and honors inline before user intent", () => {
      const file = path.join(taskDir, "task.json");
      const task = JSON.parse(fs.readFileSync(file, "utf8"));
      const check = (text: string) =>
        decision(
          runHook(
            { subagent_type: "trellis-check", prompt: finalPrompt },
            { transcript: writeTranscript([userLine(text)]) },
          ),
        );
      fs.writeFileSync(path.join(taskDir, "design.md"), "# Design");
      fs.writeFileSync(file, JSON.stringify({ ...task, status: "planning" }));
      expect.soft(check("继续")).toBe("deny");
      fs.writeFileSync(file, JSON.stringify(task));
      expect.soft(check("继续")).toBe("allow");
      expect.soft(check("继续")).toBe("deny");
      expect.soft(check("请独立审查")).toBe("allow");
      fs.writeFileSync(
        path.join(repo, ".trellis", "config.yaml"),
        "dispatch_mode: inline\n",
      );
      expect.soft(check("请独立审查")).toBe("deny");
    });

    it("denies a check when the task has no design.md", () => {
      const r = runHook({ subagent_type: "trellis-check", prompt: "Check it" });
      expect(decision(r)).toBe("deny");
    });

    it("releases when the user's latest message asks for a sub-agent", () => {
      const transcript = writeTranscript([
        userLine("先看看代码"),
        {
          type: "assistant",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "好的" }],
          },
        },
        userLine("这次用子代理去实现吧"),
        {
          type: "user",
          message: {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "t1", content: "ok" },
            ],
          },
        },
      ]);
      const r = runHook(
        { subagent_type: "trellis-implement", prompt: "Implement it" },
        { transcript },
      );
      expect(decision(r)).toBe("allow");
      expect(r.stdout).toContain("GATE PRD");
    });

    it("reads the request from text blocks and ignores an earlier request", () => {
      const transcript = writeTranscript([
        userLine("用子代理实现"),
        {
          type: "user",
          message: {
            role: "user",
            content: [{ type: "text", text: "不要用子代理，直接改" }],
          },
        },
      ]);
      const r = runHook(
        { subagent_type: "trellis-implement", prompt: "Implement it" },
        { transcript },
      );
      expect(decision(r)).toBe("deny");
    });

    it("gates a dispatch when no task is active", () => {
      fs.rmSync(path.join(repo, ".trellis", ".runtime"), {
        recursive: true,
        force: true,
      });
      const denied = runHook(
        { subagent_type: "trellis-implement", prompt: "Implement it" },
        { transcript: writeTranscript([userLine("改一下这个函数")]) },
      );
      expect(decision(denied)).toBe("deny");

      const requested = runHook(
        { subagent_type: "trellis-implement", prompt: "Implement it" },
        { transcript: writeTranscript([userLine("派子代理去改")]) },
      );
      expect(decision(requested)).toBeUndefined();
      expect(requested.status).toBe(0);
    });

    it("preserves Cursor injection and rejects nested Claude dispatch", () => {
      const cursor = runHook(
        { subagent_type: "trellis-implement", prompt: "Implement it" },
        { env: { CURSOR_PROJECT_DIR: repo }, extra: { cursor_version: "1.0" } },
      );
      expect(cursor.json?.permission).toBe("allow");

      const nested = runHook(
        { subagent_type: "trellis-implement", prompt: "Implement it" },
        { extra: { agent_id: "a-1", agent_type: "trellis-implement" } },
      );
      expect(decision(nested)).toBe("deny");
    });
  },
);
