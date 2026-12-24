import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";
import { AI_TOOLS } from "../src/types/ai-tools.js";
import { getAllAgents as getClaudeAgents } from "../src/templates/claude/index.js";
import { getSharedHookScripts } from "../src/templates/shared-hooks/index.js";
import {
  getCommandTemplates,
  getSkillTemplates,
} from "../src/templates/common/index.js";
import {
  commonCliAdapter,
  commonConfig,
  getAllScripts,
} from "../src/templates/trellis/index.js";
import { PLATFORM_IDS } from "../src/configurators/index.js";

afterEach(() => {
  clearManifestCache();
});

describe("regression: backslash in markdown templates (beta.12)", () => {
  it("[beta.12] Common command/skill templates do not contain problematic backslash sequences", () => {
    const templates = [...getCommandTemplates(), ...getSkillTemplates()];
    for (const tmpl of templates) {
      expect(tmpl.content).not.toContain("\\--");
      expect(tmpl.content).not.toContain("\\->");
    }
  });

  it("[beta.12] Claude agent templates do not contain problematic backslash sequences", () => {
    const agents = getClaudeAgents();
    for (const agent of agents) {
      expect(agent.content).not.toContain("\\--");
      expect(agent.content).not.toContain("\\->");
    }
  });

  it("[beta.12] Shared hook templates do not contain problematic backslash sequences", () => {
    const hooks = getSharedHookScripts();
    for (const hook of hooks) {
      expect(hook.content).not.toContain("\\--");
      expect(hook.content).not.toContain("\\->");
    }
  });
});

// =============================================================================
// 5. Platform Registry Regressions
// =============================================================================

describe("regression: platform additions (beta.9, beta.13, beta.16)", () => {
  it("[beta.9] OpenCode platform is registered", () => {
    expect(AI_TOOLS).toHaveProperty("opencode");
    expect(AI_TOOLS.opencode.configDir).toBe(".opencode");
  });

  it("[beta.13] Cursor platform is registered", () => {
    expect(AI_TOOLS).toHaveProperty("cursor");
    expect(AI_TOOLS.cursor.configDir).toBe(".cursor");
  });

  it("[codex] Codex platform is registered", () => {
    expect(AI_TOOLS).toHaveProperty("codex");
    expect(AI_TOOLS.codex.configDir).toBe(".codex");
    expect(AI_TOOLS.codex.supportsAgentSkills).toBe(true);
  });

  it("[kiro] Kiro platform is registered", () => {
    expect(AI_TOOLS).toHaveProperty("kiro");
    expect(AI_TOOLS.kiro.configDir).toBe(".kiro/skills");
  });

  it("[gemini] Gemini CLI platform is registered", () => {
    expect(AI_TOOLS).toHaveProperty("gemini");
    expect(AI_TOOLS.gemini.configDir).toBe(".gemini");
  });

  it("[antigravity] Antigravity platform is registered", () => {
    expect(AI_TOOLS).toHaveProperty("antigravity");
    expect(AI_TOOLS.antigravity.configDir).toBe(".agent/workflows");
  });

  it("[devin] Devin platform is registered (formerly Windsurf)", () => {
    expect(AI_TOOLS).toHaveProperty("devin");
    expect(AI_TOOLS.devin.configDir).toBe(".devin/workflows");
    expect(AI_TOOLS.devin.name).toBe("Devin");
    // Windsurf was renamed to Devin — the old key must be gone.
    expect(AI_TOOLS).not.toHaveProperty("windsurf");
  });

  it("[qoder] Qoder platform is registered", () => {
    expect(AI_TOOLS).toHaveProperty("qoder");
    expect(AI_TOOLS.qoder.configDir).toBe(".qoder");
  });

  it("[codebuddy] CodeBuddy platform is registered", () => {
    expect(AI_TOOLS).toHaveProperty("codebuddy");
    expect(AI_TOOLS.codebuddy.configDir).toBe(".codebuddy");
  });

  it("[copilot] Copilot platform is registered", () => {
    expect(AI_TOOLS).toHaveProperty("copilot");
    expect(AI_TOOLS.copilot.configDir).toBe(".github/copilot");
  });

  it("[droid] Factory Droid platform is registered", () => {
    expect(AI_TOOLS).toHaveProperty("droid");
    expect(AI_TOOLS.droid.configDir).toBe(".factory");
    expect(AI_TOOLS.droid.cliFlag).toBe("droid");
  });

  it("[pi] Pi Agent platform is registered", () => {
    expect(AI_TOOLS).toHaveProperty("pi");
    expect(AI_TOOLS.pi.configDir).toBe(".pi");
    expect(AI_TOOLS.pi.cliFlag).toBe("pi");
    expect(AI_TOOLS.pi.hasPythonHooks).toBe(false);
    expect(AI_TOOLS.pi.templateContext.agentCapable).toBe(true);
    expect(AI_TOOLS.pi.templateContext.hasHooks).toBe(true);
  });

  it("[zcode] ZCode platform is registered with hook support", () => {
    // ZCode 3.x ships a workspace hook config (.zcode/config.json,
    // SessionStart + UserPromptSubmit + PreToolUse) reusing the shared Python
    // hook scripts. It is class-1 for sub-agent context because PreToolUse
    // Agent/Task can mutate the sub-agent prompt.
    expect(AI_TOOLS).toHaveProperty("zcode");
    expect(AI_TOOLS.zcode.configDir).toBe(".zcode");
    expect(AI_TOOLS.zcode.cliFlag).toBe("zcode");
    expect(AI_TOOLS.zcode.hasPythonHooks).toBe(true);
    expect(AI_TOOLS.zcode.templateContext.agentCapable).toBe(true);
    expect(AI_TOOLS.zcode.templateContext.hasHooks).toBe(true);
    // .zcode/hooks is now a managed path (written by configureZcode).
    expect(AI_TOOLS.zcode.extraManagedPaths).toContain(".zcode/hooks");
  });

  it("[omp] Oh My Pi platform is registered", () => {
    expect(AI_TOOLS).toHaveProperty("omp");
    expect(AI_TOOLS.omp.configDir).toBe(".omp");
    expect(AI_TOOLS.omp.cliFlag).toBe("omp");
    expect(AI_TOOLS.omp.hasPythonHooks).toBe(false);
    expect(AI_TOOLS.omp.templateContext.agentCapable).toBe(true);
    expect(AI_TOOLS.omp.templateContext.hasHooks).toBe(true);
  });

  it("[grok] Grok Build platform is registered as pull-based class-2", () => {
    expect(AI_TOOLS).toHaveProperty("grok");
    expect(AI_TOOLS.grok.configDir).toBe(".grok");
    expect(AI_TOOLS.grok.cliFlag).toBe("grok");
    expect(AI_TOOLS.grok.hasPythonHooks).toBe(false);
    expect(AI_TOOLS.grok.templateContext.agentCapable).toBe(true);
    expect(AI_TOOLS.grok.templateContext.hasHooks).toBe(false);
    expect(AI_TOOLS.grok.templateContext.cmdRefPrefix).toBe("/trellis-");
  });

  it("[kimi] Kimi Code platform is registered as pull-based class-2", () => {
    expect(AI_TOOLS).toHaveProperty("kimi");
    expect(AI_TOOLS.kimi.name).toBe("Kimi Code");
    expect(AI_TOOLS.kimi.configDir).toBe(".kimi-code");
    expect(AI_TOOLS.kimi.cliFlag).toBe("kimi");
    expect(AI_TOOLS.kimi.supportsAgentSkills).toBe(true);
    expect(AI_TOOLS.kimi.hasPythonHooks).toBe(false);
    expect(AI_TOOLS.kimi.templateContext.agentCapable).toBe(true);
    expect(AI_TOOLS.kimi.templateContext.hasHooks).toBe(false);
    expect(AI_TOOLS.kimi.templateContext.cmdRefPrefix).toBe("/skill:trellis-");
  });

  it("[beta.9] all platforms have consistent required fields", () => {
    for (const id of PLATFORM_IDS) {
      const tool = AI_TOOLS[id];
      expect(tool.name.length).toBeGreaterThan(0);
      expect(tool.configDir.startsWith(".")).toBe(true);
      expect(tool.cliFlag.length).toBeGreaterThan(0);
      expect(Array.isArray(tool.templateDirs)).toBe(true);
      expect(tool.templateDirs).toContain("common");
      expect(typeof tool.defaultChecked).toBe("boolean");
      expect(typeof tool.hasPythonHooks).toBe("boolean");
    }
  });
});

describe("regression: cli_adapter platform support (beta.9, beta.13, beta.16)", () => {
  it("[beta.9] cli_adapter.py supports opencode platform", () => {
    expect(commonCliAdapter).toContain('"opencode"');
    expect(commonCliAdapter).toContain(".opencode");
  });

  it("[beta.13] cli_adapter.py supports cursor platform", () => {
    expect(commonCliAdapter).toContain('"cursor"');
    expect(commonCliAdapter).toContain(".cursor");
  });

  it("[codex] cli_adapter.py supports codex platform", () => {
    expect(commonCliAdapter).toContain('"codex"');
    expect(commonCliAdapter).toContain(".agents");
    expect(commonCliAdapter).toContain(".codex");
  });

  it("[kiro] cli_adapter.py supports kiro platform", () => {
    expect(commonCliAdapter).toContain('"kiro"');
    expect(commonCliAdapter).toContain(".kiro");
  });

  it("[gemini] cli_adapter.py supports gemini platform", () => {
    expect(commonCliAdapter).toContain('"gemini"');
    expect(commonCliAdapter).toContain(".gemini");
  });

  it("[antigravity] cli_adapter.py supports antigravity platform", () => {
    expect(commonCliAdapter).toContain('"antigravity"');
    expect(commonCliAdapter).toContain(".agent");
  });

  it("[devin] cli_adapter.py supports devin platform (formerly windsurf)", () => {
    expect(commonCliAdapter).toContain('"devin"');
    expect(commonCliAdapter).toContain(".devin");
    // Legacy .windsurf/ is still recognized for back-compat detection.
    expect(commonCliAdapter).toContain(".windsurf");
  });

  it("[qoder] cli_adapter.py supports qoder platform", () => {
    expect(commonCliAdapter).toContain('"qoder"');
    expect(commonCliAdapter).toContain(".qoder");
  });

  it("[codebuddy] cli_adapter.py supports codebuddy platform", () => {
    expect(commonCliAdapter).toContain('"codebuddy"');
    expect(commonCliAdapter).toContain(".codebuddy");
  });

  it("[copilot] cli_adapter.py supports copilot platform", () => {
    expect(commonCliAdapter).toContain('"copilot"');
    expect(commonCliAdapter).toContain(".github/copilot");
  });

  it("[droid] cli_adapter.py supports droid platform", () => {
    expect(commonCliAdapter).toContain('"droid"');
    expect(commonCliAdapter).toContain(".factory");
  });

  it("[pi] cli_adapter.py supports pi platform", () => {
    expect(commonCliAdapter).toContain('"pi"');
    expect(commonCliAdapter).toContain(".pi");
    expect(commonCliAdapter).toContain('cmd = ["pi", "-p", prompt]');
    expect(commonCliAdapter).toContain('return ["pi", "-c", session_id]');
    expect(commonCliAdapter).toContain(
      'return f".pi/prompts/trellis-{name}.md"',
    );
  });

  it("[omp] cli_adapter.py supports omp platform", () => {
    expect(commonCliAdapter).toContain('"omp"');
    expect(commonCliAdapter).toContain(".omp");
  });

  it("[grok] cli_adapter.py supports grok platform", () => {
    expect(commonCliAdapter).toContain('"grok"');
    expect(commonCliAdapter).toContain(".grok");
    // omp and grok share one branch for the trellis-command path (see the
    // Python-execution test above for the resolved ".grok/commands/..." path).
    expect(commonCliAdapter).toContain(
      'elif self.platform in ("omp", "grok"):',
    );
    expect(commonCliAdapter).toContain(
      'cmd = ["grok", "-p", prompt, "--yolo"]',
    );
  });

  it("[kimi] cli_adapter.py supports kimi platform", () => {
    expect(commonCliAdapter).toContain('"kimi"');
    expect(commonCliAdapter).toContain(".kimi-code");
    expect(commonCliAdapter).toContain(
      'cmd = ["kimi", "-p", prompt, "--yolo"]',
    );
    expect(commonCliAdapter).toContain(
      'return ["kimi", "--session", session_id]',
    );
    expect(commonCliAdapter).toContain(
      'return f".kimi-code/skills/trellis-{name}/SKILL.md"',
    );
  });

  it("[droid] cli_adapter.py treats droid as commands-only (no CLI run/resume yet)", () => {
    expect(commonCliAdapter).toContain(
      "Factory Droid CLI agent run is not yet supported.",
    );
    expect(commonCliAdapter).toContain(
      "Factory Droid CLI resume is not yet supported.",
    );
    expect(commonCliAdapter).toContain('elif self.platform == "droid":');
    expect(commonCliAdapter).toContain('return "droid"');
    expect(commonCliAdapter).toContain(
      'return f".factory/commands/trellis/{name}.md"',
    );
  });

  it("[droid] cli_adapter.py has explicit droid branches in all key methods", () => {
    expect(commonCliAdapter).toMatch(
      /def get_trellis_command_path[\s\S]*?elif self\.platform == "droid":[\s\S]*?\.factory\/commands\/trellis\//,
    );
    expect(commonCliAdapter).toMatch(
      /def get_non_interactive_env[\s\S]*?elif self\.platform == "droid":[\s\S]*?return \{\}/,
    );
    expect(commonCliAdapter).toMatch(
      /def build_run_command[\s\S]*?elif self\.platform == "droid":[\s\S]*?CLI agent run is not yet supported/,
    );
    expect(commonCliAdapter).toMatch(
      /def build_resume_command[\s\S]*?elif self\.platform == "droid":[\s\S]*?CLI resume is not yet supported/,
    );
    expect(commonCliAdapter).toMatch(
      /def cli_name[\s\S]*?elif self\.platform == "droid":[\s\S]*?return "droid"/,
    );
  });

  it("[droid] cli_adapter.py detect_platform handles .factory directory", () => {
    expect(commonCliAdapter).toContain('return "droid"');
    expect(commonCliAdapter).toMatch(
      /detect_platform[\s\S]*?\.factory[\s\S]*?return "droid"/,
    );
  });

  it("[beta.9] cli_adapter.py has detect_platform function", () => {
    expect(commonCliAdapter).toContain("def detect_platform");
  });

  // Regression for 04-22-migrate-flow-bugs Bug A: codex/kiro branches of
  // get_trellis_command_path were missing the `trellis-` prefix that
  // 0.5.0-beta.0 introduced via 60+ rename manifest entries. Without the
  // prefix, any caller that built skill paths via get_trellis_command_path
  // (add-context, check agent prelude, etc.) would produce paths that don't
  // resolve to any real skill file.
  it("[migrate-flow-bugs] get_trellis_command_path codex branch uses trellis- prefix", () => {
    expect(commonCliAdapter).toMatch(
      /def get_trellis_command_path[\s\S]*?elif self\.platform == "codex":[\s\S]*?return f"\.agents\/skills\/trellis-\{name\}\/SKILL\.md"/,
    );
    expect(commonCliAdapter).not.toMatch(
      /def get_trellis_command_path[\s\S]*?elif self\.platform == "codex":[\s\S]*?return f"\.agents\/skills\/\{name\}\/SKILL\.md"/,
    );
  });

  it("[migrate-flow-bugs] get_trellis_command_path kiro branch uses trellis- prefix", () => {
    expect(commonCliAdapter).toMatch(
      /def get_trellis_command_path[\s\S]*?elif self\.platform == "kiro":[\s\S]*?return f"\.kiro\/skills\/trellis-\{name\}\/SKILL\.md"/,
    );
    expect(commonCliAdapter).not.toMatch(
      /def get_trellis_command_path[\s\S]*?elif self\.platform == "kiro":[\s\S]*?return f"\.kiro\/skills\/\{name\}\/SKILL\.md"/,
    );
  });

  // Regression for 04-22-migrate-flow-bugs Bug B: .agents/skills/ is a shared
  // layer (Codex writes, Amp/Cline consume via agentskills.io standard) — not
  // a single-platform config dir. Previously included in
  // _ALL_PLATFORM_CONFIG_DIRS, which caused Kiro / Antigravity / Windsurf
  // detection to fail whenever .agents/ existed (codex had already excluded
  // it, other platforms had not).
  it("[migrate-flow-bugs] _ALL_PLATFORM_CONFIG_DIRS excludes .agents (shared layer, not platform-specific)", () => {
    expect(commonCliAdapter).toMatch(/_ALL_PLATFORM_CONFIG_DIRS\s*=\s*\(/);
    const tupleMatch = commonCliAdapter.match(
      /_ALL_PLATFORM_CONFIG_DIRS\s*=\s*\(([\s\S]*?)\)/,
    );
    expect(tupleMatch).toBeTruthy();
    const tupleBody = (tupleMatch as RegExpMatchArray)[1];
    expect(tupleBody).not.toMatch(/"\.agents"/);
    // Must still include actual platform dirs
    expect(tupleBody).toContain('".claude"');
    expect(tupleBody).toContain('".codex"');
    expect(tupleBody).toContain('".kiro"');
  });

  it("[migrate-flow-bugs] detect_platform has codex shared-skills fallback guarded by no-other-platform-dir check", () => {
    // Fallback fires when .agents/skills/trellis-* exists AND no other
    // platform dir is present. Guard is essential — .agents/skills/ can
    // legitimately coexist with .claude (claude user + shared layer for
    // other agents) and must not trigger codex in that case.
    expect(commonCliAdapter).toMatch(
      /agents_skills\s*=\s*project_root\s*\/\s*"\.agents"\s*\/\s*"skills"/,
    );
    expect(commonCliAdapter).toMatch(
      /if agents_skills\.is_dir\(\) and not _has_other_platform_dir\(\s*project_root,\s*set\(\)/,
    );
    expect(commonCliAdapter).toMatch(/entry\.name\.startswith\("trellis-"\)/);
  });

  // v0.5.0-beta.12 removed `task.py init-context`; jsonl manifests are now
  // curated during planning when needed. The subparser, cmd_init_context, and get_check_context
  // helpers are all gone. task.py still guards against old invocations with
  // a clear deprecation message so users who muscle-memory-type the old
  // command get pointed at the new workflow.
  it("[init-context-removal] task.py no longer registers init-context subparser", () => {
    const taskScript = getAllScripts().get("task.py");
    expect(taskScript).toBeDefined();
    expect(taskScript as string).not.toMatch(
      /subparsers\.add_parser\(\s*"init-context"/,
    );
  });

  it("[init-context-removal] task.py emits deprecation message on init-context invocation", () => {
    const taskScript = getAllScripts().get("task.py");
    expect(taskScript).toBeDefined();
    // Guard fires before argparse so user sees the real reason (not argparse's
    // generic "invalid choice" error).
    expect(taskScript as string).toMatch(
      /sys\.argv\[1\]\s*==\s*"init-context"/,
    );
    expect(taskScript as string).toContain("v0.5.0-beta.12");
    expect(taskScript as string).toContain("planning artifact guidance");
  });

  it("[init-context-removal] common/task_context.py removes cmd_init_context + get_check_context helpers", () => {
    const taskContext = getAllScripts().get("common/task_context.py");
    expect(taskContext).toBeDefined();
    // Mechanical-fill path gone; only curate helpers remain.
    expect(taskContext as string).not.toMatch(/def cmd_init_context\b/);
    expect(taskContext as string).not.toMatch(/def get_check_context\b/);
    expect(taskContext as string).not.toMatch(/def get_implement_backend\b/);
    expect(taskContext as string).not.toMatch(/def get_implement_frontend\b/);
    // Remaining surface — still callable by task.py.
    expect(taskContext as string).toMatch(/def cmd_add_context\b/);
    expect(taskContext as string).toMatch(/def cmd_validate\b/);
    expect(taskContext as string).toMatch(/def cmd_list_context\b/);
  });

  it("[init-context-removal] task_store.cmd_create creates jsonl for sub-agent platforms", () => {
    const taskStore = getAllScripts().get("common/task_store.py");
    expect(taskStore).toBeDefined();
    // Sub-agent platform probe.
    expect(taskStore as string).toMatch(/_SUBAGENT_CONFIG_DIRS/);
    expect(taskStore as string).toContain('".claude"');
    expect(taskStore as string).toContain('".github/copilot"');
    expect(taskStore as string).toContain('".pi"');
    expect(taskStore as string).toContain('".zcode"');
    expect(taskStore as string).toContain('".grok"');
    expect(taskStore as string).toContain('".kimi-code"');
    expect(taskStore as string).toContain('_CODEX_CONFIG_DIR = ".codex"');
    expect(taskStore as string).toContain(
      'get_codex_dispatch_mode(repo_root) == "auto"',
    );
    expect(commonConfig).toContain("def get_codex_dispatch_mode");
    // Manifests are created empty — no placeholder row that PR preflight
    // would later reject as unresolved scaffolding.
    expect(taskStore as string).not.toMatch(/_write_seed_jsonl/);
    expect(taskStore as string).not.toContain("_example");
    expect(taskStore as string).toContain(
      'jsonl_path.write_text("", encoding="utf-8")',
    );
    // cmd_create calls into the jsonl-creation path.
    expect(taskStore as string).toMatch(/_has_subagent_platform\(repo_root\)/);

    // The validator is the second half of the contract: placeholder rows left
    // by older versions are a hard error, not a silently skipped comment.
    const taskContext = getAllScripts().get("common/task_context.py");
    expect(taskContext as string).toContain('"_example" in data');
    expect(taskContext as string).toContain("Placeholder `_example` row");
  });

  // Regression for 04-22-migrate-flow-bugs Bug C: breaking releases must
  // ship a migrationGuide. Otherwise `update --migrate` generates a task
  // PRD filled with older versions' guides (or no task at all), leaving
  // users to migrate blind. Historical miss: 0.5.0-beta.0 — 206 migrations,
  // zero migrationGuide.
  it("[migrate-flow-bugs] 0.5.0-beta.0 manifest has migrationGuide + aiInstructions (back-filled)", () => {
    const manifest = JSON.parse(
      fs.readFileSync(
        path.join(
          path.resolve(__dirname, ".."),
          "src/migrations/manifests/0.5.0-beta.0.json",
        ),
        "utf-8",
      ),
    );
    expect(manifest.breaking).toBe(true);
    expect(manifest.recommendMigrate).toBe(true);
    expect(typeof manifest.migrationGuide).toBe("string");
    expect(manifest.migrationGuide.length).toBeGreaterThan(500);
    expect(typeof manifest.aiInstructions).toBe("string");
    expect(manifest.aiInstructions.length).toBeGreaterThan(200);
    // Sanity: guide references the actual 0.5 breaking themes
    expect(manifest.migrationGuide).toMatch(/trellis-/); // skill renames
    expect(manifest.migrationGuide).toMatch(/record-session|finish-work/);
  });

  it("[migrate-flow-bugs] all breaking+recommendMigrate manifests include migrationGuide", () => {
    // Enforce going forward: every historical manifest where both
    // breaking=true AND recommendMigrate=true must have a non-empty
    // migrationGuide. create-manifest.js also rejects new ones without it.
    const manifestsDir = path.join(
      path.resolve(__dirname, ".."),
      "src/migrations/manifests",
    );
    const files = fs
      .readdirSync(manifestsDir)
      .filter((f) => f.endsWith(".json"));
    const offenders: string[] = [];
    for (const file of files) {
      const m = JSON.parse(
        fs.readFileSync(path.join(manifestsDir, file), "utf-8"),
      );
      if (m.breaking && m.recommendMigrate && !m.migrationGuide) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("[init-context-removal] platform-specific start templates no longer reference init-context", () => {
    // v0.5.0-beta.12 removed `task.py init-context`. Platform start templates
    // were updated to describe planning-time context curation instead. They must not
    // reference the deleted subcommand.
    const pkgRoot = path.resolve(__dirname, "..");
    const copilotStart = fs.readFileSync(
      path.join(pkgRoot, "src/templates/copilot/prompts/start.prompt.md"),
      "utf-8",
    );
    expect(copilotStart).not.toContain("task.py init-context");
  });

  it("[beta.9] cli_adapter.py has get_cli_adapter function with validation", () => {
    expect(commonCliAdapter).toContain("def get_cli_adapter");
    // Should validate platform parameter
    expect(commonCliAdapter).toContain("Unsupported platform");
  });

  it("[beta.12] cli_adapter.py has config_dir_name property for each platform", () => {
    expect(commonCliAdapter).toContain("config_dir_name");
    expect(commonCliAdapter).toContain(".claude");
    expect(commonCliAdapter).toContain(".cursor");
    expect(commonCliAdapter).toContain(".opencode");
    expect(commonCliAdapter).toContain(".codex");
    expect(commonCliAdapter).toContain(".kiro");
    expect(commonCliAdapter).toContain(".gemini");
    expect(commonCliAdapter).toContain(".agent");
    expect(commonCliAdapter).toContain(".devin");
    expect(commonCliAdapter).toContain(".qoder");
    expect(commonCliAdapter).toContain(".codebuddy");
    expect(commonCliAdapter).toContain(".github/copilot");
    expect(commonCliAdapter).toContain(".factory");
    expect(commonCliAdapter).toContain(".pi");
    expect(commonCliAdapter).toContain(".omp");
  });

  it("[copilot] cli_adapter.py treats copilot as IDE-only (no CLI run/resume)", () => {
    expect(commonCliAdapter).toContain(
      "GitHub Copilot is IDE-only; CLI agent run is not supported.",
    );
    expect(commonCliAdapter).toContain(
      "GitHub Copilot is IDE-only; CLI resume is not supported.",
    );
    expect(commonCliAdapter).toContain('elif self.platform == "copilot":');
    expect(commonCliAdapter).toContain('return "copilot"');
    expect(commonCliAdapter).toContain(
      'return f".github/prompts/{name}.prompt.md"',
    );
  });

  it("[copilot] cli_adapter.py has explicit copilot branches in all key methods", () => {
    expect(commonCliAdapter).toMatch(
      /def get_commands_path[\s\S]*?if self\.platform == "copilot":[\s\S]*?prompts_dir/,
    );
    expect(commonCliAdapter).toMatch(
      /def get_trellis_command_path[\s\S]*?elif self\.platform == "copilot":[\s\S]*?\.github\/prompts\//,
    );
    expect(commonCliAdapter).toMatch(
      /def get_non_interactive_env[\s\S]*?elif self\.platform == "copilot":[\s\S]*?return \{\}/,
    );
    expect(commonCliAdapter).toMatch(
      /def build_run_command[\s\S]*?elif self\.platform == "copilot":[\s\S]*?CLI agent run is not supported/,
    );
    expect(commonCliAdapter).toMatch(
      /def build_resume_command[\s\S]*?elif self\.platform == "copilot":[\s\S]*?CLI resume is not supported/,
    );
    expect(commonCliAdapter).toMatch(
      /def cli_name[\s\S]*?elif self\.platform == "copilot":[\s\S]*?return "copilot"/,
    );
  });
});
