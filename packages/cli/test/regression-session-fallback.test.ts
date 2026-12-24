import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";
import { TrellisContext } from "../src/templates/opencode/lib/trellis-context.js";
import { taskRepoFixture } from "./task-repo-fixture.js";

afterEach(() => {
  clearManifestCache();
});
describe("regression: current-task path normalization", () => {
  let tmpDir: string;
  const {
    pythonCmd,
    writeProjectFile,
    writeSessionContext,
    sessionEnv,
    setupTaskRepo,
  } = taskRepoFixture(() => tmpDir);

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-current-task-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("[session-current-task] OpenCode context layer normalizes backslash refs for downstream plugins", () => {
    setupTaskRepo();
    writeSessionContext("opencode_oc-a", ".trellis\\tasks\\issue-106");

    const ctx = new TrellisContext(tmpDir) as TrellisContext & {
      getCurrentTask: (platformInput?: object | null) => string | null;
      resolveTaskDir: (taskRef: string) => string | null;
    };

    expect(ctx.getCurrentTask({ sessionID: "oc-a" })).toBe(
      ".trellis/tasks/issue-106",
    );
    expect(ctx.resolveTaskDir(".trellis\\tasks\\issue-106")).toBe(
      path.join(tmpDir, ".trellis", "tasks", "issue-106"),
    );
  });

  // ------------------------------------------------------------
  // Single-session fallback (issue #225 — class-2 sub-agents)
  // ------------------------------------------------------------

  function runTaskCurrent(envOverrides: NodeJS.ProcessEnv = {}): {
    output: string;
    status: number;
  } {
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    let output = "";
    let status = 0;
    try {
      output = execSync(
        `${pythonCmd} ${JSON.stringify(taskScriptPath)} current --source`,
        {
          cwd: tmpDir,
          encoding: "utf-8",
          env: sessionEnv(envOverrides),
        },
      );
    } catch (error) {
      status =
        typeof (error as { status?: unknown }).status === "number"
          ? (error as { status: number }).status
          : 1;
      output = String((error as { stdout?: unknown }).stdout ?? "");
    }
    return { output, status };
  }

  it("[session-fallback] main CLI does not borrow a sole unrelated session", () => {
    setupTaskRepo();
    writeSessionContext("codex_session_parent", ".trellis/tasks/issue-106");

    const { output, status } = runTaskCurrent();
    expect(status).toBe(1);
    expect(output).toContain("Current task: (none)");
    expect(output).toContain("Source: none");
  });

  it("[session-fallback] zero session files — no fallback, returns none", () => {
    setupTaskRepo();
    // No session files written

    const { output, status } = runTaskCurrent();
    expect(status).toBe(1);
    expect(output).toContain("Current task: (none)");
    expect(output).toContain("Source: none");
  });

  it("[session-fallback] multiple session files — refuses to guess, returns none", () => {
    setupTaskRepo();
    writeSessionContext("codex_session_a", ".trellis/tasks/issue-106");
    writeProjectFile(
      path.join(".trellis", "tasks", "other-task", "task.json"),
      JSON.stringify({ title: "other", status: "in_progress" }, null, 2),
    );
    writeSessionContext("codex_session_b", ".trellis/tasks/other-task");

    const { output, status } = runTaskCurrent();
    expect(status).toBe(1);
    expect(output).toContain("Current task: (none)");
    expect(output).toContain("Source: none");
  });

  it("[session-fallback] explicit context-key match takes precedence over fallback", () => {
    setupTaskRepo();
    writeSessionContext("codex_session_explicit", ".trellis/tasks/issue-106");

    const { output, status } = runTaskCurrent({
      TRELLIS_CONTEXT_ID: "codex_session_explicit",
    });
    expect(status).toBe(0);
    expect(output).toContain("Current task: .trellis/tasks/issue-106");
    // Source should be "session:" (precise match), not "session-fallback:"
    expect(output).toContain("Source: session:codex_session_explicit");
    expect(output).not.toContain("session-fallback");
  });

  it("[issue #469] finish removes only the exact matched session file", () => {
    setupTaskRepo();
    writeSessionContext("codex_exact", ".trellis/tasks/issue-106");
    writeSessionContext("codex_thread_sibling", ".trellis/tasks/issue-106");
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const sessionsDir = path.join(tmpDir, ".trellis", ".runtime", "sessions");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} finish`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ CODEX_THREAD_ID: "exact" }),
      },
    );

    expect(output).toContain("Source: session:codex_exact");
    expect(fs.existsSync(path.join(sessionsDir, "codex_exact.json"))).toBe(
      false,
    );
    expect(
      fs.existsSync(path.join(sessionsDir, "codex_thread_sibling.json")),
    ).toBe(true);
  });

  it("[issue #469] finish preserves a sole unmatched session file", () => {
    setupTaskRepo();
    writeSessionContext("codex_previous-thread", ".trellis/tasks/issue-106");
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const fallbackPath = path.join(
      tmpDir,
      ".trellis",
      ".runtime",
      "sessions",
      "codex_previous-thread.json",
    );
    const previousBytes = fs.readFileSync(fallbackPath);

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} finish`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ CODEX_THREAD_ID: "current-thread" }),
      },
    );

    expect(output).toContain("No current task set");
    expect(fs.readFileSync(fallbackPath)).toEqual(previousBytes);

    const current = runTaskCurrent({ CODEX_THREAD_ID: "current-thread" });
    expect(current.status).toBe(1);
    expect(current.output).toContain("Current task: (none)");
    expect(current.output).toContain("Source: none");
  });

  it("[issue #469] finish deletes nothing when fallback resolution is ambiguous", () => {
    setupTaskRepo();
    writeSessionContext("codex_thread_a", ".trellis/tasks/issue-106");
    writeSessionContext("codex_thread_b", ".trellis/tasks/issue-106");
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const sessionsDir = path.join(tmpDir, ".trellis", ".runtime", "sessions");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} finish`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ CODEX_THREAD_ID: "current-thread" }),
      },
    );

    expect(output).toContain("No current task set");
    expect(fs.existsSync(path.join(sessionsDir, "codex_thread_a.json"))).toBe(
      true,
    );
    expect(fs.existsSync(path.join(sessionsDir, "codex_thread_b.json"))).toBe(
      true,
    );
  });

  it("[issue #469] finish preserves a malformed exact session when another session exists", () => {
    setupTaskRepo();
    writeProjectFile(
      path.join(".trellis", ".runtime", "sessions", "codex_malformed.json"),
      "{",
    );
    writeSessionContext("codex_other", ".trellis/tasks/issue-106");
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const sessionsDir = path.join(tmpDir, ".trellis", ".runtime", "sessions");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} finish`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ CODEX_THREAD_ID: "malformed" }),
      },
    );

    expect(output).toContain("No current task set");
    expect(fs.existsSync(path.join(sessionsDir, "codex_malformed.json"))).toBe(
      true,
    );
    expect(fs.existsSync(path.join(sessionsDir, "codex_other.json"))).toBe(
      true,
    );
  });

  it("[audit] a non-UTF-8 session file degrades to no active task", () => {
    // The tolerant `read_json` caught FileNotFoundError / JSONDecodeError /
    // OSError. UnicodeDecodeError is none of those, so a session file that is
    // not UTF-8 raised straight out of a read whose whole contract is to
    // return None, and the hook path failed instead of degrading.
    setupTaskRepo();
    const sessionsDir = path.join(tmpDir, ".trellis", ".runtime", "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionsDir, "codex_binary.json"),
      Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x7d]),
    );
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const proc = spawnSync(pythonCmd, [taskScriptPath, "finish"], {
      cwd: tmpDir,
      encoding: "utf-8",
      env: sessionEnv({ CODEX_THREAD_ID: "binary" }),
    });

    expect(proc.stderr ?? "").not.toContain("UnicodeDecodeError");
    expect(proc.status).toBe(0);
    expect(proc.stdout).toContain("No current task set");
  });
});
