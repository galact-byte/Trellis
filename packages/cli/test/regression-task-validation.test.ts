import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";
import { getSharedHookScripts } from "../src/templates/shared-hooks/index.js";
import { taskRepoFixture } from "./task-repo-fixture.js";

afterEach(() => {
  clearManifestCache();
});
describe("regression: current-task path normalization", () => {
  let tmpDir: string;
  const {
    pythonCmd,
    writeProjectFile,
    sessionEnv,
    setupTaskRepo,
    writeConfigYaml,
  } = taskRepoFixture(() => tmpDir);

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-current-task-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------
  // Legacy current_phase / next_action field removal (FP round 3 cleanup)
  // ------------------------------------------------------------

  it("[workflow-v2] task.py create does NOT write legacy current_phase / next_action fields", () => {
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} create "dummy task" --description "regression fixture" --slug dummy-task --assignee test-dev`,
      { cwd: tmpDir, encoding: "utf-8" },
    );
    // Locate the newly created task dir
    const tasksDir = path.join(tmpDir, ".trellis", "tasks");
    const newDirs = fs
      .readdirSync(tasksDir)
      .filter((d) => d.includes("dummy-task"));
    expect(newDirs.length).toBeGreaterThan(0);
    const newTaskJsonPath = path.join(tasksDir, newDirs[0], "task.json");
    const data = JSON.parse(fs.readFileSync(newTaskJsonPath, "utf-8")) as {
      current_phase?: unknown;
      next_action?: unknown;
    };
    expect(data.current_phase).toBeUndefined();
    expect(data.next_action).toBeUndefined();
  });

  // ------------------------------------------------------------
  // v0.5.0-beta.12: init-context removal + jsonl seeding on task create
  // ------------------------------------------------------------

  it("[init-context-removal] task.py create does NOT seed jsonl when no sub-agent platform configured", () => {
    setupTaskRepo();
    // setupTaskRepo does not create any .{platform}/ dir → agent-less mode
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} create "plain task" --description "regression fixture" --slug plain-task --assignee test-dev`,
      { cwd: tmpDir, encoding: "utf-8" },
    );
    const tasksDir = path.join(tmpDir, ".trellis", "tasks");
    const newDirs = fs
      .readdirSync(tasksDir)
      .filter((d) => d.includes("plain-task"));
    expect(newDirs.length).toBeGreaterThan(0);
    const taskDir = path.join(tasksDir, newDirs[0]);
    expect(fs.existsSync(path.join(taskDir, "implement.jsonl"))).toBe(false);
    expect(fs.existsSync(path.join(taskDir, "check.jsonl"))).toBe(false);
  });

  it("[validation-preflight] task.py create writes EMPTY jsonl when a sub-agent platform dir exists", () => {
    setupTaskRepo();
    // Simulate a Claude Code install
    fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} create "seeded task" --description "regression fixture" --slug seeded-task --assignee test-dev`,
      { cwd: tmpDir, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    expect(output).toBeDefined();
    const tasksDir = path.join(tmpDir, ".trellis", "tasks");
    const newDirs = fs
      .readdirSync(tasksDir)
      .filter((d) => d.includes("seeded-task"));
    expect(newDirs.length).toBeGreaterThan(0);
    const taskDir = path.join(tasksDir, newDirs[0]);

    for (const jsonlName of ["implement.jsonl", "check.jsonl"]) {
      const jsonlPath = path.join(taskDir, jsonlName);
      expect(fs.existsSync(jsonlPath), `${jsonlName} should exist`).toBe(true);
      // Empty on create — a placeholder row would pass validate locally and
      // then fail PR preflight as unresolved scaffolding.
      expect(fs.readFileSync(jsonlPath, "utf-8"), jsonlName).toBe("");
    }
  });

  it("[validation-preflight] task.py create prints jsonl curation instructions instead of writing them into the files", () => {
    setupTaskRepo();
    fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const result = spawnSync(
      pythonCmd,
      [
        taskScriptPath,
        "create",
        "curation hint task",
        "--description",
        "regression fixture",
        "--slug",
        "curation-hint-task",
        "--assignee",
        "test-dev",
      ],
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("Curate implement.jsonl / check.jsonl");
    expect(result.stderr).toContain('{"file": "<path>", "reason": "<why>"}');
    expect(result.stderr).toContain("get_context.py --mode packages");
  });

  it("[grok] task.py create creates empty jsonl when Grok is the only sub-agent platform", () => {
    setupTaskRepo();
    fs.mkdirSync(path.join(tmpDir, ".grok"), { recursive: true });
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} create "grok task" --description "regression fixture" --slug grok-task --assignee test-dev`,
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    const tasksDir = path.join(tmpDir, ".trellis", "tasks");
    const taskName = fs
      .readdirSync(tasksDir)
      .find((name) => name.includes("grok-task"));
    expect(taskName).toBeDefined();
    const taskDir = path.join(tasksDir, taskName as string);

    for (const jsonlName of ["implement.jsonl", "check.jsonl"]) {
      const jsonlPath = path.join(taskDir, jsonlName);
      expect(fs.existsSync(jsonlPath), `${jsonlName} should exist`).toBe(true);
      expect(fs.readFileSync(jsonlPath, "utf-8"), jsonlName).toBe("");
    }
  });

  it("[kimi] task.py create creates empty jsonl when Kimi is the only sub-agent platform", () => {
    setupTaskRepo();
    fs.mkdirSync(path.join(tmpDir, ".kimi-code"), { recursive: true });
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} create "kimi task" --description "regression fixture" --slug kimi-task --assignee test-dev`,
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    const tasksDir = path.join(tmpDir, ".trellis", "tasks");
    const taskName = fs
      .readdirSync(tasksDir)
      .find((name) => name.includes("kimi-task"));
    expect(taskName).toBeDefined();
    const taskDir = path.join(tasksDir, taskName as string);

    for (const jsonlName of ["implement.jsonl", "check.jsonl"]) {
      const jsonlPath = path.join(taskDir, jsonlName);
      expect(fs.existsSync(jsonlPath), `${jsonlName} should exist`).toBe(true);
      expect(fs.readFileSync(jsonlPath, "utf-8"), jsonlName).toBe("");
    }
  });

  it("[dsh] task.py create seeds jsonl when DSH is the only sub-agent platform", () => {
    setupTaskRepo();
    fs.mkdirSync(path.join(tmpDir, ".dsh"), { recursive: true });
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} create "dsh task" --description "dsh jsonl seed" --slug dsh-task --assignee test-dev`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ DSH_SESSION_ID: "create-jsonl" }),
      },
    );

    const tasksDir = path.join(tmpDir, ".trellis", "tasks");
    const taskName = fs
      .readdirSync(tasksDir)
      .find((name) => name.includes("dsh-task"));
    expect(taskName).toBeDefined();
    const taskDir = path.join(tasksDir, taskName as string);

    for (const jsonlName of ["implement.jsonl", "check.jsonl"]) {
      const jsonlPath = path.join(taskDir, jsonlName);
      expect(fs.existsSync(jsonlPath), `${jsonlName} should exist`).toBe(true);
      // 0.6.16+ seeds empty manifests (not a placeholder `_example` row).
      expect(fs.readFileSync(jsonlPath, "utf-8"), jsonlName).toBe("");
    }
  });

  it("[issue-373] task.py create does NOT seed jsonl for Codex inline mode", () => {
    setupTaskRepo();
    fs.mkdirSync(path.join(tmpDir, ".codex"), { recursive: true });
    writeConfigYaml("codex:\n  dispatch_mode: inline\n");
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} create "codex inline task" --description "regression fixture" --slug codex-inline-task --assignee test-dev`,
      { cwd: tmpDir, encoding: "utf-8" },
    );

    const taskDir = path.join(
      tmpDir,
      ".trellis",
      "tasks",
      fs
        .readdirSync(path.join(tmpDir, ".trellis", "tasks"))
        .find((d) => d.includes("codex-inline-task")) as string,
    );
    expect(fs.existsSync(path.join(taskDir, "implement.jsonl"))).toBe(false);
    expect(fs.existsSync(path.join(taskDir, "check.jsonl"))).toBe(false);
  });

  it("[generic-dispatch-mode] task.py create does NOT seed jsonl when top-level dispatch_mode is inline", () => {
    setupTaskRepo();
    fs.mkdirSync(path.join(tmpDir, ".pi"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, ".codex"), { recursive: true });
    writeConfigYaml("dispatch_mode: inline\n");
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} create "generic inline task" --description "regression fixture" --slug generic-inline-task --assignee test-dev`,
      { cwd: tmpDir, encoding: "utf-8" },
    );

    const taskDir = path.join(
      tmpDir,
      ".trellis",
      "tasks",
      fs
        .readdirSync(path.join(tmpDir, ".trellis", "tasks"))
        .find((d) => d.includes("generic-inline-task")) as string,
    );
    expect(fs.existsSync(path.join(taskDir, "implement.jsonl"))).toBe(false);
    expect(fs.existsSync(path.join(taskDir, "check.jsonl"))).toBe(false);
  });

  it("[generic-dispatch-mode] codex.dispatch_mode overrides top-level inline for Codex", () => {
    setupTaskRepo();
    fs.mkdirSync(path.join(tmpDir, ".codex"), { recursive: true });
    writeConfigYaml("dispatch_mode: inline\ncodex:\n  dispatch_mode: auto\n");
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} create "codex override task" --description "regression fixture" --slug codex-override-task --assignee test-dev`,
      { cwd: tmpDir, encoding: "utf-8" },
    );

    const taskDir = path.join(
      tmpDir,
      ".trellis",
      "tasks",
      fs
        .readdirSync(path.join(tmpDir, ".trellis", "tasks"))
        .find((d) => d.includes("codex-override-task")) as string,
    );
    expect(fs.existsSync(path.join(taskDir, "implement.jsonl"))).toBe(true);
    expect(fs.existsSync(path.join(taskDir, "check.jsonl"))).toBe(true);
  });

  it("[issue-373] task.py create creates empty jsonl when Codex explicitly uses sub-agent dispatch", () => {
    setupTaskRepo();
    fs.mkdirSync(path.join(tmpDir, ".codex"), { recursive: true });
    writeProjectFile(
      path.join(".trellis", "config.yaml"),
      "codex:\n  dispatch_mode: sub-agent  # opt into trellis-* sub-agents\n",
    );
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} create "codex subagent task" --description "regression fixture" --slug codex-subagent-task --assignee test-dev`,
      { cwd: tmpDir, encoding: "utf-8" },
    );

    const taskDir = path.join(
      tmpDir,
      ".trellis",
      "tasks",
      fs
        .readdirSync(path.join(tmpDir, ".trellis", "tasks"))
        .find((d) => d.includes("codex-subagent-task")) as string,
    );
    for (const jsonlName of ["implement.jsonl", "check.jsonl"]) {
      const jsonlPath = path.join(taskDir, jsonlName);
      expect(fs.existsSync(jsonlPath), `${jsonlName} should exist`).toBe(true);
      expect(fs.readFileSync(jsonlPath, "utf-8"), jsonlName).toBe("");
    }
  });

  it("[init-context-removal] task.py init-context is deprecated with clear pointer to planning artifacts", () => {
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    let threw = false;
    let stderr = "";
    try {
      execSync(
        `${pythonCmd} ${JSON.stringify(taskScriptPath)} init-context .trellis/tasks/issue-106 fullstack`,
        { cwd: tmpDir, encoding: "utf-8" },
      );
    } catch (err) {
      threw = true;
      const e = err as { stderr?: string; status?: number };
      stderr = e.stderr ?? "";
      expect(e.status).toBe(2);
    }
    expect(threw).toBe(true);
    expect(stderr).toContain("v0.5.0-beta.12");
    expect(stderr).toContain("planning artifact guidance");
    expect(stderr).toContain("add-context");
  });

  it("[init-context-removal] inject-subagent-context.py skips seed rows (no `file` field)", () => {
    // Hook's read_jsonl_entries should return empty list when jsonl contains
    // only a seed row — not crash, not treat `_example` as a path.
    const hookContent = getSharedHookScripts().find(
      (h) => h.name === "inject-subagent-context.py",
    )?.content;
    expect(hookContent).toBeDefined();
    const hookPath = path.join(tmpDir, "hook.py");
    fs.writeFileSync(hookPath, hookContent as string, "utf-8");

    // Minimal fake jsonl with only seed
    const jsonlDir = path.join(tmpDir, "repo");
    fs.mkdirSync(jsonlDir, { recursive: true });
    fs.writeFileSync(
      path.join(jsonlDir, "seed.jsonl"),
      JSON.stringify({ _example: "seed row" }) + "\n",
      "utf-8",
    );

    // Run a tiny Python snippet that imports the hook module and calls
    // read_jsonl_entries. Capturing the stderr warning proves the code path.
    const probeScript = `
import sys, importlib.util
spec = importlib.util.spec_from_file_location("h", ${JSON.stringify(hookPath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
entries = mod.read_jsonl_entries(${JSON.stringify(jsonlDir)}, "seed.jsonl")
print(len(entries))
`;
    const probePath = path.join(tmpDir, "probe.py");
    fs.writeFileSync(probePath, probeScript, "utf-8");
    const result = execSync(`${pythonCmd} ${JSON.stringify(probePath)}`, {
      cwd: tmpDir,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
    });
    expect(result.trim()).toBe("0");
  });

  it("[#573] task.py validate fails for a freshly created task until manifests are curated", () => {
    setupTaskRepo();
    fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} create "seed-only" --description "regression fixture" --slug seed-only-task --assignee test-dev`,
      { cwd: tmpDir, encoding: "utf-8" },
    );
    const taskDir = fs
      .readdirSync(path.join(tmpDir, ".trellis", "tasks"))
      .find((d) => d.includes("seed-only-task"));
    expect(taskDir).toBeDefined();
    const relTaskDir = path.posix.join(".trellis", "tasks", taskDir as string);

    const result = spawnSync(
      pythonCmd,
      [taskScriptPath, "validate", relTaskDir],
      { cwd: tmpDir, encoding: "utf-8" },
    );
    // Seed-only manifests used to pass with a green "✓ (0 entries)", so
    // sub-agents silently ran with zero spec context (#573).
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("0 curated entries");
    expect(result.stdout).toContain("add-context");
    expect(result.stdout).toContain("--allow-empty-context");
  });

  describe("[validation-preflight] task.py validate vs PR preflight contract", () => {
    // Each case writes the manifests directly, then runs the real validator.
    // Create → validate must never produce a task that validates locally and
    // then trips PR preflight's `_example` scaffolding rule.
    const placeholderRow =
      '{"_example": "Fill with {\\"file\\": \\"<path>\\", \\"reason\\": \\"<why>\\"}."}\n';
    // Curated row for the manifest not under test: an empty manifest is
    // itself an error since #573, which would obscure the count under test.
    const curatedRow =
      '{"file":".trellis/spec/guides/index.md","reason":"guideline"}\n';

    function validateWith(
      implementContent: string,
      checkContent: string,
    ): ReturnType<typeof spawnSync> {
      setupTaskRepo();
      const taskDir = path.join(tmpDir, ".trellis", "tasks", "issue-106");
      fs.writeFileSync(
        path.join(taskDir, "implement.jsonl"),
        implementContent,
        "utf-8",
      );
      fs.writeFileSync(
        path.join(taskDir, "check.jsonl"),
        checkContent,
        "utf-8",
      );
      const taskScriptPath = path.join(
        tmpDir,
        ".trellis",
        "scripts",
        "task.py",
      );
      return spawnSync(
        pythonCmd,
        [taskScriptPath, "validate", ".trellis/tasks/issue-106"],
        { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
      );
    }

    it("rejects a placeholder-only implement.jsonl with file, line, and remediation", () => {
      const result = validateWith(placeholderRow, curatedRow);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        "implement.jsonl:1: Placeholder `_example` row",
      );
      expect(result.stdout).toContain('{"file": "<path>", "reason": "<why>"}');
      expect(result.stdout).toContain("Validation failed (1 errors)");
    });

    it("rejects a placeholder row in check.jsonl too", () => {
      const result = validateWith(curatedRow, placeholderRow);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        "check.jsonl:1: Placeholder `_example` row",
      );
    });

    it("rejects a placeholder row that sits alongside curated entries", () => {
      const result = validateWith(`${placeholderRow}${curatedRow}`, curatedRow);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        "implement.jsonl:1: Placeholder `_example` row",
      );
      expect(result.stdout).toContain("Validation failed (1 errors)");
    });

    it("[#573] fails for empty manifests instead of passing them silently", () => {
      const result = validateWith("", "");
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        "implement.jsonl: ✗ (0 curated entries — sub-agents would get zero spec context)",
      );
      expect(result.stdout).toContain(
        "check.jsonl: ✗ (0 curated entries — sub-agents would get zero spec context)",
      );
      expect(result.stdout).toContain("add-context <task> implement");
      expect(result.stdout).toContain("--allow-empty-context");
    });

    it("passes for curated entries pointing at real files", () => {
      setupTaskRepo();
      const taskDir = path.join(tmpDir, ".trellis", "tasks", "issue-106");
      const curated =
        '{"file":".trellis/spec/guides/index.md","reason":"guideline"}\n';
      fs.writeFileSync(path.join(taskDir, "implement.jsonl"), curated, "utf-8");
      fs.writeFileSync(path.join(taskDir, "check.jsonl"), curated, "utf-8");
      const taskScriptPath = path.join(
        tmpDir,
        ".trellis",
        "scripts",
        "task.py",
      );
      const result = spawnSync(
        pythonCmd,
        [taskScriptPath, "validate", ".trellis/tasks/issue-106"],
        { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
      );
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("All validations passed");
    });

    it("still rejects malformed JSON lines", () => {
      const result = validateWith("{not json\n", curatedRow);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("implement.jsonl:1: Invalid JSON");
    });

    it("reports a non-object row instead of crashing on it", () => {
      // Valid JSON, wrong shape — the row must be an error with a line
      // number, not an AttributeError traceback out of `data.get`.
      const result = validateWith(
        '"just a string"\n[1, 2]\nnull\n',
        curatedRow,
      );
      expect(result.status).toBe(1);
      expect(result.stderr).not.toContain("Traceback");
      for (const line of [1, 2, 3]) {
        expect(result.stdout).toContain(
          `implement.jsonl:${line}: Expected a JSON object`,
        );
      }
      expect(result.stdout).toContain("Validation failed (3 errors)");
    });

    it("list-context skips non-object rows instead of crashing on them", () => {
      // Same wrong-shape rows as the validate case above — list-context is a
      // read-only listing, so it skips them and still lists curated entries.
      setupTaskRepo();
      const taskDir = path.join(tmpDir, ".trellis", "tasks", "issue-106");
      fs.writeFileSync(
        path.join(taskDir, "implement.jsonl"),
        '"just a string"\n[1, 2]\nnull\n{"file":".trellis/spec/guides/index.md","reason":"guideline"}\n',
        "utf-8",
      );
      fs.writeFileSync(path.join(taskDir, "check.jsonl"), "", "utf-8");
      const taskScriptPath = path.join(
        tmpDir,
        ".trellis",
        "scripts",
        "task.py",
      );
      const result = spawnSync(
        pythonCmd,
        [taskScriptPath, "list-context", ".trellis/tasks/issue-106"],
        { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
      );
      expect(result.status).toBe(0);
      expect(result.stderr).not.toContain("Traceback");
      expect(result.stdout).toContain(".trellis/spec/guides/index.md");
    });

    it("rejects a placeholder row inside an archived task", () => {
      setupTaskRepo();
      const archivedDir = path.join(
        tmpDir,
        ".trellis",
        "tasks",
        "archive",
        "2026-07",
        "07-01-archived-task",
      );
      fs.mkdirSync(archivedDir, { recursive: true });
      fs.writeFileSync(
        path.join(archivedDir, "task.json"),
        JSON.stringify({ title: "Archived", status: "completed" }, null, 2),
      );
      fs.writeFileSync(
        path.join(archivedDir, "implement.jsonl"),
        placeholderRow,
        "utf-8",
      );
      fs.writeFileSync(path.join(archivedDir, "check.jsonl"), "", "utf-8");
      const taskScriptPath = path.join(
        tmpDir,
        ".trellis",
        "scripts",
        "task.py",
      );
      const result = spawnSync(
        pythonCmd,
        [
          taskScriptPath,
          "validate",
          ".trellis/tasks/archive/2026-07/07-01-archived-task",
        ],
        { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
      );
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        "implement.jsonl:1: Placeholder `_example` row",
      );
    });
  });

  describe("[#573] task.py start seed-only context gate", () => {
    const curatedRow =
      '{"file":".trellis/spec/guides/index.md","reason":"guideline"}\n';

    function writeManifests(
      implement: string | null,
      check: string | null,
    ): void {
      const taskDir = path.join(tmpDir, ".trellis", "tasks", "issue-106");
      if (implement !== null) {
        fs.writeFileSync(
          path.join(taskDir, "implement.jsonl"),
          implement,
          "utf-8",
        );
      }
      if (check !== null) {
        fs.writeFileSync(path.join(taskDir, "check.jsonl"), check, "utf-8");
      }
    }

    function runStart(...extra: string[]): ReturnType<typeof spawnSync> {
      const taskScriptPath = path.join(
        tmpDir,
        ".trellis",
        "scripts",
        "task.py",
      );
      return spawnSync(
        pythonCmd,
        [taskScriptPath, "start", ".trellis/tasks/issue-106", ...extra],
        {
          cwd: tmpDir,
          encoding: "utf-8",
          // Session identity so a successful start prints "Current task set
          // to" instead of the degraded-mode notice.
          env: sessionEnv({ TRELLIS_CONTEXT_ID: "test-ctx-573" }),
        },
      );
    }

    it("blocks start when seeded manifests have zero curated entries", () => {
      setupTaskRepo();
      writeManifests("", "");
      const r = runStart();
      expect(r.status).toBe(1);
      expect(r.stdout).toContain("no curated entries");
      expect(r.stdout).toContain("add-context");
      expect(r.stdout).toContain("--allow-empty-context");
      expect(r.stdout).not.toContain("Current task set to");
    });

    it("names only the manifest that is actually empty", () => {
      setupTaskRepo();
      writeManifests(curatedRow, "");
      const r = runStart();
      expect(r.status).toBe(1);
      expect(r.stdout).toContain("check.jsonl has no curated entries");
      expect(r.stdout).not.toContain("implement.jsonl and check.jsonl");
    });

    it("--allow-empty-context bypasses the gate", () => {
      setupTaskRepo();
      writeManifests("", "");
      const r = runStart("--allow-empty-context");
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("Current task set to");
    });

    it("does not gate when manifests are absent (agent-less platform)", () => {
      // `create` seeds the manifests only on sub-agent-capable platforms;
      // absence means no sub-agent will ever read them.
      setupTaskRepo();
      const r = runStart();
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("Current task set to");
    });

    it("starts normally once both manifests are curated", () => {
      setupTaskRepo();
      writeManifests(curatedRow, curatedRow);
      const r = runStart();
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("Current task set to");
    });
  });

  it("[init-context-removal] task.py list-context prints 'no curated entries yet' for uncurated jsonl", () => {
    setupTaskRepo();
    fs.mkdirSync(path.join(tmpDir, ".claude"), { recursive: true });
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} create "seed-list" --description "regression fixture" --slug seed-list-task --assignee test-dev`,
      { cwd: tmpDir, encoding: "utf-8" },
    );
    const taskDir = fs
      .readdirSync(path.join(tmpDir, ".trellis", "tasks"))
      .find((d) => d.includes("seed-list-task"));
    expect(taskDir).toBeDefined();
    const relTaskDir = path.posix.join(".trellis", "tasks", taskDir as string);

    const result = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} list-context ${relTaskDir}`,
      { cwd: tmpDir, encoding: "utf-8" },
    );
    // Sentinel message proves the seed-detection branch ran.
    expect(result).toContain("no curated entries yet");
  });
});
