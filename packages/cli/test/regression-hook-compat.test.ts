import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";
import { getAllHooks as getCodexHooks } from "../src/templates/codex/index.js";
import { getAllHooks as getCopilotHooks } from "../src/templates/copilot/index.js";
import { getSharedHookScripts } from "../src/templates/shared-hooks/index.js";
import {
  collectPlatformTemplates,
  configurePlatform,
} from "../src/configurators/index.js";
import { setWriteMode } from "../src/utils/file-writer.js";

afterEach(() => {
  clearManifestCache();
});

// =============================================================================
// regression: Gemini CLI 0.40.x template compatibility (issue #224)
// =============================================================================

describe("regression: Gemini CLI 0.40.x template compatibility (#224)", () => {
  const __dirname2 = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(__dirname2, "../../..");
  const geminiAgentsDir = path.resolve(
    __dirname2,
    "../src/templates/gemini/agents",
  );

  it("[#224] gemini agent .md files do NOT carry a comma-separated tools line", () => {
    // Gemini CLI 0.40+ Zod schema rejects `tools: a, b, c` with
    // "tools: Expected array, received string". Trellis omits the line so
    // sub-agents inherit parent tools (per research/agent-tools-frontmatter.md).
    for (const entry of fs.readdirSync(geminiAgentsDir)) {
      if (!entry.endsWith(".md")) continue;
      const content = fs.readFileSync(
        path.join(geminiAgentsDir, entry),
        "utf-8",
      );
      const fm = content.split("---\n")[1] ?? "";
      expect(
        fm,
        `gemini/agents/${entry} must NOT include a tools: line — Gemini CLI 0.40+ rejects the comma-separated form`,
      ).not.toMatch(/^tools:/m);
    }
  });

  it("[#224] gemini settings.json uses BeforeAgent (not UserPromptSubmit)", () => {
    const settingsPath = path.resolve(
      repoRoot,
      "packages/cli/src/templates/gemini/settings.json",
    );
    const raw = fs.readFileSync(settingsPath, "utf-8");
    const parsed = JSON.parse(raw) as { hooks?: Record<string, unknown> };
    expect(parsed.hooks).toBeDefined();
    expect(Object.keys(parsed.hooks ?? {})).toContain("BeforeAgent");
    expect(Object.keys(parsed.hooks ?? {})).not.toContain("UserPromptSubmit");
  });

  it("[#224] inject-workflow-state.py emits BeforeAgent for gemini, UserPromptSubmit otherwise", () => {
    const hookPath = path.resolve(
      repoRoot,
      "packages/cli/src/templates/shared-hooks/inject-workflow-state.py",
    );
    const content = fs.readFileSync(hookPath, "utf-8");
    // The platform branch: `"BeforeAgent" if platform == "gemini"`
    expect(content).toContain("platform = _detect_platform(data)");
    expect(content).toMatch(
      /"BeforeAgent"\s+if\s+platform\s*==\s*"gemini"\s+else\s+"UserPromptSubmit"/,
    );
  });

  it("[#224] configurePlatform('gemini') writes shared skills to .agents/skills, NOT .gemini/skills", async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "trellis-gemini-issue224-"),
    );
    try {
      setWriteMode("force");
      await configurePlatform("gemini", tmpDir);
      expect(fs.existsSync(path.join(tmpDir, ".agents", "skills"))).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, ".gemini", "skills"))).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      setWriteMode("ask");
    }
  });

  it("[#224] codex + gemini render byte-identical content for shared `.agents/skills/` files", () => {
    const codexFiles = collectPlatformTemplates("codex");
    const geminiFiles = collectPlatformTemplates("gemini");
    expect(codexFiles).toBeInstanceOf(Map);
    expect(geminiFiles).toBeInstanceOf(Map);
    if (!codexFiles || !geminiFiles) return;

    let overlapCount = 0;
    for (const [filePath, codexContent] of codexFiles) {
      if (!filePath.startsWith(".agents/skills/")) continue;
      const geminiContent = geminiFiles.get(filePath);
      if (geminiContent === undefined) continue;
      overlapCount++;
      expect(
        geminiContent,
        `Codex and Gemini disagree on ${filePath} — last-writer-wins would corrupt the shared skill`,
      ).toBe(codexContent);
    }
    // At least the shared common skills + bundled trellis-meta files must
    // overlap. If this drops to 0 the assertion above is silently passing.
    expect(overlapCount).toBeGreaterThan(0);
  });

  it("[trellis-hooks-env] all hook templates honor TRELLIS_HOOKS=0 / TRELLIS_DISABLE_HOOKS=1", () => {
    // All shipped hook scripts must early-return when the operator sets
    // TRELLIS_HOOKS=0 (or TRELLIS_DISABLE_HOOKS=1), so subprocess wrappers
    // and casual-chat scenarios can disable Trellis injection without
    // editing config or restarting under different settings.
    const sharedHookTargets = [
      "session-start.py",
      "inject-workflow-state.py",
      "inject-subagent-context.py",
      "inject-shell-session-context.py",
    ];
    for (const name of sharedHookTargets) {
      const script = getSharedHookScripts().find(
        (h) => h.name === name,
      )?.content;
      expect(script, `shared-hooks/${name} should exist`).toBeTruthy();
      expect(script).toContain('os.environ.get("TRELLIS_HOOKS") == "0"');
      expect(script).toContain(
        'os.environ.get("TRELLIS_DISABLE_HOOKS") == "1"',
      );
    }

    // Platform-specific Python session-start variants (codex, copilot)
    for (const [label, hooks] of [
      ["codex", getCodexHooks()],
      ["copilot", getCopilotHooks()],
    ] as const) {
      const sessionStart = hooks.find(
        (h) => h.name === "session-start.py",
      )?.content;
      expect(sessionStart, `${label} session-start should exist`).toBeTruthy();
      expect(sessionStart).toContain('os.environ.get("TRELLIS_HOOKS") == "0"');
      expect(sessionStart).toContain(
        'os.environ.get("TRELLIS_DISABLE_HOOKS") == "1"',
      );
    }

    // OpenCode JS plugins (no TS export — read from disk)
    const openCodePluginDir = path.resolve(
      repoRoot,
      "packages/cli/src/templates/opencode/plugins",
    );
    const jsPlugins = [
      "session-start.js",
      "inject-workflow-state.js",
      "inject-subagent-context.js",
    ];
    for (const name of jsPlugins) {
      const content = fs.readFileSync(
        path.join(openCodePluginDir, name),
        "utf-8",
      );
      expect(content).toContain('process.env.TRELLIS_HOOKS === "0"');
      expect(content).toContain('process.env.TRELLIS_DISABLE_HOOKS === "1"');
    }
  });

  it("[#224] needsCodexUpgrade looks for command-as-skill markers, not bare `.agents/skills/` prefix", () => {
    // Regression: with Gemini also writing to `.agents/skills/` (shared common
    // skills only), the legacy-Codex detector previously triggered
    // a false-positive `.codex/` install on every fresh `init --gemini` +
    // `update` cycle. The fix narrows detection to command-as-skill files
    // (`trellis-continue/SKILL.md`, `trellis-finish-work/SKILL.md`) and the
    // update integration suite covers platforms such as ZCode that share
    // `.agents/skills/` but must not trigger the legacy Codex backfill.
    const updateSrc = fs.readFileSync(
      path.resolve(repoRoot, "packages/cli/src/commands/update.ts"),
      "utf-8",
    );
    // Must check for command-as-skill markers, not the bare
    // `.agents/skills/` prefix.
    expect(updateSrc).toMatch(/\.agents\/skills\/trellis-continue\/SKILL\.md/);
    expect(updateSrc).toMatch(
      /\.agents\/skills\/trellis-finish-work\/SKILL\.md/,
    );
    // Must NOT use the broad `startsWith(".agents/skills/")` heuristic
    // inside needsCodexUpgrade — that would re-introduce the false positive.
    const needsCodexUpgradeBody = updateSrc.match(
      /function needsCodexUpgrade\([^)]*\)[^{]*\{([\s\S]*?)\n\}/,
    )?.[1];
    expect(needsCodexUpgradeBody).toBeDefined();
    expect(needsCodexUpgradeBody ?? "").not.toMatch(
      /startsWith\(["']\.agents\/skills\/["']\)/,
    );
  });
});

describe("regression: session-start.py f-string Python <=3.11 compat (0.5.2)", () => {
  // PEP 498 (Python <=3.11) forbids backslashes inside the *expression* part
  // of an f-string. Trellis 0.5.0/0.5.1 shipped session-start hooks with
  //   `f"{drive}:\\{rest.replace('/', '\\')}"`
  // which crashes on parse with `SyntaxError: f-string expression part cannot
  // include a backslash`. PEP 701 (Python 3.12+) lifted this restriction, so
  // the bug only manifests for users on the macOS system Python 3.9 / older
  // Linux distros. The fix moves the `.replace(...)` call to a separate
  // statement before the f-string interpolation.
  //
  // This regression scans the source files (no Python runtime needed) and
  // asserts no f-string contains a backslash inside its `{...}` expression.
  const __dirname2 = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(__dirname2, "../../..");
  const HOOK_FILES = [
    "packages/cli/src/templates/codex/hooks/session-start.py",
    "packages/cli/src/templates/copilot/hooks/session-start.py",
    "packages/cli/src/templates/shared-hooks/session-start.py",
  ];
  // Match an f-string (f"..." or f'...') whose `{...}` body contains a `\`.
  // Backslash inside expression part is illegal under PEP 498.
  const F_STRING_BACKSLASH =
    /f(?:"[^"\n]*\{[^}\n]*\\[^}\n]*\}[^"\n]*"|'[^'\n]*\{[^}\n]*\\[^}\n]*\}[^'\n]*')/;

  for (const rel of HOOK_FILES) {
    it(`${rel} has no backslash inside any f-string expression part`, () => {
      const content = fs.readFileSync(path.join(repoRoot, rel), "utf-8");
      const m = content.match(F_STRING_BACKSLASH);
      expect(
        m,
        `Found f-string with backslash in expression part — Python <=3.11 will fail to parse this file:\n  ${m?.[0] ?? ""}`,
      ).toBeNull();
    });

    it(`${rel} parses cleanly with python3 -m py_compile`, () => {
      // Belt-and-braces: ask the host Python to parse the file. On Python
      // 3.12+ this won't catch the regression (PEP 701 allows it), so the
      // regex test above is the primary gate. On macOS system Python 3.9 or
      // any CI runner with python3 < 3.12 this is a hard catch.
      const r = spawnSync(
        process.platform === "win32" ? "python" : "python3",
        [
          "-c",
          `import ast,sys; ast.parse(open(sys.argv[1], encoding='utf-8').read()); print('OK')`,
          path.join(repoRoot, rel),
        ],
        { encoding: "utf-8" },
      );
      // If python3 is unavailable on the runner, skip silently — the regex
      // assertion above already covers the regression deterministically.
      if (r.error && (r.error as NodeJS.ErrnoException).code === "ENOENT")
        return;
      expect(
        r.status,
        `python3 ast.parse failed for ${rel}:\n${r.stderr ?? ""}`,
      ).toBe(0);
      expect(r.stdout ?? "").toContain("OK");
    });
  }
});

describe("regression: sub-agent context injection fallback (0.5.3)", () => {
  // 0.5.3 hotfix: class-1 platforms (claude / cursor / opencode / kiro /
  // codebuddy / droid) used to rely entirely on PreToolUse hook injection for
  // sub-agent task context. When the hook silently failed (Windows + Claude
  // Code issue #53254 / #25981 / #36156, --continue resume, fork
  // distributions, hooks disabled) sub-agents received the dispatch prompt
  // without prd / spec / jsonl context, with no recovery path.
  //
  // The fix: hook output now begins with a `<!-- trellis-hook-injected -->`
  // marker, and every class-1 trellis-implement / trellis-check definition
  // file carries a Trellis Context Loading Protocol section telling the
  // sub-agent to load context itself when the marker is absent.
  const HOOK_INJECTED_MARKER = "<!-- trellis-hook-injected -->";

  it("inject-subagent-context.py emits the marker for implement / check / finish", () => {
    const hook = getSharedHookScripts().find(
      (h) => h.name === "inject-subagent-context.py",
    );
    expect(hook).toBeDefined();
    const src = hook?.content ?? "";
    // Marker must appear in build_implement_prompt / build_check_prompt /
    // build_finish_prompt (research is intentionally NOT marker'd — it has no
    // task binding).
    expect(src).toContain(HOOK_INJECTED_MARKER);
    // Must appear at least three times (one per implement / check / finish).
    const matches = src.match(/<!--\s*trellis-hook-injected\s*-->/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(3);
  });

  // 6 markdown class-1 platforms × 2 agents = 12 markdown files.
  // Kiro is a JSON file (separate test below).
  const CLASS1_MD_AGENT_FILES: {
    platform: string;
    rel: string;
    agent: "implement" | "check";
  }[] = [
    {
      platform: "claude",
      rel: "packages/cli/src/templates/claude/agents/trellis-implement.md",
      agent: "implement",
    },
    {
      platform: "claude",
      rel: "packages/cli/src/templates/claude/agents/trellis-check.md",
      agent: "check",
    },
    {
      platform: "cursor",
      rel: "packages/cli/src/templates/cursor/agents/trellis-implement.md",
      agent: "implement",
    },
    {
      platform: "cursor",
      rel: "packages/cli/src/templates/cursor/agents/trellis-check.md",
      agent: "check",
    },
    {
      platform: "codebuddy",
      rel: "packages/cli/src/templates/codebuddy/agents/trellis-implement.md",
      agent: "implement",
    },
    {
      platform: "codebuddy",
      rel: "packages/cli/src/templates/codebuddy/agents/trellis-check.md",
      agent: "check",
    },
    {
      platform: "opencode",
      rel: "packages/cli/src/templates/opencode/agents/trellis-implement.md",
      agent: "implement",
    },
    {
      platform: "opencode",
      rel: "packages/cli/src/templates/opencode/agents/trellis-check.md",
      agent: "check",
    },
    {
      platform: "droid",
      rel: "packages/cli/src/templates/droid/droids/trellis-implement.md",
      agent: "implement",
    },
    {
      platform: "droid",
      rel: "packages/cli/src/templates/droid/droids/trellis-check.md",
      agent: "check",
    },
    {
      platform: "zcode",
      rel: "packages/cli/src/templates/zcode/agents/trellis-implement.md",
      agent: "implement",
    },
    {
      platform: "zcode",
      rel: "packages/cli/src/templates/zcode/agents/trellis-check.md",
      agent: "check",
    },
  ];

  const __dirnameFb = path.dirname(fileURLToPath(import.meta.url));
  const repoRootFb = path.resolve(__dirnameFb, "../../..");

  function expectTaskArtifactContract(content: string): void {
    expect(content).toContain("prd.md");
    expect(content).toContain("design.md");
    expect(content).toContain("implement.md");
    expect(content).not.toMatch(/prd\.md`?\s+(?:if present|if exists)/i);
    expect(content).toMatch(/design\.md[^\n.]*(?:if present|if exists)/i);
    expect(content).toMatch(/implement\.md[^\n.]*(?:if present|if exists)/i);
  }

  for (const { platform, rel, agent } of CLASS1_MD_AGENT_FILES) {
    it(`${platform}/${agent} markdown agent file carries marker + fallback protocol`, () => {
      const content = fs.readFileSync(path.join(repoRootFb, rel), "utf-8");
      // 1. References the marker
      expect(content).toContain(HOOK_INJECTED_MARKER);
      // 2. Has the protocol heading
      expect(content).toContain("Trellis Context Loading Protocol");
      // 3. Tells AI how to find the active task path
      expect(content).toContain("Active task:");
      // 4. Tells AI which task files to Read in fallback path
      expectTaskArtifactContract(content);
      const expectedJsonl =
        agent === "implement" ? "implement.jsonl" : "check.jsonl";
      expect(content).toContain(expectedJsonl);
    });
  }

  for (const agent of ["implement", "check"] as const) {
    it(`kiro/${agent} JSON agent carries marker + fallback protocol in prompt`, () => {
      // 0.5.7 (#247): Kiro CLI renamed `instructions` → `prompt` in agent JSON.
      const filePath = path.join(
        repoRootFb,
        `packages/cli/src/templates/kiro/agents/trellis-${agent}.json`,
      );
      const json = JSON.parse(fs.readFileSync(filePath, "utf-8"));
      const prompt: string = json.prompt ?? "";
      expect(prompt).toContain(HOOK_INJECTED_MARKER);
      expect(prompt).toContain("Trellis Context Loading Protocol");
      expect(prompt).toContain("Active task:");
      expectTaskArtifactContract(prompt);
      const expectedJsonl =
        agent === "implement" ? "implement.jsonl" : "check.jsonl";
      expect(prompt).toContain(expectedJsonl);
    });
  }

  const GEMINI_QODER_AGENT_FILES = [
    "packages/cli/src/templates/gemini/agents/trellis-implement.md",
    "packages/cli/src/templates/gemini/agents/trellis-check.md",
    "packages/cli/src/templates/qoder/agents/trellis-implement.md",
    "packages/cli/src/templates/qoder/agents/trellis-check.md",
  ];

  for (const rel of GEMINI_QODER_AGENT_FILES) {
    it(`${rel} references task artifacts`, () => {
      const content = fs.readFileSync(path.join(repoRootFb, rel), "utf-8");
      expectTaskArtifactContract(content);
    });
  }

  for (const agent of ["implement", "check"] as const) {
    it(`pi/${agent} agent references task artifacts`, () => {
      const content = fs.readFileSync(
        path.join(
          repoRootFb,
          `packages/cli/src/templates/pi/agents/trellis-${agent}.md`,
        ),
        "utf-8",
      );
      expectTaskArtifactContract(content);
    });
  }

  it("[issue-247] kiro agent JSON files use Kiro CLI's current schema (prompt / hooks-object)", () => {
    // Kiro CLI rejected Trellis's pre-0.5.7 agent JSON with "invalid agent"
    // because the schema drifted: `instructions` → `prompt`, `tools` field
    // gained a sibling `allowedTools`, and `hooks` switched from an array of
    // `{on, command, timeout_ms}` entries to an object keyed by event name.
    // See https://kiro.dev/docs/cli/custom-agents/configuration-reference.
    for (const agent of ["implement", "check", "research"] as const) {
      const filePath = path.join(
        repoRootFb,
        `packages/cli/src/templates/kiro/agents/trellis-${agent}.json`,
      );
      const data = JSON.parse(fs.readFileSync(filePath, "utf-8")) as {
        prompt?: unknown;
        instructions?: unknown;
        tools?: unknown;
        allowedTools?: unknown;
        hooks?: unknown;
      };

      expect(data.prompt, `${agent}: prompt field present`).toBeTypeOf(
        "string",
      );
      expect(
        data.instructions,
        `${agent}: instructions field removed`,
      ).toBeUndefined();
      expect(Array.isArray(data.tools), `${agent}: tools is array`).toBe(true);
      expect(
        Array.isArray(data.allowedTools),
        `${agent}: allowedTools is array`,
      ).toBe(true);

      // hooks must be an OBJECT keyed by event name, not an array.
      expect(
        data.hooks !== null &&
          typeof data.hooks === "object" &&
          !Array.isArray(data.hooks),
        `${agent}: hooks is object (not array)`,
      ).toBe(true);
    }
  });

  it("workflow.md dispatch protocol covers all platforms (not class-2 only)", () => {
    const workflowPath = path.join(
      repoRootFb,
      "packages/cli/src/templates/trellis/workflow.md",
    );
    const wf = fs.readFileSync(workflowPath, "utf-8");
    // The protocol enforces `Active task: <path>` for ALL sub-agents (no
    // trellis-research carve-out as of 0.5.8 — research sub-agents need the
    // task path to know which `{task_dir}/research/` to write into).
    expect(wf).toContain("Sub-agent dispatch protocol");
    expect(wf).toContain("all platforms");
    expect(wf).toContain("all sub-agents");
    expect(wf).not.toContain("EXCEPT trellis-research");
    expect(wf).toContain("trellis-research");
    expect(wf).toContain("Active task:");
    // Must NOT scope the rule to class-2 only — that was the pre-0.5.3 limit.
    expect(wf).not.toMatch(
      /Sub-agent dispatch protocol \(class-2 platforms[^)]*\)/,
    );
  });
});
