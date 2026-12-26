import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";
import { getSharedHookScripts } from "../src/templates/shared-hooks/index.js";
import { TrellisContext } from "../src/templates/opencode/lib/trellis-context.js";
import { taskRepoFixture } from "./task-repo-fixture.js";

afterEach(() => {
  clearManifestCache();
});
describe("regression: current-task path normalization", () => {
  let tmpDir: string;
  const {
    claudeSessionStart,
    codexSessionStart,
    copilotSessionStart,
    firstReplyNoticeSentence,
    writeProjectFile,
    writeLegacyCurrentTask,
    writeSessionContext,
    setupTaskRepo,
    runPython,
    runPythonWithLegacyStdinLocale,
    expectTemplateContent,
    writeWorkflowStateHook,
    runInjectWorkflowStateWithInput,
  } = taskRepoFixture(() => tmpDir);

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-current-task-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("prints one plain prompt for Kiro agentSpawn", () => {
    setupTaskRepo();
    writeProjectFile(".git/HEAD", "ref: refs/heads/main\n");
    const hook = ".kiro/hooks/inject-subagent-context.py";
    writeProjectFile(
      hook,
      expectTemplateContent(
        getSharedHookScripts().find(
          (h) => h.name === "inject-subagent-context.py",
        )?.content,
        hook,
      ),
    );
    const output = runPython(
      hook,
      JSON.stringify({ agent_name: "trellis-research", cwd: tmpDir }),
    );
    expect(output.match(/# Research Agent Task/g)).toHaveLength(1);
    expect(output).not.toContain("hookSpecificOutput");
  });

  it("[session-current-task] Cursor preToolUse injects context for custom Task subagents", () => {
    setupTaskRepo();
    writeProjectFile(path.join(".git", "HEAD"), "ref: refs/heads/main\n");
    const injectSubagentContextScript = getSharedHookScripts().find(
      (hook) => hook.name === "inject-subagent-context.py",
    )?.content;
    writeProjectFile(
      path.join(".cursor", "hooks", "inject-subagent-context.py"),
      expectTemplateContent(
        injectSubagentContextScript,
        "inject-subagent-context hook",
      ),
    );
    writeProjectFile(
      path.join(".trellis", ".runtime", "sessions", "cursor_parent-a.json"),
      JSON.stringify(
        {
          current_task: ".trellis/tasks/issue-106",
          current_run: null,
          platform: "cursor",
        },
        null,
        2,
      ),
    );

    const unicodePrompt = "检查测试质量。\n第二行 TOKEN_CURSOR_HOOK_TEST";
    const hookOutput = runPythonWithLegacyStdinLocale(
      path.join(".cursor", "hooks", "inject-subagent-context.py"),
      JSON.stringify({
        cursor_version: "3.2.11",
        hook_event_name: "preToolUse",
        tool_name: "Subagent",
        tool_input: {
          prompt: unicodePrompt,
          subagent_type: {
            custom: {
              name: "trellis-implement",
            },
          },
        },
        conversation_id: "parent-a",
        cwd: tmpDir,
      }),
    );

    const parsed = JSON.parse(hookOutput) as {
      permission?: string;
      updated_input?: { prompt?: string };
      hookSpecificOutput?: { updatedInput?: { prompt?: string } };
    };
    const prompt = parsed.updated_input?.prompt ?? "";

    expect(parsed.permission).toBe("allow");
    expect(prompt).toContain(
      "=== .trellis/tasks/issue-106/prd.md (Requirements) ===",
    );
    expect(prompt).toContain(unicodePrompt);
    expect(parsed.hookSpecificOutput?.updatedInput?.prompt).toBe(prompt);
  });

  it("[session-current-task] CodeBuddy preToolUse injects context for subagent_name Task subagents", () => {
    // CodeBuddy's Task tool names its sub-agent parameter `subagent_name`
    // (not `subagent_type`). The shared hook must accept both spellings.
    setupTaskRepo();
    writeProjectFile(path.join(".git", "HEAD"), "ref: refs/heads/main\n");
    const injectSubagentContextScript = getSharedHookScripts().find(
      (hook) => hook.name === "inject-subagent-context.py",
    )?.content;
    writeProjectFile(
      path.join(".codebuddy", "hooks", "inject-subagent-context.py"),
      expectTemplateContent(
        injectSubagentContextScript,
        "inject-subagent-context hook",
      ),
    );
    writeProjectFile(
      path.join(".trellis", ".runtime", "sessions", "codebuddy_parent-a.json"),
      JSON.stringify(
        {
          current_task: ".trellis/tasks/issue-106",
          current_run: null,
          platform: "codebuddy",
        },
        null,
        2,
      ),
    );
    // Decoy: CodeBuddy exports CLAUDE_PROJECT_DIR as a compatibility alias
    // alongside its own variable, so a hook that probes the alias first
    // resolves the key `claude_parent-a` and reads THIS pointer instead. Both
    // files use the same session id on purpose — that is what the real host
    // produces, and it is why the collision is invisible without a decoy.
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-999", "prd.md"),
      "# Wrong task\n\nTOKEN_WRONG_TASK_MUST_NOT_APPEAR\n",
    );
    writeProjectFile(
      path.join(".trellis", ".runtime", "sessions", "claude_parent-a.json"),
      JSON.stringify(
        {
          current_task: ".trellis/tasks/issue-999",
          current_run: null,
          platform: "claude",
        },
        null,
        2,
      ),
    );

    runPython(
      path.join(".codebuddy", "hooks", "inject-subagent-context.py"),
      JSON.stringify({
        hook_event_name: "UserPromptSubmit",
        session_id: "parent-a",
        prompt: "请使用子代理实现",
        cwd: tmpDir,
      }),
    );
    const unicodePrompt = "检查测试质量。\n第二行 TOKEN_CODEBUDDY_HOOK_TEST";
    const hookOutput = runPython(
      path.join(".codebuddy", "hooks", "inject-subagent-context.py"),
      JSON.stringify({
        hook_event_name: "preToolUse",
        tool_name: "task",
        tool_input: {
          prompt: unicodePrompt,
          subagent_name: "trellis-implement",
        },
        session_id: "parent-a",
        cwd: tmpDir,
      }),
      // Both variables are set, as CodeBuddy really does. Setting only
      // CODEBUDDY_PROJECT_DIR would keep the test hermetic but let a wrong
      // probe order pass, which is how the ordering bug survived here after
      // it was fixed in the other two shared hooks.
      { CODEBUDDY_PROJECT_DIR: tmpDir, CLAUDE_PROJECT_DIR: tmpDir },
    );

    const parsed = JSON.parse(hookOutput) as {
      permission?: string;
      updated_input?: { prompt?: string };
      hookSpecificOutput?: { updatedInput?: { prompt?: string } };
    };
    const prompt = parsed.updated_input?.prompt ?? "";

    expect(parsed.permission).toBe("allow");
    expect(prompt).toContain(
      "=== .trellis/tasks/issue-106/prd.md (Requirements) ===",
    );
    expect(prompt).not.toContain("TOKEN_WRONG_TASK_MUST_NOT_APPEAR");
    expect(prompt).toContain(unicodePrompt);
    expect(parsed.hookSpecificOutput?.updatedInput?.prompt).toBe(prompt);
  });

  it("[session-current-task] Cursor generic subagents do not receive Trellis jsonl injection", () => {
    setupTaskRepo();
    writeProjectFile(path.join(".git", "HEAD"), "ref: refs/heads/main\n");
    const injectSubagentContextScript = getSharedHookScripts().find(
      (hook) => hook.name === "inject-subagent-context.py",
    )?.content;
    writeProjectFile(
      path.join(".cursor", "hooks", "inject-subagent-context.py"),
      expectTemplateContent(
        injectSubagentContextScript,
        "inject-subagent-context hook",
      ),
    );
    writeProjectFile(
      path.join(".trellis", ".runtime", "sessions", "cursor_parent-a.json"),
      JSON.stringify(
        {
          current_task: ".trellis/tasks/issue-106",
          current_run: null,
          platform: "cursor",
        },
        null,
        2,
      ),
    );

    const hookOutput = runPython(
      path.join(".cursor", "hooks", "inject-subagent-context.py"),
      JSON.stringify({
        cursor_version: "3.2.11",
        hook_event_name: "preToolUse",
        tool_name: "Subagent",
        tool_input: {
          prompt: "Report whether TOKEN_CURSOR_HOOK_TEST is visible.",
          subagent_type: "generalPurpose",
        },
        conversation_id: "parent-a",
        cwd: tmpDir,
      }),
    );

    expect(hookOutput.trim()).toBe("");
  });

  it("[codex-native-subagents] SubagentStart injects a marker and the valid parent task", () => {
    setupTaskRepo();
    writeProjectFile(path.join(".git", "HEAD"), "ref: refs/heads/main\n");
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "implement.jsonl"),
      '{"file":"src/implement-context.md","reason":"implement contract"}\n',
    );
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "design.md"),
      "TOKEN_CODEX_DESIGN\n",
    );
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "implement.md"),
      "TOKEN_CODEX_PLAN\n",
    );
    writeProjectFile("src/implement-context.md", "TOKEN_CODEX_IMPLEMENT\n");
    writeSessionContext("codex_parent-a", ".trellis/tasks/issue-106");
    const injectSubagentContextScript = getSharedHookScripts().find(
      (hook) => hook.name === "inject-subagent-context.py",
    )?.content;
    const hookPath = path.join(".codex", "hooks", "inject-subagent-context.py");
    writeProjectFile(
      hookPath,
      expectTemplateContent(
        injectSubagentContextScript,
        "codex inject-subagent-context hook",
      ),
    );

    const output = runPython(
      hookPath,
      JSON.stringify({
        hook_event_name: "SubagentStart",
        agent_type: "trellis-implement",
        session_id: "parent-a",
        cwd: tmpDir,
      }),
    );
    const parsed = JSON.parse(output) as {
      hookSpecificOutput?: {
        hookEventName?: string;
        additionalContext?: string;
      };
    };
    const context = parsed.hookSpecificOutput?.additionalContext ?? "";

    expect(parsed.hookSpecificOutput?.hookEventName).toBe("SubagentStart");
    expect(context).toContain("<!-- trellis-hook-injected -->");
    expect(context).toContain("Trellis Native Implement Subagent");
    expect(context).toContain("`trellis-implement` role");
    expect(context).toContain("Active task: .trellis/tasks/issue-106");
    expect(context).toContain("TOKEN_CODEX_IMPLEMENT");
    expect(context).toContain("TOKEN_CODEX_DESIGN");
    expect(context).toContain("TOKEN_CODEX_PLAN");
  });

  it("[codex-native-subagents] implement and check preserve curated context before task artifacts", () => {
    setupTaskRepo();
    writeProjectFile(path.join(".git", "HEAD"), "ref: refs/heads/main\n");
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "implement.jsonl"),
      '{"file":"src/implement-order.md","reason":"implement ordering"}\n',
    );
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "check.jsonl"),
      '{"file":"src/check-order.md","reason":"check ordering"}\n',
    );
    writeProjectFile("src/implement-order.md", "TOKEN_IMPLEMENT_ORDER\n");
    writeProjectFile("src/check-order.md", "TOKEN_CHECK_ORDER\n");
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "prd.md"),
      "TOKEN_PRD_ORDER\n",
    );
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "design.md"),
      "TOKEN_DESIGN_ORDER\n",
    );
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "implement.md"),
      "TOKEN_PLAN_ORDER\n",
    );
    writeSessionContext("codex_parent-order", ".trellis/tasks/issue-106");
    const injectSubagentContextScript = getSharedHookScripts().find(
      (hook) => hook.name === "inject-subagent-context.py",
    )?.content;
    const hookPath = path.join(".codex", "hooks", "inject-subagent-context.py");
    writeProjectFile(
      hookPath,
      expectTemplateContent(
        injectSubagentContextScript,
        "codex inject-subagent-context hook",
      ),
    );

    for (const [agentType, curatedToken] of [
      ["trellis-implement", "TOKEN_IMPLEMENT_ORDER"],
      ["trellis-check", "TOKEN_CHECK_ORDER"],
    ] as const) {
      const output = runPython(
        hookPath,
        JSON.stringify({
          hook_event_name: "SubagentStart",
          agent_type: agentType,
          session_id: "parent-order",
          cwd: tmpDir,
        }),
      );
      const parsed = JSON.parse(output) as {
        hookSpecificOutput: { additionalContext: string };
      };
      const context = parsed.hookSpecificOutput.additionalContext;
      const positions = [
        context.indexOf(curatedToken),
        context.indexOf("TOKEN_PRD_ORDER"),
        context.indexOf("TOKEN_DESIGN_ORDER"),
        context.indexOf("TOKEN_PLAN_ORDER"),
      ];

      for (const position of positions) {
        expect(position).toBeGreaterThanOrEqual(0);
      }
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
    }
  });

  it("[codex-native-subagents] research gets its task path without implement or check manifests", () => {
    setupTaskRepo();
    writeProjectFile(path.join(".git", "HEAD"), "ref: refs/heads/main\n");
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "implement.jsonl"),
      '{"file":"src/implement-private.md","reason":"must stay isolated"}\n',
    );
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "check.jsonl"),
      '{"file":"src/check-private.md","reason":"must stay isolated"}\n',
    );
    writeProjectFile("src/implement-private.md", "TOKEN_IMPLEMENT_PRIVATE\n");
    writeProjectFile("src/check-private.md", "TOKEN_CHECK_PRIVATE\n");
    writeSessionContext("codex_research-parent", ".trellis/tasks/issue-106");
    const injectSubagentContextScript = getSharedHookScripts().find(
      (hook) => hook.name === "inject-subagent-context.py",
    )?.content;
    const hookPath = path.join(".codex", "hooks", "inject-subagent-context.py");
    writeProjectFile(
      hookPath,
      expectTemplateContent(
        injectSubagentContextScript,
        "codex inject-subagent-context hook",
      ),
    );

    const output = runPython(
      hookPath,
      JSON.stringify({
        hook_event_name: "SubagentStart",
        agent_type: "trellis-research",
        session_id: "research-parent",
        cwd: tmpDir,
      }),
    );
    const parsed = JSON.parse(output) as {
      hookSpecificOutput: { additionalContext: string };
    };
    const context = parsed.hookSpecificOutput.additionalContext;

    expect(context).toContain("Active task: .trellis/tasks/issue-106");
    expect(context).toContain("Project Spec Directory Structure");
    expect(context).not.toContain("TOKEN_IMPLEMENT_PRIVATE");
    expect(context).not.toContain("TOKEN_CHECK_PRIVATE");
    expect(context).not.toContain("implement.jsonl");
    expect(context).not.toContain("check.jsonl");
  });

  it("[codex-native-subagents] unknown or malformed parents never borrow a sole session task", () => {
    setupTaskRepo();
    writeProjectFile(path.join(".git", "HEAD"), "ref: refs/heads/main\n");
    writeSessionContext("codex_unrelated", ".trellis/tasks/issue-106");
    const injectSubagentContextScript = getSharedHookScripts().find(
      (hook) => hook.name === "inject-subagent-context.py",
    )?.content;
    const hookPath = path.join(".codex", "hooks", "inject-subagent-context.py");
    writeProjectFile(
      hookPath,
      expectTemplateContent(
        injectSubagentContextScript,
        "codex inject-subagent-context hook",
      ),
    );

    for (const sessionId of ["missing-parent", { id: "malformed" }, "  "]) {
      const output = runPython(
        hookPath,
        JSON.stringify({
          hook_event_name: "SubagentStart",
          agent_type: "trellis-implement",
          session_id: sessionId,
          cwd: tmpDir,
        }),
      );
      expect(output.trim()).toBe("");
    }
  });

  it("[codex-native-subagents] parent session isolates concurrent tasks and ignores inherited context", () => {
    setupTaskRepo();
    writeProjectFile(path.join(".git", "HEAD"), "ref: refs/heads/main\n");
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "implement.jsonl"),
      '{"file":"src/session-a.md","reason":"session A only"}\n',
    );
    writeProjectFile("src/session-a.md", "TOKEN_CODEX_SESSION_A\n");
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-107", "task.json"),
      JSON.stringify({ title: "Issue 107", status: "in_progress" }, null, 2),
    );
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-107", "prd.md"),
      "TOKEN_CODEX_PRD_B\n",
    );
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-107", "implement.jsonl"),
      '{"file":"src/session-b.md","reason":"session B only"}\n',
    );
    writeProjectFile("src/session-b.md", "TOKEN_CODEX_SESSION_B\n");
    writeSessionContext("codex_parent-a", ".trellis/tasks/issue-106");
    writeSessionContext("codex_parent-b", ".trellis/tasks/issue-107");
    const injectSubagentContextScript = getSharedHookScripts().find(
      (hook) => hook.name === "inject-subagent-context.py",
    )?.content;
    const hookPath = path.join(".codex", "hooks", "inject-subagent-context.py");
    writeProjectFile(
      hookPath,
      expectTemplateContent(
        injectSubagentContextScript,
        "codex inject-subagent-context hook",
      ),
    );

    const outputFor = (sessionId: string, env: NodeJS.ProcessEnv = {}) => {
      const output = runPython(
        hookPath,
        JSON.stringify({
          hook_event_name: "SubagentStart",
          agent_type: "trellis-implement",
          session_id: sessionId,
          cwd: tmpDir,
        }),
        env,
      );
      return (
        JSON.parse(output) as {
          hookSpecificOutput: { additionalContext: string };
        }
      ).hookSpecificOutput.additionalContext;
    };

    const sessionA = outputFor("parent-a");
    const sessionB = outputFor("parent-b");
    const parentWins = outputFor("parent-a", {
      TRELLIS_CONTEXT_ID: "codex_parent-b",
    });

    expect(sessionA).toContain("TOKEN_CODEX_SESSION_A");
    expect(sessionA).not.toContain("TOKEN_CODEX_SESSION_B");
    expect(sessionB).toContain("TOKEN_CODEX_SESSION_B");
    expect(sessionB).not.toContain("TOKEN_CODEX_SESSION_A");
    expect(parentWins).toContain("TOKEN_CODEX_SESSION_A");
    expect(parentWins).not.toContain("TOKEN_CODEX_SESSION_B");
  });

  it("[codex-native-subagents] non-Trellis SubagentStart agents stay silent", () => {
    setupTaskRepo();
    writeProjectFile(path.join(".git", "HEAD"), "ref: refs/heads/main\n");
    writeSessionContext("codex_parent-a", ".trellis/tasks/issue-106");
    const injectSubagentContextScript = getSharedHookScripts().find(
      (hook) => hook.name === "inject-subagent-context.py",
    )?.content;
    const hookPath = path.join(".codex", "hooks", "inject-subagent-context.py");
    writeProjectFile(
      hookPath,
      expectTemplateContent(
        injectSubagentContextScript,
        "codex inject-subagent-context hook",
      ),
    );

    const output = runPython(
      hookPath,
      JSON.stringify({
        hook_event_name: "SubagentStart",
        agent_type: "general-purpose-reviewer",
        session_id: "parent-a",
        cwd: tmpDir,
      }),
    );

    expect(output.trim()).toBe("");
  });

  it("[session-current-task] Cursor hook uses conversation_id when transcript_path is null", () => {
    setupTaskRepo();
    writeLegacyCurrentTask(".trellis/tasks/issue-106");
    writeWorkflowStateHook();
    writeProjectFile(
      path.join(".trellis", "tasks", "cursor-task", "task.json"),
      JSON.stringify(
        {
          id: "cursor-task",
          title: "Cursor task",
          status: "in_progress",
        },
        null,
        2,
      ),
    );
    writeProjectFile(
      path.join(".trellis", ".runtime", "sessions", "cursor_cursor-a.json"),
      JSON.stringify(
        {
          current_task: ".trellis/tasks/cursor-task",
          platform: "cursor",
        },
        null,
        2,
      ),
    );

    const parsed = JSON.parse(
      runInjectWorkflowStateWithInput({
        cwd: tmpDir,
        cursor_version: "3.1.17",
        conversation_id: "cursor-a",
        transcript_path: null,
      }),
    ) as {
      hookSpecificOutput: { additionalContext: string };
    };

    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      "Task: cursor-task (in_progress)",
    );
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain(
      "Source:",
    );
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain(
      "issue-106",
    );
  });

  it("[session-current-task] OpenCode resolver ignores legacy .current-task and uses plugin sessionID", () => {
    setupTaskRepo();
    writeLegacyCurrentTask(".trellis/tasks/issue-106");
    writeProjectFile(
      path.join(".trellis", "tasks", "opencode-task", "task.json"),
      JSON.stringify(
        {
          title: "OpenCode task",
          status: "in_progress",
        },
        null,
        2,
      ),
    );
    writeProjectFile(
      path.join(".trellis", ".runtime", "sessions", "opencode_oc-a.json"),
      JSON.stringify(
        {
          current_task: ".trellis/tasks/opencode-task",
          platform: "opencode",
        },
        null,
        2,
      ),
    );

    const ctx = new TrellisContext(tmpDir);
    // With no input, legacy `.current-task` MUST still be ignored. Issue #264
    // adds a single-session fallback that mirrors Python's
    // `_resolve_single_session_fallback` — with exactly one session file
    // present, the resolver picks it up (NOT the legacy file).
    const none = ctx.getActiveTask();
    expect(none.taskPath).toBe(".trellis/tasks/opencode-task");
    expect(none.source).toBe("session-fallback:opencode_oc-a");
    expect(none.stale).toBe(false);

    const active = ctx.getActiveTask({
      sessionID: "oc-a",
    });

    expect(active.taskPath).toBe(".trellis/tasks/opencode-task");
    expect(active.source).toBe("session:opencode_oc-a");
    expect(active.stale).toBe(false);
  });

  it("[session-current-task] OpenCode resolver ignores OPENCODE_RUN_ID and uses the plugin sessionID", () => {
    // Inverted from "prefers OPENCODE_RUN_ID" on 2026-08-06, matching the
    // Python-side inversion in `PURGED_ENV_NAMES` and in "task.py start
    // ignores OPENCODE_RUN_ID". The name is absent from OpenCode 1.18.13's
    // source and from the 1.17.18 binary (82 OPENCODE_* literals, no RUN_ID),
    // so the only way it was ever set was a stray host-shell export — which
    // hijacked the resolver rather than helping it.
    setupTaskRepo();
    writeProjectFile(
      path.join(".trellis", "tasks", "opencode-run-task", "task.json"),
      JSON.stringify(
        {
          title: "OpenCode run task",
          status: "in_progress",
          priority: "P1",
        },
        null,
        2,
      ),
    );
    writeProjectFile(
      path.join(".trellis", ".runtime", "sessions", "opencode_run-a.json"),
      JSON.stringify(
        {
          current_task: ".trellis/tasks/opencode-run-task",
          platform: "opencode",
        },
        null,
        2,
      ),
    );
    writeProjectFile(
      path.join(".trellis", ".runtime", "sessions", "opencode_oc-a.json"),
      JSON.stringify(
        {
          current_task: ".trellis/tasks/issue-106",
          platform: "opencode",
        },
        null,
        2,
      ),
    );

    const previous = process.env.OPENCODE_RUN_ID;
    process.env.OPENCODE_RUN_ID = "run-a";
    try {
      const active = new TrellisContext(tmpDir).getActiveTask({
        sessionID: "oc-a",
      });

      expect(active.source).toBe("session:opencode_oc-a");
      expect(active.taskPath).toBe(".trellis/tasks/issue-106");
      expect(active.stale).toBe(false);
    } finally {
      if (previous === undefined) {
        delete process.env.OPENCODE_RUN_ID;
      } else {
        process.env.OPENCODE_RUN_ID = previous;
      }
    }
  });

  it("[#412] shared and Codex contexts include an adaptive one-shot notice without changing payload shape", () => {
    setupTaskRepo();

    writeProjectFile(
      path.join(".claude", "hooks", "session-start.py"),
      expectTemplateContent(claudeSessionStart, "claude session-start"),
    );
    writeProjectFile(
      path.join(".codex", "hooks", "session-start.py"),
      expectTemplateContent(codexSessionStart, "codex session-start"),
    );

    const sharedPayload = JSON.parse(
      runPython(path.join(".claude", "hooks", "session-start.py")),
    ) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
      additional_context: string;
    };
    const codexPayload = JSON.parse(
      runPython(
        path.join(".codex", "hooks", "session-start.py"),
        JSON.stringify({ cwd: tmpDir }),
      ),
    ) as {
      suppressOutput: boolean;
      systemMessage: string;
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };

    expect(Object.keys(sharedPayload)).toEqual([
      "hookSpecificOutput",
      "additional_context",
    ]);
    expect(sharedPayload.additional_context).toBe(
      sharedPayload.hookSpecificOutput.additionalContext,
    );
    expect(Object.keys(codexPayload)).toEqual([
      "suppressOutput",
      "systemMessage",
      "hookSpecificOutput",
    ]);
    expect(codexPayload.suppressOutput).toBe(true);
    expect(codexPayload.systemMessage).toMatch(
      /^Trellis context injected \(\d+ chars\)$/,
    );

    for (const payload of [sharedPayload, codexPayload]) {
      expect(Object.keys(payload.hookSpecificOutput)).toEqual([
        "hookEventName",
        "additionalContext",
      ]);
      expect(payload.hookSpecificOutput.hookEventName).toBe("SessionStart");

      const ctx = payload.hookSpecificOutput.additionalContext;
      expect(ctx.startsWith("<session-context>")).toBe(true);
      expect(ctx).toContain("Trellis compact SessionStart context");
      expect(ctx).toContain("<first-reply-notice>");
      expect(ctx).toContain("the user's current request");
      expect(ctx).toContain("the user message that triggered this reply");
      expect(ctx).toContain("has no clear natural language");
      expect(ctx).toContain(
        "explicitly established project communication language",
      );
      expect(ctx).toContain("Trellis SessionStart ✓");
      expect(ctx).toContain("Continue directly with the user's request");
      expect(ctx).toContain(
        "must not alter the language used for the remainder of the response",
      );
      expect(ctx).toContain("This notice is one-shot");
      expect(ctx.indexOf("the user's current request")).toBeLessThan(
        ctx.indexOf("explicitly established project communication language"),
      );
      expect(
        ctx.indexOf("explicitly established project communication language"),
      ).toBeLessThan(ctx.indexOf("Trellis SessionStart ✓"));
      expect(ctx.indexOf("<first-reply-notice>")).toBeLessThan(
        ctx.indexOf("<current-state>"),
      );
      expect(ctx).toContain("<current-state>");
      expect(ctx).toContain("<trellis-workflow>");
      expect(ctx).toContain("<guidelines>");
      expect(ctx).toContain("<task-status>");
      expect(ctx).not.toContain("say once in Chinese");
      expect(ctx).not.toContain("exactly one short Chinese sentence");
      expect(ctx).not.toContain(firstReplyNoticeSentence);
    }
  });

  it("[#240] Codex SessionStart output uses compact context without generic sub-agent notice", () => {
    setupTaskRepo();
    writeProjectFile(
      path.join(".codex", "hooks", "session-start.py"),
      expectTemplateContent(codexSessionStart, "codex session-start"),
    );

    const payload = JSON.parse(
      runPython(
        path.join(".codex", "hooks", "session-start.py"),
        JSON.stringify({ cwd: tmpDir }),
      ),
    ) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };

    const ctx = payload.hookSpecificOutput.additionalContext;
    expect(payload.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(ctx.startsWith("<session-context>")).toBe(true);
    expect(ctx).toContain("Trellis compact SessionStart context");
    expect(ctx).toContain("Task context order for implementation/check");
    expect(ctx).toContain("design.md if present");
    expect(ctx).not.toContain("<sub-agent-notice>");
  });

  it("[#248] Copilot template does not assert Copilot ignores SessionStart hook output", () => {
    // GitHub #248: Microsoft's VS Code Agent hooks docs (preview, since VS
    // Code 1.110, Feb 2026) document SessionStart additionalContext as the
    // injection mechanism. The previous Trellis hook hardcoded a misleading
    // "currently ignores" claim in both the docstring and the runtime
    // systemMessage. Both must stay removed; Trellis should not re-introduce
    // a pessimistic absolute claim about Copilot's consumption behavior.
    const content = expectTemplateContent(
      copilotSessionStart,
      "copilot session-start",
    );

    expect(content).not.toContain(
      "documented SessionStart behavior ignores hook output",
    );
    expect(content).not.toContain(
      "Copilot currently ignores sessionStart hook output",
    );
    expect(content).not.toContain("systemMessage");
    expect(content).not.toContain("Trellis context injected");
    expect(content).not.toContain(firstReplyNoticeSentence);
  });

  it("[#248] Copilot SessionStart payload omits systemMessage and emits spec-compliant additionalContext", () => {
    setupTaskRepo();

    writeProjectFile(
      path.join(".github", "copilot", "hooks", "session-start.py"),
      expectTemplateContent(copilotSessionStart, "copilot session-start"),
    );

    const payload = JSON.parse(
      runPython(
        path.join(".github", "copilot", "hooks", "session-start.py"),
        JSON.stringify({ cwd: tmpDir }),
      ),
    ) as {
      systemMessage?: string;
      suppressOutput?: boolean;
      additionalContext?: string;
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };

    // systemMessage must be absent — the old "currently ignores" diagnostic
    // was surfacing to users as a perceived Copilot bug (GitHub #248).
    expect(payload.systemMessage).toBeUndefined();
    expect(payload.suppressOutput).toBe(true);
    expect(payload.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(payload.additionalContext).toBe(
      payload.hookSpecificOutput.additionalContext,
    );
    expect(payload.hookSpecificOutput.additionalContext.length).toBeGreaterThan(
      0,
    );
    expect(payload.hookSpecificOutput.additionalContext).not.toContain(
      "<first-reply-notice>",
    );
    expect(payload.hookSpecificOutput.additionalContext).not.toContain(
      firstReplyNoticeSentence,
    );
  });

  it("[workflow-v2] shared session-start summarizes in-progress context without auto-dispatch approval", () => {
    setupTaskRepo();
    writeSessionContext("claude_session-a", ".trellis/tasks/issue-106");

    writeProjectFile(
      path.join(".claude", "hooks", "session-start.py"),
      expectTemplateContent(claudeSessionStart, "claude session-start"),
    );

    const rawOutput = runPython(
      path.join(".claude", "hooks", "session-start.py"),
      JSON.stringify({ cwd: tmpDir, session_id: "session-a" }),
    );
    expect(rawOutput).toContain("Status: IN_PROGRESS");
    expect(rawOutput).toContain("Implementation/check context order");
    expect(rawOutput).toContain("prd.md");
    expect(rawOutput).toContain("design.md if present");
    expect(rawOutput).toContain("implement.md if present");
    expect(rawOutput).not.toContain("if you stay in the main session");
    expect(rawOutput).not.toContain("Next required action: dispatch");
    expect(rawOutput).not.toContain("If there is an active task, ask whether");
    expect(rawOutput).toContain("load details on demand");
  });

  it("[trellis-hooks-env] runtime: shared hooks emit no additionalContext when TRELLIS_HOOKS=0", () => {
    setupTaskRepo();
    writeSessionContext("claude_session-a", ".trellis/tasks/issue-106");

    const claudeSession = expectTemplateContent(
      claudeSessionStart,
      "claude session-start",
    );
    const workflowState = expectTemplateContent(
      getSharedHookScripts().find((h) => h.name === "inject-workflow-state.py")
        ?.content,
      "inject-workflow-state",
    );
    writeProjectFile(
      path.join(".claude", "hooks", "session-start.py"),
      claudeSession,
    );
    writeProjectFile(
      path.join(".claude", "hooks", "inject-workflow-state.py"),
      workflowState,
    );

    const stdinPayload = JSON.stringify({
      cwd: tmpDir,
      session_id: "session-a",
    });

    // Baseline: gate off, hooks emit content (sanity check)
    const baselineSession = runPython(
      path.join(".claude", "hooks", "session-start.py"),
      stdinPayload,
    );
    expect(baselineSession).toContain("hookSpecificOutput");

    // With TRELLIS_HOOKS=0: shared hooks short-circuit with empty stdout
    const gatedSession = runPython(
      path.join(".claude", "hooks", "session-start.py"),
      stdinPayload,
      { TRELLIS_HOOKS: "0" },
    );
    expect(gatedSession.trim()).toBe("");

    const gatedWorkflow = runPython(
      path.join(".claude", "hooks", "inject-workflow-state.py"),
      stdinPayload,
      { TRELLIS_HOOKS: "0" },
    );
    expect(gatedWorkflow.trim()).toBe("");

    // TRELLIS_DISABLE_HOOKS=1 has the same effect
    const gatedAlt = runPython(
      path.join(".claude", "hooks", "session-start.py"),
      stdinPayload,
      { TRELLIS_DISABLE_HOOKS: "1" },
    );
    expect(gatedAlt.trim()).toBe("");
  });
});
