import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

// Reject unrelated imports in the real CLI rather than asserting a timing budget.
const loader = (
  channel: boolean,
) => String.raw`export async function load(url, context, next) {
  if ((!${channel} && url.includes('/dist/commands/channel/')) || /\/dist\/commands\/(init|update|upgrade|uninstall|ablate|workflow)\.js$/.test(url)) {
    throw new Error('Unexpected CLI import: ' + url);
  }
  return next(url, context);
}`;

it.each([
  "--version",
  "--help",
  "mem help",
  "channel create --help",
  "help channel",
])("runs %s without loading project-management commands", (args) => {
  const cwd = mkdtempSync(join(tmpdir(), "trellis-loading-"));
  try {
    const result = spawnSync(
      process.execPath,
      [
        "--experimental-loader",
        `data:text/javascript,${encodeURIComponent(loader(args.includes("channel")))}`,
        resolve("bin/trellis.js"),
        ...args.split(" "),
      ],
      { cwd, encoding: "utf8", windowsHide: true },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).not.toBe("");
    if (args === "help channel")
      expect(result.stdout).toContain("create [options] <name>");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
