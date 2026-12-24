import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";
import { getAllScripts } from "../src/templates/trellis/index.js";

afterEach(() => {
  clearManifestCache();
});

describe("regression: JSON read/write failure reporting", () => {
  let tmpDir: string;
  const pythonCmd = process.platform === "win32" ? "python" : "python3";
  const pad = (n: number): string => String(n).padStart(2, "0");
  const now = new Date();
  const datePrefix = `${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

  // chmod is the only way to provoke a read/write failure, and root ignores
  // the mode bits — skip rather than assert something that cannot happen.
  const canProvokePermissionFailure =
    process.platform !== "win32" && process.getuid?.() !== 0;

  function runTask(
    args: string[],
    env: Record<string, string> = {},
  ): { status: number | null; stdout: string; stderr: string } {
    const result = spawnSync(
      pythonCmd,
      [path.join(".trellis", "scripts", "task.py"), ...args],
      { cwd: tmpDir, encoding: "utf-8", env: { ...process.env, ...env } },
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

  function taskJsonPath(name: string): string {
    return path.join(taskDir(name), "task.json");
  }

  function readTaskJson(name: string): Record<string, unknown> {
    return JSON.parse(fs.readFileSync(taskJsonPath(name), "utf-8")) as Record<
      string,
      unknown
    >;
  }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-task-json-io-"));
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

  it("[audit] set-meta on a corrupt task.json names the file and the failure class", () => {
    expect(
      runTask([
        "create",
        "Broken",
        "--description",
        "regression fixture",
        "--slug",
        "broken",
        "--no-start",
      ]).status,
    ).toBe(0);
    const name = `${datePrefix}-broken`;
    fs.writeFileSync(taskJsonPath(name), "{ not json");

    const r = runTask(["set-meta", name, "k", "v"]);
    expect(r.status).not.toBe(0);
    // Previously: exit 1 with completely empty stdout AND stderr.
    expect(r.stderr).toContain("task.json");
    expect(r.stderr).toContain("not valid JSON");
    expect(r.stderr).toContain("json.tool");
    expect(fs.readFileSync(taskJsonPath(name), "utf-8")).toBe("{ not json");
  });

  it("[audit] set-meta on a non-UTF-8 task.json names the encoding, not a parse error", () => {
    // read_json_checked caught FileNotFoundError and OSError. UnicodeDecodeError
    // is neither, so a task.json that is not UTF-8 escaped both handlers and
    // surfaced as a traceback.
    expect(
      runTask([
        "create",
        "Latin",
        "--description",
        "regression fixture",
        "--slug",
        "latin",
        "--no-start",
      ]).status,
    ).toBe(0);
    const name = `${datePrefix}-latin`;
    fs.writeFileSync(
      taskJsonPath(name),
      Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x7d]),
    );

    const r = runTask(["set-meta", name, "k", "v"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).not.toContain("Traceback");
    expect(r.stderr).toContain("not valid UTF-8 text");
  });

  it("[audit] validate reports a non-string `file` instead of crashing on it", () => {
    // A truthy non-string (e.g. {"file": 1}) reached path joining and raised
    // TypeError, so validation crashed on the very row it exists to report.
    expect(
      runTask([
        "create",
        "Typed",
        "--description",
        "regression fixture",
        "--slug",
        "typed",
        "--no-start",
      ]).status,
    ).toBe(0);
    const name = `${datePrefix}-typed`;
    fs.writeFileSync(
      path.join(path.dirname(taskJsonPath(name)), "implement.jsonl"),
      `${JSON.stringify({ file: 1, reason: "numeric path" })}\n`,
      "utf-8",
    );

    const r = runTask(["validate", name]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).not.toContain("Traceback");
    expect(r.stdout).toContain("`file` must be a string path");
  });

  it.skipIf(!canProvokePermissionFailure)(
    "[audit] set-meta on an unreadable task.json reports permissions, not a parse error",
    () => {
      expect(
        runTask([
          "create",
          "Locked",
          "--description",
          "regression fixture",
          "--slug",
          "locked",
          "--no-start",
        ]).status,
      ).toBe(0);
      const name = `${datePrefix}-locked`;
      fs.chmodSync(taskJsonPath(name), 0o000);

      try {
        const r = runTask(["set-meta", name, "k", "v"]);
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain("could not be read");
        expect(r.stderr).toContain("permission");
        // The whole point of the split: this must NOT read as a parse error.
        expect(r.stderr).not.toContain("not valid JSON");
      } finally {
        fs.chmodSync(taskJsonPath(name), 0o644);
      }
    },
  );

  it("[audit] set-scope on a task dir without task.json reports the missing file", () => {
    fs.mkdirSync(taskDir(`${datePrefix}-bare`), { recursive: true });
    const r = runTask(["set-scope", `${datePrefix}-bare`, "cli"]);
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toContain("task.json not found");
  });

  it.skipIf(!canProvokePermissionFailure)(
    "[audit] set-branch reports a failed write instead of printing success",
    () => {
      expect(
        runTask([
          "create",
          "Ro",
          "--description",
          "regression fixture",
          "--slug",
          "ro",
          "--no-start",
        ]).status,
      ).toBe(0);
      const name = `${datePrefix}-ro`;
      // Read-only task dir: write_json's mkstemp fails, the original survives.
      fs.chmodSync(taskDir(name), 0o555);

      try {
        const r = runTask(["set-branch", name, "feat/x"]);
        expect(r.status).not.toBe(0);
        expect(r.stdout).not.toContain("Branch set to");
        expect(r.stderr).toContain("Failed to write");
        expect(r.stderr).toContain("unchanged");
      } finally {
        fs.chmodSync(taskDir(name), 0o755);
      }
      expect(readTaskJson(name).branch).toBeNull();
    },
  );

  it.skipIf(!canProvokePermissionFailure)(
    "[audit] create reports a failed task.json write instead of 'Created task'",
    () => {
      expect(
        runTask([
          "create",
          "First",
          "--description",
          "regression fixture",
          "--slug",
          "dup",
          "--no-start",
        ]).status,
      ).toBe(0);
      const name = `${datePrefix}-dup`;
      fs.chmodSync(taskDir(name), 0o555);

      try {
        const r = runTask([
          "create",
          "Second",
          "--description",
          "regression fixture",
          "--slug",
          "dup",
          "--no-start",
          "--force",
        ]);
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain("Failed to write");
        expect(r.stderr).toContain("No task was created");
        expect(r.stderr).not.toContain("Created task");
        // Nothing on stdout means nothing for a script to chain onto.
        expect(r.stdout.trim()).toBe("");
      } finally {
        fs.chmodSync(taskDir(name), 0o755);
      }
      expect(readTaskJson(name).title).toBe("First");
    },
  );

  it.skipIf(!canProvokePermissionFailure)(
    "[audit] archive stops before moving when a child cannot be unlinked",
    () => {
      expect(
        runTask([
          "create",
          "Mum",
          "--description",
          "regression fixture",
          "--slug",
          "mum",
          "--no-start",
        ]).status,
      ).toBe(0);
      const parentName = `${datePrefix}-mum`;
      const childName = `${datePrefix}-kid`;
      expect(
        runTask([
          "create",
          "Kid",
          "--description",
          "regression fixture",
          "--slug",
          "kid",
          "--no-start",
          "--parent",
          parentName,
        ]).status,
      ).toBe(0);

      fs.chmodSync(taskDir(childName), 0o555);
      try {
        const r = runTask(["archive", parentName, "--no-commit"]);
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain("Failed to write");
        expect(r.stderr).toContain(childName);
        expect(r.stderr).toContain("Not archived");
      } finally {
        fs.chmodSync(taskDir(childName), 0o755);
      }
      // The task must still be where the user left it, not half-moved.
      expect(fs.existsSync(taskJsonPath(parentName))).toBe(true);
      expect(readTaskJson(childName).parent).toBe(parentName);
    },
  );

  it.skipIf(!canProvokePermissionFailure)(
    "[audit] archive restores the children it already unlinked when a later one fails",
    () => {
      const createTask = (
        title: string,
        slug: string,
        parent?: string,
      ): void => {
        const args = [
          "create",
          title,
          "--description",
          "regression fixture",
          "--slug",
          slug,
          "--no-start",
        ];
        if (parent) args.push("--parent", parent);
        expect(runTask(args).status).toBe(0);
      };

      createTask("Mum", "mum2");
      const parentName = `${datePrefix}-mum2`;
      createTask("Kid A", "kid-a", parentName);
      createTask("Kid B", "kid-b", parentName);
      const firstChild = `${datePrefix}-kid-a`;
      const failingChild = `${datePrefix}-kid-b`;

      // Archive walks `children` in order, so pin the order: the failing
      // child has to come second, after `kid-a` has already lost its link.
      const parentJson = readTaskJson(parentName);
      parentJson.children = [firstChild, failingChild];
      fs.writeFileSync(
        taskJsonPath(parentName),
        `${JSON.stringify(parentJson, null, 2)}\n`,
        "utf-8",
      );

      // Provoke the write failure through both mechanisms the atomic
      // writer can hit: a read-only directory fails `mkstemp`, and a
      // read-only target fails the final replace. Which one a platform
      // enforces is not the point of this test.
      fs.chmodSync(taskDir(failingChild), 0o555);
      fs.chmodSync(taskJsonPath(failingChild), 0o444);
      try {
        const r = runTask(["archive", parentName, "--no-commit"]);
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain("Failed to write");
        expect(r.stderr).toContain(failingChild);
        expect(r.stderr).toContain("Not archived");
      } finally {
        fs.chmodSync(taskJsonPath(failingChild), 0o644);
        fs.chmodSync(taskDir(failingChild), 0o755);
      }

      // Stopping before the move is not enough on its own: `kid-a` was
      // unlinked before the failure, and with its parent still in the
      // active tree that link is lost for good. It has to come back.
      expect(fs.existsSync(taskJsonPath(parentName))).toBe(true);
      expect(readTaskJson(firstChild).parent).toBe(parentName);
      expect(readTaskJson(failingChild).parent).toBe(parentName);
    },
  );

  it.skipIf(!canProvokePermissionFailure)(
    "[audit] archive restore survives a duplicated child entry",
    () => {
      const create = (title: string, slug: string, parent?: string): string => {
        const args = [
          "create",
          title,
          "--description",
          "regression fixture",
          "--slug",
          slug,
          "--no-start",
        ];
        if (parent) args.push("--parent", parent);
        expect(runTask(args).status).toBe(0);
        return `${datePrefix}-${slug}`;
      };

      const parentName = create("Mum", "mum-dup");
      const firstChild = create("Kid A", "kid-a-dup", parentName);
      const failingChild = create("Kid B", "kid-b-dup", parentName);

      // A duplicated entry makes the unlink loop visit `kid-a-dup` twice.
      // The second visit must not snapshot the already-cleared `null`, or the
      // restore writes that back over the real link and detaches the child
      // while its parent is still in the active tree.
      const parentJson = readTaskJson(parentName);
      parentJson.children = [firstChild, firstChild, failingChild];
      fs.writeFileSync(
        taskJsonPath(parentName),
        `${JSON.stringify(parentJson, null, 2)}\n`,
        "utf-8",
      );

      fs.chmodSync(taskDir(failingChild), 0o555);
      fs.chmodSync(taskJsonPath(failingChild), 0o444);
      try {
        expect(runTask(["archive", parentName, "--no-commit"]).status).not.toBe(
          0,
        );
      } finally {
        fs.chmodSync(taskJsonPath(failingChild), 0o644);
        fs.chmodSync(taskDir(failingChild), 0o755);
      }

      expect(readTaskJson(firstChild).parent).toBe(parentName);
      expect(readTaskJson(failingChild).parent).toBe(parentName);
    },
  );

  it("[audit] list warns about a skipped task instead of silently dropping it", () => {
    expect(
      runTask([
        "create",
        "Good",
        "--description",
        "regression fixture",
        "--slug",
        "good",
        "--no-start",
      ]).status,
    ).toBe(0);
    expect(
      runTask([
        "create",
        "Bad",
        "--description",
        "regression fixture",
        "--slug",
        "bad",
        "--no-start",
      ]).status,
    ).toBe(0);
    fs.writeFileSync(taskJsonPath(`${datePrefix}-bad`), "{ not json");

    const r = runTask(["list"]);
    expect(r.status).toBe(0);
    // Tolerant: the healthy task still lists.
    expect(r.stdout).toContain(`${datePrefix}-good`);
    // Observable: the vanished one is named, with the reason.
    expect(r.stderr).toContain(`${datePrefix}-bad`);
    expect(r.stderr).toContain("Skipping task");
    expect(r.stderr).toContain("not valid JSON");
  });

  it("[audit] start still activates a task with a corrupt task.json but says why status and branch stayed", () => {
    const env = { TRELLIS_CONTEXT_ID: "json-io-start" };
    expect(
      runTask(
        [
          "create",
          "Rot",
          "--description",
          "regression fixture",
          "--slug",
          "rot",
          "--no-start",
        ],
        env,
      ).status,
    ).toBe(0);
    const name = `${datePrefix}-rot`;
    fs.writeFileSync(taskJsonPath(name), "{ not json");

    const r = runTask(["start", name], env);
    // Tolerant: the session pointer is the point of the command.
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Current task set to");
    // Observable: without this the absent status line reads as "not in planning".
    expect(r.stderr).toContain("not valid JSON");
    expect(r.stderr).toContain("task.json not updated");
  });

  it("[audit] current --json carries a read-failure signal and stays silent when healthy", () => {
    const env = { TRELLIS_CONTEXT_ID: "json-io-test" };
    expect(
      runTask(
        [
          "create",
          "Live",
          "--description",
          "regression fixture",
          "--slug",
          "live",
          "--no-start",
        ],
        env,
      ).status,
    ).toBe(0);
    const name = `${datePrefix}-live`;
    expect(runTask(["start", name], env).status).toBe(0);

    const healthy = runTask(["current", "--json"], env);
    expect(healthy.status).toBe(0);
    const healthyPayload = JSON.parse(healthy.stdout) as Record<
      string,
      unknown
    >;
    expect(Object.keys(healthyPayload).sort()).toEqual([
      "current_task",
      "source",
      "stale",
    ]);

    fs.writeFileSync(taskJsonPath(name), "{ not json");
    const broken = runTask(["current", "--json"], env);
    const brokenPayload = JSON.parse(broken.stdout) as {
      current_task: Record<string, unknown> | null;
      error?: { file: string; reason: string; message: string };
    };
    // All-null fields are still emitted, but no longer indistinguishable
    // from a task whose fields really are null.
    expect(brokenPayload.current_task?.status).toBeNull();
    expect(brokenPayload.error?.reason).toBe("invalid");
    expect(brokenPayload.error?.file).toContain("task.json");
    expect(brokenPayload.error?.message).toContain("not valid JSON");
  });

  it.skipIf(!canProvokePermissionFailure)(
    "[audit] a session pointer that cannot be written atomically is left intact",
    () => {
      const env = { TRELLIS_CONTEXT_ID: "json-io-session" };
      expect(
        runTask(
          [
            "create",
            "One",
            "--description",
            "regression fixture",
            "--slug",
            "one",
            "--no-start",
          ],
          env,
        ).status,
      ).toBe(0);
      expect(
        runTask(
          [
            "create",
            "Two",
            "--description",
            "regression fixture",
            "--slug",
            "two",
            "--no-start",
          ],
          env,
        ).status,
      ).toBe(0);
      expect(runTask(["start", `${datePrefix}-one`], env).status).toBe(0);

      const sessionsDir = path.join(tmpDir, ".trellis", ".runtime", "sessions");
      const sessionFile = path.join(sessionsDir, "json-io-session.json");
      expect(fs.existsSync(sessionFile)).toBe(true);

      // A read-only sessions dir blocks the temp-file write. The old plain
      // write_text would have opened the existing file for writing (which
      // needs no directory permission) and truncated it before writing.
      fs.chmodSync(sessionsDir, 0o555);
      try {
        const r = runTask(["start", `${datePrefix}-two`], env);
        expect(r.status).not.toBe(0);
        expect(r.stdout + r.stderr).toContain("Failed to set current task");
      } finally {
        fs.chmodSync(sessionsDir, 0o755);
      }

      const session = JSON.parse(fs.readFileSync(sessionFile, "utf-8")) as {
        current_task: string;
      };
      expect(session.current_task).toBe(`.trellis/tasks/${datePrefix}-one`);
    },
  );
});

describe("regression: is_within_tasks_dir archive boundary (issue #428)", () => {
  let tmpDir: string;
  const pythonCmd = process.platform === "win32" ? "python" : "python3";

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "trellis-within-tasks-dir-"),
    );
    const scriptsDir = path.join(tmpDir, ".trellis", "scripts");
    for (const [relativePath, content] of getAllScripts()) {
      const absPath = path.join(scriptsDir, relativePath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, "utf-8");
    }
    fs.mkdirSync(path.join(tmpDir, ".trellis", "tasks", "archive"), {
      recursive: true,
    });
    fs.mkdirSync(
      path.join(tmpDir, ".trellis", "tasks", "archive", "2026-07", "old-task"),
      { recursive: true },
    );
    fs.mkdirSync(path.join(tmpDir, ".trellis", "tasks", "live-task"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("[issue-428] rejects the archive root, an archived child, the tasks root, and an external path; accepts a direct child", () => {
    const probe = `
import json
import sys
from pathlib import Path

root = Path.cwd()
sys.path.insert(0, str(root / ".trellis" / "scripts"))
from common.task_utils import is_within_tasks_dir

print(json.dumps({
    "archive_root": is_within_tasks_dir(root / ".trellis" / "tasks" / "archive", root),
    "archived_child": is_within_tasks_dir(root / ".trellis" / "tasks" / "archive" / "2026-07" / "old-task", root),
    "tasks_root": is_within_tasks_dir(root / ".trellis" / "tasks", root),
    "external_path": is_within_tasks_dir(root / "src", root),
    "direct_child": is_within_tasks_dir(root / ".trellis" / "tasks" / "live-task", root),
}))
`;
    const result = spawnSync(pythonCmd, ["-c", probe], {
      cwd: tmpDir,
      encoding: "utf-8",
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      archive_root: false,
      archived_child: false,
      tasks_root: false,
      external_path: false,
      direct_child: true,
    });
  });
});

describe("regression: write_json fd ownership and cleanup (issue #429)", () => {
  let tmpDir: string;
  const pythonCmd = process.platform === "win32" ? "python" : "python3";

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-write-json-"));
    const scriptsDir = path.join(tmpDir, ".trellis", "scripts");
    for (const [relativePath, content] of getAllScripts()) {
      const absPath = path.join(scriptsDir, relativePath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, "utf-8");
    }
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function runProbe(probeBody: string): {
    status: number | null;
    stdout: string;
    stderr: string;
  } {
    const probe = `
import json
import os
import sys
from pathlib import Path
from unittest import mock

root = Path.cwd()
sys.path.insert(0, str(root / ".trellis" / "scripts"))
from common.io import write_json

${probeBody}
`;
    const result = spawnSync(pythonCmd, ["-c", probe], {
      cwd: tmpDir,
      encoding: "utf-8",
    });
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  }

  it("[issue-429] closes the raw fd itself when fdopen fails, and leaves no temp file", () => {
    const { status, stdout, stderr } = runProbe(`
target = root / "out.json"
real_close = os.close
closed_fds = []

def fake_close(fd):
    closed_fds.append(fd)
    real_close(fd)

def fake_fdopen(fd, *a, **kw):
    # fdopen never took ownership: caller must close fd itself.
    raise OSError("simulated fdopen failure")

with mock.patch("os.close", side_effect=fake_close), \\
     mock.patch("os.fdopen", side_effect=fake_fdopen):
    result = write_json(target, {"a": 1})

leftover_tmp = [p.name for p in root.glob("*.tmp")] + [p.name for p in root.glob(".out.json.*")]
print(json.dumps({
    "result": result,
    "fd_closed": len(closed_fds) == 1,
    "target_exists": target.exists(),
    "leftover_tmp": leftover_tmp,
}))
`);
    expect(status, stderr).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      result: false,
      fd_closed: true,
      target_exists: false,
      leftover_tmp: [],
    });
  });

  it("[issue-429] cleans up the temp file when os.replace fails, without masking the write as a success", () => {
    const { status, stdout, stderr } = runProbe(`
target = root / "out.json"

with mock.patch("os.replace", side_effect=OSError("simulated replace failure")):
    result = write_json(target, {"a": 1})

leftover_tmp = [p.name for p in root.glob(".out.json.*")]
print(json.dumps({
    "result": result,
    "target_exists": target.exists(),
    "leftover_tmp": leftover_tmp,
}))
`);
    expect(status, stderr).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      result: false,
      target_exists: false,
      leftover_tmp: [],
    });
  });

  it("[issue-429] a cleanup failure after a write failure does not raise — still reports False", () => {
    const { status, stdout, stderr } = runProbe(`
target = root / "out.json"

with mock.patch("os.replace", side_effect=OSError("simulated replace failure")), \\
     mock.patch("os.unlink", side_effect=OSError("simulated cleanup failure")):
    result = write_json(target, {"a": 1})

print(json.dumps({"result": result}))
`);
    expect(status, stderr).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ result: false });
  });

  it("[issue-429] a successful write is atomic and leaves no leftover temp file", () => {
    const { status, stdout, stderr } = runProbe(`
target = root / "out.json"
result = write_json(target, {"a": 1, "b": "text"})
leftover_tmp = [p.name for p in root.glob(".out.json.*")]
print(json.dumps({
    "result": result,
    "content": json.loads(target.read_text(encoding="utf-8")),
    "leftover_tmp": leftover_tmp,
}))
`);
    expect(status, stderr).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      result: true,
      content: { a: 1, b: "text" },
      leftover_tmp: [],
    });
  });
});

describe("regression: task auto-activation failure diagnostics (issue #430)", () => {
  let tmpDir: string;
  const pythonCmd = process.platform === "win32" ? "python" : "python3";

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-task-activate-"));
    const scriptsDir = path.join(tmpDir, ".trellis", "scripts");
    for (const [relativePath, content] of getAllScripts()) {
      const absPath = path.join(scriptsDir, relativePath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, "utf-8");
    }
    fs.mkdirSync(path.join(tmpDir, ".trellis", "spec", "guides"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(tmpDir, ".trellis", "spec", "guides", "index.md"),
      "# Guides\n",
    );
    fs.writeFileSync(
      path.join(tmpDir, ".trellis", "workflow.md"),
      "# Workflow\n",
    );
    fs.mkdirSync(path.join(tmpDir, ".trellis", "tasks"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, ".trellis", "workspace", "test-dev"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(tmpDir, ".trellis", ".developer"),
      "name=test-dev\n",
      "utf-8",
    );
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // Ambient session env vars from the real host session (e.g. this test
  // running inside Claude Code itself) must not leak into the "no session"
  // scenario — scrub every platform session/transcript key before overlay.
  const AMBIENT_SESSION_ENV_KEYS = [
    "GROK_AGENT",
    "GROK_SESSION_ID",
    "TRELLIS_CONTEXT_ID",
    "DSH_TRELLIS_CONTEXT_ID",
    "DSH_SESSION_ID",
    "DSH_SHELL",
    "CLAUDE_SESSION_ID",
    "CLAUDE_CODE_SESSION_ID",
    "CODEX_SESSION_ID",
    "CODEX_THREAD_ID",
    "CURSOR_SESSION_ID",
    "CURSOR_CONVERSATION_ID",
    "CURSOR_CONVERSATIONID",
    "OPENCODE_SESSION_ID",
    "OPENCODE_SESSIONID",
    "OPENCODE_RUN_ID",
    "GEMINI_SESSION_ID",
    "FACTORY_SESSION_ID",
    "DROID_SESSION_ID",
    "QODER_SESSION_ID",
    "CODEBUDDY_SESSION_ID",
    "KIRO_SESSION_ID",
    "COPILOT_SESSION_ID",
    "COPILOT_SESSIONID",
    "PI_SESSION_ID",
    "OMP_BASH_SESSION",
  ] as const;

  function runCreate(env: NodeJS.ProcessEnv) {
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");
    const blocked = new Set<string>(AMBIENT_SESSION_ENV_KEYS);
    const scrubbed: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (!blocked.has(key)) scrubbed[key] = value;
    }
    return spawnSync(
      pythonCmd,
      [
        taskScriptPath,
        "create",
        "issue-430 probe",
        "--description",
        "regression fixture",
        "--slug",
        "issue-430-probe",
      ],
      { cwd: tmpDir, encoding: "utf-8", env: { ...scrubbed, ...env } },
    );
  }

  it("[issue-430] no session identity stays silent (normal degraded mode, not a failure)", () => {
    const result = runCreate({});
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).not.toContain("Warning: session activation");
    expect(result.stderr).not.toContain("Activated task for this session");
  });

  it("[issue-430] a real session identity activates normally with no warning", () => {
    const result = runCreate({ TRELLIS_CONTEXT_ID: "probe-session" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("Activated task for this session");
    expect(result.stderr).not.toContain("Warning: session activation");
  });

  it("[issue-430] a pointer-persistence failure is now diagnosable instead of silently swallowed", () => {
    // Pre-create the session-pointer directory's own path as a *file* so
    // `_write_json`'s `path.parent.mkdir(parents=True, exist_ok=True)` raises
    // FileExistsError — a real, portable failure mode (no chmod needed).
    const sessionsPathAsFile = path.join(
      tmpDir,
      ".trellis",
      ".runtime",
      "sessions",
    );
    fs.mkdirSync(path.dirname(sessionsPathAsFile), { recursive: true });
    fs.writeFileSync(sessionsPathAsFile, "not a directory");

    const result = runCreate({ TRELLIS_CONTEXT_ID: "probe-session" });

    // Task creation itself must still succeed — activation is best-effort.
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("Warning: session activation failed");
    expect(result.stderr).not.toContain("Activated task for this session");
  });
});
