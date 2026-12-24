import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";
import { taskRepoFixture } from "./task-repo-fixture.js";

afterEach(() => {
  clearManifestCache();
});
describe("regression: current-task path normalization", () => {
  let tmpDir: string;
  const {
    pythonCmd,
    writeTrellisScripts,
    writeProjectFile,
    writeLegacyCurrentTask,
    writeSessionContext,
    sessionEnv,
    setupTaskRepo,
    runPython,
    expectTemplateContent,
    injectWorkflowStateScript,
    writeWorkflowStateHook,
    runInjectWorkflowStateWithInput,
  } = taskRepoFixture(() => tmpDir);

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-current-task-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function setStatus(status: string): void {
    const taskJsonPath = path.join(
      tmpDir,
      ".trellis",
      "tasks",
      "issue-106",
      "task.json",
    );
    const data = JSON.parse(fs.readFileSync(taskJsonPath, "utf-8")) as {
      status: string;
    };
    data.status = status;
    fs.writeFileSync(taskJsonPath, JSON.stringify(data, null, 2));
  }

  function writeWorkflowMd(body: string): void {
    writeProjectFile(path.join(".trellis", "workflow.md"), body);
  }

  function runInjectWorkflowState(cwdOverride?: string): string {
    return runInjectWorkflowStateWithInput({
      cwd: cwdOverride ?? tmpDir,
      session_id: "workflow-a",
    });
  }

  it("[workflow-state] missing/empty workflow.md degrades to generic line (post-R5: no fallback dict)", () => {
    setupTaskRepo();
    writeSessionContext("session_workflow-a", ".trellis/tasks/issue-106");
    writeWorkflowStateHook();
    // overwrite workflow.md with empty content (no tag blocks). After
    // v0.5.0-rc.0 the fallback dict was removed — the hook now degrades
    // to the generic "Refer to workflow.md" line so users see (and fix) the
    // broken state instead of being silently masked by hardcoded text.
    writeWorkflowMd("# Empty\n");

    const output = runInjectWorkflowState();
    const parsed = JSON.parse(output) as {
      hookSpecificOutput: { additionalContext: string };
    };
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      "Task: issue-106 (in_progress)",
    );
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      "Refer to workflow.md",
    );
    // Hardcoded fallback wording must NOT appear post-R5
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain(
      "trellis-implement → trellis-check",
    );
  });

  it("[workflow-state] in_progress tag in workflow.md mentions Phase 3.4 commit (R1 invariant)", () => {
    setupTaskRepo();
    writeSessionContext("session_workflow-a", ".trellis/tasks/issue-106");
    writeWorkflowStateHook();
    // Write a workflow.md containing only the in_progress tag with the
    // canonical Phase 3.4 commit reminder. This guards against future
    // regressions that omit Phase 3.4 from the per-turn breadcrumb.
    writeWorkflowMd(
      "[workflow-state:in_progress]\n" +
        "Flow: trellis-implement → trellis-check → trellis-update-spec → commit (Phase 3.4) → /trellis:finish-work\n" +
        "[/workflow-state:in_progress]\n",
    );

    const parsed = JSON.parse(runInjectWorkflowState()) as {
      hookSpecificOutput: { additionalContext: string };
    };
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      "commit (Phase 3.4)",
    );
  });

  it("[workflow-state] workflow.md tag overrides hardcoded fallback", () => {
    setupTaskRepo();
    writeSessionContext("session_workflow-a", ".trellis/tasks/issue-106");
    writeWorkflowStateHook();
    writeWorkflowMd(
      "[workflow-state:in_progress]\nCUSTOM BODY from workflow.md\n[/workflow-state:in_progress]\n",
    );

    const parsed = JSON.parse(runInjectWorkflowState()) as {
      hookSpecificOutput: { additionalContext: string };
    };
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      "CUSTOM BODY from workflow.md",
    );
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain(
      "trellis-implement → trellis-check",
    );
  });

  it("[workflow-state-r5] inject-workflow-state.py contains no _FALLBACK_BREADCRUMBS dict (post-rc.0 collapse)", () => {
    // R5: the fallback breadcrumb dict was removed in v0.5.0-rc.0 to
    // collapse three sources (workflow.md / py / js) to one. This test
    // guards against accidental re-introduction.
    const py = injectWorkflowStateScript ?? "";
    expect(py).not.toMatch(/_FALLBACK_BREADCRUMBS\s*=\s*\{/);
  });

  it("[workflow-state-dispatch-mode-dedup] _codex_mode_banner and resolve_breadcrumb_key share one normalization helper", () => {
    // _codex_mode_banner and resolve_breadcrumb_key both normalize
    // codex.dispatch_mode to auto/inline (sub-agent alias, invalid → inline).
    // That cascade must live in exactly one place so the two never drift.
    const py = injectWorkflowStateScript ?? "";
    expect(py).toContain("def _resolve_codex_dispatch_mode(");
    const cascadeOccurrences = (
      py.match(/cfg_mode in \("auto", "sub-agent"\)/g) ?? []
    ).length;
    expect(cascadeOccurrences).toBe(1);
  });

  it("[workflow-state-r5] opencode inject-workflow-state.js contains no FALLBACK_BREADCRUMBS dict", () => {
    const jsURL = new URL(
      "../src/templates/opencode/plugins/inject-workflow-state.js",
      import.meta.url,
    );
    const js = fs.readFileSync(jsURL, "utf-8");
    expect(js).not.toMatch(/const\s+FALLBACK_BREADCRUMBS\s*=\s*\{/);
  });

  it("[workflow-state] custom status with hyphen matches via regex", () => {
    setupTaskRepo();
    writeSessionContext("session_workflow-a", ".trellis/tasks/issue-106");
    writeWorkflowStateHook();
    setStatus("in-review");
    writeWorkflowMd(
      "[workflow-state:in-review]\nTeam review pending\n[/workflow-state:in-review]\n",
    );

    const parsed = JSON.parse(runInjectWorkflowState()) as {
      hookSpecificOutput: { additionalContext: string };
    };
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      "Task: issue-106 (in-review)",
    );
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      "Team review pending",
    );
  });

  it("[workflow-state] unknown status with no tag emits generic fallback, not silent", () => {
    setupTaskRepo();
    writeSessionContext("session_workflow-a", ".trellis/tasks/issue-106");
    writeWorkflowStateHook();
    setStatus("weirdstate");
    writeWorkflowMd("# no matching tags\n");

    const output = runInjectWorkflowState();
    expect(output.trim()).not.toBe("");
    const parsed = JSON.parse(output) as {
      hookSpecificOutput: { additionalContext: string };
    };
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      "Task: issue-106 (weirdstate)",
    );
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      "Refer to workflow.md",
    );
  });

  it("[workflow-state] CWD drift: hook finds .trellis/ when invoked from subdirectory", () => {
    setupTaskRepo();
    writeSessionContext("session_workflow-a", ".trellis/tasks/issue-106");
    writeWorkflowStateHook();
    // Create a subdirectory and invoke hook with that CWD
    const subDir = path.join(tmpDir, "packages", "cli");
    fs.mkdirSync(subDir, { recursive: true });

    const parsed = JSON.parse(runInjectWorkflowState(subDir)) as {
      hookSpecificOutput: { additionalContext: string };
    };
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      "Task: issue-106",
    );
  });

  it("[workflow-state] no_task breadcrumb emitted when no session active task exists", () => {
    writeTrellisScripts();
    writeProjectFile(path.join(".trellis", ".developer"), "name=test\n");
    // Post-R5: breadcrumb body is read exclusively from workflow.md tag
    // blocks. Provide a minimal no_task tag so the test can assert the
    // routing to trellis-brainstorm content surfaces.
    writeProjectFile(
      path.join(".trellis", "workflow.md"),
      "[workflow-state:no_task]\n" +
        "No active task. Load `trellis-brainstorm` skill to start.\n" +
        "[/workflow-state:no_task]\n",
    );
    writeLegacyCurrentTask(".trellis/tasks/issue-106");
    writeWorkflowStateHook();
    // Legacy repo-global state must not suppress the session no_task breadcrumb.
    const output = runInjectWorkflowState();
    expect(output.trim()).not.toBe("");
    const parsed = JSON.parse(output) as {
      hookSpecificOutput: { additionalContext: string };
    };
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      "Status: no_task",
    );
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      "trellis-brainstorm",
    );
  });

  it("reports task_error when task.json is malformed", () => {
    setupTaskRepo();
    writeSessionContext("session_workflow-a", ".trellis/tasks/issue-106");
    writeWorkflowStateHook();
    writeWorkflowMd(
      "[workflow-state:no_task]\n" +
        "No active task.\n" +
        "[/workflow-state:no_task]\n" +
        "[workflow-state:task_error]\n" +
        "Repair the active task record before continuing.\n" +
        "[/workflow-state:task_error]\n",
    );
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "task.json"),
      "{not-json\n",
    );

    const output = runInjectWorkflowState();
    const parsed = JSON.parse(output) as {
      hookSpecificOutput: { additionalContext: string };
    };
    const context = parsed.hookSpecificOutput.additionalContext;
    expect(context).toContain("Task: issue-106 (task_error)");
    expect(context).toContain(
      "Repair the active task record before continuing.",
    );
    expect(context).not.toContain("Status: no_task");
  });

  it("reports task_error when task.json has no usable status", () => {
    setupTaskRepo();
    writeSessionContext("session_workflow-a", ".trellis/tasks/issue-106");
    writeWorkflowStateHook();
    writeWorkflowMd(
      "[workflow-state:no_task]\nNo active task.\n[/workflow-state:no_task]\n",
    );
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "task.json"),
      JSON.stringify({ title: "Missing status" }),
    );

    const output = runInjectWorkflowState();
    const parsed = JSON.parse(output) as {
      hookSpecificOutput: { additionalContext: string };
    };
    const context = parsed.hookSpecificOutput.additionalContext;
    expect(context).toContain("Task: issue-106 (task_error)");
    expect(context).toContain("Refer to workflow.md for current step.");
    expect(context).not.toContain("Status: no_task");
  });

  it("reports task_error when task.json is not an object", () => {
    setupTaskRepo();
    writeSessionContext("session_workflow-a", ".trellis/tasks/issue-106");
    writeWorkflowStateHook();
    writeWorkflowMd(
      "[workflow-state:task_error]\nRepair the active task record before continuing.\n[/workflow-state:task_error]\n",
    );
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "task.json"),
      "[]",
    );

    const output = runInjectWorkflowState();
    const parsed = JSON.parse(output) as {
      hookSpecificOutput: { additionalContext: string };
    };
    const context = parsed.hookSpecificOutput.additionalContext;
    expect(context).toContain("Task: issue-106 (task_error)");
    expect(context).toContain(
      "Repair the active task record before continuing.",
    );
    expect(context).not.toContain("Status: no_task");
  });

  it("[#240] Codex workflow-state output starts with codex mode, not generic sub-agent notice", () => {
    setupTaskRepo();
    writeProjectFile(
      path.join(".codex", "hooks", "inject-workflow-state.py"),
      expectTemplateContent(injectWorkflowStateScript, "inject-workflow-state"),
    );

    const parsed = JSON.parse(
      runPython(
        path.join(".codex", "hooks", "inject-workflow-state.py"),
        JSON.stringify({ cwd: tmpDir, session_id: "workflow-a" }),
      ),
    ) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };

    const ctx = parsed.hookSpecificOutput.additionalContext;
    expect(parsed.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
    expect(ctx).not.toContain("<sub-agent-notice>");
    expect(ctx).toContain("<codex-mode>auto:");
    expect(ctx.indexOf("</codex-mode>")).toBeLessThan(
      ctx.indexOf("<workflow-state>"),
    );
  });

  it("[workflow-state] silent exit 0 when not a Trellis project (no .trellis/ dir)", () => {
    // No .trellis/ at all — hook should silently exit
    writeWorkflowStateHook();
    fs.rmSync(path.join(tmpDir, ".trellis"), { recursive: true, force: true });
    fs.mkdirSync(path.join(tmpDir, ".trellis", "hooks"), { recursive: true });
    fs.copyFileSync(
      path.join(
        __dirname,
        "..",
        "src",
        "templates",
        "shared-hooks",
        "inject-workflow-state.py",
      ),
      path.join(tmpDir, ".trellis", "hooks", "inject-workflow-state.py"),
    );
    // Now .trellis/ exists only as a parent for the hook script — need to move
    // the hook out of .trellis/ so root-finding fails. Use a fully separate dir.
    const nonTrellisDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "non-trellis-"),
    );
    try {
      const hookPath = path.join(nonTrellisDir, "hook.py");
      fs.copyFileSync(
        path.join(
          __dirname,
          "..",
          "src",
          "templates",
          "shared-hooks",
          "inject-workflow-state.py",
        ),
        hookPath,
      );
      const result = execSync(`${pythonCmd} ${JSON.stringify(hookPath)}`, {
        cwd: nonTrellisDir,
        input: JSON.stringify({ cwd: nonTrellisDir }),
        encoding: "utf-8",
      });
      expect(result.trim()).toBe("");
    } finally {
      fs.rmSync(nonTrellisDir, { recursive: true, force: true });
    }
  });

  it("[#356] inject-workflow-state.py exits when host leaves stdin open with no payload", async () => {
    setupTaskRepo();
    writeWorkflowStateHook();

    const hookPath = path.join(
      tmpDir,
      ".trellis",
      "hooks",
      "inject-workflow-state.py",
    );
    const child = spawn(pythonCmd, [hookPath], {
      cwd: tmpDir,
      env: sessionEnv({ KIRO_PROJECT_DIR: tmpDir }),
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf-8");
    child.stderr.setEncoding("utf-8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    const result = await new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
      timedOut: boolean;
    }>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve({ code: null, signal: "SIGKILL", timedOut: true });
      }, 1500);
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("exit", (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal, timedOut: false });
      });
    });

    expect(result.timedOut, stderr).toBe(false);
    expect(result.code).toBe(0);
    expect(stdout).toContain("<workflow-state>");
  });
});
