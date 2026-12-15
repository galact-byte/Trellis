import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { testPython } from "./test-python.js";
import { workspace } from "../src/commands/workspace.js";
import { channelRoot } from "../src/commands/channel/store/paths.js";
import { getAblationStateRoot } from "../src/utils/ablation-store.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-home-"));
  vi.spyOn(os, "homedir").mockReturnValue(tmp);
  for (const key of [
    "TRELLIS_CHANNEL_ROOT",
    "TRELLIS_ABLATION_STATE_ROOT",
    "TRELLIS_SPEC_STATE_DIR",
  ])
    vi.stubEnv(key, undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

it("shares the registry and state directory with Python", () => {
  const home = path.join(tmp, "全局 data");
  fs.mkdirSync(home);
  vi.stubEnv("TRELLIS_HOME", home);
  const binding = { project: tmp, mode: "external" };
  fs.writeFileSync(
    path.join(home, "workspaces.json"),
    JSON.stringify([binding]),
  );
  expect(workspace("list", { project: tmp }).projects).toMatchObject([binding]);
  expect(channelRoot()).toBe(path.join(home, "channels"));
  expect(getAblationStateRoot()).toBe(path.join(home, "ablations", "v1"));
  execFileSync(testPython, [
    "-B",
    "-c",
    `
import os, runpy, sys
from pathlib import Path
sys.path.insert(0, 'src/templates/trellis/scripts')
from common.config import skip_workspace_commit
state = runpy.run_path('src/templates/shared-hooks/inject-spec-context.py')['_state_base_dir']
assert skip_workspace_commit(Path(sys.argv[1]), notify=False)
assert state() == Path(os.environ['TRELLIS_HOME']) / 'spec-inject'
os.environ['TRELLIS_SPEC_STATE_DIR'] = sys.argv[1]
assert state() == Path(sys.argv[1])
del os.environ['TRELLIS_SPEC_STATE_DIR']
os.environ['TRELLIS_HOME'] = 'relative'
for action in (state, lambda: skip_workspace_commit(Path(sys.argv[1]))):
    try:
        action()
    except ValueError as exc:
        assert 'TRELLIS_HOME' in str(exc)
    else:
        raise AssertionError('relative TRELLIS_HOME accepted')
`,
    tmp,
  ]);
  expect(fs.existsSync(path.join(tmp, ".trellis"))).toBe(false);
});

it("defaults blank values, rejects relative homes and preserves specific overrides", () => {
  vi.stubEnv("TRELLIS_HOME", "  ");
  expect(channelRoot()).toBe(path.join(tmp, ".trellis", "channels"));
  vi.stubEnv("TRELLIS_HOME", "relative");
  expect(channelRoot).toThrow(/TRELLIS_HOME/);
  expect(getAblationStateRoot).toThrow(/TRELLIS_HOME/);
  vi.stubEnv("TRELLIS_CHANNEL_ROOT", tmp);
  vi.stubEnv("TRELLIS_ABLATION_STATE_ROOT", tmp);
  expect(channelRoot()).toBe(tmp);
  expect(getAblationStateRoot()).toBe(tmp);
});
