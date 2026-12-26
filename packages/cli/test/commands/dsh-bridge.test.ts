import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { offerDshBridge } from "../../src/commands/dsh-bridge.js";

const prompt = vi.hoisted(() => vi.fn());
vi.mock("inquirer", () => ({ default: { prompt } }));
const bridge = "@deepseek-ai/dsh-hooks-claude-code";
let root: string;
let installed: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-"));
  vi.stubEnv("DSH_HOME", root);
  vi.stubEnv("PATH", root);
  const win = process.platform === "win32";
  const host = path.join(root, win ? "node_modules/@deepseek-ai/dsh" : "host");
  fs.mkdirSync(path.join(host, "lib"), { recursive: true });
  fs.writeFileSync(
    path.join(host, "package.json"),
    JSON.stringify({ name: "@deepseek-ai/dsh", version: "0.3.0-rc.4" }),
  );
  const entry = path.join(host, "lib/bin.js");
  fs.writeFileSync(
    entry,
    `const fs = require('fs');fs.writeFileSync(process.env.DSH_HOME+'/args',JSON.stringify(process.argv.slice(2)));`,
  );
  if (win) fs.writeFileSync(path.join(root, "dsh.cmd"), "");
  else fs.symlinkSync(entry, path.join(root, "dsh"));
  installed = path.join(root, "profiles/tui/node_modules", bridge);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  prompt.mockReset();
  fs.rmSync(root, { recursive: true, force: true });
});
it("continues past an incomplete shim", async () => {
  const first = path.join(root, "incomplete", "bin");
  fs.mkdirSync(first, { recursive: true });
  fs.writeFileSync(path.join(first, process.platform === "win32" ? "dsh.cmd" : "dsh"), "");
  vi.stubEnv("PATH", [first, root].join(path.delimiter));
  prompt.mockResolvedValue({ install: false });
  await offerDshBridge(true);
  expect(prompt).toHaveBeenCalledOnce();
});

it("never downloads without consent", async () => {
  await offerDshBridge(false);
  expect(prompt).not.toHaveBeenCalled();
  prompt.mockResolvedValue({ install: false });
  await offerDshBridge(true);
  expect(prompt).toHaveBeenCalledWith([
    expect.objectContaining({ default: false }),
  ]);
  expect(fs.existsSync(path.join(root, "args"))).toBe(false);
});
it.each(["0.3.0-rc.4", "0.2.1-rc.3"])(
  "pins %s in both the prompt and installer",
  async (version) => {
    const host = path.join(
      root,
      process.platform === "win32" ? "node_modules/@deepseek-ai/dsh" : "host",
    );
    fs.writeFileSync(
      path.join(host, "package.json"),
      JSON.stringify({ name: "@deepseek-ai/dsh", version }),
    );
    prompt.mockResolvedValue({ install: true });
    await offerDshBridge(true);
    expect(prompt).toHaveBeenCalledWith([
      expect.objectContaining({
        message: expect.stringContaining(`${bridge}@${version}`),
      }),
    ]);
    expect(
      JSON.parse(fs.readFileSync(path.join(root, "args"), "utf8")),
    ).toEqual(["plugin", "--profile", "tui", "add", `${bridge}@${version}`]);
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("could not verify"),
    );
  },
);
it("does not reinstall an existing profile package", async () => {
  fs.mkdirSync(installed, { recursive: true });
  fs.writeFileSync(
    path.join(installed, "package.json"),
    JSON.stringify({ name: bridge, version: "0.3.0-rc.4" }),
  );
  await offerDshBridge(true);
  expect(prompt).not.toHaveBeenCalled();
  expect(console.log).toHaveBeenCalledWith(
    expect.stringContaining("installed."),
  );
});
