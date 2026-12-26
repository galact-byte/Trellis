import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";
import { getAllScripts } from "../src/templates/trellis/index.js";
import { pristineProject } from "./fixtures/pristine.js";

afterEach(() => {
  clearManifestCache();
});

describe("regression: task.py rename rewrites every reference in one pass", () => {
  // Renaming a task used to be a hand-edited multi-file operation (directory
  // name, task.json identity fields, parent/children back-references, jsonl
  // context paths), and a partial hand-rename left dangling references that
  // preflight gates reject later.
  const pyCmd = process.platform === "win32" ? "python" : "python3";
  const pad = (n: number): string => String(n).padStart(2, "0");
  const now = new Date();
  const datePrefix = `${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const yearMonth = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-task-rename-"));
    for (const [rel, content] of getAllScripts()) {
      const abs = path.join(tmpDir, ".trellis", "scripts", rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, "utf-8");
    }
    fs.writeFileSync(
      path.join(tmpDir, ".trellis", ".developer"),
      "name=test-dev\ninitialized_at=2026-08-09T00:00:00\n",
    );
    fs.mkdirSync(taskDir("archive"), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function runTask(...args: string[]): {
    status: number | null;
    stdout: string;
    stderr: string;
  } {
    const proc = spawnSync(
      pyCmd,
      [path.join(".trellis", "scripts", "task.py"), ...args],
      { cwd: tmpDir, encoding: "utf-8" },
    );
    if (proc.error) throw proc.error;
    return {
      status: proc.status,
      stdout: proc.stdout ?? "",
      stderr: proc.stderr ?? "",
    };
  }

  function taskDir(...segments: string[]): string {
    return path.join(tmpDir, ".trellis", "tasks", ...segments);
  }

  function readTaskJson(name: string): Record<string, unknown> {
    return JSON.parse(
      fs.readFileSync(path.join(taskDir(name), "task.json"), "utf-8"),
    ) as Record<string, unknown>;
  }

  function create(slug: string, parent?: string): string {
    const args = [
      "create",
      slug,
      "--description",
      "rename fixture",
      "--slug",
      slug,
      "--no-start",
    ];
    if (parent) args.push("--parent", parent);
    const r = runTask(...args);
    expect(r.status, r.stderr).toBe(0);
    return `${datePrefix}-${slug}`;
  }

  /** Every `<file>:<line>` under .trellis/tasks/ that still names `taskName`. */
  function scanForName(taskName: string): string[] {
    const pattern = new RegExp(
      `(?<![0-9A-Za-z_-])${taskName}(?![0-9A-Za-z_-])`,
    );
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
          if (pattern.test(entry.name)) hits.push(`${abs}/ (directory name)`);
          continue;
        }
        const lines = fs.readFileSync(abs, "utf-8").split("\n");
        lines.forEach((line, index) => {
          if (pattern.test(line)) hits.push(`${abs}:${index + 1}`);
        });
      }
    };
    walk(taskDir());
    return hits;
  }

  it("[task-rename] a task with a parent and two children leaves no dangling reference", () => {
    const parent = create("mum");
    const target = create("target", parent);
    const childA = create("kid-a", target);
    const childB = create("kid-b", target);

    const r = runTask("rename", target, "renamed");
    expect(r.status, r.stderr).toBe(0);

    const renamed = `${datePrefix}-renamed`;
    expect(fs.existsSync(taskDir(target))).toBe(false);
    expect(fs.existsSync(taskDir(renamed))).toBe(true);

    // Identity fields carry the bare slug; back-references carry the full
    // directory name.
    expect(readTaskJson(renamed).id).toBe("renamed");
    expect(readTaskJson(renamed).name).toBe("renamed");
    expect(readTaskJson(renamed).parent).toBe(parent);
    expect(readTaskJson(parent).children).toEqual([renamed]);
    expect(readTaskJson(childA).parent).toBe(renamed);
    expect(readTaskJson(childB).parent).toBe(renamed);

    expect(scanForName(target)).toEqual([]);
  });

  it("[task-rename] legacy subtasks back-references are rewritten too", () => {
    const parent = create("mum");
    const target = create("target", parent);

    const parentJson = readTaskJson(parent);
    parentJson.subtasks = [target];
    fs.writeFileSync(
      path.join(taskDir(parent), "task.json"),
      JSON.stringify(parentJson, null, 2) + "\n",
    );

    const r = runTask("rename", target, "renamed");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("subtasks[0]");
    expect(readTaskJson(parent).subtasks).toEqual([`${datePrefix}-renamed`]);
    expect(scanForName(target)).toEqual([]);
  });

  it("[task-rename] --dry-run prints the change set it would apply, and writes nothing", () => {
    const parent = create("mum");
    const target = create("target", parent);
    create("kid", target);
    fs.writeFileSync(
      path.join(taskDir(target), "implement.jsonl"),
      `{"file": ".trellis/tasks/${target}/research.md", "reason": "findings"}\n`,
    );
    fs.writeFileSync(
      path.join(tmpDir, ".trellis", "workflow.md"),
      `The plan is tracked in ${target}.\n`,
    );

    const dry = runTask("rename", target, "renamed", "--dry-run");
    expect(dry.status, dry.stderr).toBe(0);
    expect(dry.stderr).toContain("Dry run: nothing was written");
    expect(fs.existsSync(taskDir(target))).toBe(true);
    expect(fs.existsSync(taskDir(`${datePrefix}-renamed`))).toBe(false);
    expect(readTaskJson(target).id).toBe("target");
    expect(readTaskJson(parent).children).toEqual([target]);

    const applied = runTask("rename", target, "renamed");
    expect(applied.status, applied.stderr).toBe(0);

    // The whole point of the dry run: what it printed is what the real run did.
    expect(applied.stdout).toBe(dry.stdout);
    expect(dry.stdout).toContain(
      `dir: .trellis/tasks/${target} -> .trellis/tasks/${datePrefix}-renamed`,
    );
    expect(dry.stdout).toContain("task.json: id: target -> renamed");
    expect(dry.stdout).toContain(
      `backref: .trellis/tasks/${parent}/task.json: children[0]: ${target} -> ${datePrefix}-renamed`,
    );
    expect(dry.stdout).toContain(
      `jsonl: .trellis/tasks/${target}/implement.jsonl:1:`,
    );
    // References outside the task dir are reported, never rewritten.
    expect(dry.stdout).toContain(
      "reported (not rewritten): .trellis/workflow.md:1",
    );
    expect(
      fs.readFileSync(path.join(tmpDir, ".trellis", "workflow.md"), "utf-8"),
    ).toContain(target);
  });

  it("[task-rename] jsonl paths under the task dir move, a sibling's do not", () => {
    const target = create("target");
    const sibling = create("target-other");
    fs.writeFileSync(
      path.join(taskDir(target), "check.jsonl"),
      [
        `{"file": ".trellis/tasks/${target}/research.md", "reason": "findings"}`,
        `{"file": ".trellis/spec/guides/style.md", "reason": "spec"}`,
        `{"file": ".trellis/tasks/${sibling}/notes.md", "reason": "sibling"}`,
        "",
      ].join("\n"),
    );

    const result = runTask("rename", target, "renamed");
    expect(result.status, result.stderr).toBe(0);

    const renamed = `${datePrefix}-renamed`;
    const after = fs.readFileSync(
      path.join(taskDir(renamed), "check.jsonl"),
      "utf-8",
    );
    expect(after).toContain(`".trellis/tasks/${renamed}/research.md"`);
    expect(after).toContain('".trellis/spec/guides/style.md"');
    // `target` is a prefix of `target-other`; the sibling must survive intact.
    expect(after).toContain(`".trellis/tasks/${sibling}/notes.md"`);
  });

  it("[task-rename] refuses an existing destination, an archived name, a bad slug and an unknown task", () => {
    const other = create("other");
    const target = create("target");

    const occupied = runTask("rename", target, "other");
    expect(occupied.status).not.toBe(0);
    expect(occupied.stderr).toContain(`Task already exists: ${other}`);
    expect(fs.existsSync(taskDir(target))).toBe(true);

    fs.mkdirSync(taskDir("archive", yearMonth, `${datePrefix}-gone`), {
      recursive: true,
    });
    const archived = runTask("rename", target, "gone");
    expect(archived.status).not.toBe(0);
    expect(archived.stderr).toContain(
      `Task already archived: ${datePrefix}-gone`,
    );

    const badSlug = runTask("rename", target, "../evil");
    expect(badSlug.status).not.toBe(0);
    expect(badSlug.stderr).toContain("must be a plain name");

    const unknown = runTask("rename", "no-such-task", "renamed");
    expect(unknown.status).not.toBe(0);

    // Every refusal is pre-flight: the task is still exactly where it was.
    expect(fs.existsSync(taskDir(target))).toBe(true);
    expect(readTaskJson(target).id).toBe("target");
  });

  it("[task-rename] refuses a slug carrying a date prefix, normalizing only its own", () => {
    const target = create("target");

    const wrongDate = runTask("rename", target, "01-02-renamed");
    expect(wrongDate.status).not.toBe(0);
    expect(wrongDate.stderr).toContain("keeps the task's own creation date");

    // The task's own prefix pasted back in is a slip, not a request for
    // MM-DD-MM-DD-slug (the create-side bug in #377).
    const ownDate = runTask("rename", target, `${datePrefix}-renamed`);
    expect(ownDate.status, ownDate.stderr).toBe(0);
    expect(ownDate.stderr).toContain("should not include the MM-DD prefix");
    expect(fs.existsSync(taskDir(`${datePrefix}-renamed`))).toBe(true);
  });

  it("[task-rename] moves an active-task session pointer to the new name", () => {
    // Rename is the one lifecycle step where the task survives under a new
    // name. Session pointers used to keep naming the old directory, so the
    // very next turn resolved the active task as stale/missing.
    const target = create("target");
    const other = create("bystander");
    const sessionsDir = path.join(tmpDir, ".trellis", ".runtime", "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const sessionFile = path.join(sessionsDir, "sess-a.json");
    const bystanderFile = path.join(sessionsDir, "sess-b.json");
    fs.writeFileSync(
      sessionFile,
      JSON.stringify({ current_task: `.trellis/tasks/${target}` }),
      "utf-8",
    );
    fs.writeFileSync(
      bystanderFile,
      JSON.stringify({ current_task: `.trellis/tasks/${other}` }),
      "utf-8",
    );

    const r = runTask("rename", target, "renamed");
    expect(r.status, r.stderr).toBe(0);

    const renamed = `${datePrefix}-renamed`;
    expect(JSON.parse(fs.readFileSync(sessionFile, "utf-8")).current_task).toBe(
      `.trellis/tasks/${renamed}`,
    );
    // A session on a different task is left exactly as it was.
    expect(
      JSON.parse(fs.readFileSync(bystanderFile, "utf-8")).current_task,
    ).toBe(`.trellis/tasks/${other}`);
  });

  it("[task-rename] refuses to rename an archived task", () => {
    const target = create("target");
    const archived = runTask("archive", target, "--no-commit");
    expect(archived.status, archived.stderr).toBe(0);

    const r = runTask(
      "rename",
      path.posix.join(".trellis", "tasks", "archive", yearMonth, target),
      "renamed",
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("is not an active task under");
    expect(
      fs.existsSync(taskDir("archive", yearMonth, target, "task.json")),
    ).toBe(true);
  });
});

describe("regression: a linked worktree inherits developer identity", () => {
  // `.trellis/.developer` is gitignored (it carries a personal identity), so a
  // fresh `git worktree add` used to start with no identity at all and every
  // task.py command failed with "No developer set" until init_developer.py was
  // re-run per worktree — which blocks worktree-per-worker parallel runs.
  const pyCmd = process.platform === "win32" ? "python" : "python3";
  const pad = (n: number): string => String(n).padStart(2, "0");
  const now = new Date();
  const datePrefix = `${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  let tmpDir: string;
  let mainDir: string;
  let worktreeDir: string;

  function git(cwd: string, ...args: string[]): void {
    const proc = spawnSync("git", args, { cwd, encoding: "utf-8" });
    if (proc.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${proc.stderr}`);
    }
  }

  function writeScripts(root: string): void {
    for (const [rel, content] of getAllScripts()) {
      const abs = path.join(root, ".trellis", "scripts", rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, "utf-8");
    }
  }

  const prepareMain = pristineProject((mainDir) => {
    writeScripts(mainDir);
    fs.writeFileSync(
      path.join(mainDir, ".gitignore"),
      ".trellis/.developer\n",
      "utf-8",
    );
    git(mainDir, "init", "-q", "-b", "main", ".");
    git(mainDir, "config", "user.email", "test@example.com");
    git(mainDir, "config", "user.name", "test");
    git(mainDir, "add", "-A");
    git(mainDir, "commit", "-qm", "init");
  });

  // Worktree links contain absolute paths and must be created in the final checkout.
  async function buildRepo(developerName: string | null): Promise<void> {
    await prepareMain(mainDir);
    if (developerName !== null) {
      fs.writeFileSync(
        path.join(mainDir, ".trellis", ".developer"),
        `name=${developerName}\ninitialized_at=2026-08-09T00:00:00\n`,
        "utf-8",
      );
    }
    git(mainDir, "worktree", "add", "-q", worktreeDir, "-b", "wt");
  }

  function runTask(
    cwd: string,
    args: string[],
    envOverrides: NodeJS.ProcessEnv = {},
  ): { status: number | null; stdout: string; stderr: string } {
    const env = { ...process.env, ...envOverrides };
    // Inherited identity must come from the repo, never from the environment
    // of the machine running the suite.
    if (envOverrides.TRELLIS_DEVELOPER === undefined) {
      delete env.TRELLIS_DEVELOPER;
    }
    const proc = spawnSync(
      pyCmd,
      [path.join(cwd, ".trellis", "scripts", "task.py"), ...args],
      { cwd, encoding: "utf-8", env },
    );
    return {
      status: proc.status,
      stdout: proc.stdout ?? "",
      stderr: proc.stderr ?? "",
    };
  }

  function createTask(
    cwd: string,
    slug: string,
    extraArgs: string[] = [],
    envOverrides: NodeJS.ProcessEnv = {},
  ): { status: number | null; stdout: string; stderr: string } {
    return runTask(
      cwd,
      [
        "create",
        slug,
        "--description",
        "worktree identity fixture",
        "--slug",
        slug,
        "--no-start",
        ...extraArgs,
      ],
      envOverrides,
    );
  }

  function assigneeOf(cwd: string, slug: string): unknown {
    const taskJson = path.join(
      cwd,
      ".trellis",
      "tasks",
      `${datePrefix}-${slug}`,
      "task.json",
    );
    return (
      JSON.parse(fs.readFileSync(taskJson, "utf-8")) as Record<string, unknown>
    ).assignee;
  }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-wt-identity-"));
    mainDir = path.join(tmpDir, "main");
    worktreeDir = path.join(tmpDir, "linked");
    fs.mkdirSync(mainDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("[worktree-identity] create/list/start work in a fresh worktree with no manual setup", async () => {
    await buildRepo("main-dev");

    // The premise: git did not carry the gitignored identity file across.
    expect(
      fs.existsSync(path.join(worktreeDir, ".trellis", ".developer")),
    ).toBe(false);

    const created = createTask(worktreeDir, "inherited");
    expect(created.status, created.stderr).toBe(0);
    expect(assigneeOf(worktreeDir, "inherited")).toBe("main-dev");

    const listed = runTask(worktreeDir, ["list", "--json", "--mine"]);
    expect(listed.status, listed.stderr).toBe(0);
    const tasks = (
      JSON.parse(listed.stdout) as { tasks: { id: string; assignee: string }[] }
    ).tasks;
    expect(tasks.map((t) => [t.id, t.assignee])).toEqual([
      ["inherited", "main-dev"],
    ]);

    const started = runTask(worktreeDir, ["start", `${datePrefix}-inherited`]);
    expect(started.status, started.stderr).toBe(0);

    // Inheritance is read-only: copying the file in would go stale and shadow
    // later changes made in the main checkout.
    expect(
      fs.existsSync(path.join(worktreeDir, ".trellis", ".developer")),
    ).toBe(false);
  });

  it("[worktree-identity] a later main-checkout change is picked up, because nothing was copied", async () => {
    await buildRepo("main-dev");
    expect(createTask(worktreeDir, "first").status).toBe(0);
    expect(assigneeOf(worktreeDir, "first")).toBe("main-dev");

    fs.writeFileSync(
      path.join(mainDir, ".trellis", ".developer"),
      "name=renamed-dev\ninitialized_at=2026-08-09T00:00:00\n",
      "utf-8",
    );

    expect(createTask(worktreeDir, "second").status).toBe(0);
    expect(assigneeOf(worktreeDir, "second")).toBe("renamed-dev");
  });

  it("[worktree-identity] precedence: --assignee > TRELLIS_DEVELOPER > local file > main checkout", async () => {
    await buildRepo("main-dev");

    // 4. main checkout, in the worktree that has no file of its own
    expect(createTask(worktreeDir, "inherit").status).toBe(0);
    expect(assigneeOf(worktreeDir, "inherit")).toBe("main-dev");

    // 3. a local file in the worktree wins over the main checkout
    fs.writeFileSync(
      path.join(worktreeDir, ".trellis", ".developer"),
      "name=local-dev\ninitialized_at=2026-08-09T00:00:00\n",
      "utf-8",
    );
    expect(createTask(worktreeDir, "local").status).toBe(0);
    expect(assigneeOf(worktreeDir, "local")).toBe("local-dev");

    // 2. the env var wins over both files
    expect(
      createTask(worktreeDir, "env", [], { TRELLIS_DEVELOPER: "env-dev" })
        .status,
    ).toBe(0);
    expect(assigneeOf(worktreeDir, "env")).toBe("env-dev");

    // 1. --assignee wins over everything
    expect(
      createTask(worktreeDir, "flag", ["--assignee", "flag-dev"], {
        TRELLIS_DEVELOPER: "env-dev",
      }).status,
    ).toBe(0);
    expect(assigneeOf(worktreeDir, "flag")).toBe("flag-dev");
  });

  it("[worktree-identity] the env var alone is enough in the main checkout too", async () => {
    await buildRepo(null);
    expect(
      createTask(mainDir, "envonly", [], { TRELLIS_DEVELOPER: "env-dev" })
        .status,
    ).toBe(0);
    expect(assigneeOf(mainDir, "envonly")).toBe("env-dev");
  });

  it("[worktree-identity] a whitespace-only env var does not count as an identity", async () => {
    await buildRepo("main-dev");
    expect(
      createTask(worktreeDir, "blank", [], { TRELLIS_DEVELOPER: "   " }).status,
    ).toBe(0);
    expect(assigneeOf(worktreeDir, "blank")).toBe("main-dev");
  });

  it("[worktree-identity] with no identity anywhere, the error names all three sources", async () => {
    await buildRepo(null);

    for (const cwd of [mainDir, worktreeDir]) {
      const created = createTask(cwd, "nobody");
      expect(created.status).not.toBe(0);
      expect(created.stderr).toContain("No developer set");
      expect(created.stderr).toContain("init_developer.py");
      expect(created.stderr).toContain("TRELLIS_DEVELOPER");
      expect(created.stderr).toContain("linked git worktree");

      const listed = runTask(cwd, ["list", "--json", "--mine"]);
      expect(listed.status).not.toBe(0);
      const payload = JSON.parse(listed.stderr) as {
        error: string;
        hint: string;
      };
      expect(payload.error).toBe("No developer set");
      expect(payload.hint).toContain("TRELLIS_DEVELOPER");
      expect(payload.hint).toContain("linked git worktree");
    }
  });

  it("[worktree-identity] a linked worktree of a bare repo inherits nothing", async () => {
    await buildRepo("main-dev");
    const bareDir = path.join(tmpDir, "bare.git");
    const bareWt = path.join(tmpDir, "bare-wt");
    git(tmpDir, "clone", "-q", "--bare", mainDir, bareDir);
    git(bareDir, "worktree", "add", "-q", bareWt, "wt");
    writeScripts(bareWt);

    const created = createTask(bareWt, "nobody");
    expect(created.status).toBe(1);
    expect(created.stderr).toContain("No developer set");
    expect(created.stderr).not.toContain("Traceback");
  });

  it("[worktree-identity] a bare repo nested inside an unrelated checkout does not leak that checkout's identity", async () => {
    // Deriving the main root as the parent of `--git-common-dir` picks up
    // `outer/` here — a real checkout with a real `.developer` — so the wrong
    // answer looks exactly like a right one. git must name the main worktree.
    await buildRepo("main-dev");
    const outerDir = path.join(tmpDir, "outer");
    fs.mkdirSync(path.join(outerDir, ".trellis"), { recursive: true });
    fs.writeFileSync(
      path.join(outerDir, ".trellis", ".developer"),
      "name=unrelated-stranger\ninitialized_at=2026-08-09T00:00:00\n",
      "utf-8",
    );
    fs.writeFileSync(path.join(outerDir, "README.md"), "outer\n", "utf-8");
    git(outerDir, "init", "-q", "-b", "main", ".");
    git(outerDir, "config", "user.email", "test@example.com");
    git(outerDir, "config", "user.name", "test");
    git(outerDir, "add", "README.md");
    git(outerDir, "commit", "-qm", "outer");

    const nestedBare = path.join(outerDir, "nested.git");
    const nestedWt = path.join(tmpDir, "nested-wt");
    git(tmpDir, "clone", "-q", "--bare", mainDir, nestedBare);
    git(nestedBare, "worktree", "add", "-q", nestedWt, "wt");
    writeScripts(nestedWt);

    const created = createTask(nestedWt, "leak");
    expect(created.status).toBe(1);
    expect(created.stderr).not.toContain("unrelated-stranger");
    expect(created.stderr).toContain("No developer set");
  });

  it("[worktree-identity] a directory that is not a git repo fails normally, never crashes", () => {
    writeScripts(mainDir);

    const created = createTask(mainDir, "nogit");
    expect(created.status).toBe(1);
    expect(created.stderr).toContain("No developer set");
    expect(created.stderr).not.toContain("Traceback");
  });
});
