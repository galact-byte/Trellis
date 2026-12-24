import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";
import {
  getAllScripts,
  workflowMdTemplate,
} from "../src/templates/trellis/index.js";
import { taskRepoFixture } from "./task-repo-fixture.js";

afterEach(() => {
  clearManifestCache();
});
describe("regression: current-task path normalization", () => {
  let tmpDir: string;
  const {
    pythonCmd,
    writeTrellisScripts,
    writeProjectFile,
    writeSessionContext,
    sessionEnv,
    setupTaskRepo,
    runPython,
    expectTemplateContent,
    injectWorkflowStateScript,
    templateWorkflowMd,
    writeConfigYaml,
  } = taskRepoFixture(() => tmpDir);

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-current-task-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------
  // [issue-codex-dispatch-mode] config-driven dispatch mode for codex
  // ------------------------------------------------------------

  function writeCodexInjectHook(): string {
    const rel = path.join(".codex", "hooks", "inject-workflow-state.py");
    writeProjectFile(
      rel,
      expectTemplateContent(injectWorkflowStateScript, "inject-workflow-state"),
    );
    return rel;
  }

  it("[issue-codex-dispatch-mode] codex breadcrumb defaults to native auto dispatch when config absent", () => {
    setupTaskRepo();
    writeSessionContext("codex_workflow-a", ".trellis/tasks/issue-106");
    const codexHookPath = writeCodexInjectHook();
    writeProjectFile(
      path.join(".trellis", "workflow.md"),
      "[workflow-state:in_progress]\n" +
        "DISPATCH the trellis-implement / trellis-check sub-agents.\n" +
        "[/workflow-state:in_progress]\n" +
        "[workflow-state:in_progress-inline]\n" +
        "MAIN SESSION edits code via trellis-before-dev directly.\n" +
        "[/workflow-state:in_progress-inline]\n",
    );

    const parsed = JSON.parse(
      runPython(
        codexHookPath,
        JSON.stringify({ cwd: tmpDir, session_id: "workflow-a" }),
      ),
    ) as { hookSpecificOutput: { additionalContext: string } };
    const ctx = parsed.hookSpecificOutput.additionalContext;
    expect(ctx).toContain("DISPATCH the trellis-implement");
    expect(ctx).not.toContain("MAIN SESSION edits code");
  });

  it("[issue-codex-dispatch-mode] codex breadcrumb routes to plain status when codex.dispatch_mode=sub-agent", () => {
    setupTaskRepo();
    writeSessionContext("codex_workflow-a", ".trellis/tasks/issue-106");
    const codexHookPath = writeCodexInjectHook();
    writeProjectFile(
      path.join(".trellis", "workflow.md"),
      "[workflow-state:in_progress]\n" +
        "DISPATCH the trellis-implement / trellis-check sub-agents.\n" +
        "[/workflow-state:in_progress]\n" +
        "[workflow-state:in_progress-inline]\n" +
        "MAIN SESSION edits code via trellis-before-dev directly.\n" +
        "[/workflow-state:in_progress-inline]\n",
    );
    writeConfigYaml("codex:\n  dispatch_mode: sub-agent\n");

    const parsed = JSON.parse(
      runPython(
        codexHookPath,
        JSON.stringify({ cwd: tmpDir, session_id: "workflow-a" }),
      ),
    ) as { hookSpecificOutput: { additionalContext: string } };
    const ctx = parsed.hookSpecificOutput.additionalContext;
    expect(ctx).toContain("DISPATCH the trellis-implement");
    expect(ctx).not.toContain("MAIN SESSION edits code");
  });

  it("[issue-codex-dispatch-mode] codex breadcrumb routes to inline tag when codex.dispatch_mode=inline", () => {
    setupTaskRepo();
    writeSessionContext("codex_workflow-a", ".trellis/tasks/issue-106");
    const codexHookPath = writeCodexInjectHook();
    writeProjectFile(
      path.join(".trellis", "workflow.md"),
      "[workflow-state:in_progress]\n" +
        "DISPATCH the trellis-implement / trellis-check sub-agents.\n" +
        "[/workflow-state:in_progress]\n" +
        "[workflow-state:in_progress-inline]\n" +
        "MAIN SESSION edits code via trellis-before-dev directly.\n" +
        "[/workflow-state:in_progress-inline]\n",
    );
    writeConfigYaml("codex:\n  dispatch_mode: inline\n");

    const parsed = JSON.parse(
      runPython(
        codexHookPath,
        JSON.stringify({ cwd: tmpDir, session_id: "workflow-a" }),
      ),
    ) as { hookSpecificOutput: { additionalContext: string } };
    const ctx = parsed.hookSpecificOutput.additionalContext;
    expect(ctx).toContain("MAIN SESSION edits code");
    expect(ctx).toContain("trellis-before-dev");
    expect(ctx).not.toContain("DISPATCH the trellis-implement");
  });

  it("[issue-codex-dispatch-mode] non-codex platform ignores codex.dispatch_mode=inline", () => {
    setupTaskRepo();
    writeSessionContext("claude_workflow-a", ".trellis/tasks/issue-106");
    // Hook installed under .claude/ — _detect_platform returns "claude".
    const claudeHookPath = path.join(
      ".claude",
      "hooks",
      "inject-workflow-state.py",
    );
    writeProjectFile(
      claudeHookPath,
      expectTemplateContent(injectWorkflowStateScript, "inject-workflow-state"),
    );
    writeProjectFile(
      path.join(".trellis", "workflow.md"),
      "[workflow-state:in_progress]\n" +
        "DISPATCH the trellis-implement / trellis-check sub-agents.\n" +
        "[/workflow-state:in_progress]\n" +
        "[workflow-state:in_progress-inline]\n" +
        "MAIN SESSION edits code via trellis-before-dev directly.\n" +
        "[/workflow-state:in_progress-inline]\n",
    );
    writeConfigYaml("codex:\n  dispatch_mode: inline\n");

    const parsed = JSON.parse(
      runPython(
        claudeHookPath,
        JSON.stringify({ cwd: tmpDir, session_id: "workflow-a" }),
      ),
    ) as { hookSpecificOutput: { additionalContext: string } };
    const ctx = parsed.hookSpecificOutput.additionalContext;
    expect(ctx).toContain("DISPATCH the trellis-implement");
    expect(ctx).not.toContain("MAIN SESSION edits code");
  });

  it("[issue-codex-dispatch-mode] get_context.py --platform codex swaps to inline block content", () => {
    writeTrellisScripts();
    writeProjectFile(path.join(".trellis", ".developer"), "name=test\n");
    writeProjectFile(
      path.join(".trellis", "workflow.md"),
      templateWorkflowMd(),
    );
    writeConfigYaml("codex:\n  dispatch_mode: inline\n");

    const contextScript = path.join(
      tmpDir,
      ".trellis",
      "scripts",
      "get_context.py",
    );
    const output = execSync(
      `${pythonCmd} ${JSON.stringify(contextScript)} --mode phase --step 2.1 --platform codex`,
      { cwd: tmpDir, encoding: "utf-8" },
    );

    // The [Kilo, Antigravity, Devin] inline block content surfaces:
    // it tells the main session to load trellis-before-dev directly.
    expect(output).toContain("trellis-before-dev");
    expect(output).toContain("Read `{TASK_DIR}/prd.md`");
    // The Codex sub-agent dispatch text must NOT surface in inline mode.
    expect(output).not.toMatch(/Active task: <task path>/);
  });

  it("[issue-codex-dispatch-mode] resolve_breadcrumb_key picks status-inline only for codex+inline", () => {
    // Cover all four cases via the actual hook helper (imported from the
    // installed shared-hooks template). This locks the helper's contract
    // rather than retesting an inline copy.
    writeTrellisScripts();
    writeProjectFile(
      path.join(".trellis", "hooks", "inject-workflow-state.py"),
      expectTemplateContent(injectWorkflowStateScript, "inject-workflow-state"),
    );
    const probePath = path.join(tmpDir, "probe_breadcrumb.py");
    fs.writeFileSync(
      probePath,
      [
        "import importlib.util, json, sys",
        "from pathlib import Path",
        `hook_path = Path(${JSON.stringify(
          path.join(tmpDir, ".trellis", "hooks", "inject-workflow-state.py"),
        )})`,
        "spec = importlib.util.spec_from_file_location('iws', hook_path)",
        "mod = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(mod)",
        "result = {",
        "  'codex_inline': mod.resolve_breadcrumb_key('in_progress', 'codex', {'codex': {'dispatch_mode': 'inline'}}),",
        "  'codex_subagent': mod.resolve_breadcrumb_key('in_progress', 'codex', {'codex': {'dispatch_mode': 'sub-agent'}}),",
        "  'codex_missing': mod.resolve_breadcrumb_key('in_progress', 'codex', {}),",
        "  'claude_inline': mod.resolve_breadcrumb_key('in_progress', 'claude', {'codex': {'dispatch_mode': 'inline'}}),",
        "}",
        "print(json.dumps(result))",
      ].join("\n"),
    );
    const output = execSync(`${pythonCmd} ${JSON.stringify(probePath)}`, {
      cwd: tmpDir,
      encoding: "utf-8",
    });
    const result = JSON.parse(
      output
        .split("\n")
        .filter((l) => l.startsWith("{"))
        .pop() ?? "{}",
    ) as Record<string, string>;
    expect(result.codex_inline).toBe("in_progress-inline");
    expect(result.codex_subagent).toBe("in_progress");
    // Default for Codex is native auto dispatch; only explicit inline swaps
    // to the main-session breadcrumb.
    expect(result.codex_missing).toBe("in_progress");
    expect(result.claude_inline).toBe("in_progress");
  });

  it("[generic-dispatch-mode] resolve_breadcrumb_key honors top-level dispatch_mode on every platform", () => {
    writeTrellisScripts();
    writeProjectFile(
      path.join(".trellis", "hooks", "inject-workflow-state.py"),
      expectTemplateContent(injectWorkflowStateScript, "inject-workflow-state"),
    );
    const probePath = path.join(tmpDir, "probe_generic_breadcrumb.py");
    fs.writeFileSync(
      probePath,
      [
        "import importlib.util, json",
        "from pathlib import Path",
        `hook_path = Path(${JSON.stringify(
          path.join(tmpDir, ".trellis", "hooks", "inject-workflow-state.py"),
        )})`,
        "spec = importlib.util.spec_from_file_location('iws', hook_path)",
        "mod = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(mod)",
        "inline = {'dispatch_mode': 'inline'}",
        "result = {",
        "  'claude_generic_inline': mod.resolve_breadcrumb_key('in_progress', 'claude', inline),",
        "  'codex_generic_inline': mod.resolve_breadcrumb_key('in_progress', 'codex', inline),",
        "  'codex_override_auto': mod.resolve_breadcrumb_key('in_progress', 'codex', {'dispatch_mode': 'inline', 'codex': {'dispatch_mode': 'auto'}}),",
        "  'claude_generic_auto': mod.resolve_breadcrumb_key('in_progress', 'claude', {'dispatch_mode': 'auto'}),",
        "  'claude_generic_invalid': mod.resolve_breadcrumb_key('in_progress', 'claude', {'dispatch_mode': 'manual'}),",
        "}",
        "print(json.dumps(result))",
      ].join("\n"),
    );
    const output = execSync(`${pythonCmd} ${JSON.stringify(probePath)}`, {
      cwd: tmpDir,
      encoding: "utf-8",
    });
    const result = JSON.parse(
      output
        .split("\n")
        .filter((l) => l.startsWith("{"))
        .pop() ?? "{}",
    ) as Record<string, string>;
    expect(result.claude_generic_inline).toBe("in_progress-inline");
    expect(result.codex_generic_inline).toBe("in_progress-inline");
    expect(result.codex_override_auto).toBe("in_progress");
    expect(result.claude_generic_auto).toBe("in_progress");
    expect(result.claude_generic_invalid).toBe("in_progress-inline");
  });

  it("[generic-dispatch-mode] get_context.py --platform pi swaps to inline block content", () => {
    writeTrellisScripts();
    writeProjectFile(path.join(".trellis", ".developer"), "name=test\n");
    writeProjectFile(
      path.join(".trellis", "workflow.md"),
      templateWorkflowMd(),
    );
    const contextScript = path.join(
      tmpDir,
      ".trellis",
      "scripts",
      "get_context.py",
    );
    const phase = () =>
      execSync(
        `${pythonCmd} ${JSON.stringify(contextScript)} --mode phase --step 2.1 --platform pi`,
        { cwd: tmpDir, encoding: "utf-8" },
      );

    const autoOutput = phase();
    expect(autoOutput).toMatch(/Active task: <task path>/);

    writeConfigYaml("dispatch_mode: inline\n");
    const inlineOutput = phase();
    expect(inlineOutput).toContain("trellis-before-dev");
    expect(inlineOutput).toContain("Read `{TASK_DIR}/prd.md`");
    expect(inlineOutput).not.toMatch(/Active task: <task path>/);
  });

  it("[issue-codex-dispatch-mode] inline `#` comment after value is stripped (config.yaml uncomment leaves trailing hint)", () => {
    // The shipped template has:
    //   #   dispatch_mode: sub-agent  # or "inline" to let the main agent edit code directly
    // Users uncomment by removing leading `#` and may change "sub-agent" to "inline"
    // while leaving the trailing hint comment, producing:
    //   codex:
    //     dispatch_mode: inline  # or "inline" to let the main agent edit code directly
    // The minimal YAML parser MUST treat the trailing ` # ...` as a comment, not as
    // part of the value, otherwise resolve_breadcrumb_key sees an opaque string and
    // falls back to sub-agent dispatch.
    setupTaskRepo();
    writeTrellisScripts();
    writeProjectFile(
      path.join(".trellis", "hooks", "trellis_config.py"),
      expectTemplateContent(
        getAllScripts().get("common/trellis_config.py") ?? "",
        "trellis_config",
      ),
    );
    const probePath = path.join(tmpDir, "probe_inline_comment.py");
    fs.writeFileSync(
      probePath,
      [
        "import importlib.util, json, sys",
        "from pathlib import Path",
        `hook_path = Path(${JSON.stringify(
          path.join(tmpDir, ".trellis", "hooks", "trellis_config.py"),
        )})`,
        "spec = importlib.util.spec_from_file_location('tc', hook_path)",
        "mod = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(mod)",
        "yaml = 'codex:\\n  dispatch_mode: inline  # or \"inline\" to let the main agent edit code directly\\n'",
        "parsed = mod.parse_simple_yaml(yaml)",
        "print(json.dumps(parsed))",
      ].join("\n"),
    );
    const output = execSync(`${pythonCmd} ${JSON.stringify(probePath)}`, {
      cwd: tmpDir,
      encoding: "utf-8",
    });
    const parsed = JSON.parse(
      output
        .split("\n")
        .filter((l) => l.startsWith("{"))
        .pop() ?? "{}",
    ) as { codex?: { dispatch_mode?: string } };
    expect(parsed.codex?.dispatch_mode).toBe("inline");
  });

  it("[issue-codex-dispatch-mode] resolve_effective_platform namespaces codex into codex-sub-agent / codex-inline", () => {
    setupTaskRepo();
    writeTrellisScripts();
    const probePath = path.join(tmpDir, "probe_effective_platform.py");
    fs.writeFileSync(
      probePath,
      [
        "import sys, json",
        `sys.path.insert(0, ${JSON.stringify(path.join(tmpDir, ".trellis", "scripts"))})`,
        "from common.workflow_phase import resolve_effective_platform",
        "result = {",
        "  'codex_default': resolve_effective_platform('codex', {}),",
        "  'codex_explicit_auto': resolve_effective_platform('codex', {'codex': {'dispatch_mode': 'auto'}}),",
        "  'codex_explicit_subagent': resolve_effective_platform('codex', {'codex': {'dispatch_mode': 'sub-agent'}}),",
        "  'codex_inline': resolve_effective_platform('codex', {'codex': {'dispatch_mode': 'inline'}}),",
        "  'codex_invalid_mode': resolve_effective_platform('codex', {'codex': {'dispatch_mode': 'invalid'}}),",
        "  'codex_invalid_config': resolve_effective_platform('codex', {'codex': True}),",
        "  'dsh_alias': resolve_effective_platform('dsh', {}),",
        "  'cursor_passthrough': resolve_effective_platform('cursor', {'codex': {'dispatch_mode': 'inline'}}),",
        "  'claude_label': resolve_effective_platform('claude', {'codex': {'dispatch_mode': 'inline'}}),",
        "}",
        "print(json.dumps(result))",
      ].join("\n"),
    );
    const output = execSync(`${pythonCmd} ${JSON.stringify(probePath)}`, {
      cwd: tmpDir,
      encoding: "utf-8",
    });
    const result = JSON.parse(
      output
        .split("\n")
        .filter((l) => l.startsWith("{"))
        .pop() ?? "{}",
    ) as Record<string, string>;
    expect(result.codex_default).toBe("codex-sub-agent");
    expect(result.codex_explicit_auto).toBe("codex-sub-agent");
    expect(result.codex_explicit_subagent).toBe("codex-sub-agent");
    expect(result.codex_inline).toBe("codex-inline");
    // Invalid mode falls back to explicit inline rather than dispatching.
    expect(result.codex_invalid_mode).toBe("codex-inline");
    // A malformed codex section must match config.py's safe inline fallback.
    expect(result.codex_invalid_config).toBe("codex-inline");
    expect(result.dsh_alias).toBe("DeepSeek Harness");
    // Non-codex platforms ignore the codex.dispatch_mode setting. cursor has no
    // marker-label alias, so it is the pure passthrough case.
    expect(result.cursor_passthrough).toBe("cursor");
    // claude does have one: its marker label in workflow.md is "Claude Code",
    // and resolving to the bare id used to strip its routing blocks silently.
    expect(result.claude_label).toBe("Claude Code");
  });

  it("[dsh] get_context phase filtering keeps DeepSeek Harness instructions", () => {
    setupTaskRepo();
    writeTrellisScripts();
    writeProjectFile(path.join(".trellis", "workflow.md"), workflowMdTemplate);

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(path.join(tmpDir, ".trellis", "scripts", "get_context.py"))} --mode phase --step 2.1 --platform dsh`,
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );

    expect(output).toContain("Spawn the implement sub-agent");
    expect(output).toContain("DeepSeek Harness");
    expect(output).not.toMatch(/^\[DeepSeek Harness/m);
  });

  it("[issue-codex-dispatch-mode] codex hook injects <codex-mode> banner reflecting dispatch_mode", () => {
    setupTaskRepo();
    writeSessionContext("session_workflow-a", ".trellis/tasks/issue-106");
    const codexHookPath = path.join(
      ".codex",
      "hooks",
      "inject-workflow-state.py",
    );
    writeProjectFile(
      codexHookPath,
      expectTemplateContent(injectWorkflowStateScript, "inject-workflow-state"),
    );
    writeProjectFile(
      path.join(".trellis", "workflow.md"),
      "[workflow-state:in_progress]\nDISPATCH the trellis-implement.\n[/workflow-state:in_progress]\n[workflow-state:in_progress-inline]\nMAIN SESSION inline edit.\n[/workflow-state:in_progress-inline]\n",
    );

    // Default (no config.yaml) → native auto-dispatch banner.
    const defaultRun = JSON.parse(
      runPython(
        codexHookPath,
        JSON.stringify({ cwd: tmpDir, session_id: "workflow-a" }),
      ),
    ) as { hookSpecificOutput: { additionalContext: string } };
    expect(defaultRun.hookSpecificOutput.additionalContext).toContain(
      "<codex-mode>auto: implement/check work defaults to Trellis sub-agents; native Codex context injection is preferred and child-side loading is the fallback. The main session still coordinates, clarifies, updates specs, commits, and finishes.</codex-mode>",
    );

    // Legacy sub-agent alias → the auto-dispatch banner.
    writeConfigYaml("codex:\n  dispatch_mode: sub-agent\n");
    const subAgentRun = JSON.parse(
      runPython(
        codexHookPath,
        JSON.stringify({ cwd: tmpDir, session_id: "workflow-a" }),
      ),
    ) as { hookSpecificOutput: { additionalContext: string } };
    expect(subAgentRun.hookSpecificOutput.additionalContext).toContain(
      "<codex-mode>auto: implement/check work defaults to Trellis sub-agents; native Codex context injection is preferred and child-side loading is the fallback. The main session still coordinates, clarifies, updates specs, commits, and finishes.</codex-mode>",
    );
  });

  it("[issue-codex-dispatch-mode] non-codex hook does NOT inject <codex-mode> banner", () => {
    setupTaskRepo();
    writeSessionContext("session_workflow-a", ".trellis/tasks/issue-106");
    // Hook installed under .claude/ — _detect_platform returns "claude".
    const claudeHookPath = path.join(
      ".claude",
      "hooks",
      "inject-workflow-state.py",
    );
    writeProjectFile(
      claudeHookPath,
      expectTemplateContent(injectWorkflowStateScript, "inject-workflow-state"),
    );
    writeProjectFile(
      path.join(".trellis", "workflow.md"),
      "[workflow-state:in_progress]\nDISPATCH the trellis-implement.\n[/workflow-state:in_progress]\n",
    );
    writeConfigYaml("codex:\n  dispatch_mode: inline\n");

    const result = JSON.parse(
      runPython(
        claudeHookPath,
        JSON.stringify({ cwd: tmpDir, session_id: "workflow-a" }),
      ),
    ) as { hookSpecificOutput: { additionalContext: string } };
    expect(result.hookSpecificOutput.additionalContext).not.toContain(
      "<codex-mode>",
    );
  });
});
