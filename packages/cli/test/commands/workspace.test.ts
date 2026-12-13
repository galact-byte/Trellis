import fs from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workspace } from "../../src/commands/workspace.js";

let tmp: string, project: string, source: string, root: string, mirror: string;
function write(dir: string, key: string, data: string) {
  const file = path.join(dir, key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}
function read(dir: string, key: string) {
  return fs.readFileSync(path.join(dir, key), "utf8");
}
const run = (command: string, extra: Record<string, unknown> = {}) =>
  workspace(command, { project, ...extra });
const bind = () => run("init", { mode: "external", root, name: "demo" });
const restore = (apply = false) =>
  run("restore", { root, name: "demo", project: path.join(tmp, "new"), apply });
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-ws-"));
  vi.spyOn(os, "homedir").mockReturnValue(tmp);
  project = path.join(tmp, "app");
  source = path.join(project, ".trellis");
  root = path.join(tmp, "snapshots");
  mirror = path.join(root, "demo");
  write(source, "config.yaml", "default_workflow: native\r\n");
  write(
    source,
    "scripts/common/config.py",
    "def skip_workspace_commit(): pass",
  );
  for (const key of ["scripts/common/task_store.py", "scripts/add_session.py"])
    write(source, key, "skip_workspace_commit(root)");
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});
describe("external workspaces", () => {
  it("uses the same local bindings in real Python templates without changing project settings", () => {
    const scripts = path.resolve("src/templates/trellis/scripts");
    const probe = (): string =>
      execFileSync(
        process.execPath,
        [
          path.join(scripts, "python.cjs"),
          "-B",
          "-c",
          `import sys
from pathlib import Path
sys.path.insert(0,sys.argv[1])
from common.config import skip_workspace_commit, get_session_auto_commit
root=Path(sys.argv[2])
print(skip_workspace_commit(root,notify=False),get_session_auto_commit(root))`,
          scripts,
          project,
        ],
        {
          encoding: "utf8",
          env: { ...process.env, HOME: tmp, USERPROFILE: tmp },
        },
      ).trim();
    expect(probe()).toBe("False True");
    bind();
    expect(probe()).toBe("True True");
    run("init", { mode: "local" });
    expect(probe()).toBe("True True");
    run("init", { mode: "project" });
    write(source, "config.yaml", "session_auto_commit: false\n");
    expect(probe()).toBe("False False");
  });
  it("keeps default projects read-only and switches modes without touching config", () => {
    expect(run("status").mode).toBe("project");
    expect(fs.existsSync(path.join(tmp, ".trellis"))).toBe(false);
    run("init", { mode: "local" });
    expect(run("status").mode).toBe("local");
    expect(() => run("sync")).toThrow();
    bind();
    expect(run("list").projects).toHaveLength(1);
    run("init", { mode: "project" });
    expect(run("status").mode).toBe("project");
    expect(read(source, "config.yaml")).toContain("native");
  });
  it("filters artifacts and restores only on explicit apply", () => {
    write(source, "spec/x.md", "text\r\n");
    for (const key of [
      ".developer",
      ".runtime/a.md",
      "tasks/t/output.log",
      "tasks/t/raw/prd.md",
      "scripts/extra.md",
    ])
      write(source, key, "ignored");
    bind();
    expect(run("status").writes).toHaveLength(2);
    expect(fs.existsSync(mirror)).toBe(false);
    run("sync");
    expect(run("sync").writes).toHaveLength(0);
    expect(fs.readdirSync(mirror).sort()).toEqual(["config.yaml", "spec"]);
    restore();
    const dest = path.join(tmp, "new/.trellis");
    expect(fs.existsSync(dest)).toBe(false);
    restore(true);
    expect(read(dest, "spec/x.md")).toBe("text\r\n");
    write(dest, "spec/x.md", "mine");
    expect(() => restore(true)).toThrow(/conflict/i);
    expect(read(dest, "spec/x.md")).toBe("mine");
  });
  it("stops on divergence or unexpected loss before writing anything", () => {
    bind();
    run("sync");
    write(source, "spec/x.md", "new");
    write(mirror, "config.yaml", "other");
    expect(() => run("sync")).toThrow(/conflict/i);
    expect(fs.existsSync(path.join(mirror, "spec"))).toBe(false);
    fs.unlinkSync(path.join(mirror, "config.yaml"));
    expect(() => run("sync")).toThrow(/conflict/i);
  });
  it("moves only owned task files and accepts status changes", () => {
    write(source, "tasks/t/task.json", '{"id":"t"}');
    write(source, "tasks/t/prd.md", "plan");
    bind();
    run("sync");
    write(mirror, "tasks/t/custom.log", "keep");
    fs.mkdirSync(path.join(source, "tasks/archive/2026-12"), {
      recursive: true,
    });
    fs.renameSync(
      path.join(source, "tasks/t"),
      path.join(source, "tasks/archive/2026-12/t"),
    );
    write(
      source,
      "tasks/archive/2026-12/t/task.json",
      '{"id":"t","status":"completed"}',
    );
    expect(run("sync").moves).toHaveLength(2);
    expect(read(mirror, "tasks/t/custom.log")).toBe("keep");
    expect(fs.existsSync(path.join(mirror, "tasks/t/prd.md"))).toBe(false);
    expect(run("status").writes).toEqual([]);
  });
  it("keeps historical omissions out of an existing mirror", () => {
    write(mirror, "config.yaml", read(source, "config.yaml"));
    write(source, "tasks/t/prd.md", "private");
    bind();
    expect(run("sync").excluded).toContain("tasks/t/prd.md");
    expect(fs.existsSync(path.join(mirror, "tasks"))).toBe(false);
  });
  it("rejects overlapping paths, invalid names and sensitive content", () => {
    for (const name of ["..", "a/b", "CON", "x:foo"])
      expect(() => run("init", { mode: "external", root, name })).toThrow();
    expect(() =>
      run("init", { mode: "external", root: project, name: "demo" }),
    ).toThrow();
    bind();
    write(source, "spec/x.md", "password: " + "x".repeat(20));
    expect(() => run("sync")).toThrow(/sensitive/i);
  });
  it("rejects a linked spec directory in a fresh workspace", () => {
    bind();
    fs.symlinkSync(tmp, path.join(source, "spec"), "junction");
    expect(() => run("sync")).toThrow(/link/i);
  });
  it("requires an explicit opt-in for a previously omitted path", () => {
    write(mirror, "config.yaml", read(source, "config.yaml"));
    write(source, "tasks/t/prd.md", "reviewed");
    bind();
    expect(run("sync", { include: ["tasks/t/prd.md"] }).writes).toEqual([
      "tasks/t/prd.md",
    ]);
    expect(run("status").excluded).toEqual([]);
  });
  it("denies nested mirrors and cross-project aliases", () => {
    bind();
    run("sync");
    const other = path.join(tmp, "second");
    fs.cpSync(project, other, { recursive: true });
    for (const folder of [root, mirror, project])
      expect(() =>
        run("init", {
          project: other,
          root: folder,
          name: "demo",
          mode: "external",
        }),
      ).toThrow();
  });
  it("detects offline snapshots, pending transactions and active locks", () => {
    bind();
    run("sync");
    fs.renameSync(root, root + "-offline");
    expect(() => run("sync")).toThrow();
    expect(fs.existsSync(root)).toBe(false);
    fs.renameSync(root + "-offline", root);
    const home = path.join(tmp, ".trellis");
    write(home, "workspace.lock", String(process.pid));
    expect(() => run("sync", { recover: true })).toThrow(/running/);
    fs.unlinkSync(path.join(home, "workspace.lock"));
    const key = "spec/partial.md";
    write(mirror, key, "partial");
    write(
      home,
      "workspace.pending.json",
      JSON.stringify({
        dir: mirror,
        changes: [
          {
            key,
            before: null,
            after: Buffer.from("partial").toString("base64"),
          },
        ],
      }),
    );
    expect(() => run("sync")).toThrow(/Interrupted/);
    expect(() => run("status")).toThrow(/Interrupted/);
    expect(() => run("sync", { recover: true })).toThrow(/ownership/i);
    expect(read(mirror, key)).toBe("partial");
    expect(fs.existsSync(path.join(home, "workspace.pending.json"))).toBe(true);
  });
  it.each(["sync", "restore"])(
    "%s preserves a concurrent identical file at a v1 pre-write cursor",
    (command) => {
      bind();
      const dir = command === "sync" ? mirror : source;
      const key = "spec/other.md";
      const home = path.join(tmp, ".trellis");
      const journal = "workspace.pending.json";
      write(
        home,
        journal,
        JSON.stringify({
          version: 1,
          dir,
          changes: [
            {
              key,
              before: null,
              after: Buffer.from("same").toString("base64"),
            },
          ],
        }),
      );
      write(home, journal + ".progress", "1");
      write(dir, key, "same");
      const recover = () => run(command, { root, name: "demo", recover: true });
      expect(recover).toThrow(/ownership/i);
      expect(read(dir, key)).toBe("same");
      fs.unlinkSync(path.join(dir, key));
      recover();
      recover();
      expect(fs.existsSync(path.join(home, journal))).toBe(false);
    },
  );
  it.each(["before-receipt", "confirmed", "replaced"])(
    "recovers a real interrupted write: %s",
    (stage) => {
      bind();
      const home = path.join(tmp, ".trellis");
      const journal = "workspace.pending.json";
      const rename = fs.renameSync;
      let written = false;
      const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
        if (String(to).endsWith("config.yaml")) written = true;
        if (written && String(to).endsWith(".progress")) {
          if (stage !== "before-receipt") rename(from, to);
          throw new Error("interrupted");
        }
        rename(from, to);
      });
      const unlink = fs.unlinkSync;
      const stop = vi.spyOn(fs, "unlinkSync").mockImplementation((file) => {
        if (String(file).endsWith("config.yaml"))
          throw new Error("interrupted rollback");
        unlink(file);
      });
      expect(() => run("sync")).toThrow(/interrupted rollback/);
      spy.mockRestore();
      stop.mockRestore();
      const file = path.join(mirror, "config.yaml");
      if (stage === "replaced") {
        fs.renameSync(file, file + ".old");
        write(mirror, "config.yaml", read(source, "config.yaml"));
      }
      const recover = () => run("sync", { recover: true });
      if (stage === "confirmed") {
        recover();
        expect(fs.existsSync(file)).toBe(false);
      } else {
        expect(recover).toThrow(/ownership/i);
        expect(read(mirror, "config.yaml")).toBe(read(source, "config.yaml"));
        expect(read(home, journal)).toContain('"version":2');
      }
    },
  );
  it("does not revert the snapshot after the registry commit if cleanup fails", () => {
    bind();
    const unlink = fs.unlinkSync;
    const spy = vi.spyOn(fs, "unlinkSync").mockImplementation((file) => {
      if (String(file).endsWith("workspace.pending.json"))
        throw new Error("interrupted cleanup");
      unlink(file);
    });
    expect(() => run("sync")).toThrow(/interrupted cleanup/);
    spy.mockRestore();
    run("sync", { recover: true });
    expect(read(mirror, "config.yaml")).toBe(read(source, "config.yaml"));
    expect(run("status").conflicts).toEqual([]);
  });
  it("rejects cross-device divergent content before any writes", () => {
    bind();
    run("sync");
    write(source, "config.yaml", "device 1");
    write(mirror, "config.yaml", "device 2");
    expect(run("status").conflicts).toEqual(["config.yaml"]);
    expect(() => run("sync")).toThrow();
  });
  it("never removes another writer’s identical new file when a prior write fails", () => {
    bind();
    run("sync");
    write(source, "config.yaml", "changed");
    write(source, "workflow.md", "new");
    const real = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((a, b) => {
      if (String(b) === path.join(mirror, "config.yaml")) {
        write(mirror, "workflow.md", "new");
        throw new Error("first write failed");
      }
      real(a, b);
    });
    expect(() => run("sync")).toThrow(/first write failed/);
    expect(read(mirror, "workflow.md")).toBe("new");
  });
  it("keeps omitted documents excluded across an offline archive and reconnect", () => {
    write(mirror, "config.yaml", read(source, "config.yaml"));
    write(source, "tasks/t/prd.md", "private");
    write(source, "tasks/t/task.json", '{"id":"t"}');
    bind();
    run("sync");
    fs.mkdirSync(path.join(source, "tasks/archive/2026-12"), {
      recursive: true,
    });
    fs.renameSync(
      path.join(source, "tasks/t"),
      path.join(source, "tasks/archive/2026-12/t"),
    );
    expect(run("sync").writes).toEqual([]);
  });
  it("refuses a partial legacy script upgrade", () => {
    write(source, "scripts/common/task_store.py", "legacy");
    write(source, "scripts/add_session.py", "legacy");
    expect(bind).toThrow(/Update/);
  });
  it("rolls back partial writes after a write error", () => {
    bind();
    run("sync");
    write(source, "config.yaml", "changed");
    write(source, "workflow.md", "new");
    const real = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((a, b) => {
      if (String(b) === path.join(mirror, "workflow.md"))
        throw new Error("io failure");
      real(a, b);
    });
    expect(() => run("sync")).toThrow(/io failure/);
    expect(read(mirror, "config.yaml")).toContain("native");
  });
});
