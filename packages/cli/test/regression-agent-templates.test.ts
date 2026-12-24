import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";
import {
  collectPlatformTemplates,
  configurePlatform,
} from "../src/configurators/index.js";
import { setWriteMode } from "../src/utils/file-writer.js";
import { guidesIndexContent } from "../src/templates/markdown/index.js";
import * as markdownExports from "../src/templates/markdown/index.js";

afterEach(() => {
  clearManifestCache();
});

// =============================================================================
// 8. Dead Code / Template Content Regressions
// =============================================================================

// =============================================================================
// S4: Submodule + PR Awareness (beta.1)
// =============================================================================

// submodule awareness in multi_agent scripts tests removed — multi_agent pipeline removed

describe("regression: cross-platform-thinking-guide dead code removed (0.3.1)", () => {
  it("[0.3.1] guidesCrossPlatformThinkingGuideContent is not exported from markdown/index", () => {
    expect(markdownExports).not.toHaveProperty(
      "guidesCrossPlatformThinkingGuideContent",
    );
  });

  it("[0.3.1] guides index.md does not reference cross-platform-thinking-guide", () => {
    expect(guidesIndexContent).not.toContain("cross-platform-thinking-guide");
    expect(guidesIndexContent).not.toContain("Cross-Platform Thinking Guide");
  });
});

// =============================================================================
// Pull-based Class-2 Platforms (0.5)
// =============================================================================

describe("regression: class-2 platforms use pull-based sub-agent context", () => {
  // Class 2: gemini, qoder, copilot — hooks can't reliably inject
  // sub-agent prompts, so sub-agents Read jsonl/prd themselves.
  // implement/check get the pull-based prelude; research does not (it
  // searches the spec tree and has no task-level context dependency).
  const class2 = [
    {
      id: "qoder" as const,
      hooksDir: ".qoder/hooks",
      preludeAgents: [
        ".qoder/agents/trellis-implement.md",
        ".qoder/agents/trellis-check.md",
      ],
      nonPreludeAgents: [".qoder/agents/trellis-research.md"],
    },
    {
      id: "gemini" as const,
      hooksDir: ".gemini/hooks",
      preludeAgents: [
        ".gemini/agents/trellis-implement.md",
        ".gemini/agents/trellis-check.md",
      ],
      nonPreludeAgents: [".gemini/agents/trellis-research.md"],
    },
    {
      id: "copilot" as const,
      hooksDir: ".github/copilot/hooks",
      preludeAgents: [
        ".github/agents/trellis-implement.agent.md",
        ".github/agents/trellis-check.agent.md",
      ],
      nonPreludeAgents: [".github/agents/trellis-research.agent.md"],
    },
  ];

  for (const { id, hooksDir, preludeAgents, nonPreludeAgents } of class2) {
    describe(`[${id}]`, () => {
      let tmpDir: string;

      beforeEach(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `trellis-c2-${id}-`));
        setWriteMode("force");
        await configurePlatform(id, tmpDir);
      });

      afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      });

      it("installs the dispatch gate alongside pull-based agents", () => {
        const hooks = fs.readdirSync(path.join(tmpDir, hooksDir));
        expect(hooks).toContain("inject-subagent-context.py");
      });

      it("implement/check definitions contain pull-based prelude", () => {
        for (const file of preludeAgents) {
          const content = fs.readFileSync(path.join(tmpDir, file), "utf-8");
          expect(content).toContain("Required: Load Trellis Context First");
          expect(content).toContain("task.py current --source");
        }
      });

      it("[beta.21] prelude is injected exactly once, not duplicated", () => {
        // The codex toml source templates once carried an inline prelude that
        // predated the code-injected prelude (injectPullBasedPreludeToml). The
        // generated agent then contained the block twice. Source templates must
        // stay prelude-free so the injector is the single source.
        for (const file of preludeAgents) {
          const content = fs.readFileSync(path.join(tmpDir, file), "utf-8");
          const occurrences =
            content.split("Required: Load Trellis Context First").length - 1;
          expect(occurrences, `${file} should have exactly one prelude`).toBe(
            1,
          );
        }
      });

      it("[issue-225] prelude tells sub-agent to look for `Active task:` line in dispatch prompt first", () => {
        for (const file of preludeAgents) {
          const content = fs.readFileSync(path.join(tmpDir, file), "utf-8");
          expect(content).toContain("Active task:");
          expect(content).toContain("dispatch prompt");
        }
      });

      it("research definition does NOT contain pull-based prelude", () => {
        // research is orthogonal: it searches .trellis/spec/ and doesn't
        // depend on an active task. Prelude would make it fail when Phase 1.2
        // runs before planning-time jsonl curation.
        for (const file of nonPreludeAgents) {
          const content = fs.readFileSync(path.join(tmpDir, file), "utf-8");
          expect(content).not.toContain("Required: Load Trellis Context First");
        }
      });

      it("registers the dispatch gate on submit and before tool use", () => {
        const configPaths = [
          ".qoder/settings.json",
          ".gemini/settings.json",
          ".github/copilot/hooks.json",
          ".github/hooks/trellis.json",
        ];
        for (const p of configPaths) {
          const full = path.join(tmpDir, p);
          if (fs.existsSync(full)) {
            const txt = fs.readFileSync(full, "utf-8");
            const events = JSON.parse(txt).hooks;
            for (const event of id === "gemini"
              ? ["BeforeAgent", "BeforeTool"]
              : id === "copilot"
                ? ["userPromptSubmitted", "preToolUse"]
                : ["UserPromptSubmit", "PreToolUse"]) {
              expect(JSON.stringify(events[event])).toContain(
                "inject-subagent-context.py",
              );
            }
          }
        }
      });
    });
  }
});

// =============================================================================
// Native Codex SubagentStart Context Delivery (0.6)
// =============================================================================

describe("regression: Codex uses native SubagentStart context delivery", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-codex-native-"));
    setWriteMode("force");
    await configurePlatform("codex", tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("installs the native context hook and preserves the main-session workflow hook", () => {
    const hooks = fs.readdirSync(path.join(tmpDir, ".codex", "hooks"));
    expect(hooks).toContain("inject-subagent-context.py");
    expect(hooks).toContain("inject-workflow-state.py");

    const config = JSON.parse(
      fs.readFileSync(path.join(tmpDir, ".codex", "hooks.json"), "utf-8"),
    ) as {
      hooks: {
        UserPromptSubmit?: unknown[];
        SubagentStart?: {
          matcher?: string;
          hooks?: { command?: string }[];
        }[];
      };
    };
    const subagentStart = config.hooks.SubagentStart?.[0];

    expect(config.hooks.UserPromptSubmit).toBeDefined();
    expect(subagentStart?.matcher).toBe(
      "^(?:trellis-implement|trellis-check|trellis-research)$",
    );
    expect(subagentStart?.hooks?.[0]?.command).toContain(
      ".codex/hooks/inject-subagent-context.py",
    );
  });

  it("uses marker-gated role profiles rather than the old unconditional pull prelude", () => {
    for (const role of ["implement", "check", "research"] as const) {
      const content = fs.readFileSync(
        path.join(tmpDir, ".codex", "agents", `trellis-${role}.toml`),
        "utf-8",
      );
      expect(content).toContain("<!-- trellis-hook-injected -->");
      expect(content).toContain("Active task:");
      expect(content).not.toContain("Required: Load Trellis Context First");
    }
  });
});

describe("regression: copilot agents use YAML tools frontmatter", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-copilot-tools-"));
    setWriteMode("force");
    await configurePlatform("copilot", tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("writes Copilot agent tools as YAML lists", () => {
    // implement / check agents intentionally do NOT declare any MCP tools in
    // their source `tools:` list — explicit `mcp__exa__*` names silent-skip
    // the agent on Claude Code when the Exa MCP server is not configured
    // (#302). Copilot's transformer therefore emits only the local-tool
    // equivalents.
    const content = fs.readFileSync(
      path.join(tmpDir, ".github/agents/trellis-implement.agent.md"),
      "utf-8",
    );
    const frontmatter = content.split("---\n")[1] ?? "";

    expect(frontmatter).toContain(
      "tools:\n  - read\n  - edit\n  - execute\n  - search",
    );
    expect(frontmatter).not.toContain("  - web");
    expect(frontmatter).not.toContain("  - exa/*");
    expect(frontmatter).not.toContain(
      "tools: Read, Write, Edit, Bash, Glob, Grep",
    );
  });

  it("maps research agent MCP tools to Copilot tool names", () => {
    // research is the one agent that legitimately needs external search.
    // Its source uses the wildcard `mcp__*` (avoids the explicit-name
    // silent-skip, opts into any MCP the user has configured) and the
    // Copilot transformer maps that wildcard to the full set of supported
    // Copilot MCP tool equivalents.
    const content = fs.readFileSync(
      path.join(tmpDir, ".github/agents/trellis-research.agent.md"),
      "utf-8",
    );
    const frontmatter = content.split("---\n")[1] ?? "";

    expect(frontmatter).toContain("tools:\n  - read");
    expect(frontmatter).toContain("  - edit");
    expect(frontmatter).toContain("  - search");
    expect(frontmatter).toContain("  - execute");
    expect(frontmatter).toContain("  - web");
    expect(frontmatter).toContain("  - exa/*");
    expect(frontmatter).toContain("  - chrome-devtools/*");
    expect(frontmatter).not.toContain("mcp__exa__");
    expect(frontmatter).not.toContain("mcp__chrome-devtools__*");
    expect(frontmatter).not.toContain("mcp__*");
    expect(frontmatter).not.toContain("Skill");
  });

  it("collectPlatformTemplates matches written Copilot agent output", () => {
    const templates = collectPlatformTemplates("copilot");
    expect(templates).toBeInstanceOf(Map);

    const generated = fs.readFileSync(
      path.join(tmpDir, ".github/agents/trellis-check.agent.md"),
      "utf-8",
    );
    expect(templates?.get(".github/agents/trellis-check.agent.md")).toBe(
      generated,
    );
  });
});

describe("regression: pi uses TypeScript extension assets instead of Python hooks", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-pi-"));
    setWriteMode("force");
    await configurePlatform("pi", tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("installs only the shared spec-injection hook as Python under .pi", () => {
    // Session start, workflow state and sub-agent context stay in the
    // TypeScript extension. The one Python file is the path-scoped spec
    // injector shared with OpenCode, so matching rules have a single source.
    const templates = collectPlatformTemplates("pi");
    expect(templates).toBeInstanceOf(Map);
    const keys = [...(templates ?? new Map()).keys()];
    expect(keys.filter((key) => key.endsWith(".py"))).toEqual([
      ".pi/extensions/trellis/hooks/inject-spec-context.py",
    ]);
    expect(
      fs.readdirSync(path.join(tmpDir, ".pi/extensions/trellis/hooks")),
    ).toEqual(["inject-spec-context.py"]);
  });

  it("installs a subagent-capable extension and pull-based agent context", () => {
    const extension = fs.readFileSync(
      path.join(tmpDir, ".pi", "extensions", "trellis", "index.ts"),
      "utf-8",
    );
    expect(extension).toContain('name: "trellis_subagent"');
    expect(extension).toContain('pi.on?.("before_agent_start"');
    expect(extension).toContain('pi.on?.("tool_call"');

    for (const agent of ["trellis-implement.md", "trellis-check.md"]) {
      const content = fs.readFileSync(
        path.join(tmpDir, ".pi", "agents", agent),
        "utf-8",
      );
      expect(content).toContain("Required: Load Trellis Context First");
      expect(content).toContain("task.py current --source");
    }
  });
});

// =============================================================================
// Research agent must persist findings (0.5)
// =============================================================================

describe("regression: research agent persists findings to task dir", () => {
  // Every platform's research agent must:
  //   1. Have a Write tool (or platform equivalent) — otherwise it cannot
  //      fulfill workflow.md step 1.2 "调研产出必须写入文件".
  //   2. Explicitly tell the agent to write under {TASK_DIR}/research/.
  //   3. NOT have "Modify any files" as a blanket forbidden rule (that
  //      contradicts the persist requirement).
  //
  // Before 0.5, research agents were read-only and only emitted chat
  // replies, which got compacted away.
  const markdownPlatforms = [
    "packages/cli/src/templates/claude/agents/trellis-research.md",
    "packages/cli/src/templates/cursor/agents/trellis-research.md",
    "packages/cli/src/templates/qoder/agents/trellis-research.md",
    "packages/cli/src/templates/codebuddy/agents/trellis-research.md",
    "packages/cli/src/templates/droid/droids/trellis-research.md",
  ];

  const __dirname2 = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(__dirname2, "../../..");

  for (const rel of markdownPlatforms) {
    it(`[${rel}] has Write tool and persist instruction`, () => {
      const content = fs.readFileSync(path.join(repoRoot, rel), "utf-8");
      // Frontmatter tool list must include Write (capitalized form)
      const fm = content.split("---\n")[1] ?? "";
      expect(fm).toMatch(/tools:\s*[^\n]*\bWrite\b/);
      // Body must reference persist target
      expect(content).toContain("{TASK_DIR}/research/");
      expect(content).toMatch(/PERSIST|[Pp]ersist/);
      // Must not have blanket "Modify any files" forbidden rule
      expect(content).not.toMatch(/^- Modify any files\s*$/m);
    });
  }

  // Gemini CLI 0.40+ rejects the comma-separated `tools:` line that other
  // platforms accept (Zod expects an array or omission). Trellis omits the
  // line entirely so the sub-agent inherits parent tools — see issue #224
  // and research/agent-tools-frontmatter.md. The persist contract still
  // applies (body references {TASK_DIR}/research/ and the PERSIST keyword).
  it("[packages/cli/src/templates/gemini/agents/trellis-research.md] omits tools line + has persist instruction", () => {
    const rel = "packages/cli/src/templates/gemini/agents/trellis-research.md";
    const content = fs.readFileSync(path.join(repoRoot, rel), "utf-8");
    const fm = content.split("---\n")[1] ?? "";
    expect(fm).not.toMatch(/^tools:/m);
    expect(content).toContain("{TASK_DIR}/research/");
    expect(content).toMatch(/PERSIST|[Pp]ersist/);
    expect(content).not.toMatch(/^- Modify any files\s*$/m);
  });

  it("codex research.toml uses workspace-write sandbox and persist instruction", () => {
    const content = fs.readFileSync(
      path.join(
        repoRoot,
        "packages/cli/src/templates/codex/agents/trellis-research.toml",
      ),
      "utf-8",
    );
    expect(content).toMatch(/sandbox_mode\s*=\s*"workspace-write"/);
    expect(content).toContain("{TASK_DIR}/research/");
    expect(content).toMatch(/persist|Persist/);
  });

  it("kiro research.json includes write tool and persist instruction", () => {
    const content = fs.readFileSync(
      path.join(
        repoRoot,
        "packages/cli/src/templates/kiro/agents/trellis-research.json",
      ),
      "utf-8",
    );
    const data = JSON.parse(content) as {
      tools: string[];
      prompt: string;
    };
    expect(data.tools).toContain("write");
    expect(data.prompt).toContain("{TASK_DIR}/research/");
    expect(data.prompt).toMatch(/PERSIST|persist/);
  });

  it("opencode research.md grants write/edit permission and has persist instruction", () => {
    const content = fs.readFileSync(
      path.join(
        repoRoot,
        "packages/cli/src/templates/opencode/agents/trellis-research.md",
      ),
      "utf-8",
    );
    const fm = content.split("---\n")[1] ?? "";
    // OpenCode uses YAML permission block, not Claude-style `tools:` list
    expect(fm).toMatch(/^\s*write:\s*allow\s*$/m);
    expect(fm).toMatch(/^\s*edit:\s*allow\s*$/m);
    // Body must reference persist target and PERSIST keyword
    expect(content).toContain("{TASK_DIR}/research/");
    expect(content).toMatch(/PERSIST|[Pp]ersist/);
    // Must not have blanket "Modify any files" forbidden rule (the pre-fix
    // body's central failure)
    expect(content).not.toMatch(/^- Modify any files\s*$/m);
  });
});

describe("regression: templates/markdown/spec contains only .md.txt files (0.5.0-beta.9)", () => {
  // Invariant: packages/cli/src/templates/markdown/spec/ is for user-facing
  // placeholder templates only — markdown/index.ts reads .md.txt via
  // readLocalTemplate, so bare .md files there are orphans (ship to dist as
  // dead weight, never land on user disks). Documented in
  // .trellis/spec/cli/backend/directory-structure.md "Don't: Leak dogfood
  // spec into templates/markdown/spec/". Captured while cleaning up ~2-year-old
  // leakage in task 04-21-task-schema-unify.
  it("every file under templates/markdown/spec ends in .md.txt", () => {
    function walk(dir: string): string[] {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (entry.isFile()) out.push(full);
      }
      return out;
    }
    const __dirname3 = path.dirname(fileURLToPath(import.meta.url));
    const repoRoot = path.resolve(__dirname3, "../../..");
    const specRoot = path.join(
      repoRoot,
      "packages/cli/src/templates/markdown/spec",
    );
    const files = walk(specRoot);
    const orphans = files.filter((f) => !f.endsWith(".md.txt"));
    expect(
      orphans,
      `Orphan non-.md.txt files in templates/markdown/spec/: ${orphans.join(", ")}`,
    ).toEqual([]);
  });
});

describe("regression: opencode plugin files have only export default (#212)", () => {
  // OpenCode 1.2.x plugin loader iterates `Object.entries(mod)` and invokes
  // every export as a plugin factory. Named exports alongside the default get
  // called with wrong args, the loader aborts, and the default factory
  // silently never runs — no error surfaces to stderr or to the plugin's own
  // debug log. dc2bea3 fixed session-start.js by extracting named exports to
  // lib/session-utils.js. This test prevents regression: any future named
  // export added directly to a `.opencode/plugins/*.js` file would silently
  // break that plugin's hooks on user machines.
  const __dirname2 = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(__dirname2, "../../..");
  const pluginsDir = path.join(
    repoRoot,
    "packages/cli/src/templates/opencode/plugins",
  );
  const pluginFiles = fs
    .readdirSync(pluginsDir)
    .filter((f) => f.endsWith(".js"));

  for (const file of pluginFiles) {
    it(`${file} has exactly one export, and it is 'export default'`, () => {
      const content = fs.readFileSync(path.join(pluginsDir, file), "utf-8");
      const exportLines = content
        .split("\n")
        .filter((l) => /^export\s/.test(l));
      expect(
        exportLines,
        `${file} must have exactly one top-level export (got ${exportLines.length}). ` +
          `Move helper functions/constants to ../lib/ — opencode loader treats every export as a plugin factory.`,
      ).toHaveLength(1);
      expect(exportLines[0]).toMatch(/^export\s+default\s/);
    });
  }
});
