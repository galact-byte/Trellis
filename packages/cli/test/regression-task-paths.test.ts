import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";
import { isManagedPath } from "../src/configurators/index.js";
import { PATHS } from "../src/constants/paths.js";
import { getAllAgents as getClaudeAgents } from "../src/templates/claude/index.js";
import {
  commonCliAdapter,
  commonTaskUtils,
  getAllScripts,
} from "../src/templates/trellis/index.js";

afterEach(() => {
  clearManifestCache();
});

// Windows subprocess flags tests removed — multi_agent pipeline removed

describe("regression: Windows path separator (beta.12)", () => {
  it("[beta.12] isManagedPath handles Windows backslash paths", () => {
    expect(isManagedPath(".claude\\commands\\foo.md")).toBe(true);
    expect(isManagedPath(".trellis\\spec\\backend")).toBe(true);
    expect(isManagedPath(".cursor\\commands\\start.md")).toBe(true);
    expect(isManagedPath(".opencode\\config.json")).toBe(true);
    expect(isManagedPath(".github\\copilot\\hooks\\session-start.py")).toBe(
      true,
    );
    expect(isManagedPath(".github\\hooks\\trellis.json")).toBe(true);
  });

  it("[beta.12] isManagedPath handles mixed separators", () => {
    expect(isManagedPath(".claude\\commands/foo.md")).toBe(true);
  });
});

// =============================================================================
// 2. Path Issues Regressions
// =============================================================================

describe("regression: task directory paths (0.2.14, 0.2.15, beta.13)", () => {
  it("[0.2.15] PATHS.TASKS is .trellis/tasks (not .trellis/workspace/*/tasks)", () => {
    expect(PATHS.TASKS).toBe(".trellis/tasks");
    expect(PATHS.TASKS).not.toContain("workspace");
  });

  it("[0.2.14] Claude agent templates do not contain hardcoded .trellis/workspace/*/tasks/ paths", () => {
    const agents = getClaudeAgents();
    for (const agent of agents) {
      expect(agent.content).not.toMatch(/\.trellis\/workspace\/[^/]+\/tasks\//);
    }
  });

  it("[beta.13] cli_adapter.py does not contain hardcoded developer paths", () => {
    expect(commonCliAdapter).not.toMatch(/workspace\/taosu/);
    expect(commonCliAdapter).not.toMatch(/workspace\/[a-z]+\/tasks/);
  });

  it("[0.2.15] no script templates contain hardcoded 'taosu' in path patterns", () => {
    const scripts = getAllScripts();
    for (const [name, content] of scripts) {
      // Check for hardcoded username in path patterns (workspace/taosu, /Users/taosu)
      // but allow usage examples like "python3 status.py -a taosu"
      expect(
        content,
        `${name} should not contain hardcoded username in paths`,
      ).not.toMatch(/workspace\/taosu|\/Users\/taosu/);
    }
  });
});

describe("regression: resolve_task_dir path handling", () => {
  it("[beta.12] resolve_task_dir handles .trellis prefix", () => {
    // The function should recognize .trellis-prefixed paths as relative paths
    expect(commonTaskUtils).toContain('.startswith(".trellis")');
  });

  it("[current-task] resolve_task_dir normalizes backslash separators before path classification", () => {
    expect(commonTaskUtils).toContain('target_dir.replace("\\\\", "/")');
  });
});

describe("regression: resolve_task_dir containment chokepoint", () => {
  let tmpDir: string;
  const pythonCmd = process.platform === "win32" ? "python" : "python3";

  function runTask(...args: string[]): {
    status: number | null;
    stdout: string;
    stderr: string;
  } {
    const result = spawnSync(
      pythonCmd,
      [path.join(".trellis", "scripts", "task.py"), ...args],
      { cwd: tmpDir, encoding: "utf-8" },
    );
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  }

  function taskDir(...segments: string[]): string {
    return path.join(tmpDir, ".trellis", "tasks", ...segments);
  }

  function makeTask(name: string): void {
    fs.mkdirSync(taskDir(name), { recursive: true });
    fs.writeFileSync(
      path.join(taskDir(name), "task.json"),
      JSON.stringify({ id: name, meta: {}, children: [] }) + "\n",
    );
  }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-task-escape-"));
    const scriptsDir = path.join(tmpDir, ".trellis", "scripts");
    for (const [relativePath, content] of getAllScripts()) {
      const absPath = path.join(scriptsDir, relativePath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, "utf-8");
    }
    fs.writeFileSync(
      path.join(tmpDir, ".trellis", ".developer"),
      "name=tester\n",
    );
    fs.mkdirSync(taskDir("archive"), { recursive: true });
    makeTask("08-09-real");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("[audit] set-meta on a traversal path fails and leaves the outside task.json untouched", () => {
    const victimDir = path.join(
      tmpDir,
      "..",
      path.basename(tmpDir) + "-victim",
    );
    fs.mkdirSync(victimDir, { recursive: true });
    const victimJson = path.join(victimDir, "task.json");
    fs.writeFileSync(victimJson, JSON.stringify({ id: "victim", meta: {} }));

    try {
      const r = runTask(
        "set-meta",
        `../${path.basename(victimDir)}`,
        "pwned",
        "yes",
      );
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("refusing to use");
      expect(JSON.parse(fs.readFileSync(victimJson, "utf-8")).meta).toEqual({});
    } finally {
      fs.rmSync(victimDir, { recursive: true, force: true });
    }
  });

  it("[audit] start reports a refused path once, on stderr only", () => {
    // resolve_task_dir names the exact reason on stderr. cmd_start used to add
    // a generic "Task not found" on stdout, so one refusal arrived as two
    // messages split across two streams and the specific one was the easier to
    // miss.
    const r = runTask("start", "../escape");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("refusing to use");
    expect(r.stdout).not.toContain("Task not found");
  });

  it("[audit] set-meta through a symlinked task dir fails and leaves the link target untouched", () => {
    const outsideDir = path.join(tmpDir, "outside-target");
    fs.mkdirSync(outsideDir, { recursive: true });
    const outsideJson = path.join(outsideDir, "task.json");
    fs.writeFileSync(outsideJson, JSON.stringify({ id: "outside", meta: {} }));
    fs.symlinkSync(
      outsideDir,
      taskDir("08-09-symlinked"),
      process.platform === "win32" ? "junction" : "dir",
    );

    const r = runTask("set-meta", "08-09-symlinked", "pwned", "yes");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("refusing to use");
    expect(JSON.parse(fs.readFileSync(outsideJson, "utf-8")).meta).toEqual({});
  });

  it("[audit] create --slug with traversal fails and writes nothing outside the tasks dir", () => {
    const r = runTask(
      "create",
      "Evil",
      "--description",
      "regression fixture",
      "--slug",
      "../../../escaped",
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--slug must be a plain name");
    expect(fs.existsSync(path.join(tmpDir, ".trellis", "escaped"))).toBe(false);
    expect(
      fs.readdirSync(path.join(tmpDir, ".trellis", "tasks")).sort(),
    ).toEqual(["08-09-real", "archive"]);
  });

  it("[audit] add-context rejects a traversal JSONL filename", () => {
    const r = runTask(
      "add-context",
      "08-09-real",
      "../../../evil-ctx",
      ".trellis/tasks/08-09-real/task.json",
    );
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toContain("must be a plain name");
    expect(fs.existsSync(path.join(tmpDir, "..", "evil-ctx.jsonl"))).toBe(
      false,
    );
    expect(fs.existsSync(path.join(tmpDir, "evil-ctx.jsonl"))).toBe(false);
  });

  it("[audit] add-context on '..' fails instead of writing into .trellis/", () => {
    const r = runTask(
      "add-context",
      "..",
      "implement",
      ".trellis/tasks/08-09-real/task.json",
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("invalid task name");
    expect(
      fs.existsSync(path.join(tmpDir, ".trellis", "implement.jsonl")),
    ).toBe(false);
  });

  it("[audit] an ambiguous suffix name fails and lists every match", () => {
    makeTask("01-01-dupe");
    makeTask("12-31-dupe");

    const r = runTask("set-meta", "dupe", "k", "v");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("ambiguous task name");
    expect(r.stderr).toContain("01-01-dupe");
    expect(r.stderr).toContain("12-31-dupe");
    for (const name of ["01-01-dupe", "12-31-dupe"]) {
      expect(
        JSON.parse(
          fs.readFileSync(path.join(taskDir(name), "task.json"), "utf-8"),
        ).meta,
      ).toEqual({});
    }
  });

  it("[audit] legitimate task paths still resolve: name, repo-relative path, and archived task", () => {
    fs.mkdirSync(taskDir("archive", "2026-07", "08-09-old"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(taskDir("archive", "2026-07", "08-09-old"), "task.json"),
      JSON.stringify({ id: "old", meta: {} }) + "\n",
    );

    expect(runTask("set-meta", "08-09-real", "by-name", "1").status).toBe(0);
    expect(
      runTask("set-meta", ".trellis/tasks/08-09-real", "by-path", "2").status,
    ).toBe(0);
    expect(
      runTask(
        "set-meta",
        ".trellis/tasks/archive/2026-07/08-09-old",
        "archived",
        "3",
      ).status,
    ).toBe(0);

    expect(
      JSON.parse(
        fs.readFileSync(path.join(taskDir("08-09-real"), "task.json"), "utf-8"),
      ).meta,
    ).toEqual({ "by-name": "1", "by-path": "2" });
    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(taskDir("archive", "2026-07", "08-09-old"), "task.json"),
          "utf-8",
        ),
      ).meta,
    ).toEqual({ archived: "3" });
  });
});

describe("regression: task lifecycle overwrite and collision safety", () => {
  let tmpDir: string;
  const pythonCmd = process.platform === "win32" ? "python" : "python3";
  const pad = (n: number): string => String(n).padStart(2, "0");
  const now = new Date();
  const datePrefix = `${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const yearMonth = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;

  function runTask(...args: string[]): {
    status: number | null;
    stdout: string;
    stderr: string;
  } {
    const result = spawnSync(
      pythonCmd,
      [path.join(".trellis", "scripts", "task.py"), ...args],
      { cwd: tmpDir, encoding: "utf-8" },
    );
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  }

  function taskDir(...segments: string[]): string {
    return path.join(tmpDir, ".trellis", "tasks", ...segments);
  }

  function readTaskJson(...segments: string[]): Record<string, unknown> {
    return JSON.parse(
      fs.readFileSync(path.join(taskDir(...segments), "task.json"), "utf-8"),
    ) as Record<string, unknown>;
  }

  function writeTaskJson(name: string, data: Record<string, unknown>): void {
    fs.writeFileSync(
      path.join(taskDir(name), "task.json"),
      JSON.stringify(data, null, 2) + "\n",
    );
  }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-task-collision-"));
    const scriptsDir = path.join(tmpDir, ".trellis", "scripts");
    for (const [relativePath, content] of getAllScripts()) {
      const absPath = path.join(scriptsDir, relativePath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, "utf-8");
    }
    fs.writeFileSync(
      path.join(tmpDir, ".trellis", ".developer"),
      "name=tester\n",
    );
    fs.mkdirSync(taskDir("archive"), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("[audit] same-day slug reuse fails and preserves the existing task.json", () => {
    expect(
      runTask(
        "create",
        "First",
        "--description",
        "regression fixture",
        "--slug",
        "reuse",
        "--no-start",
      ).status,
    ).toBe(0);

    const dirName = `${datePrefix}-reuse`;
    const live = {
      ...readTaskJson(dirName),
      status: "in_progress",
      branch: "feat/live",
      parent: "some-parent",
      children: ["some-child"],
      meta: { linear: "TRE-1" },
    };
    writeTaskJson(dirName, live);

    const r = runTask(
      "create",
      "Second",
      "--description",
      "regression fixture",
      "--slug",
      "reuse",
      "--no-start",
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("Task already exists");
    expect(r.stderr).toContain("--force");
    expect(readTaskJson(dirName)).toEqual(live);
  });

  it("[audit] create --force overwrites an existing task.json", () => {
    expect(
      runTask(
        "create",
        "First",
        "--description",
        "regression fixture",
        "--slug",
        "reuse",
        "--no-start",
      ).status,
    ).toBe(0);
    const dirName = `${datePrefix}-reuse`;
    writeTaskJson(dirName, { ...readTaskJson(dirName), status: "in_progress" });

    const r = runTask(
      "create",
      "Second",
      "--description",
      "regression fixture",
      "--slug",
      "reuse",
      "--no-start",
      "--force",
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain("--force");

    const after = readTaskJson(dirName);
    expect(after.title).toBe("Second");
    expect(after.status).toBe("planning");
  });

  it("[audit] archive into an existing destination fails, leaving both directories intact", () => {
    expect(
      runTask(
        "create",
        "Kid",
        "--description",
        "regression fixture",
        "--slug",
        "kid",
        "--no-start",
      ).status,
    ).toBe(0);
    const dirName = `${datePrefix}-kid`;

    const destDir = taskDir("archive", yearMonth, dirName);
    fs.mkdirSync(destDir, { recursive: true });
    fs.writeFileSync(
      path.join(destDir, "task.json"),
      JSON.stringify({ id: "previously-archived" }),
    );

    const r = runTask("archive", dirName, "--no-commit");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("archive destination already exists");
    // Both sides of the collision must be named, or the user cannot tell
    // which archived task to move out of the way.
    expect(r.stderr).toContain(`archive/${yearMonth}/${dirName}`);
    expect(r.stderr).toContain(`Task remains at: .trellis/tasks/${dirName}`);

    // No nesting, no partial state: the live task is untouched (not even
    // flipped to completed) and the archived copy still holds its own file.
    expect(fs.existsSync(path.join(destDir, dirName))).toBe(false);
    expect(readTaskJson(dirName).status).toBe("planning");
    expect(readTaskJson(dirName).completedAt).toBeNull();
    expect(
      JSON.parse(fs.readFileSync(path.join(destDir, "task.json"), "utf-8")).id,
    ).toBe("previously-archived");
  });

  it("[audit] archive still succeeds when the destination is free", () => {
    expect(
      runTask(
        "create",
        "Kid",
        "--description",
        "regression fixture",
        "--slug",
        "kid",
        "--no-start",
      ).status,
    ).toBe(0);
    const dirName = `${datePrefix}-kid`;

    const r = runTask("archive", dirName, "--no-commit");
    expect(r.status, r.stderr).toBe(0);
    expect(fs.existsSync(taskDir(dirName))).toBe(false);
    expect(
      fs.existsSync(
        path.join(taskDir("archive", yearMonth, dirName), "task.json"),
      ),
    ).toBe(true);
  });

  it("[audit] create --parent on a missing task fails and creates nothing", () => {
    const r = runTask(
      "create",
      "Orphan",
      "--description",
      "regression fixture",
      "--slug",
      "orphan",
      "--no-start",
      "--parent",
      "no-such-task",
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("Parent task not resolved");
    expect(r.stderr).toContain("No task was created");
    expect(fs.readdirSync(path.join(tmpDir, ".trellis", "tasks"))).toEqual([
      "archive",
    ]);
  });

  it("[audit] create --parent pointing at a dir without task.json fails and creates nothing", () => {
    fs.mkdirSync(taskDir(`${datePrefix}-bare`), { recursive: true });

    const r = runTask(
      "create",
      "Orphan",
      "--description",
      "regression fixture",
      "--slug",
      "orphan",
      "--no-start",
      "--parent",
      `${datePrefix}-bare`,
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("Parent task.json not found");
    expect(fs.existsSync(taskDir(`${datePrefix}-orphan`))).toBe(false);
  });

  it("[audit] create --parent still links a valid parent on both sides", () => {
    expect(
      runTask(
        "create",
        "Mum",
        "--description",
        "regression fixture",
        "--slug",
        "mum",
        "--no-start",
      ).status,
    ).toBe(0);
    const parentName = `${datePrefix}-mum`;
    const childName = `${datePrefix}-kid`;

    const r = runTask(
      "create",
      "Kid",
      "--description",
      "regression fixture",
      "--slug",
      "kid",
      "--no-start",
      "--parent",
      parentName,
    );
    expect(r.status, r.stderr).toBe(0);
    expect(readTaskJson(childName).parent).toBe(parentName);
    expect(readTaskJson(parentName).children).toEqual([childName]);
  });

  // A read-only child directory makes write_json's mkstemp fail. root ignores
  // the mode bits, so the failure can only be provoked as a normal user.
  const canProvokeWriteFailure =
    process.platform !== "win32" && process.getuid?.() !== 0;

  it.skipIf(!canProvokeWriteFailure)(
    "[audit] add-subtask reports which side was written when the second write fails",
    () => {
      expect(
        runTask(
          "create",
          "Mum",
          "--description",
          "regression fixture",
          "--slug",
          "mum",
          "--no-start",
        ).status,
      ).toBe(0);
      expect(
        runTask(
          "create",
          "Kid",
          "--description",
          "regression fixture",
          "--slug",
          "kid",
          "--no-start",
        ).status,
      ).toBe(0);
      const parentName = `${datePrefix}-mum`;
      const childName = `${datePrefix}-kid`;

      fs.chmodSync(taskDir(childName), 0o555);
      try {
        const r = runTask("add-subtask", parentName, childName);
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain("Failed to write child task.json");
        expect(r.stderr).toContain("half-written");
        // The message must match reality: the parent side did land.
        expect(readTaskJson(parentName).children).toEqual([childName]);
      } finally {
        fs.chmodSync(taskDir(childName), 0o755);
      }
    },
  );

  it.skipIf(!canProvokeWriteFailure)(
    "[audit] remove-subtask reports which side was written when the second write fails",
    () => {
      expect(
        runTask(
          "create",
          "Mum",
          "--description",
          "regression fixture",
          "--slug",
          "mum",
          "--no-start",
        ).status,
      ).toBe(0);
      const parentName = `${datePrefix}-mum`;
      const childName = `${datePrefix}-kid`;
      expect(
        runTask(
          "create",
          "Kid",
          "--description",
          "regression fixture",
          "--slug",
          "kid",
          "--no-start",
          "--parent",
          parentName,
        ).status,
      ).toBe(0);

      fs.chmodSync(taskDir(childName), 0o555);
      try {
        const r = runTask("remove-subtask", parentName, childName);
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain("Failed to write child task.json");
        expect(r.stderr).toContain("half-written");
        // The message must match reality: the parent side did land, so the
        // child is the one still holding a stale parent reference.
        expect(readTaskJson(parentName).children).toEqual([]);
        expect(readTaskJson(childName).parent).toBe(parentName);
      } finally {
        fs.chmodSync(taskDir(childName), 0o755);
      }
    },
  );
});
