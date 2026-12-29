import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { collectClaudeTemplates } from "../../src/configurators/claude.js";
import { getAllScripts } from "../../src/templates/trellis/index.js";
import { computeHash } from "../../src/utils/template-hash.js";
import { testPython } from "../test-python.js";

let root: string;
const hook = ".claude/hooks/inject-spec-context.py";
const launcher = ".trellis/scripts/python.cjs";
const read = {
  hook_event_name: "PostToolUse",
  tool_name: "Read",
  tool_input: { file_path: "src/a.ts" },
};
function put(name: string, text: string): void {
  const file = join(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "spec-cost-"));
  const hashes: Record<string, string> = {};
  for (const [name, text] of getAllScripts()) {
    put(`.trellis/scripts/${name}`, text);
    hashes[`.trellis/scripts/${name}`] = computeHash(text);
  }
  const source = readFileSync(
    "src/templates/shared-hooks/inject-spec-context.py",
    "utf8",
  );
  put(hook, source);
  hashes[hook] = computeHash(source);
  put(
    ".trellis/.template-hashes.json",
    JSON.stringify({ __version: 2, hashes }),
  );
  put(".trellis/spec/index.md", "# Guide\n");
  put("src/a.ts", "");
  put(
    "sitecustomize.py",
    "import os, sys\nwith open(os.environ['STARTS'], 'a') as f: f.write('p' if sys.argv == ['-c'] else 'x')\n",
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function invoke(event: object): string {
  const r = spawnSync(
    process.execPath,
    ["-e", `require(${JSON.stringify(join(root, launcher))})('${hook}')`],
    {
      cwd: join(root, "src"),
      encoding: "utf8",
      input: JSON.stringify({ session_id: "probe", cwd: root, ...event }),
      env: {
        ...process.env,
        PYTHONPATH: root,
        STARTS: join(root, "starts"),
        TRELLIS_HOME: join(root, "home"),
      },
      timeout: 10000,
    },
  );
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
}

it("lets plugins check a managed file event in-process without swallowing reset or custom hooks", () => {
  const r = spawnSync(
    process.execPath,
    [
      "-e",
      `
const check = require('./${launcher}').skipSpec;
const hook = '${hook}';
console.log(check(hook, ${JSON.stringify(read)}));
console.log(check(hook, {hook_event_name: 'SessionStart'}));
for (const key of ['tool_name', 'toolName']) {
  console.log(check(hook, {hook_event_name: 'PostToolUse', [key]: 'ApplyPatch'}));
}
require('node:fs').writeFileSync('.trellis/spec/index.md', '---\\npaths: [src/**]\\n---');
console.log(check(hook, ${JSON.stringify(read)}));`,
    ],
    { cwd: root, encoding: "utf8" },
  );
  expect(r.status, r.stderr).toBe(0);
  expect(r.stdout.trim().split(/\s+/)).toEqual([
    "true",
    "false",
    "false",
    "false",
    "false",
  ]);
});

it.skipIf(spawnSync("bash", ["-c", "command -v sha256sum"]).status !== 0)(
  "avoids a Node launch on a stock Claude read, falling back for nested specs and custom scripts",
  () => {
    const templates = collectClaudeTemplates();
    for (const [name, text] of templates)
      if (name.endsWith(".bash")) put(name, text);
    const settings = JSON.parse(templates.get(".claude/settings.json") ?? "");
    const command = settings.hooks.PostToolUse[0].hooks[0].command;
    function probe() {
      const result = spawnSync(
        "bash",
        ["-c", `node() { echo fallback; }; ${command}`],
        {
          cwd: root,
          encoding: "utf8",
          input: JSON.stringify({ ...read, cwd: root }),
          env: { ...process.env, CLAUDE_PROJECT_DIR: root },
        },
      );
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    }
    expect(probe()).toBe("");
    // A missing or stale project manifest must never bless a custom hook.
    put(".trellis/.template-hashes.json", "{}");
    expect(probe()).toBe("");
    put(".trellis/spec/.nested/a.md", "---\npaths: [src/**]\n---");
    expect(probe()).toBe("fallback");
    put(".trellis/spec/.nested/a.md", "plain");
    put(hook, "print('custom')");
    expect(probe()).toBe("fallback");
  },
);

it("skips Python only for a managed empty scan and picks up edits immediately", () => {
  expect(invoke(read)).toBe("");
  expect(existsSync(join(root, "starts"))).toBe(false);
  const file = ".trellis/spec/nested/scope.md";
  put(file, "# plain");
  expect(invoke(read)).toBe("");
  expect(existsSync(join(root, "starts"))).toBe(false);
  put(file, "\ufeff---\npaths: [src/*.ts]\n---\nRULE_ONE");
  expect(invoke(read)).toContain("RULE_ONE");
  expect(invoke(read)).not.toContain("RULE_ONE");
  put(file, "---\npaths: [src/*.ts]\n---\nRULE_TWO");
  expect(invoke(read)).toContain("RULE_TWO");
  renameSync(join(root, file), join(root, file + ".off"));
  const starts = readFileSync(join(root, "starts"), "utf8");
  expect(invoke(read)).toBe("");
  expect(readFileSync(join(root, "starts"), "utf8")).toBe(starts);
  invoke({ hook_event_name: "SessionStart", source: "compact" });
  expect(readFileSync(join(root, "starts"), "utf8").length).toBeGreaterThan(
    starts.length,
  );
  put(hook, "import sys\nprint(sys.stdin.read())\n");
  expect(invoke(read)).toContain("src/a.ts");
});

it("skips proven directory misses but preserves uncertain paths and live rules", () => {
  const file = ".trellis/spec/routing.md";
  const starts = join(root, "starts");
  put(file, "---\npaths: [docs/**, scripts/*.ts]\n---\nMISS");
  expect(invoke(read)).toBe("");
  expect(existsSync(starts)).toBe(false);
  put(file, "---\r\npaths:\r\n  - docs/**\r\n  - test/**\r\n---\r\nMISS");
  expect(invoke(read)).toBe("");
  expect(existsSync(starts)).toBe(false);
  put(file, "---\npaths: [docs/**, src/*.ts]\n---\nNOW_MATCHES");
  expect(invoke(read)).toContain("NOW_MATCHES");
  put(file, "---\npaths: [**/*.ts]\n---\nGLOBAL_RULE");
  expect(invoke(read)).toContain("GLOBAL_RULE");
  put(file, "---\npaths: [docs/**]\n---\nPATCH_RULE");
  invoke({ ...read, tool_input: { file_path: "missing/file" } });
  invoke({ ...read, tool_input: { file_path: "src/../src/a.ts" } });
  invoke({ ...read, hook_event_name: "PreToolUse", tool_name: "apply_patch" });
  // POSIX probes the interpreter separately; Windows checks inside the script runner.
  const invocation = process.platform === "win32" ? "x" : "px";
  expect(readFileSync(starts, "utf8")).toBe(invocation.repeat(5));
});

it("reads fresh Pi startup context without nesting Node or crossing roots", () => {
  put(".trellis/.developer", "name=qa\n");
  put(".trellis/workflow.md", readFileSync("../../.trellis/workflow.md", "utf8"));
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      `
    const cp = require('node:child_process');
    const spawn = cp.spawnSync;
    cp.spawnSync = (exe, ...args) => {
      if (exe === 'node') throw Error('nested Node');
      return spawn(exe, ...args);
    };
    const run = require('./${launcher}').runContext;
    const args = ['--mode','startup','--platform','pi'];
    const a = run(process.cwd(), args, 1500, process.env);
    if (a.status !== 0) throw Error(String(a.error || a.stderr));
    const data = JSON.parse(a.stdout);
    console.log(JSON.stringify([!!data.overview, !!data.workflow, run('other', args, 1500, process.env) === undefined]));
  `,
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        TRELLIS_CONTEXT_ID: "pi:startup-probe",
        TRELLIS_HOME: join(root, "home"),
        STARTS: join(root, "starts"),
      },
    },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([true, true, true]);
});

it("runs managed plugin hits without nested Node or double delivery", () => {
  put(".trellis/spec/hit.md", "---\npaths: [src/**]\n---\nDIRECT_HIT");
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      `
    const cp = require('node:child_process');
    const spawn = cp.spawnSync;
    cp.spawnSync = (exe, ...args) => {
      if (/node(?:\\.exe)?$/.test(exe)) throw Error('nested Node');
      return spawn(exe, ...args);
    };
    const run = require('./${launcher}').runSpec;
    const event = { ...${JSON.stringify(read)}, cwd: process.cwd(), session_id: 'plugin' };
    const hook = '${hook}';
    const call = () => run(hook, event, 10000);
    const a = call(), b = call();
    require('node:fs').appendFileSync(hook, '# local');
    console.log(JSON.stringify([a.status, a.stdout.includes('DIRECT_HIT'), b.stdout, call() === undefined]));
  `,
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, TRELLIS_HOME: join(root, "home") },
    },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([0, true, "", true]);
});

it("reads each spec head once for a multi-file patch, preserving patch order", () => {
  put(".trellis/spec/first.md", "---\npaths: [src/a.ts]\n---\nFIRST_RULE\n");
  put(".trellis/spec/second.md", "---\npaths: [src/b.ts]\n---\nSECOND_RULE\n");
  const r = spawnSync(
    testPython,
    [
      "-c",
      `
import runpy, sys
sys.path.insert(0,'.trellis/scripts')
from common import spec_match
reads = []
original = spec_match._read_head
def counted(path):
    reads.append(path.name)
    return original(path)
spec_match._read_head = counted
try:
    runpy.run_path('${hook}', run_name='__main__')
finally:
    print(sorted(reads), file=sys.stderr)
`,
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, TRELLIS_HOME: join(root, "home") },
      input: JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "apply_patch",
        session_id: "patch",
        cwd: root,
        tool_input: {
          command:
            "*** Begin Patch\n*** Update File: src/b.ts\n*** Update File: src/a.ts\n*** End Patch",
        },
      }),
    },
  );
  expect(r.status, r.stderr).toBe(0);
  expect(r.stdout).toMatch(/SECOND_RULE.*FIRST_RULE/s);
  expect(r.stderr).toContain("['first.md', 'index.md', 'second.md']");
});
