/**
 * Integration tests for `task.py archive` auto-commit behavior.
 *
 * The python script lives under
 * `src/templates/trellis/scripts/common/task_store.py`; this test stamps
 * the templates into a fresh git repo and exercises the real `python3
 * task.py archive` path. Two scenarios:
 *
 *   1. Scope-creep — archive must NOT bundle dirty changes from OTHER
 *      active task dirs into the archive commit.
 *   2. Phantom-delete — after `shutil.move` of a tracked task dir, the
 *      source-side deletions must land in the archive commit (so the
 *      working tree stays clean against HEAD).
 *   3. Commit-failure visibility — if the archive move succeeds but git
 *      cannot create the bookkeeping commit, `task.py archive` must fail
 *      loudly so callers do not continue to journal over dirty deletes.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { testPython } from "../test-python.js";
import { pristineProject } from "../fixtures/pristine.js";

const TEMPLATE_SCRIPTS = path.resolve(
  __dirname,
  "../../src/templates/trellis/scripts",
);

function hasPython(): boolean {
  try {
    execFileSync(testPython, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf-8" });
  if (r.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (rc=${r.status}): ${r.stderr}`,
    );
  }
  return r.stdout.trim();
}

function setupRepo(tmp: string): void {
  fs.mkdirSync(tmp, { recursive: true });
  git(tmp, "init", "-q", "-b", "main");
  // Local commit identity so commit() works in CI without global config.
  git(tmp, "config", "user.email", "test@example.com");
  git(tmp, "config", "user.name", "Test");

  // Stamp the real templates into the test repo.
  const scriptsDest = path.join(tmp, ".trellis", "scripts");
  fs.mkdirSync(scriptsDest, { recursive: true });
  fs.cpSync(TEMPLATE_SCRIPTS, scriptsDest, { recursive: true });

  // session_auto_commit must be enabled for the archive to commit.
  fs.writeFileSync(
    path.join(tmp, ".trellis", "config.yaml"),
    "session_auto_commit: true\n",
  );
}

function makeTask(repo: string, name: string, prdBody: string): void {
  const dir = path.join(repo, ".trellis", "tasks", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "prd.md"), prdBody);
  fs.writeFileSync(
    path.join(dir, "task.json"),
    JSON.stringify({
      id: name,
      name,
      title: name,
      status: "in_progress",
      priority: "P2",
      createdAt: "2026-05-13",
      assignee: "test",
      creator: "test",
      subtasks: [],
      children: [],
      relatedFiles: [],
      meta: {},
    }) + "\n",
  );
}

function runArchive(repo: string, taskName: string): void {
  const r = spawnSync(
    testPython,
    [".trellis/scripts/task.py", "archive", taskName],
    { cwd: repo, encoding: "utf-8" },
  );
  if (r.status !== 0) {
    throw new Error(`archive failed: ${r.stderr}`);
  }
}

describe.skipIf(!hasPython())("task.py archive auto-commit", () => {
  let tmp: string;

  const prepare = pristineProject(setupRepo);
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-archive-test-"));
    return prepare(tmp);
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function family(): string[] {
    const paths = ["parent", "child"].map((name) => {
      makeTask(tmp, name, name);
      return path.join(tmp, ".trellis/tasks", name, "task.json");
    });
    fs.writeFileSync(
      paths[0],
      '{"status":"in_progress","children":["child"]}\n',
    );
    fs.writeFileSync(paths[1], '{"parent":"parent"}\n');
    const sessions = path.join(tmp, ".trellis/.runtime/sessions");
    fs.mkdirSync(sessions, { recursive: true });
    for (const id of ["a", "b"]) {
      const file = path.join(sessions, `${id}.json`);
      fs.writeFileSync(file, '{"current_task":".trellis/tasks/parent"}');
      paths.push(file);
    }
    return paths;
  }

  it("restores original bytes and retains both sessions on a failed move", () => {
    const files = family();
    const before = files.map((file) => fs.readFileSync(file));
    const r = spawnSync(
      testPython,
      [
        "-c",
        `
import sys, runpy
sys.path.insert(0, '.trellis/scripts')
from common import task_store
# Fail after the metadata writes, at the actual move boundary.
task_store.archive_task_complete = lambda *a, **kw: {}
sys.argv = ['task.py', 'archive', 'parent']
runpy.run_path('.trellis/scripts/task.py', run_name='__main__')`,
      ],
      { cwd: tmp, encoding: "utf8" },
    );
    expect(r.status, r.stderr).toBe(1);
    expect(files.map((file) => fs.readFileSync(file))).toEqual(before);
  });

  it("shortens generated names only, keeping titles and distinguishing equal prefixes", () => {
    const prefix = "shared-".repeat(45);
    for (const suffix of ["a", "b"]) {
      const title = prefix + suffix;
      const r = spawnSync(
        testPython,
        [
          ".trellis/scripts/task.py",
          "create",
          title,
          "--description",
          "test",
          "--assignee",
          "qa",
          "--no-start",
        ],
        { cwd: tmp, encoding: "utf8" },
      );
      expect(r.status, r.stderr).toBe(0);
      const task = path.join(tmp, r.stdout.trim(), "task.json");
      expect(JSON.parse(fs.readFileSync(task, "utf8")).title).toBe(title);
      expect(path.basename(path.dirname(task))).toMatch(
        /^\d\d-\d\d-shared-.*-[a-f0-9]{10}$/,
      );
    }
    const r = spawnSync(
      testPython,
      [
        ".trellis/scripts/task.py",
        "create",
        "Explicit",
        "--description",
        "test",
        "--assignee",
        "qa",
        "--slug",
        prefix,
        "--no-start",
      ],
      { cwd: tmp, encoding: "utf8" },
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("shorter --slug");
    expect(r.stderr).not.toContain("Traceback");
  });

  it.skipIf(process.platform !== "win32")(
    "preflights nested UTF-16 paths before changing the task, sessions or index",
    () => {
      const files = family();
      const before = files.map((file) => fs.readFileSync(file));
      const folder = path.join(tmp, ".trellis/tasks/parent/research");
      fs.mkdirSync(folder);
      const end = "中文𠮷.md";
      const leaf = "x".repeat(244 - folder.length - 1 - end.length) + end;
      fs.writeFileSync(path.join(folder, leaf), "test");
      git(tmp, "config", "core.longpaths", "false");
      git(tmp, "add", "--", ".trellis/tasks");
      git(tmp, "commit", "-qm", "base");
      const state = (): string[] => [
        git(tmp, "rev-parse", "HEAD"),
        git(tmp, "write-tree"),
      ];
      const initial = state();
      const r = spawnSync(
        testPython,
        [".trellis/scripts/task.py", "archive", "parent"],
        {
          cwd: tmp,
          encoding: "utf8",
          env: { ...process.env, PYTHONUTF8: "1" },
        },
      );
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("260");
      expect(r.stderr).toContain(leaf);
      expect(r.stderr).toContain("--dry-run");
      expect(state()).toEqual(initial);
      expect(files.map((file) => fs.readFileSync(file))).toEqual(before);
      expect(fs.existsSync(path.join(tmp, ".trellis/tasks/archive"))).toBe(
        false,
      );
      git(tmp, "config", "core.longpaths", "true");
      runArchive(tmp, "parent");
      expect(state()[0]).not.toBe(initial[0]);
      expect(files.slice(2).some((file) => fs.existsSync(file))).toBe(false);
    },
  );

  it("leaves other archived task edits untouched (#630)", () => {
    makeTask(tmp, "07-01-fresh", "fresh");
    const old = ".trellis/tasks/archive/2025-01/old/prd.md";
    fs.mkdirSync(path.dirname(path.join(tmp, old)), { recursive: true });
    fs.writeFileSync(path.join(tmp, old), "original");
    git(tmp, "add", "-A");
    git(tmp, "commit", "-qm", "base");
    fs.writeFileSync(path.join(tmp, old), "edited");
    runArchive(tmp, "07-01-fresh");
    expect(git(tmp, "show", `HEAD:${old}`)).toBe("original");
    expect(git(tmp, "status", "--porcelain")).toContain(old);
  });
  it("does not bundle dirty changes from other task dirs (scope-creep fix)", () => {
    makeTask(tmp, "task-a", "task A prd\n");
    makeTask(tmp, "task-b", "task B prd v1\n");
    git(tmp, "add", "-A");
    git(tmp, "commit", "-q", "-m", "initial");

    // Dirty edit in task-b BEFORE archiving task-a.
    fs.appendFileSync(
      path.join(tmp, ".trellis", "tasks", "task-b", "prd.md"),
      "DIRTY EDIT IN TASK-B SHOULD NOT BE COMMITTED\n",
    );

    runArchive(tmp, "task-a");

    // Last commit: which files?
    const lastFiles = git(
      tmp,
      "show",
      "HEAD",
      "--name-only",
      "--pretty=format:",
    )
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);

    // task-b paths must NOT appear in the archive commit.
    const leaked = lastFiles.filter((f) => f.includes("/task-b/"));
    expect(leaked).toEqual([]);

    // task-b dirty change still in working tree.
    const status = git(tmp, "status", "--porcelain");
    expect(status).toMatch(/M\s+\.trellis\/tasks\/task-b\/prd\.md/);
  });

  it("does not sweep pre-staged unrelated files into the archive commit (#579)", () => {
    makeTask(tmp, "task-a", "task A prd\n");
    git(tmp, "add", "-A");
    git(tmp, "commit", "-q", "-m", "initial");

    // The developer stages an unrelated file BEFORE archiving.
    fs.writeFileSync(path.join(tmp, "README.md"), "unrelated staged work\n");
    git(tmp, "add", "README.md");

    runArchive(tmp, "task-a");

    const lastFiles = git(
      tmp,
      "show",
      "HEAD",
      "--name-only",
      "--pretty=format:",
    )
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);

    // The archive commit contains only Trellis-owned paths.
    expect(lastFiles).not.toContain("README.md");
    expect(lastFiles.every((f) => f.startsWith(".trellis/"))).toBe(true);

    // The developer's file is still staged, ready for their own commit.
    const status = git(tmp, "status", "--porcelain");
    expect(status).toMatch(/^A\s+README\.md/m);
  });

  it("stages source-side deletions in the archive commit (phantom-delete fix)", () => {
    makeTask(tmp, "big", "# big task\n");
    // Add many files under research/ to mimic the production case that
    // surfaced the bug.
    const researchDir = path.join(tmp, ".trellis", "tasks", "big", "research");
    fs.mkdirSync(researchDir, { recursive: true });
    for (let i = 0; i < 100; i++) {
      fs.writeFileSync(
        path.join(researchDir, `file-${i}.json`),
        `{"n":${i}}\n`,
      );
    }
    git(tmp, "add", "-A");
    git(tmp, "commit", "-q", "-m", "initial");

    runArchive(tmp, "big");

    // Working tree must be clean (no phantom deletes against HEAD).
    const status = git(tmp, "status", "--porcelain");
    const meaningful = status
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((s) => !s.includes("__pycache__")); // ignore .pyc noise
    expect(meaningful).toEqual([]);

    // Archive commit has deletions at the source location.
    const deletes = git(
      tmp,
      "show",
      "HEAD",
      "--diff-filter=D",
      "--name-only",
      "--pretty=format:",
    )
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    expect(deletes.length).toBeGreaterThan(0);
    expect(deletes.every((p) => p.startsWith(".trellis/tasks/big/"))).toBe(
      true,
    );
  }, 30_000); // python startup + 100-file ops can be slow

  it("refuses to archive a mistyped name that resolves to a real source dir", () => {
    makeTask(tmp, "real-task", "# real task\n");
    // A user source directory that is NOT a task.
    const srcDir = path.join(tmp, "src");
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, "index.ts"), "export const x = 1;\n");
    git(tmp, "add", "-A");
    git(tmp, "commit", "-q", "-m", "initial");

    // Typo: `archive src` instead of a task name. resolve_task_dir falls
    // back to repo_root/src; without the guard this moves the whole source
    // dir into .trellis/tasks/archive/.
    const r = spawnSync(
      testPython,
      [".trellis/scripts/task.py", "archive", "src"],
      { cwd: tmp, encoding: "utf-8" },
    );

    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("refusing to archive");
    // src/ untouched, still at its original location with its file.
    expect(fs.existsSync(path.join(srcDir, "index.ts"))).toBe(true);
    // No archive dir was created holding a moved src.
    expect(fs.existsSync(path.join(tmp, ".trellis", "tasks", "archive"))).toBe(
      false,
    );
  });

  it("fails when archive auto-commit cannot record tracked source deletes", () => {
    makeTask(tmp, "tracked", "# tracked task\n");
    git(tmp, "add", "-A");
    git(tmp, "commit", "-q", "-m", "initial");

    // Simulate a repo where git can stage the archive move but cannot
    // create the commit. A failing hook is deterministic even when the
    // developer machine has global git identity configured.
    const hookPath = path.join(tmp, ".git", "hooks", "pre-commit");
    fs.writeFileSync(
      hookPath,
      "#!/bin/sh\necho archive commit blocked >&2\nexit 1\n",
    );
    fs.chmodSync(hookPath, 0o755);

    const r = spawnSync(
      testPython,
      [".trellis/scripts/task.py", "archive", "tracked"],
      { cwd: tmp, encoding: "utf-8" },
    );

    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("Archive moved on disk");
    expect(r.stderr).toContain("Auto-commit failed");

    const status = git(tmp, "status", "--porcelain");
    expect(status).toContain(".trellis/tasks/tracked/");
    expect(status).toContain(".trellis/tasks/archive/");
  });
});
