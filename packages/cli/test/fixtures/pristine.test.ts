import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pristineProject } from "./pristine.js";

const roots: string[] = [];
function fresh(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-pristine-"));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
});

describe("pristine project", () => {
  let builds = 0;
  const prepare = pristineProject((cwd) => {
    builds++;
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd });
    fs.mkdirSync(path.join(cwd, "empty"));
    fs.writeFileSync(path.join(cwd, "file"), Buffer.from([0, 255]));
  });
  it("prepares one real project and gives each caller independent files and Git state", async () => {
    const first = fresh();
    const second = fresh();
    const third = fresh();
    await prepare(first);
    fs.rmSync(path.join(first, "empty"), { recursive: true });
    fs.writeFileSync(path.join(first, "file"), "changed");
    execFileSync("git", ["add", "file"], { cwd: first });
    await prepare(second);
    fs.writeFileSync(
      path.join(second, ".git", "HEAD"),
      "ref: refs/heads/other\n",
    );
    await prepare(third);
    expect(fs.readdirSync(path.join(third, "empty"))).toEqual([]);
    expect(fs.readFileSync(path.join(third, "file"))).toEqual(
      Buffer.from([0, 255]),
    );
    expect(
      execFileSync("git", ["status", "--porcelain", "-b"], {
        cwd: third,
        encoding: "utf8",
      }),
    ).toMatch(/main\n\?\? file/);
    expect(builds).toBe(1);
  });

  let fail = true;
  const retry = pristineProject(async (cwd) => {
    await fs.promises.writeFile(
      path.join(cwd, "test"),
      fail ? "partial" : "ready",
    );
    if (fail) throw new Error("interrupted");
  });
  it("does not publish a failed seed or merge into an existing tree", async () => {
    const partial = fresh();
    await expect(retry(partial)).rejects.toThrow("interrupted");
    fail = false;
    const next = fresh();
    await retry(next);
    expect(fs.readFileSync(path.join(next, "test"), "utf8")).toBe("ready");
    await expect(retry(partial)).rejects.toThrow(/empty/);
    expect(fs.readFileSync(path.join(partial, "test"), "utf8")).toBe("partial");
  });
});
