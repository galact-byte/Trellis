import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";
import {
  commonConfig,
  commonTrellisConfig,
} from "../src/templates/trellis/index.js";

afterEach(() => {
  clearManifestCache();
});

// =============================================================================
// YAML Quote Stripping (0.3.8)
// =============================================================================

describe("regression: parse_simple_yaml uses _unquote not greedy strip (0.3.8)", () => {
  // 0.6.x: the parser was consolidated into trellis_config.py (config.py now
  // imports it), so these source assertions follow it there. config.py must
  // not grow a second copy back.
  it("trellis_config.py defines _unquote helper", () => {
    expect(commonTrellisConfig).toContain("def _unquote(value: str) -> str:");
  });

  it("trellis_config.py uses _unquote for list items, not .strip('\"')", () => {
    // The bug: .strip('"').strip("'") greedily eats nested quotes
    // e.g. "echo 'hello'" -> strip("'") -> echo 'hello (broken!)
    expect(commonTrellisConfig).not.toContain(".strip('\"').strip(\"'\")");
    expect(commonTrellisConfig).toContain("_unquote(stripped[2:].strip())");
  });

  it("trellis_config.py uses _unquote for key-value, not .strip('\"')", () => {
    // 0.5.11: parse path strips inline comments first, then unquotes, so YAML
    // `key: false  # comment` parses correctly. The forbidden
    // `.strip('"').strip("'")` greedy chain still must not appear.
    expect(commonTrellisConfig).not.toContain(".strip('\"').strip(\"'\")");
    expect(commonTrellisConfig).toContain("_unquote(value)");
    expect(commonTrellisConfig).toContain("_strip_inline_comment(value)");
  });

  it("config.py imports the parser instead of redefining it", () => {
    expect(commonConfig).toContain(
      "from .trellis_config import parse_simple_yaml",
    );
    expect(commonConfig).not.toContain("def parse_simple_yaml(");
    expect(commonConfig).not.toContain("def _parse_yaml_block(");
    expect(commonConfig).not.toContain("def _unquote(");
  });
});

describe("regression: parse_simple_yaml Python execution (0.3.8)", () => {
  // trellis_config.py imports nothing from the package (hooks load it as a
  // single file), so it runs standalone as-is — no source extraction needed.
  const pythonCmd = process.platform === "win32" ? "python" : "python3";
  let tmpDir: string;

  beforeEach(() => {
    expect(commonTrellisConfig).toContain("def parse_simple_yaml(");
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-yaml-py-"));
    fs.writeFileSync(path.join(tmpDir, "yaml_parser.py"), commonTrellisConfig);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  /** Run parse_simple_yaml via Python subprocess, returning result + stderr */
  function runPythonYamlFull(yamlContent: string): {
    result: unknown;
    stderr: string;
  } {
    const scriptFile = path.join(tmpDir, "_test.py");
    const script = [
      "import sys, json",
      `sys.path.insert(0, ${JSON.stringify(tmpDir)})`,
      "from yaml_parser import parse_simple_yaml",
      `result = parse_simple_yaml(${JSON.stringify(yamlContent)})`,
      "print(json.dumps(result))",
    ].join("\n");
    fs.writeFileSync(scriptFile, script);
    const proc = spawnSync(pythonCmd, [scriptFile], { encoding: "utf-8" });
    expect(proc.status, proc.stderr).toBe(0);
    return {
      result: JSON.parse((proc.stdout ?? "").trim()),
      stderr: proc.stderr ?? "",
    };
  }

  function runPythonYaml(yamlContent: string): unknown {
    return runPythonYamlFull(yamlContent).result;
  }

  it("nested single quotes inside double quotes are preserved", () => {
    const result = runPythonYaml("key: \"echo 'hello'\"");
    expect(result).toEqual({ key: "echo 'hello'" });
  });

  it("nested double quotes inside single quotes are preserved", () => {
    const result = runPythonYaml("key: 'say \"hi\"'");
    expect(result).toEqual({ key: 'say "hi"' });
  });

  it("list items with nested quotes are preserved", () => {
    const result = runPythonYaml(
      "hooks:\n  after_create:\n    - \"echo 'Task created'\"",
    );
    expect(result).toEqual({
      hooks: { after_create: ["echo 'Task created'"] },
    });
  });

  it("simple quoted values work", () => {
    const result = runPythonYaml("a: \"hello\"\nb: 'world'");
    expect(result).toEqual({ a: "hello", b: "world" });
  });

  it("unquoted values are unchanged", () => {
    const result = runPythonYaml("key: plain value");
    expect(result).toEqual({ key: "plain value" });
  });

  it("mismatched quotes are left as-is", () => {
    const result = runPythonYaml("key: \"hello'");
    expect(result).toEqual({ key: "\"hello'" });
  });

  // ---------------------------------------------------------------------
  // Unsupported constructs are reported, not silently mis-parsed (audit §4)
  // ---------------------------------------------------------------------

  it("a mapping inside a list is not hoisted into the parent dict", () => {
    // Was: {"packages": ["name: cli"], "path": "packages/cli"} — the nested
    // `path` key silently became a top-level config key.
    const { result, stderr } = runPythonYamlFull(
      "packages:\n  - name: cli\n    path: packages/cli\n",
    );
    expect(result).not.toHaveProperty("path");
    expect(result).toEqual({ packages: ["name: cli"] });
    expect(stderr).toContain("mappings inside a list are not supported");
    expect(stderr).toContain("path: packages/cli");
  });

  it("block scalars are reported and their body is not leaked", () => {
    // Was: {"notes": "|"} — the marker became the value, body dropped.
    const { result, stderr } = runPythonYamlFull(
      "notes: |\n  line one\n  key: not-a-real-key\nkeep: ok\n",
    );
    expect(result).toEqual({ keep: "ok" });
    expect(stderr).toContain("block scalars are not supported");
    expect(stderr).toContain(":1:");
  });

  it("anchors, aliases, merge keys and flow mappings are reported", () => {
    const { result, stderr } = runPythonYamlFull(
      "base: &b\nuse: *b\nmap: {a: 1}\nkeep: ok\n",
    );
    expect(result).toEqual({ keep: "ok" });
    expect(stderr).toContain("YAML anchors are not supported");
    expect(stderr).toContain("YAML aliases are not supported");
    expect(stderr).toContain("flow mappings are not supported");
  });

  it("simple flow sequences of scalars parse as lists (spec_injection.tools)", () => {
    const { result, stderr } = runPythonYamlFull(
      "spec_injection:\n  tools: []\nnames: [Edit, Frobnicate]\nkeep: ok\n",
    );
    expect(result).toEqual({
      spec_injection: { tools: [] },
      names: ["Edit", "Frobnicate"],
      keep: "ok",
    });
    expect(stderr).not.toContain("flow sequences");
  });

  it("nested flow sequences are still reported and skipped", () => {
    const { result, stderr } = runPythonYamlFull(
      "nested: [a, [b]]\nkeep: ok\n",
    );
    expect(result).toEqual({ keep: "ok" });
    expect(stderr).toContain(
      "nested or invalid flow sequences are not supported",
    );
  });

  it("quoted values that look like YAML constructs stay untouched", () => {
    // A hook command is a plain string; only unquoted scalars are inspected.
    const { result, stderr } = runPythonYamlFull(
      'cmd: "a | b"\nglob: "*.py"\nflowish: "[a, b]"\n',
    );
    expect(result).toEqual({
      cmd: "a | b",
      glob: "*.py",
      flowish: "[a, b]",
    });
    expect(stderr).toBe("");
  });

  it("a well-formed config parses with no warnings", () => {
    const { result, stderr } = runPythonYamlFull(
      [
        "session_auto_commit: false  # off for this project",
        "packages:",
        "  cli:",
        "    path: packages/cli",
        "    git: yes",
        "hooks:",
        "  after_create:",
        "    - echo one",
        "  after_archive:",
        "    - echo two",
        "",
      ].join("\n"),
    );
    expect(result).toEqual({
      session_auto_commit: "false",
      packages: { cli: { path: "packages/cli", git: "yes" } },
      hooks: { after_create: ["echo one"], after_archive: ["echo two"] },
    });
    expect(stderr).toBe("");
  });
});
