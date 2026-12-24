import { execSync, spawnSync } from "node:child_process";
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

  it("[session-current-task] task.py start without context key enters degraded mode (returns 0, no pointer)", () => {
    // 0.5.3 hotfix: task.py start no longer hard-fails when no session identity
    // is available (Windows + Claude Code, --continue resume, etc.). Instead it
    // prints a degraded-mode warning and returns 0 so the AI workflow can
    // proceed.
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} start ${JSON.stringify(".trellis\\\\tasks\\\\issue-106")}`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv(),
      },
    );

    expect(output).toContain("Session identity not available");
    expect(output).toContain("degraded");
    expect(output).toContain("conversation context");
    expect(output).toContain("TRELLIS_CONTEXT_ID");

    // No active-task pointer written
    expect(fs.existsSync(path.join(tmpDir, ".trellis", ".current-task"))).toBe(
      false,
    );
    expect(fs.existsSync(path.join(tmpDir, ".trellis", ".runtime"))).toBe(
      false,
    );

    // task.json.status remains in_progress (was already in_progress; degraded
    // mode preserves the existing status when not planning)
    const taskJsonPath = path.join(
      tmpDir,
      ".trellis",
      "tasks",
      "issue-106",
      "task.json",
    );
    const taskJson = JSON.parse(fs.readFileSync(taskJsonPath, "utf-8"));
    expect(taskJson.status).toBe("in_progress");
  });

  it("[session-current-task] task.py start in degraded mode flips planning → in_progress", () => {
    // Verify the status flip path of degraded mode by setting up a task with
    // status=planning explicitly, then asserting the flip happened without a
    // session identity being available.
    setupTaskRepo();
    const taskJsonPath = path.join(
      tmpDir,
      ".trellis",
      "tasks",
      "issue-106",
      "task.json",
    );
    const taskJson = JSON.parse(fs.readFileSync(taskJsonPath, "utf-8"));
    taskJson.status = "planning";
    fs.writeFileSync(taskJsonPath, JSON.stringify(taskJson, null, 2), "utf-8");

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} start ${JSON.stringify(".trellis\\\\tasks\\\\issue-106")}`,
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    expect(output).toContain("planning → in_progress");
    const after = JSON.parse(fs.readFileSync(taskJsonPath, "utf-8"));
    expect(after.status).toBe("in_progress");
  });

  it("[session-current-task] task.py start writes session runtime state when TRELLIS_CONTEXT_ID is set", () => {
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} start ${JSON.stringify(".trellis\\\\tasks\\\\issue-106")}`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ TRELLIS_CONTEXT_ID: "session-a" }),
      },
    );

    expect(output).toContain("Source: session:session-a");
    expect(output).not.toContain("Fallback:");
    const contextPath = path.join(
      tmpDir,
      ".trellis",
      ".runtime",
      "sessions",
      "session-a.json",
    );
    const context = JSON.parse(fs.readFileSync(contextPath, "utf-8")) as {
      current_task: string;
    };
    expect(context.current_task).toBe(".trellis/tasks/issue-106");
    expect(fs.existsSync(path.join(tmpDir, ".trellis", ".current-task"))).toBe(
      false,
    );
  });

  it("[session-current-task] task.py finish deletes the session runtime context", () => {
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const contextPath = path.join(
      tmpDir,
      ".trellis",
      ".runtime",
      "sessions",
      "session-finish.json",
    );

    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} start ${JSON.stringify(".trellis/tasks/issue-106")}`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ TRELLIS_CONTEXT_ID: "session-finish" }),
      },
    );
    expect(fs.existsSync(contextPath)).toBe(true);

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} finish`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ TRELLIS_CONTEXT_ID: "session-finish" }),
      },
    );

    expect(output).toContain("Cleared current task");
    expect(output).toContain("Source: session:session-finish");
    expect(fs.existsSync(contextPath)).toBe(false);
  });

  it("[workflow-state-r7] task.py create auto-sets session pointer when TRELLIS_CONTEXT_ID is set (planning breadcrumb reachable)", () => {
    // Pre-R7 (v0.5.0-beta.19 and earlier), `task.py create` only created the
    // task directory; the session pointer was set by `task.py start`. That
    // made the [workflow-state:planning] block dead text — the breadcrumb
    // stayed at no_task during brainstorm + jsonl curation. R7 hooked
    // set_active_task into cmd_create so the planning breadcrumb fires
    // immediately when session identity is available.
    writeTrellisScripts();
    writeProjectFile(
      path.join(".trellis", ".developer"),
      "name=test-dev\ninitialized_at=2026-03-27T00:00:00\n",
    );
    writeProjectFile(path.join(".trellis", "workflow.md"), "# Workflow\n");

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} create "r7-auto-active" --description "regression fixture" --slug r7-auto --assignee test-dev`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ TRELLIS_CONTEXT_ID: "r7-session" }),
      },
    );

    // Resolve the new task directory (MM-DD-r7-auto)
    const taskDir = fs
      .readdirSync(path.join(tmpDir, ".trellis", "tasks"))
      .find((d) => d.includes("r7-auto"));
    expect(taskDir).toBeDefined();

    const contextPath = path.join(
      tmpDir,
      ".trellis",
      ".runtime",
      "sessions",
      "r7-session.json",
    );
    expect(fs.existsSync(contextPath)).toBe(true);
    const context = JSON.parse(fs.readFileSync(contextPath, "utf-8")) as {
      current_task: string;
    };
    expect(context.current_task).toBe(`.trellis/tasks/${taskDir}`);
  });

  it("[#511] creation preserves the active task until explicit start", () => {
    writeTrellisScripts();
    writeProjectFile(".trellis/workflow.md", "# Workflow\n");
    const task = (...args: string[]) => {
      const r = spawnSync(pythonCmd, [".trellis/scripts/task.py", ...args], {
        cwd: tmpDir,
        encoding: "utf8",
        env: sessionEnv({ TRELLIS_CONTEXT_ID: "active-test" }),
      });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout;
    };
    for (const name of ["first", "second"])
      task(
        "create",
        name,
        "--description",
        "test",
        "--slug",
        name,
        "--assignee",
        "dev",
      );
    expect(task("current")).toContain("-first");
    task("start", "second", "--allow-empty-context");
    expect(task("current")).toContain("-second");
  });
  it("[#549] distinguishes inherited Claude context and manual override", () => {
    writeTrellisScripts();
    const current = (id: string, thread = "inner") =>
      spawnSync(
        pythonCmd,
        [
          "-c",
          "import sys;sys.path.insert(0,'.trellis/scripts');from common.active_task import resolve_context_key;print(resolve_context_key())",
        ],
        {
          cwd: tmpDir,
          encoding: "utf8",
          env: sessionEnv({
            TRELLIS_CONTEXT_ID: id,
            TRELLIS_CLAUDE_CONTEXT: "claude_outer",
            TRELLIS_CLAUDE_PARENT_THREAD: "parent",
            CODEX_THREAD_ID: thread,
          }),
        },
      ).stdout.trim();
    expect(current("claude_outer")).toBe("codex_inner");
    expect(current("claude_manual")).toBe("claude_manual");
    expect(current("claude_outer", "parent")).toBe("claude_outer");
  });
  it("[issue-397] task.py create stores the trimmed description and reports session activation", () => {
    writeTrellisScripts();
    writeProjectFile(
      path.join(".trellis", ".developer"),
      "name=test-dev\ninitialized_at=2026-03-27T00:00:00\n",
    );
    writeProjectFile(path.join(".trellis", "workflow.md"), "# Workflow\n");

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(
      pythonCmd,
      [
        taskScriptPath,
        "create",
        "described task",
        "--description",
        "  padded description  ",
        "--slug",
        "described",
        "--assignee",
        "test-dev",
      ],
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ TRELLIS_CONTEXT_ID: "issue-397-session" }),
      },
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toContain("Activated task for this session");
    expect(result.stderr).toContain("Source: session:issue-397-session");

    const taskDir = fs
      .readdirSync(path.join(tmpDir, ".trellis", "tasks"))
      .find((d) => d.includes("described"));
    expect(taskDir).toBeDefined();
    const taskJson = JSON.parse(
      fs.readFileSync(
        path.join(tmpDir, ".trellis", "tasks", taskDir as string, "task.json"),
        "utf-8",
      ),
    ) as { description: string };
    expect(taskJson.description).toBe("padded description");
  });

  it("[issue-397] task.py create --no-start does not move the session pointer", () => {
    writeTrellisScripts();
    writeProjectFile(
      path.join(".trellis", ".developer"),
      "name=test-dev\ninitialized_at=2026-03-27T00:00:00\n",
    );
    writeProjectFile(path.join(".trellis", "workflow.md"), "# Workflow\n");
    writeSessionContext("batch-session", ".trellis/tasks/existing-task");

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(
      pythonCmd,
      [
        taskScriptPath,
        "create",
        "batch backlog task",
        "--slug",
        "batch-backlog",
        "--assignee",
        "test-dev",
        "--description",
        "regression fixture",
        "--no-start",
      ],
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ TRELLIS_CONTEXT_ID: "batch-session" }),
      },
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toContain("Skipped session activation (--no-start)");
    const context = JSON.parse(
      fs.readFileSync(
        path.join(
          tmpDir,
          ".trellis",
          ".runtime",
          "sessions",
          "batch-session.json",
        ),
        "utf-8",
      ),
    ) as { current_task: string };
    expect(context.current_task).toBe(".trellis/tasks/existing-task");

    const taskDir = fs
      .readdirSync(path.join(tmpDir, ".trellis", "tasks"))
      .find((d) => d.includes("batch-backlog"));
    expect(taskDir).toBeDefined();
    const taskJson = JSON.parse(
      fs.readFileSync(
        path.join(tmpDir, ".trellis", "tasks", taskDir as string, "task.json"),
        "utf-8",
      ),
    ) as { description: string };
    expect(taskJson.description).toBe("regression fixture");
  });

  it("[workflow-state-r7] task.py create degrades silently without session identity (no .runtime side effect)", () => {
    // R7 contract: best-effort activation. No context key (CLI shell with no
    // session env) → task is still created, but no .runtime/sessions/ file is
    // written. Pre-R7 behavior parity for headless CLI usage.
    writeTrellisScripts();
    writeProjectFile(
      path.join(".trellis", ".developer"),
      "name=test-dev\ninitialized_at=2026-03-27T00:00:00\n",
    );
    writeProjectFile(path.join(".trellis", "workflow.md"), "# Workflow\n");

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    // sessionEnv() with no overrides drops every session-identity env var.
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} create "r7-cli-only" --description "regression fixture" --slug r7-cli --assignee test-dev`,
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    const taskDir = fs
      .readdirSync(path.join(tmpDir, ".trellis", "tasks"))
      .find((d) => d.includes("r7-cli"));
    expect(taskDir).toBeDefined();

    const sessionsDir = path.join(tmpDir, ".trellis", ".runtime", "sessions");
    if (fs.existsSync(sessionsDir)) {
      const files = fs.readdirSync(sessionsDir);
      expect(files).toEqual([]);
    }
  });

  it("[workflow-state-r7] task.py create then task.py start is idempotent (pointer + status flip)", () => {
    // Finding 6: R7 made cmd_create auto-call set_active_task. cmd_start also
    // calls set_active_task. The second call must not error, and status must
    // still flip planning → in_progress correctly.
    writeTrellisScripts();
    writeProjectFile(
      path.join(".trellis", ".developer"),
      "name=test-dev\ninitialized_at=2026-03-27T00:00:00\n",
    );
    writeProjectFile(path.join(".trellis", "workflow.md"), "# Workflow\n");

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} create "r7-idem" --description "regression fixture" --slug r7-idem --assignee test-dev`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ TRELLIS_CONTEXT_ID: "r7-idem-session" }),
      },
    );

    const taskDir = fs
      .readdirSync(path.join(tmpDir, ".trellis", "tasks"))
      .find((d) => d.includes("r7-idem"));
    expect(taskDir).toBeDefined();
    const relTaskDir = path.posix.join(".trellis", "tasks", taskDir as string);

    // Status should be planning after create.
    const taskJsonPath = path.join(
      tmpDir,
      ".trellis",
      "tasks",
      taskDir as string,
      "task.json",
    );
    const beforeStart = JSON.parse(fs.readFileSync(taskJsonPath, "utf-8")) as {
      status: string;
    };
    expect(beforeStart.status).toBe("planning");

    // Now run start with the same session — must not error.
    let startStatus = 0;
    let startOutput = "";
    try {
      startOutput = execSync(
        `${pythonCmd} ${JSON.stringify(taskScriptPath)} start ${JSON.stringify(relTaskDir)}`,
        {
          cwd: tmpDir,
          encoding: "utf-8",
          env: sessionEnv({ TRELLIS_CONTEXT_ID: "r7-idem-session" }),
        },
      );
    } catch (err) {
      const e = err as { status?: number; stderr?: string; stdout?: string };
      startStatus = e.status ?? 1;
      startOutput = (e.stdout ?? "") + (e.stderr ?? "");
    }
    expect(startStatus).toBe(0);
    expect(startOutput).toContain("planning → in_progress");

    // Status flipped to in_progress.
    const afterStart = JSON.parse(fs.readFileSync(taskJsonPath, "utf-8")) as {
      status: string;
    };
    expect(afterStart.status).toBe("in_progress");

    // Pointer still points at the same task.
    const contextPath = path.join(
      tmpDir,
      ".trellis",
      ".runtime",
      "sessions",
      "r7-idem-session.json",
    );
    expect(fs.existsSync(contextPath)).toBe(true);
    const context = JSON.parse(fs.readFileSync(contextPath, "utf-8")) as {
      current_task: string;
    };
    expect(context.current_task).toBe(relTaskDir);
  });

  it("[session-current-task] task.py archive deletes runtime sessions pointing at the archived task", () => {
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const contextA = path.join(
      tmpDir,
      ".trellis",
      ".runtime",
      "sessions",
      "session-a.json",
    );
    const contextB = path.join(
      tmpDir,
      ".trellis",
      ".runtime",
      "sessions",
      "session-b.json",
    );
    const contextOther = path.join(
      tmpDir,
      ".trellis",
      ".runtime",
      "sessions",
      "session-other.json",
    );
    writeProjectFile(
      path.join(".trellis", ".runtime", "sessions", "session-a.json"),
      JSON.stringify({ current_task: ".trellis/tasks/issue-106" }, null, 2),
    );
    writeProjectFile(
      path.join(".trellis", ".runtime", "sessions", "session-b.json"),
      JSON.stringify({ current_task: "issue-106" }, null, 2),
    );
    writeProjectFile(
      path.join(".trellis", ".runtime", "sessions", "session-other.json"),
      JSON.stringify({ current_task: ".trellis/tasks/other-task" }, null, 2),
    );

    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} archive issue-106 --no-commit`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv(),
      },
    );

    expect(fs.existsSync(contextA)).toBe(false);
    expect(fs.existsSync(contextB)).toBe(false);
    expect(fs.existsSync(contextOther)).toBe(true);
  });

  it("[task-lifecycle] task.py create refuses an archived task dir-name collision", () => {
    writeTrellisScripts();
    writeProjectFile(
      path.join(".trellis", ".developer"),
      "name=test-dev\ninitialized_at=2026-03-27T00:00:00\n",
    );
    writeProjectFile(path.join(".trellis", "workflow.md"), "# Workflow\n");
    fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const createArgs = [
      taskScriptPath,
      "create",
      "web auth retry",
      "--description",
      "regression fixture",
      "--slug",
      "web-auth-retry",
      "--assignee",
      "test-dev",
    ];
    const env = sessionEnv({ TRELLIS_CONTEXT_ID: "archive-collision" });

    execSync(
      `${pythonCmd} ${createArgs.map((arg) => JSON.stringify(arg)).join(" ")}`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env,
      },
    );

    const tasksDir = path.join(tmpDir, ".trellis", "tasks");
    const taskDirName = fs
      .readdirSync(tasksDir)
      .find((entry) => entry.endsWith("-web-auth-retry"));
    expect(taskDirName).toBeDefined();
    const activeTaskDir = path.join(tasksDir, taskDirName as string);
    fs.writeFileSync(path.join(activeTaskDir, "prd.md"), "# PRD\n", "utf-8");

    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} archive ${JSON.stringify(taskDirName)} --no-commit`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env,
      },
    );

    const archiveRoot = path.join(tasksDir, "archive");
    let archivedTaskDir: string | undefined;
    for (const monthDir of fs.readdirSync(archiveRoot)) {
      const candidate = path.join(archiveRoot, monthDir, taskDirName as string);
      if (fs.existsSync(candidate)) {
        archivedTaskDir = candidate;
      }
    }
    expect(archivedTaskDir).toBeDefined();
    const archivedTaskJsonPath = path.join(
      archivedTaskDir as string,
      "task.json",
    );
    const archivedPrdPath = path.join(archivedTaskDir as string, "prd.md");
    const archivedTaskJsonBefore = fs.readFileSync(
      archivedTaskJsonPath,
      "utf-8",
    );
    const archivedPrdBefore = fs.readFileSync(archivedPrdPath, "utf-8");
    const archivedTaskJson = JSON.parse(archivedTaskJsonBefore) as {
      status: string;
      completedAt: string | null;
    };
    expect(archivedTaskJson.status).toBe("completed");
    expect(archivedTaskJson.completedAt).not.toBeNull();

    const contextPath = path.join(
      tmpDir,
      ".trellis",
      ".runtime",
      "sessions",
      "archive-collision.json",
    );
    expect(fs.existsSync(contextPath)).toBe(false);

    const result = spawnSync(pythonCmd, createArgs, {
      cwd: tmpDir,
      encoding: "utf-8",
      env,
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Task already archived");
    expect(result.stderr).toContain(taskDirName as string);
    expect(result.stderr).toContain(".trellis/tasks/archive/");
    expect(fs.existsSync(path.join(tasksDir, taskDirName as string))).toBe(
      false,
    );
    expect(fs.readFileSync(archivedTaskJsonPath, "utf-8")).toBe(
      archivedTaskJsonBefore,
    );
    expect(fs.readFileSync(archivedPrdPath, "utf-8")).toBe(archivedPrdBefore);
    expect(fs.existsSync(contextPath)).toBe(false);
  });

  it("[issue-377] task.py create normalizes a --slug carrying today's date prefix", () => {
    writeTrellisScripts();
    writeProjectFile(
      path.join(".trellis", ".developer"),
      "name=test-dev\ninitialized_at=2026-03-27T00:00:00\n",
    );
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const now = new Date();
    const todayPrefix = `${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

    const result = spawnSync(
      pythonCmd,
      [
        taskScriptPath,
        "create",
        "Example Task",
        "--description",
        "regression fixture",
        "--slug",
        `${todayPrefix}-example-task`,
        "--assignee",
        "test-dev",
      ],
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toContain("normalized to");
    const tasksDir = path.join(tmpDir, ".trellis", "tasks");
    expect(
      fs.existsSync(path.join(tasksDir, `${todayPrefix}-example-task`)),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tasksDir, `${todayPrefix}-${todayPrefix}-example-task`),
      ),
    ).toBe(false);
  });

  it("[issue-377] task.py create rejects a --slug carrying a different date prefix", () => {
    writeTrellisScripts();
    writeProjectFile(
      path.join(".trellis", ".developer"),
      "name=test-dev\ninitialized_at=2026-03-27T00:00:00\n",
    );
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const now = new Date();
    // Pick a valid date prefix that is guaranteed not to be today.
    const otherPrefix =
      now.getMonth() + 1 === 1 && now.getDate() === 1 ? "02-02" : "01-01";

    const result = spawnSync(
      pythonCmd,
      [
        taskScriptPath,
        "create",
        "Example Task",
        "--description",
        "regression fixture",
        "--slug",
        `${otherPrefix}-example-task`,
        "--assignee",
        "test-dev",
      ],
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("date prefix");
    expect(result.stderr).toContain("--slug example-task");
    const tasksDir = path.join(tmpDir, ".trellis", "tasks");
    const created = fs.existsSync(tasksDir) ? fs.readdirSync(tasksDir) : [];
    expect(created.filter((d) => d.endsWith("example-task"))).toEqual([]);
  });

  it("[issue-377] task.py create leaves non-date numeric slug prefixes untouched", () => {
    writeTrellisScripts();
    writeProjectFile(
      path.join(".trellis", ".developer"),
      "name=test-dev\ninitialized_at=2026-03-27T00:00:00\n",
    );
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const now = new Date();
    const todayPrefix = `${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

    // 13-45 is not a valid MM-DD date, so it is part of the slug body.
    const result = spawnSync(
      pythonCmd,
      [
        taskScriptPath,
        "create",
        "Example Task",
        "--description",
        "regression fixture",
        "--slug",
        "13-45-example-task",
        "--assignee",
        "test-dev",
      ],
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain("normalized to");
    expect(
      fs.existsSync(
        path.join(
          tmpDir,
          ".trellis",
          "tasks",
          `${todayPrefix}-13-45-example-task`,
        ),
      ),
    ).toBe(true);
  });

  it("[task-input-contract] task.py archive accepts task name, relative path, and absolute path", () => {
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    // Create three additional task directories for the three input forms.
    const taskNames = ["issue-201", "issue-202", "issue-203"];
    for (const name of taskNames) {
      writeProjectFile(
        path.join(".trellis", "tasks", name, "task.json"),
        JSON.stringify(
          {
            title: `Task ${name}`,
            status: "in_progress",
            package: null,
          },
          null,
          2,
        ),
      );
    }

    // Form 1: bare slug
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} archive ${taskNames[0]} --no-commit`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv(),
      },
    );

    // Form 2: relative path
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} archive ${JSON.stringify(`.trellis/tasks/${taskNames[1]}`)} --no-commit`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv(),
      },
    );

    // Form 3: absolute path
    const absPath = path.join(tmpDir, ".trellis", "tasks", taskNames[2]);
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} archive ${JSON.stringify(absPath)} --no-commit`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv(),
      },
    );

    // All three task dirs should be removed from active tasks/.
    for (const name of taskNames) {
      expect(
        fs.existsSync(path.join(tmpDir, ".trellis", "tasks", name)),
        `task ${name} should no longer exist in active tasks/`,
      ).toBe(false);
    }

    // All three should appear under archive/<YYYY-MM>/.
    const archiveRoot = path.join(tmpDir, ".trellis", "tasks", "archive");
    expect(fs.existsSync(archiveRoot)).toBe(true);
    const archivedNames = new Set<string>();
    for (const monthDir of fs.readdirSync(archiveRoot)) {
      const monthPath = path.join(archiveRoot, monthDir);
      if (fs.statSync(monthPath).isDirectory()) {
        for (const taskDir of fs.readdirSync(monthPath)) {
          archivedNames.add(taskDir);
        }
      }
    }
    for (const name of taskNames) {
      expect(archivedNames.has(name), `task ${name} should be archived`).toBe(
        true,
      );
    }
  });

  it("[session-current-task] task.py start also uses platform-native session env when available", () => {
    // Was written against CODEX_SESSION_ID, which the 2026-08-05 env-name audit
    // proved never existed on any Codex build. Repointed to a name that is
    // empirically real (CLAUDE_CODE_SESSION_ID, verified in a live Claude Code
    // bash child) so the test still covers what it was for — the env table
    // resolving end-to-end through `task.py start` — instead of covering a
    // fiction. Codex's surviving real name has its own test below.
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} start ${JSON.stringify(".trellis/tasks/issue-106")}`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ CLAUDE_CODE_SESSION_ID: "native-a" }),
      },
    );

    expect(output).toContain("Source: session:claude_native-a");
    const contextPath = path.join(
      tmpDir,
      ".trellis",
      ".runtime",
      "sessions",
      "claude_native-a.json",
    );
    const context = JSON.parse(fs.readFileSync(contextPath, "utf-8")) as {
      current_task: string;
    };
    expect(context.current_task).toBe(".trellis/tasks/issue-106");
  });
});
