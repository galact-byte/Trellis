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
  const { pythonCmd, sessionEnv, setupTaskRepo } = taskRepoFixture(
    () => tmpDir,
  );

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-current-task-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("[issue-395] task.py list --json emits a stable machine-readable schema", () => {
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} list --json`,
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    const parsed = JSON.parse(output) as {
      tasks: {
        dir: string;
        title: string;
        status: string;
        priority: string;
        assignee: string | null;
        parent: string | null;
        children: string[];
      }[];
    };
    expect(parsed.tasks).toHaveLength(1);
    expect(parsed.tasks[0]).toMatchObject({
      dir: ".trellis/tasks/issue-106",
      title: "Issue 106 task",
      status: "in_progress",
      parent: null,
      children: [],
    });
  });

  it("[issue-395] task.py current --json reports null when no task is active", () => {
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const result = spawnSync(pythonCmd, [taskScriptPath, "current", "--json"], {
      cwd: tmpDir,
      encoding: "utf-8",
      env: sessionEnv(),
    });

    expect(result.status).toBe(1);
    const parsed = JSON.parse(result.stdout) as { current_task: unknown };
    expect(parsed.current_task).toBeNull();
  });

  it("[issue-395] task.py current --json reports the active task object", () => {
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} start ${JSON.stringify(".trellis/tasks/issue-106")}`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ TRELLIS_CONTEXT_ID: "json-current-session" }),
      },
    );

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} current --json`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ TRELLIS_CONTEXT_ID: "json-current-session" }),
      },
    );

    const parsed = JSON.parse(output) as {
      current_task: { dir: string; title: string; status: string } | null;
    };
    expect(parsed.current_task).toMatchObject({
      dir: ".trellis/tasks/issue-106",
      title: "Issue 106 task",
      status: "in_progress",
    });
  });

  it("[issue-399.1] task.py create stamps base_branch from origin/HEAD, not the checked-out branch", () => {
    setupTaskRepo();
    execSync("git init -q -b feature/some-work", { cwd: tmpDir });
    execSync("git config user.email test@example.com", { cwd: tmpDir });
    execSync("git config user.name Test", { cwd: tmpDir });
    execSync("git add -A", { cwd: tmpDir });
    execSync("git commit -q -m init", { cwd: tmpDir });

    // Simulate a bare "origin" remote whose default branch is main, while
    // the local checkout stays on a feature branch (#399 item 1 repro).
    const remotePath = path.join(tmpDir, "..", "origin-bare.git");
    execSync(`git init -q --bare ${JSON.stringify(remotePath)}`, {
      cwd: tmpDir,
    });
    execSync("git branch -m feature/some-work main", { cwd: tmpDir });
    execSync(`git remote add origin ${JSON.stringify(remotePath)}`, {
      cwd: tmpDir,
    });
    execSync("git push -q origin main", { cwd: tmpDir });
    execSync(
      `git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main`,
      { cwd: tmpDir },
    );
    execSync("git checkout -q -b feature/some-work", { cwd: tmpDir });

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} create "base branch test" --description "regression fixture" --slug base-branch-test --assignee test-dev --no-start`,
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    const taskDir = fs
      .readdirSync(path.join(tmpDir, ".trellis", "tasks"))
      .find((d) => d.includes("base-branch-test"));
    expect(taskDir).toBeDefined();
    const taskJson = JSON.parse(
      fs.readFileSync(
        path.join(tmpDir, ".trellis", "tasks", taskDir as string, "task.json"),
        "utf-8",
      ),
    ) as { base_branch: string };
    expect(taskJson.base_branch).toBe("main");

    fs.rmSync(remotePath, { recursive: true, force: true });
  });

  it("[issue-399.1] task.py create falls back to the checked-out branch when no default branch resolves", () => {
    setupTaskRepo();
    execSync("git init -q -b solo-branch", { cwd: tmpDir });
    execSync("git config user.email test@example.com", { cwd: tmpDir });
    execSync("git config user.name Test", { cwd: tmpDir });
    execSync("git add -A", { cwd: tmpDir });
    execSync("git commit -q -m init", { cwd: tmpDir });
    // No origin remote configured at all.

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(
      pythonCmd,
      [
        taskScriptPath,
        "create",
        "no remote test",
        "--description",
        "regression fixture",
        "--slug",
        "no-remote-test",
        "--assignee",
        "test-dev",
        "--no-start",
      ],
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    // #399 follow-up: silently falling back must now warn on stderr, naming
    // the branch that got stamped.
    expect(result.stderr).toContain(
      "warning: could not resolve the repository's default branch",
    );
    expect(result.stderr).toContain("solo-branch");

    const taskDir = fs
      .readdirSync(path.join(tmpDir, ".trellis", "tasks"))
      .find((d) => d.includes("no-remote-test"));
    const taskJson = JSON.parse(
      fs.readFileSync(
        path.join(tmpDir, ".trellis", "tasks", taskDir as string, "task.json"),
        "utf-8",
      ),
    ) as { base_branch: string };
    expect(taskJson.base_branch).toBe("solo-branch");
  });

  it("[issue-399.1] task.py create --base-branch overrides both origin/HEAD detection and the fallback", () => {
    setupTaskRepo();
    execSync("git init -q -b solo-branch", { cwd: tmpDir });
    execSync("git config user.email test@example.com", { cwd: tmpDir });
    execSync("git config user.name Test", { cwd: tmpDir });
    execSync("git add -A", { cwd: tmpDir });
    execSync("git commit -q -m init", { cwd: tmpDir });
    // No origin remote configured at all — would otherwise fall back with a warning.

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(
      pythonCmd,
      [
        taskScriptPath,
        "create",
        "explicit base branch test",
        "--description",
        "regression fixture",
        "--slug",
        "explicit-base-branch-test",
        "--assignee",
        "test-dev",
        "--base-branch",
        "release/1.0",
        "--no-start",
      ],
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    expect(result.stderr).not.toContain(
      "warning: could not resolve the repository's default branch",
    );

    const taskDir = fs
      .readdirSync(path.join(tmpDir, ".trellis", "tasks"))
      .find((d) => d.includes("explicit-base-branch-test"));
    expect(taskDir).toBeDefined();
    const taskJson = JSON.parse(
      fs.readFileSync(
        path.join(tmpDir, ".trellis", "tasks", taskDir as string, "task.json"),
        "utf-8",
      ),
    ) as { base_branch: string };
    expect(taskJson.base_branch).toBe("release/1.0");
  });

  it("[issue-399.2] task.py validate warns when the recorded branch no longer exists locally", () => {
    setupTaskRepo();
    execSync("git init -q -b main", { cwd: tmpDir });
    execSync("git config user.email test@example.com", { cwd: tmpDir });
    execSync("git config user.name Test", { cwd: tmpDir });
    execSync("git add -A", { cwd: tmpDir });
    execSync("git commit -q -m init", { cwd: tmpDir });

    const taskJsonPath = path.join(
      tmpDir,
      ".trellis",
      "tasks",
      "issue-106",
      "task.json",
    );
    const data = JSON.parse(fs.readFileSync(taskJsonPath, "utf-8"));
    data.branch = "task/deleted-branch-does-not-exist";
    fs.writeFileSync(taskJsonPath, JSON.stringify(data, null, 2));

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(
      pythonCmd,
      [taskScriptPath, "validate", ".trellis/tasks/issue-106"],
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    expect(result.stdout).toContain(
      "recorded branch 'task/deleted-branch-does-not-exist' no longer exists locally",
    );
  });

  it("[issue-399.2] task.py archive warns when the recorded branch no longer exists locally", () => {
    setupTaskRepo();
    execSync("git init -q -b main", { cwd: tmpDir });
    execSync("git config user.email test@example.com", { cwd: tmpDir });
    execSync("git config user.name Test", { cwd: tmpDir });
    execSync("git add -A", { cwd: tmpDir });
    execSync("git commit -q -m init", { cwd: tmpDir });

    const taskJsonPath = path.join(
      tmpDir,
      ".trellis",
      "tasks",
      "issue-106",
      "task.json",
    );
    const data = JSON.parse(fs.readFileSync(taskJsonPath, "utf-8"));
    data.branch = "task/deleted-branch-does-not-exist";
    fs.writeFileSync(taskJsonPath, JSON.stringify(data, null, 2));

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(
      pythonCmd,
      [taskScriptPath, "archive", ".trellis/tasks/issue-106", "--no-commit"],
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    expect(result.stderr).toContain(
      "recorded branch 'task/deleted-branch-does-not-exist' no longer exists locally",
    );
  });

  // --- Branch metadata recorded at start, validated at archive -------------

  function initTaskGitRepo(branch: string, withRemote = false): void {
    execSync(`git init -q -b ${branch}`, { cwd: tmpDir });
    execSync("git config user.email test@example.com", { cwd: tmpDir });
    execSync("git config user.name Test", { cwd: tmpDir });
    execSync("git add -A", { cwd: tmpDir });
    execSync("git commit -q -m init", { cwd: tmpDir });
    if (withRemote) {
      // Never contacted: only `git remote` (the PR-backed predicate) reads it.
      execSync("git remote add origin https://example.invalid/repo.git", {
        cwd: tmpDir,
      });
    }
  }

  function patchIssue106Task(fields: Record<string, unknown>): string {
    const taskJsonPath = path.join(
      tmpDir,
      ".trellis",
      "tasks",
      "issue-106",
      "task.json",
    );
    const data = JSON.parse(fs.readFileSync(taskJsonPath, "utf-8"));
    fs.writeFileSync(
      taskJsonPath,
      JSON.stringify({ ...data, ...fields }, null, 2),
    );
    return taskJsonPath;
  }

  function readIssue106Task(): { branch: string | null; status: string } {
    return JSON.parse(
      fs.readFileSync(
        path.join(tmpDir, ".trellis", "tasks", "issue-106", "task.json"),
        "utf-8",
      ),
    );
  }

  it("[issue-399.3] task.py start records the checked-out branch when none is set", () => {
    setupTaskRepo();
    initTaskGitRepo("main");
    execSync("git checkout -q -b feature/record-me", { cwd: tmpDir });
    patchIssue106Task({
      status: "planning",
      branch: null,
      base_branch: "main",
    });

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(
      pythonCmd,
      [taskScriptPath, "start", ".trellis/tasks/issue-106"],
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ TRELLIS_CONTEXT_ID: "start-branch-session" }),
      },
    );

    expect(result.stdout).toContain("Branch recorded: feature/record-me");
    expect(readIssue106Task()).toMatchObject({
      branch: "feature/record-me",
      status: "in_progress",
    });
  });

  it("[issue-399.3] task.py start does not clobber an explicitly set branch", () => {
    setupTaskRepo();
    initTaskGitRepo("main");
    execSync("git checkout -q -b feature/current", { cwd: tmpDir });
    patchIssue106Task({
      status: "planning",
      branch: "task/set-by-hand",
      base_branch: "main",
    });

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(
      pythonCmd,
      [taskScriptPath, "start", ".trellis/tasks/issue-106"],
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ TRELLIS_CONTEXT_ID: "start-noclobber-session" }),
      },
    );

    expect(result.stdout).not.toContain("Branch recorded");
    expect(readIssue106Task().branch).toBe("task/set-by-hand");
  });

  it("[issue-399.3] task.py start on a detached HEAD notes the skip and still starts", () => {
    setupTaskRepo();
    initTaskGitRepo("main");
    execSync("git checkout -q --detach", { cwd: tmpDir });
    patchIssue106Task({
      status: "planning",
      branch: null,
      base_branch: "main",
    });

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(
      pythonCmd,
      [taskScriptPath, "start", ".trellis/tasks/issue-106"],
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ TRELLIS_CONTEXT_ID: "start-detached-session" }),
      },
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toContain("no checked-out branch");
    expect(readIssue106Task()).toMatchObject({
      branch: null,
      status: "in_progress",
    });
  });

  it("[issue-399.3] task.py archive refuses a PR-backed task with no recorded branch", () => {
    setupTaskRepo();
    initTaskGitRepo("main", true);
    patchIssue106Task({ branch: null, base_branch: "main" });

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(
      pythonCmd,
      [taskScriptPath, "archive", ".trellis/tasks/issue-106", "--no-commit"],
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("no branch is recorded");
    expect(result.stderr).toContain("task.py set-branch");
    expect(result.stderr).toContain("--skip-branch-validation");
    // Refused before any mutation: the task stays put, still un-completed.
    expect(
      fs.existsSync(path.join(tmpDir, ".trellis", "tasks", "issue-106")),
    ).toBe(true);
    expect(readIssue106Task().status).toBe("in_progress");
  });

  it("[issue-399.3] task.py archive refuses a task whose branch equals its base_branch", () => {
    setupTaskRepo();
    initTaskGitRepo("main", true);
    patchIssue106Task({ branch: "main", base_branch: "main" });

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(
      pythonCmd,
      [taskScriptPath, "archive", ".trellis/tasks/issue-106", "--no-commit"],
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("branch and base_branch are both 'main'");
    expect(result.stderr).toContain("task.py set-base-branch");
    expect(
      fs.existsSync(path.join(tmpDir, ".trellis", "tasks", "issue-106")),
    ).toBe(true);
  });

  it("[issue-399.3] task.py archive --skip-branch-validation archives despite missing branch metadata", () => {
    setupTaskRepo();
    initTaskGitRepo("main", true);
    patchIssue106Task({ branch: null, base_branch: "main" });

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(
      pythonCmd,
      [
        taskScriptPath,
        "archive",
        ".trellis/tasks/issue-106",
        "--no-commit",
        "--skip-branch-validation",
      ],
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    expect(result.status).toBe(0);
    expect(
      fs.existsSync(path.join(tmpDir, ".trellis", "tasks", "issue-106")),
    ).toBe(false);
  });

  it("[issue-399.3] task.py archive still only warns when a PR-backed branch was merged and deleted", () => {
    setupTaskRepo();
    initTaskGitRepo("main", true);
    patchIssue106Task({
      branch: "feature/merged-and-deleted",
      base_branch: "main",
    });

    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(
      pythonCmd,
      [taskScriptPath, "archive", ".trellis/tasks/issue-106", "--no-commit"],
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toContain(
      "recorded branch 'feature/merged-and-deleted' no longer exists locally",
    );
    expect(
      fs.existsSync(path.join(tmpDir, ".trellis", "tasks", "issue-106")),
    ).toBe(false);
  });
});
