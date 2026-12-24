import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";
import { getSharedHookScripts } from "../src/templates/shared-hooks/index.js";
import { taskRepoFixture } from "./task-repo-fixture.js";

afterEach(() => {
  clearManifestCache();
});
describe("regression: current-task path normalization", () => {
  let tmpDir: string;
  const {
    pythonCmd,
    claudeSessionStart,
    writeTrellisScripts,
    writeProjectFile,
    runPython,
    expectTemplateContent,
    templateWorkflowMd,
    writeConfigYaml,
  } = taskRepoFixture(() => tmpDir);

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-current-task-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("[workflow-state-r1] template workflow.md [workflow-state:in_progress] mentions commit (Phase 3.4)", () => {
    const wf = templateWorkflowMd();
    const match = wf.match(
      /\[workflow-state:in_progress\]([\s\S]*?)\[\/workflow-state:in_progress\]/,
    );
    expect(match).toBeTruthy();
    const body = match?.[1] ?? "";
    expect(body).toMatch(/commit \(Phase 3\.4\)/i);
  });

  it("[issue-237] all implement/check agent templates contain recursion guards", () => {
    const templateRoot = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "src",
      "templates",
    );
    const agentFiles = [
      "claude/agents/trellis-implement.md",
      "claude/agents/trellis-check.md",
      "codebuddy/agents/trellis-implement.md",
      "codebuddy/agents/trellis-check.md",
      "codex/agents/trellis-implement.toml",
      "codex/agents/trellis-check.toml",
      "cursor/agents/trellis-implement.md",
      "cursor/agents/trellis-check.md",
      "gemini/agents/trellis-implement.md",
      "gemini/agents/trellis-check.md",
      "kiro/agents/trellis-implement.json",
      "kiro/agents/trellis-check.json",
      "opencode/agents/trellis-implement.md",
      "opencode/agents/trellis-check.md",
      "pi/agents/trellis-implement.md",
      "pi/agents/trellis-check.md",
      "qoder/agents/trellis-implement.md",
      "qoder/agents/trellis-check.md",
      "kimi/agents/trellis-implement.md",
      "kimi/agents/trellis-check.md",
    ];

    for (const relativePath of agentFiles) {
      const content = fs.readFileSync(
        path.join(templateRoot, relativePath),
        "utf-8",
      );
      expect(content, `${relativePath} should mention recursion guard`).toMatch(
        /Recursion guard|Recursion Guard/,
      );
      expect(
        content,
        `${relativePath} should scope dispatch to main session`,
      ).toContain("main session");
      expect(
        content,
        `${relativePath} should mention workflow-state safety`,
      ).toMatch(/workflow-state breadcrumbs|workflow.md/);

      if (relativePath.includes("implement")) {
        expect(
          content,
          `${relativePath} should forbid nested implement`,
        ).toContain("spawn another `trellis-implement`");
        expect(content, `${relativePath} should forbid nested check`).toContain(
          "`trellis-check`",
        );
      } else {
        expect(content, `${relativePath} should forbid nested check`).toContain(
          "spawn another `trellis-check`",
        );
        expect(
          content,
          `${relativePath} should forbid nested implement`,
        ).toContain("`trellis-implement`");
      }
    }
  });

  it("[issue-241-followup] Codex role profiles keep recursion guards without disabling native subagents", () => {
    // Native Codex subagents are bounded by their documented depth limit and
    // the profiles' direct-execution guidance. The legacy per-profile feature
    // override blocked native Trellis subagent dispatch entirely, so it must
    // not reappear.
    const templateRoot = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "src",
      "templates",
    );
    const codexAgentFiles = [
      "codex/agents/trellis-implement.toml",
      "codex/agents/trellis-check.toml",
      "codex/agents/trellis-research.toml",
    ];

    for (const relativePath of codexAgentFiles) {
      const content = fs.readFileSync(
        path.join(templateRoot, relativePath),
        "utf-8",
      );
      const roleGuard = relativePath.endsWith("trellis-research.toml")
        ? "research is role-isolated"
        : "MUST NOT spawn another";
      expect(content, `${relativePath} should retain a role guard`).toContain(
        roleGuard,
      );
      expect(content).not.toMatch(/multi_agent\s*=\s*false/);
      expect(content).not.toMatch(
        /\[features\.multi_agent_v2\][\s\S]*?enabled\s*=\s*false/,
      );
    }
  });

  it("[workflow-state-r2] template workflow.md [workflow-state:planning] mentions artifact gates + required jsonl curation", () => {
    const wf = templateWorkflowMd();
    const match = wf.match(
      /\[workflow-state:planning\]([\s\S]*?)\[\/workflow-state:planning\]/,
    );
    expect(match).toBeTruthy();
    const body = match?.[1] ?? "";
    expect(body).toMatch(/Lightweight: `prd\.md` can be enough/);
    expect(body).toMatch(
      /Complex: finish `prd\.md`, `design\.md`, and `implement\.md`/,
    );
    expect(body).toContain(
      "curate `implement.jsonl` and `check.jsonl` as spec/research manifests before start",
    );
  });

  it("[#292] workflow and brainstorm templates treat seed-only jsonl as not planning-ready", () => {
    const wf = templateWorkflowMd();
    expect(wf).not.toContain("seed-only manifests are tolerated by consumers");
    expect(wf).not.toContain(
      "curated when extra spec or research context is needed",
    );
    expect(wf).toContain(
      'Ready gate: both `implement.jsonl` and `check.jsonl` must contain at least one real `{"file": "...", "reason": "..."}` entry before `task.py start`.',
    );
    expect(wf).toContain(
      "Runtime consumers tolerate missing or seed-only manifests for compatibility, but that tolerance is not a planning-ready state.",
    );
    expect(wf).toContain(
      "`implement.jsonl` and `check.jsonl` each contain at least one real curated entry (seed row does not count)",
    );

    const templateRoot = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "src",
      "templates",
    );
    const brainstormFiles = [
      "common/skills/brainstorm.md",
      "copilot/prompts/brainstorm.prompt.md",
    ];

    for (const relativePath of brainstormFiles) {
      const content = fs.readFileSync(
        path.join(templateRoot, relativePath),
        "utf-8",
      );
      expect(content, relativePath).toContain(
        "Sub-agent-dispatch tasks have real curated entries in both `implement.jsonl` and `check.jsonl`; seed-only manifests are not ready.",
      );
    }
  });

  it("[#320] brainstorm templates require lossless PRD convergence before start", () => {
    const templateRoot = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "src",
      "templates",
    );
    const brainstormFiles = [
      "common/skills/brainstorm.md",
      "copilot/prompts/brainstorm.prompt.md",
    ];

    for (const relativePath of brainstormFiles) {
      const content = fs.readFileSync(
        path.join(templateRoot, relativePath),
        "utf-8",
      );
      expect(content, relativePath).toContain(
        "Run the requirement convergence gate, then the PRD convergence pass.",
      );
      expect(content, relativePath).toContain("## PRD Convergence Pass");
      expect(content, relativePath).toContain(
        "Fold temporary brainstorm sections such as `What I already know`, `Assumptions`, and resolved `Open Questions`",
      );
      expect(content, relativePath).toContain(
        "Preserve every file:line anchor, decision, constraint, requirement ID, and acceptance-criteria mapping.",
      );
      expect(content, relativePath).toContain(
        "no unresolved temporary brainstorm sections, no duplicate facts across sections",
      );
    }
  });

  it("[workflow-state-r3-no_task] template workflow.md [workflow-state:no_task] block is present and well-formed", () => {
    const wf = templateWorkflowMd();
    expect(wf).toMatch(
      /\[workflow-state:no_task\]\s*\n[\s\S]+?\n\s*\[\/workflow-state:no_task\]/,
    );
  });

  it("[fork-triage] routes by scope and checks for existing work before creation", () => {
    const workflow = templateWorkflowMd();
    const triage = workflow.split("### Request Triage")[1] ?? "";
    const section = triage.split("[/workflow-state:no_task]")[0] ?? "";
    const [rules, reminder] = section.split("[workflow-state:no_task]");
    for (const text of [rules, reminder]) {
      expect(text).toMatch(/file count alone/i);
      expect(text).toMatch(/reuse a matching open task[^\n]*otherwise create/i);
      expect(text).toMatch(
        /cross-module[^\n]*architecture[^\n]*data[^\n]*compatibility/i,
      );
    }
  });

  it("[fork-triage] no-task guidance does small tasks directly and creates larger tasks without a consent question", () => {
    const templatesRoot = path.resolve(__dirname, "../src/templates");
    const readTemplate = (rel: string) =>
      fs.readFileSync(path.join(templatesRoot, rel), "utf-8");
    const wf = templateWorkflowMd();
    const noTask =
      /\[workflow-state:no_task\]\s*\n([\s\S]+?)\n\s*\[\/workflow-state:no_task\]/.exec(
        wf,
      )?.[1] ?? "";
    const triage = /### Request Triage\n([\s\S]+?)\n### /.exec(wf)?.[1] ?? "";
    for (const [label, text] of [
      ["no_task block", noTask],
      ["Request Triage", triage],
    ] as const) {
      expect(text, label).toMatch(/small task[^\n]*directly/i);
      expect(text, label).toMatch(/without asking/i);
      expect(text, label).toMatch(/review[^\n]*before `task\.py start`/i);
    }

    const sessionStartSurfaces = [
      "shared-hooks/session-start.py",
      "codex/hooks/session-start.py",
      "copilot/hooks/session-start.py",
      "opencode/lib/session-utils.js",
    ];
    const consentFree = [
      "trellis/workflow.md",
      ...sessionStartSurfaces,
      "common/skills/brainstorm.md",
      "copilot/prompts/brainstorm.prompt.md",
    ];
    for (const rel of consentFree) {
      expect(readTemplate(rel), rel).not.toMatch(
        /task-creation consent|whether this turn should create|whether you may create|whether task creation and planning are allowed|ask the user if you can create/i,
      );
    }
    for (const rel of sessionStartSurfaces) {
      expect(readTemplate(rel), rel).toMatch(
        /NO ACTIVE TASK[\s\S]{0,300}small task[^\n]*directly/i,
      );
    }
  });

  it("[workflow-state-r3-completed] template workflow.md [workflow-state:completed] block is present and well-formed", () => {
    const wf = templateWorkflowMd();
    expect(wf).toMatch(
      /\[workflow-state:completed\]\s*\n[\s\S]+?\n\s*\[\/workflow-state:completed\]/,
    );
  });

  it("[strip-breadcrumb] _strip_breadcrumb_tag_blocks only strips matched STATUS pairs (backreference parity with parser)", () => {
    // Finding 1: the strip regex previously used [A-Za-z0-9_-]+ on both ends,
    // accepting [workflow-state:A]...[/workflow-state:B]. The parser uses \1
    // backreference to require matched STATUS. Tightening the strip regex to
    // use the same backreference closes the contract gap.
    const sessionStartScript = getSharedHookScripts().find(
      (hook) => hook.name === "session-start.py",
    )?.content;
    writeProjectFile(
      path.join(".claude", "hooks", "session-start.py"),
      expectTemplateContent(sessionStartScript, "shared session-start"),
    );

    // Each probe writes a fenced result so newlines in stripped output are
    // preserved; the JS side parses by splitting on the END marker.
    const probe = [
      "import importlib.util, pathlib, json",
      "spec = importlib.util.spec_from_file_location('ss', pathlib.Path('.claude/hooks/session-start.py'))",
      "mod = importlib.util.module_from_spec(spec)",
      "spec.loader.exec_module(mod)",
      "matched = '[workflow-state:planning]\\nbody\\n[/workflow-state:planning]'",
      "mismatched = '[workflow-state:planning]\\nbody\\n[/workflow-state:in_progress]'",
      "nested_orphan = '[workflow-state:planning]\\nbody1\\n[/workflow-state:other]\\ntail\\n[/workflow-state:planning]'",
      "result = {'M': mod._strip_breadcrumb_tag_blocks(matched), 'X': mod._strip_breadcrumb_tag_blocks(mismatched), 'N': mod._strip_breadcrumb_tag_blocks(nested_orphan)}",
      "print(json.dumps(result))",
    ].join("; ");
    const output = execFileSync(pythonCmd, ["-c", probe], {
      cwd: tmpDir,
      encoding: "utf-8",
    });
    const lastLine = output
      .split("\n")
      .filter((l) => l.startsWith("{"))
      .pop();
    const result = JSON.parse(lastLine ?? "{}") as Record<string, string>;

    // Matched pair: stripped (empty string).
    expect(result.M).toBe("");
    // Mismatched pair: NOT stripped — full input preserved.
    expect(result.X).toContain("[workflow-state:planning]");
    expect(result.X).toContain("[/workflow-state:in_progress]");
    // Nested orphan: outer pair matches via \1 backreference and gets
    // stripped as one unit. Either fully stripped or fully preserved —
    // never partial (no dangling [/workflow-state:other] orphan).
    if (result.N !== "") {
      expect(result.N).toContain("[workflow-state:planning]");
      expect(result.N).toContain("[/workflow-state:planning]");
    }
  });

  it("[workflow-v2] get_context.py --mode phase returns compact Phase Index only", () => {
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
    const output = execSync(
      `${pythonCmd} ${JSON.stringify(contextScript)} --mode phase`,
      { cwd: tmpDir, encoding: "utf-8" },
    );

    expect(output).toContain("## Phase Index");
    expect(output).toContain("### Request Triage");
    expect(output).toContain("### Rules");
    expect(output).toContain("### Active Task Routing");
    expect(output).toContain("### Loading Step Detail");
    expect(output).toContain("checks must run before reporting completion");
    expect(output).not.toMatch(/^## Phase 1: Plan/m);
    expect(output).not.toContain("#### 1.1 Requirement exploration");
    expect(output).not.toContain("#### 2.1 Implement");
    // Step-level detail lives behind `--step`; the index stays orientation-only.
    expect(output).not.toContain("### Planning Artifacts");
    expect(output).not.toContain("### Parent / Child Task Trees");
    expect(output).not.toContain("Sub-agent dispatch protocol");
    expect(output).not.toContain("step 3.1 was folded");
    // Maintainer comments around the breadcrumb blocks are not model context.
    expect(output).not.toContain("<!--");
    expect(output).toContain(
      "- 1.3 Configure context `[required · once]` (sub-agent-dispatch platforms only",
    );
    expect(Buffer.byteLength(output, "utf-8")).toBeLessThan(4500);
  });

  it("[workflow-v2] step detail carries content moved out of the Phase Index", () => {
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
    const step = (id: string): string =>
      execSync(
        `${pythonCmd} ${JSON.stringify(contextScript)} --mode phase --step ${id}`,
        { cwd: tmpDir, encoding: "utf-8" },
      );

    const plan = step("1.1");
    expect(plan).toContain("`design.md` — technical design");
    expect(plan).toContain("`implement.md` — execution plan");
    expect(plan).toContain("Parent/child structure is not a dependency system");
    expect(step("2.1")).toContain("Sub-agent dispatch protocol");
  });

  it("[workflow-v2] --mode phase --platform codex (sub-agent mode) filters out generic before-dev routing", () => {
    writeTrellisScripts();
    writeProjectFile(path.join(".trellis", ".developer"), "name=test\n");
    writeProjectFile(
      path.join(".trellis", "workflow.md"),
      templateWorkflowMd(),
    );
    // Codex defaults to inline since 0.5.9; opt into sub-agent dispatch
    // explicitly so the legacy spawn-trellis-implement block surfaces.
    writeConfigYaml("codex:\n  dispatch_mode: sub-agent\n");

    const contextScript = path.join(
      tmpDir,
      ".trellis",
      "scripts",
      "get_context.py",
    );
    const output = execSync(
      `${pythonCmd} ${JSON.stringify(contextScript)} --mode phase --platform codex`,
      { cwd: tmpDir, encoding: "utf-8" },
    );

    expect(output).toContain("trellis-implement");
    expect(output).not.toContain(
      "| About to write code / start implementing | trellis-before-dev |",
    );
    expect(output).not.toContain("before-dev takes under a minute");
  });

  it("[pi] --mode phase --platform pi uses sub-agent routing", () => {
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
    const output = execSync(
      `${pythonCmd} ${JSON.stringify(contextScript)} --mode phase --platform pi`,
      { cwd: tmpDir, encoding: "utf-8" },
    );

    expect(output).toContain("trellis-implement");
    expect(output).toContain("Phase 2.1 release rule");
    expect(output).not.toContain(
      "| About to write code / start implementing | trellis-before-dev |",
    );
    expect(output).not.toContain("before-dev takes under a minute");
  });

  it("[workflow-v2] step 2.1 for Codex describes native hook injection with child-side fallback", () => {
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
    const output = execSync(
      `${pythonCmd} ${JSON.stringify(contextScript)} --mode phase --step 2.1 --platform codex`,
      { cwd: tmpDir, encoding: "utf-8" },
    );

    expect(output).toContain("The platform hook/plugin auto-handles");
    expect(output).toContain(
      "For Codex, `SubagentStart` supplies native context injection",
    );
    expect(output).not.toContain(
      "The pull-based sub-agent definition auto-handles",
    );
    expect(output).not.toContain("Load the `trellis-before-dev` skill");
  });

  it("[pi] step 2.1 describes extension-backed sub-agent context path", () => {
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
    const output = execSync(
      `${pythonCmd} ${JSON.stringify(contextScript)} --mode phase --step 2.1 --platform pi`,
      { cwd: tmpDir, encoding: "utf-8" },
    );

    expect(output).toContain("The platform hook/plugin auto-handles");
    expect(output).toContain("Reads `implement.jsonl`");
    expect(output).not.toContain("The Codex sub-agent definition auto-handles");
    expect(output).not.toContain("Load the `trellis-before-dev` skill");
  });

  it("[workflow-v2] --mode phase --platform kilo keeps trellis-before-dev routing (agent-less path)", () => {
    // Symmetric to the codex filter test: agent-less platforms MUST still
    // see `trellis-before-dev` because they write code in the main session.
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
    const output = execSync(
      `${pythonCmd} ${JSON.stringify(contextScript)} --mode phase --platform kilo`,
      { cwd: tmpDir, encoding: "utf-8" },
    );

    expect(output).toContain("`trellis-before-dev`");
    expect(output).not.toContain("Dispatch the `trellis-implement` sub-agent");
  });

  // ------------------------------------------------------------
  // session-start.py <trellis-workflow> + <guidelines> compact context
  // ------------------------------------------------------------

  it("[workflow-v2] session-start.py <trellis-workflow> block contains compact Phase Index", () => {
    writeTrellisScripts();
    writeProjectFile(path.join(".trellis", ".developer"), "name=test\n");
    writeProjectFile(
      path.join(".trellis", "workflow.md"),
      templateWorkflowMd(),
    );
    writeProjectFile(
      path.join(".claude", "hooks", "session-start.py"),
      expectTemplateContent(claudeSessionStart, "shared session-start"),
    );

    const rawOutput = runPython(
      path.join(".claude", "hooks", "session-start.py"),
    );
    const payload = JSON.parse(rawOutput) as {
      hookSpecificOutput: { additionalContext: string };
    };
    const ctx = payload.hookSpecificOutput.additionalContext;

    const workflowMatch =
      /<trellis-workflow>([\s\S]*?)<\/trellis-workflow>/.exec(ctx);
    if (!workflowMatch) throw new Error("workflow block not found in payload");
    const workflowBlock = workflowMatch[1];

    expect(workflowBlock).toContain("## Phase Index");
    expect(workflowBlock).toContain("### Request Triage");
    expect(workflowBlock).toContain("### Loading Step Detail");
    expect(workflowBlock).not.toContain("### Planning Artifacts");
    expect(workflowBlock).not.toContain("### Parent / Child Task Trees");
    expect(workflowBlock).not.toContain("<!--");
    expect(workflowBlock).not.toMatch(/^## Phase 1: Plan/m);
    expect(workflowBlock).not.toContain("#### 1.1 Requirement exploration");
    // Breadcrumb tag BLOCKS (matched opening + closing pair) excluded — they're
    // consumed by inject-workflow-state.py. Inline `[workflow-state:planning]`
    // mentions in narrative prose are fine; only complete blocks are stripped.
    const tagBlockRe =
      /\[workflow-state:([A-Za-z0-9_-]+)\]\s*\n[\s\S]*?\n\s*\[\/workflow-state:\1\]/;
    expect(tagBlockRe.test(workflowBlock)).toBe(false);
  });

  it("[workflow-v2] session-start.py <guidelines> block lists context order and spec paths", () => {
    writeTrellisScripts();
    writeProjectFile(path.join(".trellis", ".developer"), "name=test\n");
    writeProjectFile(
      path.join(".trellis", "workflow.md"),
      templateWorkflowMd(),
    );
    // Guides are no longer inlined in compact SessionStart.
    writeProjectFile(
      path.join(".trellis", "spec", "guides", "index.md"),
      "# Thinking Guides\n\nGUIDES_INLINE_MARKER\n",
    );
    // Package index — must be paths-only (content should NOT appear)
    writeProjectFile(
      path.join(".trellis", "spec", "cli", "backend", "index.md"),
      "# Backend\n\nBACKEND_INDEX_CONTENT_SHOULD_NOT_APPEAR\n",
    );
    writeProjectFile(
      path.join(".claude", "hooks", "session-start.py"),
      expectTemplateContent(claudeSessionStart, "shared session-start"),
    );

    const rawOutput = runPython(
      path.join(".claude", "hooks", "session-start.py"),
    );
    const payload = JSON.parse(rawOutput) as {
      hookSpecificOutput: { additionalContext: string };
    };
    const ctx = payload.hookSpecificOutput.additionalContext;

    const guidelinesMatch = /<guidelines>([\s\S]*?)<\/guidelines>/.exec(ctx);
    if (!guidelinesMatch)
      throw new Error("guidelines block not found in payload");
    const guidelinesBlock = guidelinesMatch[1];

    expect(guidelinesBlock).toContain("Task context order");
    expect(guidelinesBlock).not.toContain("GUIDES_INLINE_MARKER");
    expect(guidelinesBlock).toContain(".trellis/spec/cli/backend/index.md");
    expect(guidelinesBlock).not.toContain(
      "BACKEND_INDEX_CONTENT_SHOULD_NOT_APPEAR",
    );
    // Pointer to discovery command
    expect(guidelinesBlock).toContain("--mode packages");
  });

  // ------------------------------------------------------------
  // inject-subagent-context.py update_current_phase() removal
  //   Hook must NOT write current_phase back to task.json on spawn.
  // ------------------------------------------------------------

  it("[workflow-v2] inject-subagent-context.py does NOT write current_phase when implement spawns", () => {
    const sharedInject = getSharedHookScripts().find(
      (hook) => hook.name === "inject-subagent-context.py",
    )?.content;

    writeTrellisScripts();
    writeProjectFile(path.join(".trellis", ".developer"), "name=test\n");
    writeProjectFile(path.join(".trellis", "workflow.md"), "# Minimal\n");
    // Session active task WITHOUT current_phase field (post-migration state)
    writeProjectFile(
      path.join(".trellis", ".runtime", "sessions", "claude_phase-a.json"),
      JSON.stringify(
        {
          current_task: ".trellis/tasks/issue-106",
          platform: "claude",
        },
        null,
        2,
      ),
    );
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "task.json"),
      JSON.stringify(
        {
          id: "issue-106",
          title: "Issue 106",
          status: "in_progress",
          package: null,
        },
        null,
        2,
      ),
    );
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "prd.md"),
      "# PRD\n",
    );
    writeProjectFile(
      path.join(".trellis", "tasks", "issue-106", "implement.jsonl"),
      '{"file":"src/example.ts","reason":"spec"}\n',
    );
    writeProjectFile(
      path.join(".claude", "hooks", "inject-subagent-context.py"),
      expectTemplateContent(sharedInject, "shared inject-subagent-context"),
    );

    // Simulate Task tool spawn (Claude-style input)
    const input = JSON.stringify({
      tool_name: "Task",
      tool_input: {
        subagent_type: "trellis-implement",
        prompt: "do work",
      },
      cwd: tmpDir,
      session_id: "phase-a",
    });
    runPython(
      path.join(".claude", "hooks", "inject-subagent-context.py"),
      input,
    );

    // Assert task.json is NOT modified with current_phase
    const taskJson = JSON.parse(
      fs.readFileSync(
        path.join(tmpDir, ".trellis", "tasks", "issue-106", "task.json"),
        "utf-8",
      ),
    ) as Record<string, unknown>;
    expect(taskJson.current_phase).toBeUndefined();
    expect(taskJson.next_action).toBeUndefined();
    // Sanity: other fields intact
    expect(taskJson.status).toBe("in_progress");
  });

  it("[workflow-v2] inject-subagent-context.py source does NOT contain update_current_phase function", () => {
    const sharedInject = getSharedHookScripts().find(
      (hook) => hook.name === "inject-subagent-context.py",
    )?.content;
    expect(sharedInject).toBeTruthy();
    expect(sharedInject).not.toContain("def update_current_phase");
    expect(sharedInject).not.toContain("update_current_phase(");
    // AGENTS_NO_PHASE_UPDATE constant was only used by the removed function
    expect(sharedInject).not.toContain("AGENTS_NO_PHASE_UPDATE");
  });
});
