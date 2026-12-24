import { execSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";
import { getAllScripts } from "../src/templates/trellis/index.js";

afterEach(() => {
  clearManifestCache();
});

// =============================================================================
// safe-commit: gitignored .trellis/ recovery (0.5.10 → 0.5.11)
// =============================================================================
//
// Real user incident: project .gitignore listed `.trellis/`. add_session.py's
// auto-commit ran `git add .trellis/workspace .trellis/tasks`, got `ignored
// by .gitignore`, fell back to a hint suggesting `git add .trellis &&
// commit`. The AI agent driving the workflow extrapolated that to
// `git add -f .trellis/`, which forced in `.trellis/.backup-*/`,
// `.trellis/worktrees/`, `.trellis/.template-hashes.json`, etc. — 548 files
// / 83474 lines of caches/backups committed.
//
// 0.5.10 fix (since reverted):
//   - Scripts only stage SPECIFIC product paths.
//   - On `ignored by` the scripts retried with `git add -f <specific paths>`.
// That auto-`-f` was an over-fix — when a user gitignores `.trellis/` they
// mean "keep .trellis/ local-only", and forcing the commit through (even on
// narrow paths) violates user intent. Group-chat report: a finish-work auto
// committed `.trellis/workspace/` straight into a repo whose .gitignore
// excluded `.trellis/`.
//
// 0.5.11 fix (current):
//   - Plain `git add <specific>` is tried once. On `ignored by`, the script
//     warns and skips the auto-commit — never `-f`.
//   - New `session_auto_commit: false` config opts the user out of auto-stage
//     and auto-commit entirely (issue #245).
//   - The warning explicitly says ``Do NOT use `git add -f .trellis/```` so
//     AI re-reading the log doesn't reinvent the bug, and points at the new
//     `session_auto_commit: false` knob.
//
// These tests synthesize a tmp git repo with `.trellis/` gitignored and
// verify (a) on `ignored by` the script warns + skips (no commit, no -f),
// (b) `session_auto_commit: false` skips git entirely in any state, and
// (c) the negative-rule warning + new config hint are reachable.
// =============================================================================

describe("regression: safe auto-commit when .trellis/ is gitignored (0.5.10 → 0.5.11)", () => {
  let tmpDir: string;
  const pyCmd = process.platform === "win32" ? "python" : "python3";

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-safe-commit-"));
    execSync("git init -q -b main", { cwd: tmpDir });
    // Configure user so git commit succeeds in CI sandboxes.
    execSync('git config user.email "test@trellis.local"', { cwd: tmpDir });
    execSync('git config user.name "Trellis Test"', { cwd: tmpDir });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writeFile(rel: string, content: string): void {
    const abs = path.join(tmpDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf-8");
  }

  function writeTrellisScripts(): void {
    const scriptsDir = path.join(tmpDir, ".trellis", "scripts");
    for (const [rel, content] of getAllScripts()) {
      const abs = path.join(scriptsDir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, "utf-8");
    }
  }

  function writeWorkspaceIndex(): void {
    writeFile(
      ".trellis/workspace/test-dev/index.md",
      [
        "# Workspace Index - test-dev",
        "",
        "## Current Status",
        "",
        "<!-- @@@auto:current-status -->",
        "- **Active File**: `journal-1.md`",
        "- **Total Sessions**: 0",
        "- **Last Active**: -",
        "<!-- @@@/auto:current-status -->",
        "",
        "## Active Documents",
        "",
        "<!-- @@@auto:active-documents -->",
        "| File | Lines | Status |",
        "|------|-------|--------|",
        "| `journal-1.md` | ~0 | Active |",
        "<!-- @@@/auto:active-documents -->",
        "",
        "## Session History",
        "",
        "<!-- @@@auto:session-history -->",
        "| # | Date | Title | Commits | Branch |",
        "|---|------|-------|---------|--------|",
        "<!-- @@@/auto:session-history -->",
        "",
      ].join("\n"),
    );
  }

  function setupRepo(options?: { gitignoreTrellis?: boolean }): void {
    writeTrellisScripts();
    writeFile(
      ".trellis/.developer",
      "name=test-dev\ninitialized_at=2026-05-09T00:00:00\n",
    );
    writeFile(
      ".trellis/workspace/test-dev/journal-1.md",
      "# Journal - test-dev (Part 1)\n\n---\n",
    );
    writeWorkspaceIndex();
    // Ignored caches/backups must exist on disk to prove they don't get
    // staged when -f is forced on specific paths.
    writeFile(
      ".trellis/.backup-2026-05-09/should-not-be-committed.txt",
      "secret-backup\n",
    );
    writeFile(
      ".trellis/worktrees/wt-a/should-not-be-committed.txt",
      "secret-worktree\n",
    );
    writeFile(
      ".trellis/.template-hashes.json",
      '{"_": "should-not-be-committed"}\n',
    );
    writeFile(
      ".trellis/.runtime/sessions/should-not-be-committed.json",
      "{}\n",
    );

    if (options?.gitignoreTrellis) {
      writeFile(".gitignore", ".trellis/\n");
    }
    // Seed an initial commit so HEAD exists.
    writeFile("README.md", "test\n");
    execSync("git add README.md", { cwd: tmpDir });
    if (options?.gitignoreTrellis) {
      execSync("git add .gitignore", { cwd: tmpDir });
    }
    execSync('git commit -q -m "init"', { cwd: tmpDir });
  }

  function runAddSession(): { stdout: string; stderr: string } {
    const scriptPath = path.join(
      tmpDir,
      ".trellis",
      "scripts",
      "add_session.py",
    );
    const result = spawnSync(
      pyCmd,
      [scriptPath, "--title", "Test", "--summary", "Test"],
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: { ...process.env, TRELLIS_CONTEXT_ID: "session-a" },
      },
    );
    return {
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  }

  function listCommittedFiles(): string[] {
    const out = execSync("git ls-tree -r --name-only HEAD", {
      cwd: tmpDir,
      encoding: "utf-8",
    });
    return out.split("\n").filter((l) => l.length > 0);
  }

  it("[gitignore-trellis] add_session warns and skips when .trellis/ is ignored (default mode)", () => {
    setupRepo({ gitignoreTrellis: true });
    const { stderr } = runAddSession();

    // Plain add fails with "ignored by". 0.5.11 must NOT retry with -f.
    // Instead the script warns and skips the entire auto-commit. So no
    // "Auto-committed" line, and the warning fires.
    expect(stderr).not.toContain("Auto-committed");
    expect(stderr).toContain("ignored by your .gitignore");
    expect(stderr).toContain("Do NOT use `git add -f .trellis/`");
    expect(stderr).toContain("session_auto_commit: false");

    // Nothing under .trellis/ should be tracked: the user's .gitignore
    // intent is preserved.
    const tracked = listCommittedFiles();
    for (const tracked_path of tracked) {
      expect(
        tracked_path.startsWith(".trellis/"),
        `should not commit anything under .trellis/ (got: ${tracked_path})`,
      ).toBe(false);
    }

    // The journal + index files are still on disk (the script wrote them
    // before attempting auto-commit) — only git was untouched.
    expect(
      fs.existsSync(
        path.join(tmpDir, ".trellis/workspace/test-dev/journal-1.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".trellis/workspace/test-dev/index.md")),
    ).toBe(true);
  });

  it("[gitignore-trellis] add_session works normally when .trellis/ is NOT ignored", () => {
    // Regression guard: pre-existing behavior must not change for users
    // whose .gitignore does not exclude .trellis/.
    setupRepo({ gitignoreTrellis: false });
    const { stderr } = runAddSession();
    expect(stderr).toContain("Auto-committed");

    const tracked = listCommittedFiles();
    expect(tracked).toContain(".trellis/workspace/test-dev/journal-1.md");
  });

  it("[gitignore-trellis] safe_commit module ships and contains the negative warning + new config hint", () => {
    // The warning's exact text matters because AI agents read it.
    // Specifically the negative example must appear verbatim so any future
    // refactor that removes it will fail this test. 0.5.11 also adds the
    // new session_auto_commit hint.
    const safeCommit = getAllScripts().get("common/safe_commit.py");
    expect(safeCommit).toBeTruthy();
    expect(safeCommit).toContain("Do NOT use `git add -f .trellis/`");
    expect(safeCommit).toContain("safe_trellis_paths_to_add");
    expect(safeCommit).toContain("safe_archive_paths_to_add");
    expect(safeCommit).toContain("safe_git_add");
    // 0.5.11: new hint pointing users at the config knob.
    expect(safeCommit).toContain("session_auto_commit: false");
    // 0.5.11: auto -f retry must be gone. The function body should no
    // longer issue `git add -f`.
    expect(safeCommit).not.toMatch(/\["add", "-f", "--",/);
  });

  it("[gitignore-trellis] task.py archive warns and skips when .trellis/ is ignored (default mode)", () => {
    setupRepo({ gitignoreTrellis: true });
    // Create a task to archive.
    writeFile(
      ".trellis/tasks/issue-500/task.json",
      JSON.stringify(
        { title: "Test archive", status: "in_progress", package: null },
        null,
        2,
      ),
    );
    writeFile(".trellis/tasks/issue-500/prd.md", "# PRD\n");

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(pyCmd, [taskScriptPath, "archive", "issue-500"], {
      cwd: tmpDir,
      encoding: "utf-8",
      env: { ...process.env, TRELLIS_CONTEXT_ID: "session-arch" },
    });
    const stderr = result.stderr ?? "";
    // 0.5.11: must NOT retry with -f, must NOT auto-commit. Warning must
    // surface so the user knows their .gitignore won.
    expect(stderr).not.toContain("Auto-committed");
    expect(stderr).toContain("ignored by your .gitignore");
    expect(stderr).toContain("Do NOT use `git add -f .trellis/`");

    const tracked = listCommittedFiles();
    // Nothing under .trellis/ should be tracked.
    for (const t of tracked) {
      expect(
        t.startsWith(".trellis/"),
        `should not commit anything under .trellis/ (got: ${t})`,
      ).toBe(false);
    }

    // The archive directory move on disk still happened — only git was
    // untouched.
    const archiveExists = fs
      .readdirSync(path.join(tmpDir, ".trellis/tasks/archive"))
      .some((monthDir) => {
        const monthPath = path.join(tmpDir, ".trellis/tasks/archive", monthDir);
        return (
          fs.statSync(monthPath).isDirectory() &&
          fs.existsSync(path.join(monthPath, "issue-500"))
        );
      });
    expect(archiveExists).toBe(true);
  });

  // ===========================================================================
  // 0.5.11: session_auto_commit config (issue #245 + screenshot user)
  // ===========================================================================

  function writeConfigYaml(content: string): void {
    writeFile(".trellis/config.yaml", content);
  }

  it("[session_auto_commit=false] add_session skips git entirely (no add, no commit)", () => {
    // User wants journal/task files written to disk but no auto-staging
    // and no auto-commit. Issue #245 + screenshot user use case.
    setupRepo({ gitignoreTrellis: false });
    writeConfigYaml("session_auto_commit: false\n");

    const { stderr } = runAddSession();
    expect(stderr).not.toContain("Auto-committed");
    expect(stderr).toContain("session_auto_commit: false");

    // No new commits beyond the initial "init" commit.
    const log = execSync("git log --oneline", {
      cwd: tmpDir,
      encoding: "utf-8",
    });
    expect(log.trim().split("\n").length).toBe(1);

    // No staged changes either — `git add` was never called.
    const staged = execSync("git diff --cached --name-only", {
      cwd: tmpDir,
      encoding: "utf-8",
    });
    expect(staged.trim()).toBe("");

    // Files were still written to disk.
    expect(
      fs.existsSync(
        path.join(tmpDir, ".trellis/workspace/test-dev/journal-1.md"),
      ),
    ).toBe(true);
  });

  it("[session_auto_commit=false] task.py archive skips git entirely", () => {
    setupRepo({ gitignoreTrellis: false });
    writeConfigYaml("session_auto_commit: false\n");

    writeFile(
      ".trellis/tasks/issue-600/task.json",
      JSON.stringify(
        { title: "Test archive", status: "in_progress", package: null },
        null,
        2,
      ),
    );
    writeFile(".trellis/tasks/issue-600/prd.md", "# PRD\n");

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(pyCmd, [taskScriptPath, "archive", "issue-600"], {
      cwd: tmpDir,
      encoding: "utf-8",
      env: { ...process.env, TRELLIS_CONTEXT_ID: "session-arch-2" },
    });
    const stderr = result.stderr ?? "";
    expect(stderr).not.toContain("Auto-committed");
    expect(stderr).toContain("session_auto_commit: false");

    const log = execSync("git log --oneline", {
      cwd: tmpDir,
      encoding: "utf-8",
    });
    expect(log.trim().split("\n").length).toBe(1);

    // Archive directory move still happened on disk.
    const archiveExists = fs
      .readdirSync(path.join(tmpDir, ".trellis/tasks/archive"))
      .some((monthDir) => {
        const monthPath = path.join(tmpDir, ".trellis/tasks/archive", monthDir);
        return (
          fs.statSync(monthPath).isDirectory() &&
          fs.existsSync(path.join(monthPath, "issue-600"))
        );
      });
    expect(archiveExists).toBe(true);
  });

  it("[session_auto_commit] inline comment is stripped before parsing", () => {
    // YAML inline-comment trap: `key: false  # comment` previously broke in
    // common/config.py because parse_simple_yaml didn't strip ` #`. This
    // verifies the helper is shared with trellis_config.py's parser.
    setupRepo({ gitignoreTrellis: false });
    writeConfigYaml("session_auto_commit: false  # disable for this project\n");

    const { stderr } = runAddSession();
    expect(stderr).toContain("session_auto_commit: false");
    expect(stderr).not.toContain("Auto-committed");
    expect(stderr).not.toContain("invalid session_auto_commit");

    const log = execSync("git log --oneline", {
      cwd: tmpDir,
      encoding: "utf-8",
    });
    expect(log.trim().split("\n").length).toBe(1);
  });

  it.each(["FALSE", "no", "off", "0"])(
    "[session_auto_commit] %s resolves to false",
    (variant) => {
      setupRepo({ gitignoreTrellis: false });
      writeConfigYaml(`session_auto_commit: ${variant}\n`);

      const { stderr } = runAddSession();
      expect(
        stderr.includes("session_auto_commit: false"),
        `variant=${variant}`,
      ).toBe(true);
    },
  );

  it("[session_auto_commit] invalid value falls back to true with stderr warn", () => {
    setupRepo({ gitignoreTrellis: false });
    writeConfigYaml("session_auto_commit: maybe\n");

    const { stderr } = runAddSession();
    // Warning fires.
    expect(stderr).toContain("invalid session_auto_commit value");
    // Falls back to true → auto-commit happens.
    expect(stderr).toContain("Auto-committed");
  });
});

// =============================================================================
// regression: transient .git/index.lock during archive auto-commit
// =============================================================================
//
// `task.py archive` moves the task directory on disk BEFORE it stages and
// commits. Another process holding `.git/index.lock` for a fraction of a
// second (IDE git integration, status daemon, a parallel session) made that
// auto-commit fail outright, leaving the user with a completed move and a git
// error to untangle.
//
// Fix: `run_git_retry_index_lock` retries ONLY index.lock failures — three
// attempts over ~1.5s — and the archive path uses it for `add`,
// `rm --cached` and `commit`. When the retries run out the move stays
// complete and the commit is reported as pending: rolling the move back would
// also have to undo the completed status, the re-parented children and the
// cleared sessions, and a partial rollback is worse than a named pending
// commit. The warning names the lock file and the command to run by hand.
// =============================================================================

describe("regression: bounded index.lock retry on archive auto-commit", () => {
  let tmpDir: string;
  const pyCmd = process.platform === "win32" ? "python" : "python3";
  const taskName = "issue-lock";

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-index-lock-"));
    execSync("git init -q -b main", { cwd: tmpDir });
    execSync('git config user.email "test@trellis.local"', { cwd: tmpDir });
    execSync('git config user.name "Trellis Test"', { cwd: tmpDir });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writeFile(rel: string, content: string): void {
    const abs = path.join(tmpDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf-8");
  }

  function lockFile(): string {
    return path.join(tmpDir, ".git", "index.lock");
  }

  function setupRepo(): void {
    const scriptsDir = path.join(tmpDir, ".trellis", "scripts");
    for (const [rel, content] of getAllScripts()) {
      const abs = path.join(scriptsDir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, "utf-8");
    }
    writeFile(
      ".trellis/.developer",
      "name=test-dev\ninitialized_at=2026-08-09T00:00:00\n",
    );
    writeFile(
      `.trellis/tasks/${taskName}/task.json`,
      JSON.stringify(
        { title: "Locked archive", status: "in_progress", package: null },
        null,
        2,
      ),
    );
    writeFile(`.trellis/tasks/${taskName}/prd.md`, "# PRD\n");
    writeFile("README.md", "test\n");
    // The task must be tracked: an untracked task dir makes a failed
    // auto-commit inconsequential, which is not the case under test.
    execSync("git add -A", { cwd: tmpDir });
    execSync('git commit -q -m "init"', { cwd: tmpDir });
  }

  function runArchive(): { status: number | null; stderr: string } {
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(pyCmd, [taskScriptPath, "archive", taskName], {
      cwd: tmpDir,
      encoding: "utf-8",
      env: { ...process.env, TRELLIS_CONTEXT_ID: "session-lock" },
    });
    return { status: result.status, stderr: result.stderr ?? "" };
  }

  function archivedTaskExists(): boolean {
    const archiveRoot = path.join(tmpDir, ".trellis/tasks/archive");
    if (!fs.existsSync(archiveRoot)) return false;
    return fs.readdirSync(archiveRoot).some((monthDir) => {
      const monthPath = path.join(archiveRoot, monthDir);
      return (
        fs.statSync(monthPath).isDirectory() &&
        fs.existsSync(path.join(monthPath, taskName))
      );
    });
  }

  function gitLogLines(): string[] {
    return execSync("git log --oneline", { cwd: tmpDir, encoding: "utf-8" })
      .trim()
      .split("\n")
      .filter((l) => l.length > 0);
  }

  it("[index-lock] retries only index.lock failures, bounded by the attempt count", () => {
    // Deterministic cover for the retry semantics themselves: the end-to-end
    // tests below depend on wall-clock timing, this one does not.
    setupRepo();
    const probe = `
import json
import sys
from pathlib import Path

root = Path.cwd()
sys.path.insert(0, str(root / ".trellis" / "scripts"))
import common.git as g

# Real backoff would make this probe sleep for its whole runtime.
g.INDEX_LOCK_RETRY_BACKOFF = (0, 0)
lock_err = "fatal: Unable to create '/repo/.git/index.lock': File exists."
calls = []

def transient(args, cwd=None, timeout=None):
    calls.append(args)
    if len(calls) < g.INDEX_LOCK_RETRY_ATTEMPTS:
        return 1, "", lock_err
    return 0, "done", ""

def stuck(args, cwd=None, timeout=None):
    calls.append(args)
    return 1, "", lock_err

def unrelated(args, cwd=None, timeout=None):
    calls.append(args)
    return 1, "", "fatal: pathspec 'nope' did not match any files"

g.run_git = transient
transient_rc, transient_out, _ = g.run_git_retry_index_lock(["commit", "-m", "x"])
transient_calls = len(calls)

calls.clear()
g.run_git = stuck
stuck_rc, _, stuck_err = g.run_git_retry_index_lock(["commit", "-m", "x"])
stuck_calls = len(calls)

calls.clear()
g.run_git = unrelated
unrelated_rc, _, _ = g.run_git_retry_index_lock(["add", "nope"])
unrelated_calls = len(calls)

print(json.dumps({
    "attempts": g.INDEX_LOCK_RETRY_ATTEMPTS,
    "transient_rc": transient_rc,
    "transient_out": transient_out,
    "transient_calls": transient_calls,
    "stuck_rc": stuck_rc,
    "stuck_calls": stuck_calls,
    "stuck_named_lock": g.stderr_indicates_index_lock(stuck_err),
    "unrelated_rc": unrelated_rc,
    "unrelated_calls": unrelated_calls,
}))
`;
    const result = spawnSync(pyCmd, ["-c", probe], {
      cwd: tmpDir,
      encoding: "utf-8",
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      attempts: 3,
      // A lock released before the last attempt ends in success.
      transient_rc: 0,
      transient_out: "done",
      transient_calls: 3,
      // A lock that never clears stops at the bound instead of hanging.
      stuck_rc: 1,
      stuck_calls: 3,
      stuck_named_lock: true,
      // Anything that is not a lock failure must not be retried — looping
      // over a real error only delays it.
      unrelated_rc: 1,
      unrelated_calls: 1,
    });
  });

  it("[index-lock] archive survives a lock that is released mid-retry", () => {
    setupRepo();
    fs.writeFileSync(lockFile(), "", "utf-8");

    // Released after the first attempt is certain to have hit the lock, but
    // before the retry window (~1.5s from that first attempt) closes.
    const releaser = spawn(
      pyCmd,
      [
        "-c",
        `import os, time; time.sleep(1.2); os.path.exists(${JSON.stringify(
          lockFile(),
        )}) and os.remove(${JSON.stringify(lockFile())})`,
      ],
      { stdio: "ignore" },
    );
    releaser.unref();

    const { status, stderr } = runArchive();

    expect(status, stderr).toBe(0);
    expect(stderr).toContain("Auto-committed");
    expect(archivedTaskExists()).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".trellis/tasks", taskName))).toBe(
      false,
    );

    const log = gitLogLines();
    expect(log.length).toBe(2);
    expect(log[0]).toContain(`chore(task): archive ${taskName}`);

    // The move is fully recorded — no phantom deletes left behind for the
    // source path.
    const dirty = execSync("git status --porcelain", {
      cwd: tmpDir,
      encoding: "utf-8",
    });
    expect(dirty).not.toContain(`.trellis/tasks/${taskName}/`);
  });

  it("[index-lock] a lock that never clears aborts with a diagnostic naming it", () => {
    setupRepo();
    fs.writeFileSync(lockFile(), "", "utf-8");

    const { status, stderr } = runArchive();

    // Failure, not a misleading success.
    expect(status, stderr).toBe(1);
    expect(stderr).toContain("index.lock");
    expect(stderr).toContain("another process is holding");
    expect(stderr).toContain("gave up after 3 attempts");
    // Says what is left to do, so neither a user nor an agent reading the
    // log has to guess.
    expect(stderr).toContain("only the commit is pending");
    expect(stderr).toContain(
      `git commit -m "chore(task): archive ${taskName}"`,
    );
    expect(stderr).toContain("Archive moved on disk");

    // Consistent state: the move completed, nothing is half-moved.
    expect(archivedTaskExists()).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".trellis/tasks", taskName))).toBe(
      false,
    );

    // Nothing was committed — the pending commit is genuinely pending.
    fs.rmSync(lockFile(), { force: true });
    expect(gitLogLines().length).toBe(1);
    const dirty = execSync("git status --porcelain", {
      cwd: tmpDir,
      encoding: "utf-8",
    });
    expect(dirty).toContain(`.trellis/tasks/${taskName}/`);
  });
});
