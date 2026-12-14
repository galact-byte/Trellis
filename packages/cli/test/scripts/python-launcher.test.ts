import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const launcher = resolve("src/templates/trellis/scripts/python.cjs");

it("ships the repository's Python launcher", () => {
  expect(readFileSync(launcher)).toEqual(
    readFileSync("../../.trellis/scripts/python.cjs"),
  );
});

it("runs a script once with sibling imports, arguments, stdin and its original exit code", () => {
  const root = mkdtempSync(join(tmpdir(), "trellis python "));
  try {
    writeFileSync(join(root, "sibling.py"), "value = '中文'");
    writeFileSync(
      join(root, "main.py"),
      [
        "import sys, sibling",
        "assert __name__ == '__main__' and sys.argv[0].endswith('main.py')",
        "print(sibling.value, sys.argv[1], sys.stdin.read())",
        "sys.exit(23)",
      ].join("\n"),
    );
    const result = spawnSync(
      process.execPath,
      [launcher, join(root, "main.py"), "a b"],
      {
        input: "输入",
        encoding: "utf8",
      },
    );
    expect(result.status, result.stderr).toBe(23);
    expect(result.stdout.trim()).toBe("中文 a b 输入");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.runIf(process.platform === "win32")(
  "starts Python once for a supported Windows script",
  () => {
    const root = mkdtempSync(join(tmpdir(), "trellis-starts-"));
    try {
      writeFileSync(
        join(root, "sitecustomize.py"),
        "with open('starts', 'a') as f: f.write('x')\n",
      );
      writeFileSync(join(root, "main.py"), "pass");
      const result = spawnSync(process.execPath, [launcher, "main.py"], {
        cwd: root,
        env: { ...process.env, PYTHONPATH: root },
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(join(root, "starts"), "utf8")).toBe("x");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
