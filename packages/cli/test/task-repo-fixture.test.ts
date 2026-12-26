import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { taskRepoFixture } from "./task-repo-fixture.js";

it("passes script paths literally without shell expansion", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "trellis literal-"));
  try {
    const script = process.platform === "win32" ? "%PROBE%.py" : "$PROBE.py";
    fs.writeFileSync(
      path.join(root, script),
      "import sys\nprint(sys.stdin.read())\n",
    );
    const { runPython } = taskRepoFixture(() => root);
    expect(runPython(script, "input", { PROBE: "expanded" }).trim()).toBe(
      "input",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
