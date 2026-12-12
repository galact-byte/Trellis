import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ensureMarket,
  localTemplates,
  registerLocalTemplates,
} from "../../src/utils/local-templates.js";
import { resolveWorkflowTemplate } from "../../src/utils/workflow-resolver.js";

const clone = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFileSync: clone,
}));
let home: string;
function catalog(root: string, body: string) {
  fs.mkdirSync(path.join(root, "specs", "demo"), { recursive: true });
  fs.writeFileSync(path.join(root, "specs", "demo", "index.md"), body);
  fs.writeFileSync(path.join(root, "workflow.md"), body);
  fs.writeFileSync(
    path.join(root, "index.json"),
    JSON.stringify({
      templates: [
        { id: "demo", type: "spec", name: body, path: "specs/demo" },
        { id: "tdd", name: "TDD", type: "workflow", path: "workflow.md" },
      ],
    }),
  );
}
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "market-test-"));
  vi.spyOn(os, "homedir").mockReturnValue(home);
  clone
    .mockReset()
    .mockImplementation((_cmd: string, args: string[]) =>
      catalog(args[args.length - 1], "market"),
    );
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(home, { force: true, recursive: true });
});
it("keeps same-named local and market entries separate and resolves workflows offline", async () => {
  const local = path.join(home, "local");
  catalog(local, "personal");
  registerLocalTemplates(local);
  ensureMarket();
  ensureMarket();
  expect(localTemplates().map((t) => t.id)).toEqual([
    "market:demo",
    "local:demo",
  ]);
  expect((await resolveWorkflowTemplate("market-tdd")).content).toBe("market");
  expect((await resolveWorkflowTemplate("local-tdd")).content).toBe("personal");
  expect(clone).toHaveBeenCalledTimes(1);
});
it("does not leave a growing snapshot history on refresh", () => {
  ensureMarket();
  ensureMarket(true);
  ensureMarket(true);
  expect(
    fs
      .readdirSync(path.join(home, ".trellis", "market"))
      .filter((n) => n.startsWith("snapshot-")).length,
  ).toBeLessThanOrEqual(2);
});
it("keeps last valid cache on malformed refresh and reports failure to the caller", () => {
  ensureMarket();
  clone.mockImplementationOnce((_cmd: string, args: string[]) =>
    catalog(args[args.length - 1], ""),
  );
  expect(() => ensureMarket(true)).toThrow(/缓存/);
  expect(localTemplates()[0].name).toBe("market");
});
