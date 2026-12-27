import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  getConfiguredPlatforms,
  configurePlatform,
  collectPlatformTemplates,
  PLATFORM_IDS,
} from "../../src/configurators/index.js";
import { AI_TOOLS } from "../../src/types/ai-tools.js";
import {
  setWriteMode,
  startRecordingWrites,
  stopRecordingWrites,
} from "../../src/utils/file-writer.js";
import { initializeHashes, saveHashes } from "../../src/utils/template-hash.js";
import * as shared from "../../src/configurators/shared.js";
import {
  getAllAgents as getAllCodexAgents,
  getConfigTemplate as getCodexConfigTemplate,
  getHooksConfig as getCodexHooksConfig,
} from "../../src/templates/codex/index.js";
import {
  getAllHooks as getAllCopilotHooks,
  getHooksConfig as getCopilotHooksConfig,
} from "../../src/templates/copilot/index.js";
import { getHooksConfig as getCursorHooksConfig } from "../../src/templates/cursor/index.js";
import {
  getAllAgents as getPiAgents,
  getExtensionTemplate as getPiExtensionTemplate,
  getSettingsTemplate as getPiSettings,
} from "../../src/templates/pi/index.js";
import {
  settingsTemplate as claudeSettingsTemplate,
  getStatuslineHook,
} from "../../src/templates/claude/index.js";
import {
  resolvePlaceholders,
  resolveProjectHooks,
  resolveAllAsSkills,
  resolveAllAsSkillsNeutral,
  resolveBundledSkills,
  resolveCommands,
  resolveSkills,
  wrapWithCommandFrontmatter,
  replacePythonCommandLiterals,
  setResolvedPythonCommand,
  resetResolvedPythonCommand,
} from "../../src/configurators/shared.js";

const BUNDLED_SKILL_NAMES = [
  "trellis-channel",
  "trellis-meta",
  "trellis-session-insight",
  "trellis-spec-bootstrap",
];
const BUNDLED_SKILL_NAME = "trellis-meta";
const BUNDLED_REFERENCE = path.join(
  BUNDLED_SKILL_NAME,
  "references",
  "local-architecture",
  "overview.md",
);
const SPEC_BOOTSTRAP_REFERENCE = path.join(
  "trellis-spec-bootstrap",
  "references",
  "spec-writing.md",
);

function readConfiguredFile(root: string, relativePath: string): string {
  return fs.readFileSync(path.join(root, ...relativePath.split("/")), "utf-8");
}

// =============================================================================
// configure ⟷ collectTemplates parity oracle
//
// `collectTemplates` is the single description of a platform's file set;
// `configure` writes it. Both directions must hold, and only the forward one
// ("every collected file is on disk") used to be asserted — which is how
// 0.5.5 shipped `.agents/skills/trellis-start/SKILL.md` from `configureCodex`
// with no matching `collectTemplates` entry, leaving upgraders without the
// file after `trellis update` (see manifests/0.5.7.json).
// =============================================================================

/**
 * Paths `configure` writes on purpose that `collectTemplates` does not
 * describe. Exactly one, and it is deliberate.
 *
 * `.claude/hooks/statusline.py` is written only by
 * `trellis init --with-statusline`. Keeping it out of `collectTemplates` is
 * intentional and separately locked by regression-migrations.test.ts
 * "[statusline-opt-in] statusline.py is not in claude's collected templates":
 * `analyzeChanges()` classifies a collected-but-absent file as a new file and
 * would force-install the statusline onto projects that opted out.
 *
 * Known consequence, documented but deliberately NOT fixed here (see
 * `.trellis/tasks/08-06-converge-platform-templates/research/configure-vs-collect-inventory.md`):
 * init records the file in `.template-hashes.json`, then
 * `pruneOrphanManifestKeys` drops it as an orphan because it is in neither
 * `collectTemplates` nor a migration — so an opted-in user's `statusline.py`
 * is frozen after their first `trellis update` and is left behind by
 * `trellis uninstall`.
 */
const CONFIGURE_ONLY_PATHS = new Set([".claude/hooks/statusline.py"]);

/**
 * Directories `configure` creates with no file underneath. A
 * `Map<path, content>` cannot express an empty directory, so each one is
 * named here against the platform that needs it.
 */
const CONFIGURE_ONLY_EMPTY_DIRS: Partial<
  Record<(typeof PLATFORM_IDS)[number], string[]>
> = {
  // Trellis ships no Codex-specific skills (they all land in
  // `.agents/skills/`, which Codex reads too). The directory is still
  // created so users have the conventional place for their own.
  codex: [".codex/skills"],
};

/** Every file under `root`, as POSIX paths relative to `root`. */
function walkFiles(root: string, rel = ""): string[] {
  const found: string[] = [];
  const absDir = rel ? path.join(root, ...rel.split("/")) : root;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const relEntry = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      found.push(...walkFiles(root, relEntry));
    } else {
      found.push(relEntry);
    }
  }
  return found;
}

/** Directories under `root` with no file anywhere beneath them. */
function walkEmptyDirs(root: string, rel = ""): string[] {
  const found: string[] = [];
  const absDir = rel ? path.join(root, ...rel.split("/")) : root;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const relEntry = rel ? `${rel}/${entry.name}` : entry.name;
    if (walkFiles(root, relEntry).length === 0) {
      found.push(relEntry);
    } else {
      found.push(...walkEmptyDirs(root, relEntry));
    }
  }
  return found;
}

/** Snapshot every file under `root` as path → content. */
function snapshotDir(root: string): Map<string, string> {
  const snapshot = new Map<string, string>();
  for (const relPath of walkFiles(root)) {
    snapshot.set(relPath, readConfiguredFile(root, relPath));
  }
  return snapshot;
}

// =============================================================================
// getConfiguredPlatforms — detects Trellis-owned platform files
// =============================================================================

type Platform = (typeof PLATFORM_IDS)[number];
const outputs = new Map<Platform, string>();

// Publish only complete installations. Mutating and option-specific tests use fresh roots.
async function defaultOutput(id: Platform): Promise<string> {
  const existing = outputs.get(id);
  if (existing) return existing;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-default-"));
  try {
    const written = startRecordingWrites(dir);
    try {
      await configurePlatform(id, dir);
    } finally {
      stopRecordingWrites();
    }
    fs.mkdirSync(path.join(dir, ".trellis"), { recursive: true });
    initializeHashes(dir, { trackedPaths: written });
    outputs.set(id, dir);
    return dir;
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

afterAll(() => {
  for (const dir of outputs.values()) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  outputs.clear();
});

describe("getConfiguredPlatforms", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-platforms-"));
    setWriteMode("force");
  });

  afterEach(() => {
    stopRecordingWrites();
    setWriteMode("ask");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns empty set when no platform dirs exist", () => {
    const result = getConfiguredPlatforms(tmpDir);
    expect(result.size).toBe(0);
  });

  it("renders only manifest candidates and rechecks ownership on each call", () => {
    fs.mkdirSync(path.join(tmpDir, ".trellis"));
    const render = vi.spyOn(shared, "renderTemplateMap");
    try {
      expect([...getConfiguredPlatforms(tmpDir)]).toEqual([]);
      saveHashes(tmpDir, {
        ".pi-old/prompts/trellis-continue.md": "old",
        ".kiro/skills-local/custom.md": "local",
        ".agents/skills/trellis-meta/SKILL.md": "shared",
      });
      expect([...getConfiguredPlatforms(tmpDir)]).toEqual([]);
      expect(render).not.toHaveBeenCalled();

      saveHashes(tmpDir, { ".pi/custom.md": "custom" });
      expect([...getConfiguredPlatforms(tmpDir)]).toEqual([]);
      expect(render).toHaveBeenCalledTimes(1);

      render.mockClear();
      saveHashes(tmpDir, {
        ".pi/extensions/trellis/index.ts": "pi",
        ".kiro/skills/trellis-meta/SKILL.md": "kiro",
      });
      expect(getConfiguredPlatforms(tmpDir)).toEqual(new Set(["pi", "kiro"]));
      expect(render).toHaveBeenCalledTimes(2);
    } finally {
      render.mockRestore();
    }
  });

  it("does not treat native platform directories as Trellis installations", () => {
    for (const id of PLATFORM_IDS) {
      fs.mkdirSync(path.join(tmpDir, AI_TOOLS[id].configDir), {
        recursive: true,
      });
    }

    expect([...getConfiguredPlatforms(tmpDir)]).toEqual([]);
  });

  it("detects Trellis-namespaced legacy Windsurf workflows as devin", () => {
    const workflowsDir = path.join(tmpDir, ".windsurf", "workflows");
    fs.mkdirSync(workflowsDir, {
      recursive: true,
    });
    expect(getConfiguredPlatforms(tmpDir).has("devin")).toBe(false);

    fs.writeFileSync(
      path.join(workflowsDir, "trellis-continue.md"),
      "# Trellis",
    );
    const result = getConfiguredPlatforms(tmpDir);
    expect(result.has("devin")).toBe(true);
  });

  it.each(PLATFORM_IDS)(
    "detects %s from the files Trellis tracked for it",
    async (id) => {
      const platformRoot = await defaultOutput(id);
      expect([...getConfiguredPlatforms(platformRoot)]).toEqual([id]);
    },
  );

  it("ignores unrelated directories", () => {
    fs.mkdirSync(path.join(tmpDir, ".vscode"));
    fs.mkdirSync(path.join(tmpDir, ".git"));
    const result = getConfiguredPlatforms(tmpDir);
    expect(result.size).toBe(0);
  });
});

// =============================================================================
// configurePlatform — copies templates to target directory
// =============================================================================

describe("platform parity", () => {
  // Independent contract: an added platform must declare its integration, even for pull-only hosts.
  const capabilities = {
    "claude-code": ["hook", true, "gate"],
    cursor: ["hook", true, "manual"],
    opencode: ["plugin", true, "manual"],
    codex: ["hook", true, "manual"],
    kilo: ["pull", true, "manual"],
    kiro: ["hook", true, "manual"],
    gemini: ["hook", true, "manual"],
    antigravity: ["pull", true, "manual"],
    devin: ["pull", true, "manual"],
    qoder: ["hook", true, "manual"],
    codebuddy: ["hook", true, "gate"],
    copilot: ["hook", true, "manual"],
    droid: ["hook", true, "gate"],
    dsh: ["pull", false, "manual"],
    pi: ["extension", true, "tool"],
    reasonix: ["pull", false, "manual"],
    zcode: ["hook", true, "manual"],
    trae: ["hook", true, "manual"],
    omp: ["extension", true, "tool"],
    grok: ["pull", false, "manual"],
    kimi: ["pull", false, "manual"],
    snow: ["pull", false, "manual"],
  } satisfies Record<
    (typeof PLATFORM_IDS)[number],
    [
      "hook" | "plugin" | "extension" | "pull",
      boolean,
      "gate" | "tool" | "manual",
    ]
  >;

  it("loads the generated Kilo server plugin", async () => {
    const files = collectPlatformTemplates("kilo");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "kilo-spec-"));
    try {
      for (const [file, body] of files) {
        if (!file.endsWith(".js")) continue;
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), body);
      }
      fs.writeFileSync(path.join(root, "package.json"), '{"type":"module"}');
      const entry = path.join(root, ".kilocode/plugin/trellis-spec.js");
      const { default: plugin } = await import(entry);
      const hooks = await plugin.server({ directory: root });
      const shell = { env: { OTHER: "keep" } };
      await hooks["shell.env"]({ sessionID: "ses_window" }, shell);
      expect(shell.env).toEqual({
        OTHER: "keep",
        TRELLIS_CONTEXT_ID: "kilo_ses_window",
      });
      const empty = { env: {} };
      await hooks["shell.env"]({}, empty);
      expect(empty.env).toEqual({});
      expect(hooks["tool.execute.before"]).toBeTypeOf("function");
      expect(hooks["tool.execute.after"]).toBeTypeOf("function");
      expect(hooks["experimental.chat.messages.transform"]).toBeTypeOf(
        "function",
      );
      expect(
        collectPlatformTemplates("kilo").get(".kilocode/lib/spec-context.js"),
      ).toEqual(
        collectPlatformTemplates("opencode").get(
          ".opencode/lib/spec-context.js",
        ),
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  it.each(PLATFORM_IDS)(
    "%s ships its declared entry and path integration",
    (id) => {
      const [entry, spec, dispatch] = capabilities[id];
      if (id === "antigravity") {
        const hooks = collectPlatformTemplates(id).get(".agents/hooks.json");
        expect(hooks).toContain("PostToolUse");
        expect(hooks).toContain("PreInvocation");
      }
      const files = [...collectPlatformTemplates(id)];
      const config = files
        .filter(([p]) => p.endsWith(".json"))
        .map(([, body]) => body)
        .join("\n");
      const adapters = files
        .filter(([p]) => /\.(js|ts)$/.test(p))
        .map(([, body]) => body)
        .join("\n");
      // Facts-only hooks do not replace the explicit workflow entry.
      const factsHook = ["antigravity", "devin", "dsh", "reasonix"].includes(
        id,
      );
      expect(config.includes("project-facts.cjs")).toBe(factsHook);
      expect(
        /"(?:SessionStart|sessionStart|agentSpawn)"\s*:/.test(config),
      ).toBe(entry === "hook" || factsHook);
      expect(
        files.some(([p]) => p.endsWith("/plugins/inject-workflow-state.js")),
      ).toBe(entry === "plugin");
      expect(
        files.some(([p]) => p.endsWith("/extensions/trellis/index.ts")),
      ).toBe(entry === "extension");
      expect(files.some(([p]) => p.endsWith("/inject-spec-context.py"))).toBe(
        spec || id === "kimi" || id === "dsh" || id === "grok",
      );
      const optional =
        id === "dsh"
          ? ".dsh/trellis/hooks.json"
          : ".kimi-code/trellis/hooks.toml.example";
      if (id === "kimi" || id === "dsh") {
        const registration = new Map(files).get(optional);
        expect(registration).toContain("PostToolUse");
        expect(registration).toContain("inject-spec-context.py");
        if (id === "kimi") {
          expect(registration).toContain('event = "PreToolUse"');
          expect(registration).toContain("inject-shell-session-context.py");
        }
        if (id === "dsh")
          expect(
            JSON.parse(registration ?? "{}").hooks.PostToolUse,
          ).toHaveLength(1);
      }
      expect((config + adapters).includes("inject-spec-context.py")).toBe(
        spec || id === "dsh",
      );
      if (dispatch === "gate") {
        expect(config).toContain("PreToolUse");
        expect(config).toContain("inject-subagent-context.py");
      }
      if (dispatch === "tool") expect(adapters).toContain("trellis_subagent");
    },
  );
  it.each(PLATFORM_IDS)("%s retains manual path and dispatch checks", (id) => {
    const files = [...collectPlatformTemplates(id)];
    const before = files.find(([p]) =>
      p.endsWith("/trellis-before-dev/SKILL.md"),
    )?.[1];
    expect(before).toContain("superseded_by");
    expect(before).toContain("dispatch_mode");
    expect(before).toContain("new target path");
    expect(before).toContain(
      'get_context.py --mode spec --file "<repo-relative-path>"',
    );
    expect(before).not.toContain("{{PYTHON_CMD}}");
  });

  it("anchors both Copilot events to the workspace", () => {
    const files = collectPlatformTemplates("copilot");
    for (const key of [
      ".github/hooks/trellis.json",
      ".github/copilot/hooks.json",
    ]) {
      const { hooks, version } = JSON.parse(files.get(key) ?? "{}");
      expect(version).toBe(1);
      expect(hooks.SessionStart[0].cwd).toBe(".");
      expect(hooks.userPromptSubmitted[0].cwd).toBe(".");
    }
  });

  it.each(["gemini", "droid", "qoder", "codebuddy"] as const)(
    "%s resolves hooks from nested directories",
    (id) => {
      const settings = [...collectPlatformTemplates(id)].find(([p]) =>
        p.endsWith("/settings.json"),
      )?.[1];
      const commands = [
        ...(settings ?? "").matchAll(/"command":\s*"(.*?\.py)"/g),
      ];
      expect(commands.length).toBeGreaterThan(0);
      for (const [, command] of commands) expect(command).toMatch(/^node -e /);
    },
  );
  it.each(PLATFORM_IDS)("%s exposes inline and evidence-based checks", (id) => {
    const files = [...collectPlatformTemplates(id)];
    const skill = id === "reasonix" ? "trellis-self-check" : "trellis-check";
    const main = files.find(([p]) => p.endsWith(`/${skill}/SKILL.md`))?.[1];
    expect(main).toContain("acceptance criterion");
    expect(main).not.toContain("runAs: subagent");
    for (const [p, text] of files) {
      if (
        /\/(agents|droids)\/trellis-check\.|trellis-agent-check\/SKILL.md/.test(
          p,
        ) ||
        (id === "reasonix" && p.endsWith("/trellis-check/SKILL.md"))
      ) {
        expect(text, p).toMatch(/acceptance criterion.*evidence/i);
      }
    }
  });
  it("exposes Antigravity workflows as ACP skills too", () => {
    const files = collectPlatformTemplates("antigravity");
    for (const name of ["start", "continue", "finish-work"]) {
      expect(files.has(`.agent/workflows/${name}.md`)).toBe(true);
      expect(files.get(`.agent/skills/trellis-${name}/SKILL.md`)).toContain(
        `name: trellis-${name}`,
      );
    }
  });
});

describe("rendered task triage", () => {
  it.each(PLATFORM_IDS)("%s preserves task boundaries", (id) => {
    const files = [...collectPlatformTemplates(id)];
    for (const [entry, marker] of [
      ["brainstorm", "one shared outcome"],
      ["continue", "switch only on completion"],
      ["finish-work", "Spec review:"],
    ] as const) {
      const matches = files.filter(([path]) => path.includes(entry));
      expect(matches.length, entry).toBeGreaterThan(0);
      for (const [path, text] of matches) {
        expect(text, path).toContain(marker);
        expect(text, path).not.toContain("always archived in Step 3");
      }
    }
  });

  it.each(PLATFORM_IDS)("%s checks for open work before creation", (id) => {
    const files = collectPlatformTemplates(id);
    const guidance = [...files].filter(([name]) =>
      /\/(?:trellis-(?:brainstorm|start)\/SKILL\.md|(?:trellis-)?start\.md|session-start\.py|session-utils\.js)$/.test(
        name,
      ),
    );
    expect(guidance.some(([name]) => name.includes("brainstorm"))).toBe(true);
    for (const [name, text] of guidance) {
      expect(text, name).toMatch(
        /task\.py list[^\n]*reuse a matching open task/i,
      );
      expect(text, name).toMatch(/otherwise create[^\n]*without asking/i);
      expect(text, name).toMatch(/local[^\n]*directly/i);
    }
  });
});

describe("configurePlatform", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-configure-"));
    // Use force mode to avoid interactive prompts
    setWriteMode("force");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    setWriteMode("ask");
  });

  it("reuses only matching default platform output for read-only checks", async () => {
    const first = await defaultOutput("claude-code");
    expect(await defaultOutput("claude-code")).toBe(first);
    expect(await defaultOutput("cursor")).not.toBe(first);
    expect(first).not.toBe(tmpDir);
    expect([...getConfiguredPlatforms(first)]).toEqual(["claude-code"]);
    expect([...getConfiguredPlatforms(await defaultOutput("cursor"))]).toEqual([
      "cursor",
    ]);
  });

  it("configurePlatform('claude-code') creates .claude directory", async () => {
    const tmpDir = await defaultOutput("claude-code");
    expect(fs.existsSync(path.join(tmpDir, ".claude"))).toBe(true);
  });

  it("configurePlatform('cursor') creates .cursor directory", async () => {
    const tmpDir = await defaultOutput("cursor");
    expect(fs.existsSync(path.join(tmpDir, ".cursor"))).toBe(true);
  });

  it("configurePlatform('opencode') creates .opencode directory", async () => {
    const tmpDir = await defaultOutput("opencode");
    expect(fs.existsSync(path.join(tmpDir, ".opencode"))).toBe(true);
  });

  it("configurePlatform('codex') creates .agents/skills directory", async () => {
    const tmpDir = await defaultOutput("codex");
    expect(fs.existsSync(path.join(tmpDir, ".agents", "skills"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".codex"))).toBe(true);
  });

  it.each(PLATFORM_IDS)(
    "configurePlatform writes collected templates byte-for-byte: %s",
    async (id) => {
      const tmpDir = await defaultOutput(id);
      const templates = collectPlatformTemplates(id);
      expect(templates, `${id} should expose template tracking`).toBeInstanceOf(
        Map,
      );
      if (!templates) throw new Error(`${id} did not expose template tracking`);
      for (const [relativePath, expectedContent] of templates) {
        const targetPath = path.join(tmpDir, ...relativePath.split("/"));
        expect(
          fs.existsSync(targetPath),
          `${id} should write ${relativePath}`,
        ).toBe(true);
        expect(readConfiguredFile(tmpDir, relativePath)).toBe(expectedContent);
      }
    },
  );

  it.each(PLATFORM_IDS)(
    "configurePlatform tracks all writes and is idempotent: %s",
    async (id) => {
      await configurePlatform(id, tmpDir);
      const templates = collectPlatformTemplates(id);
      if (!templates) throw new Error(`${id} did not expose template tracking`);
      const undescribed = walkFiles(tmpDir).filter(
        (file) => !templates.has(file) && !CONFIGURE_ONLY_PATHS.has(file),
      );
      expect(undescribed).toEqual([]);
      expect(walkEmptyDirs(tmpDir)).toEqual(
        CONFIGURE_ONLY_EMPTY_DIRS[id] ?? [],
      );
      const first = snapshotDir(tmpDir);
      await configurePlatform(id, tmpDir);
      expect(snapshotDir(tmpDir)).toEqual(first);
    },
  );

  it.each(PLATFORM_IDS)(
    "configurePlatform and collectTemplates agree under Windows python rendering: %s",
    async (id) => {
      // `collectPlatformTemplates` rewrites python3 → python for the whole map in
      // one place; `configure` has to reach the same bytes. A site that writes
      // raw content is invisible on macOS/Linux, where the rewrite is a no-op.
      setResolvedPythonCommand("python");
      try {
        await configurePlatform(id, tmpDir);
        const templates = collectPlatformTemplates(id);
        if (!templates)
          throw new Error(`${id} did not expose template tracking`);

        const onDisk = walkFiles(tmpDir);
        expect(
          onDisk.filter(
            (file) => !templates.has(file) && !CONFIGURE_ONLY_PATHS.has(file),
          ),
          `${id} wrote undescribed files under Windows rendering`,
        ).toEqual([]);
        for (const [relativePath, expectedContent] of templates) {
          expect(onDisk, `${id} should write ${relativePath}`).toContain(
            relativePath,
          );
          expect(
            readConfiguredFile(tmpDir, relativePath),
            `${id}: ${relativePath} differs under Windows rendering`,
          ).toBe(expectedContent);
        }
      } finally {
        resetResolvedPythonCommand();
      }
    },
  );

  it("configurePlatform('claude-code', --with-statusline) writes exactly one undescribed file", async () => {
    // The one named exemption, exercised. `--with-statusline` is the only opt-in
    // that adds a file `collectTemplates` does not describe; if it ever adds a
    // second, CONFIGURE_ONLY_PATHS has to grow and say why.
    await configurePlatform("claude-code", tmpDir, { withStatusline: true });
    const templates = collectPlatformTemplates("claude-code");
    if (!templates) {
      throw new Error("claude-code did not expose template tracking");
    }

    const undescribed = walkFiles(tmpDir).filter(
      (relPath) => !templates.has(relPath),
    );
    expect(undescribed).toEqual([...CONFIGURE_ONLY_PATHS]);
    expect(readConfiguredFile(tmpDir, ".claude/hooks/statusline.py")).toBe(
      replacePythonCommandLiterals(getStatuslineHook()),
    );
  });

  it("configurePlatform('codex') writes shared skill templates from common source", async () => {
    const tmpDir = await defaultOutput("codex");

    // Codex writes shared skills under `.agents/skills/` using the neutral
    // placeholder resolver so the rendered files are byte-identical to
    // Gemini's writes for the same skill names — see issue #224 fix.
    // `trellis-start` is included via `resolveAllAsSkillsNeutral` directly —
    // it's the user-invocable fallback referenced by the <trellis-bootstrap>
    // notice in inject-workflow-state.py (the SessionStart hook was removed
    // for de-recursion).
    const expected = resolveAllAsSkillsNeutral(AI_TOOLS.codex.templateContext);
    const skillsRoot = path.join(tmpDir, ".agents", "skills");
    const actualNames = fs
      .readdirSync(skillsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    expect(actualNames).toEqual(
      [...expected.map((s) => s.name), ...BUNDLED_SKILL_NAMES].sort(),
    );

    for (const skill of expected) {
      const skillPath = path.join(skillsRoot, skill.name, "SKILL.md");
      expect(fs.existsSync(skillPath)).toBe(true);
      expect(fs.readFileSync(skillPath, "utf-8")).toBe(skill.content);
    }
    expect(fs.existsSync(path.join(skillsRoot, BUNDLED_REFERENCE))).toBe(true);
    expect(
      fs.existsSync(path.join(skillsRoot, "trellis-start", "SKILL.md")),
    ).toBe(true);
  });

  it("configurePlatform('codex') writes custom agents and config", async () => {
    const tmpDir = await defaultOutput("codex");

    const expectedAgents = getAllCodexAgents();
    const codexAgentsRoot = path.join(tmpDir, ".codex", "agents");
    const actualAgentNames = fs
      .readdirSync(codexAgentsRoot)
      .map((file) => file.replace(".toml", ""))
      .sort();

    expect(actualAgentNames).toEqual(
      expectedAgents.map((agent) => agent.name).sort(),
    );

    for (const agent of expectedAgents) {
      const agentPath = path.join(codexAgentsRoot, `${agent.name}.toml`);
      expect(fs.existsSync(agentPath)).toBe(true);
      const written = fs.readFileSync(agentPath, "utf-8");
      // Native SubagentStart injects context, while every profile retains a
      // marker-gated active-task pull fallback when the hook is unavailable.
      expect(written).toBe(replacePythonCommandLiterals(agent.content));
      expect(written).toContain("<!-- trellis-hook-injected -->");
      expect(written).toContain("Active task: <path>");
      expect(written).not.toContain("Required: Load Trellis Context First");
    }

    const config = getCodexConfigTemplate();
    const configPath = path.join(tmpDir, ".codex", config.targetPath);
    expect(fs.existsSync(configPath)).toBe(true);
    expect(fs.readFileSync(configPath, "utf-8")).toBe(
      replacePythonCommandLiterals(config.content),
    );
  });

  it("configurePlatform('codex') resolves PYTHON_CMD in hooks.json", async () => {
    const tmpDir = await defaultOutput("codex");

    const hooksPath = path.join(tmpDir, ".codex", "hooks.json");
    expect(fs.existsSync(hooksPath)).toBe(true);
    const content = fs.readFileSync(hooksPath, "utf-8");
    const command =
      JSON.parse(content).hooks.UserPromptSubmit[0].hooks[0].command;
    expect(command).toContain("node -e ");
    expect(command).toContain("python.cjs");
    expect(command.endsWith(" .codex/hooks/inject-workflow-state.py")).toBe(
      true,
    );
    expect(content).not.toContain("{{PYTHON_CMD}}");
  });

  it("configurePlatform('kiro') creates .kiro/skills directory", async () => {
    const tmpDir = await defaultOutput("kiro");
    expect(fs.existsSync(path.join(tmpDir, ".kiro", "skills"))).toBe(true);
  });

  it("configurePlatform('kiro') writes all skill templates from common source", async () => {
    const tmpDir = await defaultOutput("kiro");

    const expected = resolveAllAsSkills(AI_TOOLS.kiro.templateContext);
    const skillsRoot = path.join(tmpDir, ".kiro", "skills");
    const actualNames = fs
      .readdirSync(skillsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    expect(actualNames).toEqual(
      [...expected.map((s) => s.name), ...BUNDLED_SKILL_NAMES].sort(),
    );

    for (const skill of expected) {
      const skillPath = path.join(skillsRoot, skill.name, "SKILL.md");
      expect(fs.existsSync(skillPath)).toBe(true);
      expect(fs.readFileSync(skillPath, "utf-8")).toBe(skill.content);
    }
    expect(fs.existsSync(path.join(skillsRoot, BUNDLED_REFERENCE))).toBe(true);
  });

  it("configurePlatform('kiro') writes main agent, IDE hook, and shared hooks", async () => {
    const tmpDir = await defaultOutput("kiro");

    const expectedPythonCmd = "node .trellis/scripts/python.cjs";
    const agentHook = (script: string) =>
      JSON.parse(
        resolveProjectHooks(
          JSON.stringify(`{{PYTHON_CMD}} .kiro/hooks/${script}.py`),
        ),
      ) as string;

    // Shared hooks now include per-turn + session-start, not just subagent.
    const hooksDir = path.join(tmpDir, ".kiro", "hooks");
    for (const script of [
      "inject-workflow-state.py",
      "session-start.py",
      "inject-subagent-context.py",
    ]) {
      expect(fs.existsSync(path.join(hooksDir, script))).toBe(true);
    }

    // Main `trellis` agent wires per-turn + session-start hooks; PYTHON_CMD
    // resolved.
    const trellisPath = path.join(tmpDir, ".kiro", "agents", "trellis.json");
    expect(fs.existsSync(trellisPath)).toBe(true);
    const trellisRaw = fs.readFileSync(trellisPath, "utf-8");
    expect(trellisRaw).not.toContain("{{PYTHON_CMD}}");
    const trellis = JSON.parse(trellisRaw) as {
      resources?: string[];
      hooks?: Record<string, { command: string }[]>;
    };
    expect(trellis.hooks?.userPromptSubmit?.[0].command).toBe(
      agentHook("inject-workflow-state"),
    );
    // CLI V3 accepts the 2.x spelling; registering both runs startup twice.
    expect(
      Object.keys(trellis.hooks ?? {}).filter((key) =>
        /^(agentSpawn|sessionStart)$/i.test(key),
      ),
    ).toEqual(["agentSpawn"]);
    expect(trellis.hooks?.agentSpawn).toHaveLength(1);
    expect(trellis.hooks?.agentSpawn?.[0].command).toBe(
      agentHook("session-start"),
    );
    expect(trellis.resources).toContain("file://.trellis/workflow.md");

    // 3 sub-agents keep their inject-subagent-context.py spawn hook.
    for (const name of [
      "trellis-implement",
      "trellis-check",
      "trellis-research",
    ]) {
      const sub = JSON.parse(
        fs.readFileSync(
          path.join(tmpDir, ".kiro", "agents", `${name}.json`),
          "utf-8",
        ),
      ) as { hooks?: Record<string, { command: string }[]> };
      expect(sub.hooks?.agentSpawn?.[0].command).toBe(
        agentHook("inject-subagent-context"),
      );
    }

    // IDE `.kiro.hook` written with PYTHON_CMD resolved and valid schema.
    const ideHookPath = path.join(hooksDir, "trellis-workflow-state.kiro.hook");
    expect(fs.existsSync(ideHookPath)).toBe(true);
    const ideRaw = fs.readFileSync(ideHookPath, "utf-8");
    expect(ideRaw).not.toContain("{{PYTHON_CMD}}");
    const ideHook = JSON.parse(ideRaw) as {
      when: { type: string };
      then: { type: string; command: string };
    };
    expect(ideHook.when.type).toBe("promptSubmit");
    expect(ideHook.then.type).toBe("runCommand");
    expect(ideHook.then.command).toBe(
      `${expectedPythonCmd} .kiro/hooks/inject-workflow-state.py`,
    );
  });

  it("configurePlatform('gemini') creates .gemini directory", async () => {
    const tmpDir = await defaultOutput("gemini");
    expect(fs.existsSync(path.join(tmpDir, ".gemini"))).toBe(true);
  });

  it("configurePlatform('gemini') writes TOML commands + SKILL.md skills", async () => {
    const tmpDir = await defaultOutput("gemini");

    // Commands as TOML
    const commandsDir = path.join(tmpDir, ".gemini", "commands", "trellis");
    expect(fs.existsSync(commandsDir)).toBe(true);
    const tomlFiles = fs
      .readdirSync(commandsDir)
      .filter((f) => f.endsWith(".toml"));
    expect(tomlFiles.length).toBe(
      resolveCommands(AI_TOOLS.gemini.templateContext).length,
    );

    // Skills as SKILL.md under the shared `.agents/skills/` root (Gemini CLI
    // 0.40+ reads this directory as a workspace alias). The platform-private
    // `.gemini/skills/` directory must NOT exist — writing there causes the
    // duplicate-skill warnings reported in issue #224.
    expect(fs.existsSync(path.join(tmpDir, ".gemini", "skills"))).toBe(false);
    const skillsDir = path.join(tmpDir, ".agents", "skills");
    expect(fs.existsSync(skillsDir)).toBe(true);
    const skillDirs = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory());
    expect(skillDirs.length).toBe(
      resolveSkills(AI_TOOLS.gemini.templateContext).length +
        resolveBundledSkills(AI_TOOLS.gemini.templateContext).filter((file) =>
          file.relativePath.endsWith("/SKILL.md"),
        ).length,
    );
    for (const dir of skillDirs) {
      expect(dir.name.startsWith("trellis-")).toBe(true);
      expect(fs.existsSync(path.join(skillsDir, dir.name, "SKILL.md"))).toBe(
        true,
      );
    }
  });

  it("configurePlatform('gemini') does not include compiled artifacts", async () => {
    const tmpDir = await defaultOutput("gemini");

    const walk = (dir: string): string[] => {
      const files: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) files.push(...walk(full));
        else files.push(entry.name);
      }
      return files;
    };

    const allFiles = walk(path.join(tmpDir, ".gemini"));
    for (const file of allFiles) {
      expect(file).not.toMatch(/\.js$/);
      expect(file).not.toMatch(/\.d\.ts$/);
      expect(file).not.toMatch(/\.js\.map$/);
      expect(file).not.toMatch(/\.d\.ts\.map$/);
    }
  });

  it("configurePlatform('antigravity') creates .agent/workflows directory", async () => {
    const tmpDir = await defaultOutput("antigravity");
    expect(fs.existsSync(path.join(tmpDir, ".agent", "workflows"))).toBe(true);
  });

  it("configurePlatform('antigravity') writes all workflow templates from common source", async () => {
    const tmpDir = await defaultOutput("antigravity");

    const expected = resolveCommands(AI_TOOLS.antigravity.templateContext);
    const workflowsRoot = path.join(tmpDir, ".agent", "workflows");
    const actualNames = fs
      .readdirSync(workflowsRoot, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name.replace(/\.md$/, ""))
      .sort();

    expect(actualNames).toEqual(expected.map((c) => c.name).sort());

    for (const cmd of expected) {
      const workflowPath = path.join(workflowsRoot, `${cmd.name}.md`);
      expect(fs.existsSync(workflowPath)).toBe(true);
      expect(fs.readFileSync(workflowPath, "utf-8")).toBe(cmd.content);
    }
  });

  it("configurePlatform('devin') creates .devin/workflows directory", async () => {
    const tmpDir = await defaultOutput("devin");
    expect(fs.existsSync(path.join(tmpDir, ".devin", "workflows"))).toBe(true);
  });

  it("configurePlatform('devin') writes workflows + skills", async () => {
    const tmpDir = await defaultOutput("devin");

    // Commands as workflows
    const workflowsRoot = path.join(tmpDir, ".devin", "workflows");
    expect(fs.existsSync(workflowsRoot)).toBe(true);
    const wfFiles = fs
      .readdirSync(workflowsRoot)
      .filter((f) => f.endsWith(".md"));
    expect(wfFiles.length).toBe(
      resolveCommands(AI_TOOLS.devin.templateContext).length,
    );

    // Skills
    const skillsDir = path.join(tmpDir, ".devin", "skills");
    expect(fs.existsSync(skillsDir)).toBe(true);
    const skillDirs = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory());
    expect(skillDirs.length).toBe(
      resolveSkills(AI_TOOLS.devin.templateContext).length +
        resolveBundledSkills(AI_TOOLS.devin.templateContext).filter((file) =>
          file.relativePath.endsWith("/SKILL.md"),
        ).length,
    );
  });

  it("configurePlatform('qoder') creates .qoder directory", async () => {
    const tmpDir = await defaultOutput("qoder");
    expect(fs.existsSync(path.join(tmpDir, ".qoder"))).toBe(true);
  });

  it("configurePlatform('qoder') writes commands + skills with the correct split", async () => {
    const tmpDir = await defaultOutput("qoder");

    const ctx = AI_TOOLS.qoder.templateContext;
    const expectedCommands = resolveCommands(ctx);
    const expectedSkills = resolveSkills(ctx);

    const commandsDir = path.join(tmpDir, ".qoder", "commands");
    const actualCommandFiles = fs
      .readdirSync(commandsDir)
      .filter((f) => f.endsWith(".md"))
      .sort();
    expect(actualCommandFiles).toEqual(
      expectedCommands.map((c) => `trellis-${c.name}.md`).sort(),
    );
    for (const cmd of expectedCommands) {
      const name = `trellis-${cmd.name}`;
      const filePath = path.join(commandsDir, `${name}.md`);
      const actual = fs.readFileSync(filePath, "utf-8");
      expect(actual).toBe(wrapWithCommandFrontmatter(name, cmd.content));
      expect(actual.startsWith(`---\nname: ${name}\ndescription: `)).toBe(true);
    }

    const skillsDir = path.join(tmpDir, ".qoder", "skills");
    const actualSkillDirs = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    expect(actualSkillDirs).toEqual(
      [...expectedSkills.map((s) => s.name), ...BUNDLED_SKILL_NAMES].sort(),
    );
    for (const skill of expectedSkills) {
      const filePath = path.join(skillsDir, skill.name, "SKILL.md");
      expect(fs.readFileSync(filePath, "utf-8")).toBe(skill.content);
    }
    expect(fs.existsSync(path.join(skillsDir, BUNDLED_REFERENCE))).toBe(true);

    expect(actualSkillDirs).not.toContain("trellis-finish-work");
    expect(actualSkillDirs).not.toContain("trellis-continue");
    expect(actualSkillDirs).not.toContain("trellis-start");
  });

  it("configurePlatform('qoder') does not include compiled artifacts", async () => {
    const tmpDir = await defaultOutput("qoder");

    const walk = (dir: string): string[] => {
      const files: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) files.push(...walk(full));
        else files.push(entry.name);
      }
      return files;
    };

    const allFiles = walk(path.join(tmpDir, ".qoder"));
    for (const file of allFiles) {
      expect(file).not.toMatch(/\.js$/);
      expect(file).not.toMatch(/\.d\.ts$/);
      expect(file).not.toMatch(/\.js\.map$/);
      expect(file).not.toMatch(/\.d\.ts\.map$/);
    }
  });

  it("configurePlatform('grok') writes flat commands and .grok agents", async () => {
    const tmpDir = await defaultOutput("grok");

    expect(
      fs.existsSync(path.join(tmpDir, ".grok", "commands", "trellis-start.md")),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".grok", "commands", "trellis-continue.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".grok", "commands", "trellis", "start.md"),
      ),
    ).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, ".agents", "skills"))).toBe(false);

    expect(
      fs.existsSync(
        path.join(tmpDir, ".grok", "skills", "trellis-check", "SKILL.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".grok", "agents", "trellis-implement.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".grok", "agents", "trellis-check.md")),
    ).toBe(true);
    const researchAgentPath = path.join(
      tmpDir,
      ".grok",
      "agents",
      "trellis-research.md",
    );
    expect(fs.existsSync(researchAgentPath)).toBe(true);
    expect(fs.readFileSync(researchAgentPath, "utf-8")).not.toContain(
      "Load Trellis Context First",
    );
    expect(
      fs.readFileSync(
        path.join(tmpDir, ".grok", "agents", "trellis-implement.md"),
        "utf-8",
      ),
    ).toContain("Load Trellis Context First");

    const templates = collectPlatformTemplates("grok");
    expect(templates?.has(".grok/commands/trellis-start.md")).toBe(true);
    expect(templates?.has(".grok/commands/trellis/start.md")).toBe(false);
    expect(
      [...(templates?.keys() ?? [])].some((key) =>
        key.startsWith(".agents/skills/"),
      ),
    ).toBe(false);
    expect(templates?.has(".grok/agents/trellis-implement.md")).toBe(true);
    expect(templates?.has(".grok/agents/trellis-research.md")).toBe(true);
  });

  it("configurePlatform('snow') writes class-1 inject hooks, skills, commands, and agents", async () => {
    const tmpDir = await defaultOutput("snow");

    expect(
      fs.existsSync(
        path.join(tmpDir, ".snow", "skills", "trellis-check", "SKILL.md"),
      ),
    ).toBe(true);
    // hasHooks=true → trellis-start is filtered out (session inject replaces it)
    expect(
      fs.existsSync(
        path.join(tmpDir, ".snow", "skills", "trellis-start", "SKILL.md"),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".snow", "commands", "trellis-start.json"),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".snow", "commands", "trellis-continue.json"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".snow", "commands", "trellis-finish-work.json"),
      ),
    ).toBe(true);

    const continueCmd = JSON.parse(
      fs.readFileSync(
        path.join(tmpDir, ".snow", "commands", "trellis-continue.json"),
        "utf-8",
      ),
    ) as { type: string; command: string; location: string };
    expect(continueCmd.type).toBe("prompt");
    expect(continueCmd.location).toBe("project");
    expect(continueCmd.command).toContain(".trellis");

    expect(
      fs.existsSync(
        path.join(tmpDir, ".snow", "agents", "trellis-implement.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".snow", "agents", "trellis-check.md")),
    ).toBe(true);
    const researchAgentPath = path.join(
      tmpDir,
      ".snow",
      "agents",
      "trellis-research.md",
    );
    expect(fs.existsSync(researchAgentPath)).toBe(true);
    // class-1: neither research nor implement ships class-2 pull prelude
    expect(fs.readFileSync(researchAgentPath, "utf-8")).not.toContain(
      "Load Trellis Context First",
    );
    expect(
      fs.readFileSync(
        path.join(tmpDir, ".snow", "agents", "trellis-implement.md"),
        "utf-8",
      ),
    ).not.toContain("Load Trellis Context First");
    expect(
      fs.readFileSync(
        path.join(tmpDir, ".snow", "agents", "trellis-implement.md"),
        "utf-8",
      ),
    ).toContain("filesystem-read");
    expect(
      fs.readFileSync(
        path.join(tmpDir, ".snow", "agents", "trellis-implement.md"),
        "utf-8",
      ),
    ).toContain("beforeSubAgentStart");

    // Native Snow projects can legitimately contain any of these directories;
    // only Trellis-owned files recorded in the manifest count as configured.
    const emptyDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "trellis-snow-det-"),
    );
    try {
      fs.mkdirSync(path.join(emptyDir, ".snow"), { recursive: true });
      fs.writeFileSync(path.join(emptyDir, ".snow", "settings.json"), "{}");
      expect(getConfiguredPlatforms(emptyDir).has("snow")).toBe(false);
      fs.mkdirSync(path.join(emptyDir, ".snow", "commands"), {
        recursive: true,
      });
      expect(getConfiguredPlatforms(emptyDir).has("snow")).toBe(false);
      fs.mkdirSync(path.join(emptyDir, ".snow", "agents"), { recursive: true });
      expect(getConfiguredPlatforms(emptyDir).has("snow")).toBe(false);
      fs.mkdirSync(path.join(emptyDir, ".snow", "skills"), { recursive: true });
      expect(getConfiguredPlatforms(emptyDir).has("snow")).toBe(false);
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }

    const templates = collectPlatformTemplates("snow");
    expect(templates?.has(".snow/commands/trellis-start.json")).toBe(false);
    expect(templates?.has(".snow/skills/trellis-start/SKILL.md")).toBe(false);
    expect(templates?.has(".snow/commands/trellis-continue.json")).toBe(true);
    expect(templates?.has(".snow/agents/trellis-implement.md")).toBe(true);
    expect(templates?.has(".snow/agents/trellis-research.md")).toBe(true);
    expect(templates?.has(".snow/sub-agents.trellis.json")).toBe(false);
    expect(templates?.has(".snow/hooks/onSessionStart.json")).toBe(true);
    expect(templates?.has(".snow/hooks/onUserMessage.json")).toBe(true);
    expect(templates?.has(".snow/hooks/beforeSubAgentStart.json")).toBe(true);
    expect(templates?.has(".snow/hooks/write-trellis-context.py")).toBe(true);
    expect(templates?.has(".snow/SNOW.md")).toBe(true);

    const sessionHook = fs.readFileSync(
      path.join(tmpDir, ".snow", "hooks", "onSessionStart.json"),
      "utf-8",
    );
    const userHook = fs.readFileSync(
      path.join(tmpDir, ".snow", "hooks", "onUserMessage.json"),
      "utf-8",
    );
    const subHook = fs.readFileSync(
      path.join(tmpDir, ".snow", "hooks", "beforeSubAgentStart.json"),
      "utf-8",
    );
    for (const hook of [sessionHook, userHook, subHook]) {
      expect(hook).toContain("node .trellis/scripts/python.cjs .snow/hooks/");
    }
    expect(sessionHook).toContain("write-trellis-context.py session");
    expect(userHook).toContain("write-trellis-context.py user");
    expect(subHook).toContain("write-trellis-context.py subagent");

    const hookPy = fs.readFileSync(
      path.join(tmpDir, ".snow", "hooks", "write-trellis-context.py"),
      "utf-8",
    );
    expect(hookPy).toContain("TRELLIS_SNOW_HOOK_MODE");
    expect(hookPy).toContain("agentKind");
    expect(hookPy).toContain("implement.jsonl");
    expect(hookPy).toContain("COMPACT_MAX_BYTES");
    expect(hookPy).toContain("SNOW_CWD");
    expect(hookPy).toContain("sessionId");
    // CodeRabbit hardening: short child timeout, session isolation, UTF-8 bytes, full log preserve
    expect(hookPy).toContain("timeout=5");
    expect(hookPy).not.toContain("timeout=15");
    expect(hookPy).toContain("_current_session_ids");
    expect(hookPy).toContain("never pick by mtime");
    expect(hookPy).not.toContain("st_mtime");
    expect(hookPy).toContain('encoded = text.encode("utf-8")');
    expect(hookPy).toContain("full_context = build_context");

    const snowGuide = fs.readFileSync(
      path.join(tmpDir, ".snow", "SNOW.md"),
      "utf-8",
    );
    expect(snowGuide).toContain("Do not use legacy sub-agent JSON merge files");
    expect(snowGuide).toContain("class-1 hook inject");
    expect(snowGuide.toLowerCase()).not.toContain("snocli");
    expect(snowGuide.toLowerCase()).not.toContain("snow-cli");
    expect(snowGuide).not.toContain("sub-agents.trellis.json");
    expect(snowGuide).toContain("Session identity");
    expect(snowGuide).toContain("SNOW_SESSION_ID");
    expect(snowGuide).toContain("TRELLIS_CONTEXT_ID");

    const implementAgent = fs.readFileSync(
      path.join(tmpDir, ".snow", "agents", "trellis-implement.md"),
      "utf-8",
    );
    expect(implementAgent.toLowerCase()).not.toContain("snocli");
    expect(implementAgent.toLowerCase()).not.toContain("snow-cli");
    expect(implementAgent).toContain("auto-loaded from");
    // class-1: no class-2 pull-based prelude text
    expect(implementAgent).not.toContain(
      "This platform does NOT auto-inject task context via hook",
    );
    expect(implementAgent).toContain("no class-2 pull prelude");
    expect(implementAgent).toContain("filesystem-read");
    expect(implementAgent).toContain("terminal-execute");

    expect(
      fs.existsSync(path.join(tmpDir, ".snow", "sub-agents.trellis.json")),
    ).toBe(false);
    expect(
      fs.existsSync(path.join(tmpDir, ".snow", "hooks", "onSessionStart.json")),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".snow", "hooks", "beforeSubAgentStart.json"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".snow", "hooks", "write-trellis-context.py"),
      ),
    ).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".snow", "SNOW.md"))).toBe(true);
    expect(
      fs.readFileSync(path.join(tmpDir, ".snow", "SNOW.md"), "utf-8"),
    ).toContain("class-1");

    expect(AI_TOOLS.snow.templateContext.hasHooks).toBe(true);
    expect(AI_TOOLS.snow.hasPythonHooks).toBe(true);
    expect(AI_TOOLS.snow.extraManagedPaths ?? []).not.toContain(
      ".snow/sub-agents.trellis.json",
    );
  });

  it("configurePlatform('dsh') writes shared + dsh-private skills and the operator guide", async () => {
    const tmpDir = await defaultOutput("dsh");

    for (const name of [
      "trellis-start",
      "trellis-continue",
      "trellis-finish-work",
    ]) {
      expect(
        fs.existsSync(path.join(tmpDir, ".dsh", "skills", name, "SKILL.md")),
      ).toBe(true);
    }
    expect(
      fs.readFileSync(
        path.join(tmpDir, ".dsh", "skills", "trellis-start", "SKILL.md"),
        "utf-8",
      ),
    ).toContain("--platform dsh");

    expect(
      fs.existsSync(
        path.join(tmpDir, ".agents", "skills", "trellis-check", "SKILL.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".agents", "skills", "trellis-start", "SKILL.md"),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".dsh", "skills", "trellis-agent-check", "SKILL.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".dsh", "skills", "trellis-check", "SKILL.md"),
      ),
    ).toBe(false);

    const guide = fs.readFileSync(path.join(tmpDir, ".dsh", "DSH.md"), "utf-8");
    expect(guide).toContain("class-2");
    expect(guide).toContain("Without companion plugin");
    expect(guide).toContain("run_in_background: false");

    expect(fs.existsSync(path.join(tmpDir, ".dsh", "settings.json"))).toBe(
      false,
    );
    expect(fs.existsSync(path.join(tmpDir, ".dsh", "hooks"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, ".dsh", "agents"))).toBe(false);
    expect(AI_TOOLS.dsh.templateContext.hasHooks).toBe(false);
    expect(AI_TOOLS.dsh.hasPythonHooks).toBe(false);
    expect(AI_TOOLS.dsh.supportsAgentSkills).toBe(true);
  });

  it("configurePlatform('zcode') writes only .zcode-owned skills", async () => {
    const tmpDir = await defaultOutput("zcode");

    const expectedPrivateSkills = resolveSkills(AI_TOOLS.zcode.templateContext);
    const expectedCheck = expectedPrivateSkills.find(
      (skill) => skill.name === "trellis-check",
    );
    if (!expectedCheck) {
      throw new Error("Expected ZCode private skills to include trellis-check");
    }

    expect(
      fs.existsSync(
        path.join(tmpDir, ".zcode", "commands", "trellis", "start.md"),
      ),
    ).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, ".agents", "skills"))).toBe(false);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".agents", "skills", "trellis-start", "SKILL.md"),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".agents", "skills", "trellis-continue", "SKILL.md"),
      ),
    ).toBe(false);

    expect(
      fs.existsSync(
        path.join(tmpDir, ".zcode", "skills", "trellis-start", "SKILL.md"),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".zcode", "skills", "trellis-continue", "SKILL.md"),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(
          tmpDir,
          ".zcode",
          "skills",
          "trellis-finish-work",
          "SKILL.md",
        ),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".zcode", "skills", "trellis-check", "SKILL.md"),
      ),
    ).toBe(true);
    expect(
      fs.readFileSync(
        path.join(tmpDir, ".zcode", "skills", "trellis-check", "SKILL.md"),
        "utf-8",
      ),
    ).toBe(replacePythonCommandLiterals(expectedCheck.content));
    expect(
      fs.existsSync(
        path.join(tmpDir, ".zcode", "agents", "trellis-implement.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".zcode", "agents", "trellis-check.md")),
    ).toBe(true);
    const researchAgentPath = path.join(
      tmpDir,
      ".zcode",
      "agents",
      "trellis-research.md",
    );
    expect(fs.existsSync(researchAgentPath)).toBe(true);
    const implementAgent = fs.readFileSync(
      path.join(tmpDir, ".zcode", "agents", "trellis-implement.md"),
      "utf-8",
    );
    expect(implementAgent).toContain("Trellis Context Loading Protocol");
    expect(implementAgent).toContain("<!-- trellis-hook-injected -->");
    expect(implementAgent).not.toContain("Load Trellis Context First");
    expect(fs.readFileSync(researchAgentPath, "utf-8")).not.toContain(
      "Load Trellis Context First",
    );

    const generatedConfig = readConfiguredFile(tmpDir, ".zcode/config.json");
    expect(generatedConfig).toContain(
      "${ZCODE_PROJECT_DIR}/.zcode/hooks/session-start.py",
    );
    expect(generatedConfig).toContain(
      "${ZCODE_PROJECT_DIR}/.zcode/hooks/inject-workflow-state.py",
    );
    expect(generatedConfig).toContain(
      "${ZCODE_PROJECT_DIR}/.zcode/hooks/inject-subagent-context.py",
    );

    const templates = collectPlatformTemplates("zcode");
    expect(templates?.get(".zcode/config.json")).toBe(generatedConfig);
    expect(templates?.has(".zcode/commands/trellis/start.md")).toBe(false);
    expect(
      [...(templates?.keys() ?? [])].some((key) =>
        key.startsWith(".agents/skills/"),
      ),
    ).toBe(false);
    expect(templates?.has(".agents/skills/trellis-start/SKILL.md")).toBe(false);
    expect(templates?.has(".agents/skills/trellis-continue/SKILL.md")).toBe(
      false,
    );
    expect(templates?.has(".agents/skills/trellis-check/SKILL.md")).toBe(false);
    expect(templates?.has(".zcode/skills/trellis-start/SKILL.md")).toBe(false);
    expect(templates?.has(".zcode/skills/trellis-continue/SKILL.md")).toBe(
      false,
    );
    expect(templates?.has(".zcode/skills/trellis-finish-work/SKILL.md")).toBe(
      false,
    );
    expect(templates?.has(".zcode/skills/trellis-check/SKILL.md")).toBe(true);
    expect(templates?.has(".zcode/skills/trellis-meta/SKILL.md")).toBe(true);
    expect(templates?.has(".zcode/agents/trellis-implement.md")).toBe(true);
    expect(templates?.has(".zcode/agents/trellis-check.md")).toBe(true);
    expect(templates?.has(".zcode/agents/trellis-research.md")).toBe(true);
    expect(templates?.get(".zcode/agents/trellis-implement.md")).toContain(
      "Trellis Context Loading Protocol",
    );
    expect(templates?.get(".zcode/agents/trellis-implement.md")).not.toContain(
      "Load Trellis Context First",
    );
    expect(templates?.get(".zcode/agents/trellis-research.md")).not.toContain(
      "Load Trellis Context First",
    );
  });

  it("configurePlatform('codebuddy') creates .codebuddy directory", async () => {
    const tmpDir = await defaultOutput("codebuddy");
    expect(fs.existsSync(path.join(tmpDir, ".codebuddy"))).toBe(true);
  });

  it("configurePlatform('codebuddy') writes all command templates from common source", async () => {
    const tmpDir = await defaultOutput("codebuddy");

    const expected = resolveCommands(AI_TOOLS.codebuddy.templateContext);
    const commandsDir = path.join(tmpDir, ".codebuddy", "commands", "trellis");
    expect(fs.existsSync(commandsDir)).toBe(true);

    const actualFiles = fs
      .readdirSync(commandsDir)
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.replace(".md", ""))
      .sort();

    expect(actualFiles).toEqual(expected.map((c) => c.name).sort());

    for (const cmd of expected) {
      const content = fs.readFileSync(
        path.join(commandsDir, `${cmd.name}.md`),
        "utf-8",
      );
      expect(content).toBe(cmd.content);
    }
  });

  it("configurePlatform('codebuddy') does not include compiled artifacts", async () => {
    const tmpDir = await defaultOutput("codebuddy");

    const walk = (dir: string): string[] => {
      const files: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) files.push(...walk(full));
        else files.push(entry.name);
      }
      return files;
    };

    const allFiles = walk(path.join(tmpDir, ".codebuddy"));
    for (const file of allFiles) {
      expect(file).not.toMatch(/\.js$/);
      expect(file).not.toMatch(/\.d\.ts$/);
      expect(file).not.toMatch(/\.js\.map$/);
      expect(file).not.toMatch(/\.d\.ts\.map$/);
    }
  });

  it("configurePlatform('copilot') creates .github/copilot hooks", async () => {
    const tmpDir = await defaultOutput("copilot");

    expect(fs.existsSync(path.join(tmpDir, ".github", "copilot"))).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".github", "copilot", "hooks")),
    ).toBe(true);

    const expectedHooks = getAllCopilotHooks();
    for (const hook of expectedHooks) {
      const hookPath = path.join(
        tmpDir,
        ".github",
        "copilot",
        "hooks",
        hook.name,
      );
      expect(fs.existsSync(hookPath)).toBe(true);
      expect(fs.readFileSync(hookPath, "utf-8")).toBe(
        replacePythonCommandLiterals(hook.content),
      );
    }
  });

  it("configurePlatform('copilot') writes prompts + skills", async () => {
    const tmpDir = await defaultOutput("copilot");

    // Prompts (commands)
    const promptsDir = path.join(tmpDir, ".github", "prompts");
    expect(fs.existsSync(promptsDir)).toBe(true);
    const promptFiles = fs
      .readdirSync(promptsDir)
      .filter((f) => f.endsWith(".prompt.md"));
    expect(promptFiles.length).toBe(
      resolveCommands(AI_TOOLS.copilot.templateContext).length,
    );

    // Skills
    const skillsDir = path.join(tmpDir, ".github", "skills");
    expect(fs.existsSync(skillsDir)).toBe(true);
    const skillDirs = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory());
    expect(skillDirs.length).toBe(
      resolveSkills(AI_TOOLS.copilot.templateContext).length +
        resolveBundledSkills(AI_TOOLS.copilot.templateContext).filter((file) =>
          file.relativePath.endsWith("/SKILL.md"),
        ).length,
    );
  });

  it("configurePlatform('copilot') writes both tracked and discovery hooks config", async () => {
    const tmpDir = await defaultOutput("copilot");

    const expected = resolvePlaceholders(getCopilotHooksConfig());
    const tracked = path.join(tmpDir, ".github", "copilot", "hooks.json");
    const discovery = path.join(tmpDir, ".github", "hooks", "trellis.json");

    expect(fs.existsSync(tracked)).toBe(true);
    expect(fs.existsSync(discovery)).toBe(true);
    expect(fs.readFileSync(tracked, "utf-8")).toBe(expected);
    expect(fs.readFileSync(discovery, "utf-8")).toBe(expected);
  });

  it("claude-code configuration includes commands directory", async () => {
    const tmpDir = await defaultOutput("claude-code");
    expect(fs.existsSync(path.join(tmpDir, ".claude", "commands"))).toBe(true);
  });

  it("claude-code configuration includes settings.json", async () => {
    const tmpDir = await defaultOutput("claude-code");
    const settingsPath = path.join(tmpDir, ".claude", "settings.json");
    expect(fs.existsSync(settingsPath)).toBe(true);
    // Should be valid JSON
    const content = fs.readFileSync(settingsPath, "utf-8");
    const settings = JSON.parse(content);
    expect(settings).not.toHaveProperty("statusLine");
    expect(
      fs.existsSync(path.join(tmpDir, ".claude", "hooks", "statusline.py")),
    ).toBe(false);
  });

  it("claude-code default settings.json is byte-identical to the resolved template (statusline off)", async () => {
    await configurePlatform("claude-code", tmpDir, { withStatusline: false });
    const content = fs.readFileSync(
      path.join(tmpDir, ".claude", "settings.json"),
      "utf-8",
    );
    expect(content).toBe(resolveProjectHooks(claudeSettingsTemplate));
    expect(content).not.toContain("statusLine");
  });

  it("claude-code with statusline opt-in installs statusline.py and statusLine settings entry", async () => {
    await configurePlatform("claude-code", tmpDir, { withStatusline: true });

    const hookPath = path.join(tmpDir, ".claude", "hooks", "statusline.py");
    expect(fs.existsSync(hookPath)).toBe(true);
    expect(fs.readFileSync(hookPath, "utf-8")).toBe(
      replacePythonCommandLiterals(getStatuslineHook()),
    );

    const content = fs.readFileSync(
      path.join(tmpDir, ".claude", "settings.json"),
      "utf-8",
    );
    expect(content).not.toContain("{{PYTHON_CMD}}");
    const settings = JSON.parse(content) as Record<string, unknown>;
    expect(settings.statusLine).toEqual({
      type: "command",
      command: replacePythonCommandLiterals(
        "python3 .claude/hooks/statusline.py",
      ),
    });
    // statusLine is appended at the END — byte-parity with update's
    // preserveExistingClaudeStatusLine (parse → assign → stringify), so a
    // fresh opted-in project shows zero settings.json diff on update
    expect(Object.keys(settings)).toEqual([
      "env",
      "hooks",
      "enabledPlugins",
      "statusLine",
    ]);
    // Everything besides statusLine is unchanged from the default template
    const expected = JSON.parse(
      resolveProjectHooks(claudeSettingsTemplate),
    ) as Record<string, unknown>;
    expect(settings.env).toEqual(expected.env);
    expect(settings.hooks).toEqual(expected.hooks);
    expect(settings.enabledPlugins).toEqual(expected.enabledPlugins);
  });

  it("withStatusline option leaves all other platforms unaffected", async () => {
    for (const id of PLATFORM_IDS) {
      if (id === "claude-code") continue;
      await configurePlatform(id, tmpDir, { withStatusline: true });
    }

    const walk = (dir: string): string[] => {
      const files: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          files.push(...walk(full));
        } else {
          files.push(full);
        }
      }
      return files;
    };

    for (const file of walk(tmpDir)) {
      expect(path.basename(file)).not.toBe("statusline.py");
      if (path.basename(file) === "settings.json") {
        expect(JSON.parse(fs.readFileSync(file, "utf-8"))).not.toHaveProperty(
          "statusLine",
        );
      }
    }
  });

  it("cursor configuration includes commands directory", async () => {
    const tmpDir = await defaultOutput("cursor");
    expect(fs.existsSync(path.join(tmpDir, ".cursor", "commands"))).toBe(true);
  });

  it("configurePlatform('droid') creates .factory/commands/trellis directory", async () => {
    const tmpDir = await defaultOutput("droid");
    expect(
      fs.existsSync(path.join(tmpDir, ".factory", "commands", "trellis")),
    ).toBe(true);
  });

  it("droid configuration writes commands + skills", async () => {
    const tmpDir = await defaultOutput("droid");
    // Commands (plain md, no frontmatter). Droid is agent-capable → no start.md.
    const startPath = path.join(
      tmpDir,
      ".factory",
      "commands",
      "trellis",
      "start.md",
    );
    expect(fs.existsSync(startPath)).toBe(false);
    const finishPath = path.join(
      tmpDir,
      ".factory",
      "commands",
      "trellis",
      "finish-work.md",
    );
    expect(fs.existsSync(finishPath)).toBe(true);
    const continuePath = path.join(
      tmpDir,
      ".factory",
      "commands",
      "trellis",
      "continue.md",
    );
    expect(fs.existsSync(continuePath)).toBe(true);
    // Skills (SKILL.md with frontmatter)
    const skillPath = path.join(
      tmpDir,
      ".factory",
      "skills",
      "trellis-check",
      "SKILL.md",
    );
    expect(fs.existsSync(skillPath)).toBe(true);
    const content = fs.readFileSync(skillPath, "utf-8");
    expect(content.startsWith("---\n")).toBe(true);
    expect(content).toContain("name: trellis-check");
  });

  it("configurePlatform('pi') creates extension-backed Pi assets", async () => {
    const tmpDir = await defaultOutput("pi");

    expect(fs.existsSync(path.join(tmpDir, ".pi", "settings.json"))).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".pi", "prompts", "trellis-finish-work.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".pi", "prompts", "trellis-continue.md")),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".pi", "prompts", "trellis-start.md")),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".agents", "skills", "trellis-check", "SKILL.md"),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".agents", "skills", BUNDLED_REFERENCE)),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".agents", "skills", SPEC_BOOTSTRAP_REFERENCE),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".pi", "agents", "trellis-implement.md")),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".pi", "agents", "trellis-check.md")),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, ".pi", "agents", "trellis-research.md")),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(tmpDir, ".pi", "extensions", "trellis", "index.ts"),
      ),
    ).toBe(true);
    // Pi only ships the path-scoped spec hook; no SessionStart/UserPromptSubmit scripts.
    expect(
      fs.readdirSync(path.join(tmpDir, ".pi/extensions/trellis/hooks")),
    ).toEqual(["inject-spec-context.py"]);

    const extension = fs.readFileSync(
      path.join(tmpDir, ".pi", "extensions", "trellis", "index.ts"),
      "utf-8",
    );
    expect(extension).toContain("registerTool?.({");
    expect(extension).toContain('name: "trellis_subagent"');
    expect(extension).toContain('pi.on?.("session_start"');
    expect(extension).toContain('pi.on?.("tool_call"');
    expect(extension).toContain("ctx?.sessionManager?.getSessionId");
    expect(extension).toContain("TRELLIS_PI_CLI_JS");
    expect(extension).toContain("function recordAssistantOutcome");
    expect(extension).toContain('"## Trellis Agent Definition"');
    expect(extension).toContain("ctx?.ui?.notify?.(");
    expect(extension).toContain("systemPrompt:");
    expect(extension).toContain("isTrellisAgent(root, agentName)");
    expect(extension).not.toContain("message: buildTrellisContext");
    expect(extension).not.toContain('message:\n      "Trellis project context');
    expect(extension).not.toContain("persistent: true");
    expect(extension).not.toContain(
      '["--mode", "json", "-p", "--no-session", toPiPromptArgument(prompt)]',
    );
    // The only Python hook Pi runs is the path-scoped spec hook; session
    // start, per-turn state and sub-agent context stay in the extension.
    expect(extension).toContain("inject-spec-context.py");
    expect(extension).not.toContain("inject-workflow-state.py");
    expect(extension).not.toContain("inject-subagent-context.py");
    expect(extension).not.toContain("session-start.py");
    // get_context.py is allowed: it lives in .trellis/scripts/ and is the
    // shared session-overview script invoked by every platform's hook.

    const settings = JSON.parse(
      fs.readFileSync(path.join(tmpDir, ".pi", "settings.json"), "utf-8"),
    ) as {
      skills?: string[];
      packages?: (
        | string
        | {
            source?: string;
            extensions?: unknown[];
            skills?: unknown[];
            prompts?: unknown[];
            themes?: unknown[];
          }
      )[];
    };
    expect(settings.skills).toBeUndefined();
  });

  it("configurePlatform('pi') writes tracked templates exactly", async () => {
    const tmpDir = await defaultOutput("pi");

    const settings = getPiSettings();
    expect(
      fs.readFileSync(path.join(tmpDir, ".pi", settings.targetPath), "utf-8"),
    ).toBe(resolvePlaceholders(settings.content));

    expect(
      fs.readFileSync(
        path.join(tmpDir, ".pi", "extensions", "trellis", "index.ts"),
        "utf-8",
      ),
    ).toBe(replacePythonCommandLiterals(getPiExtensionTemplate()));

    for (const agent of getPiAgents()) {
      const content = fs.readFileSync(
        path.join(tmpDir, ".pi", "agents", `${agent.name}.md`),
        "utf-8",
      );
      if (["trellis-implement", "trellis-check"].includes(agent.name)) {
        expect(content).toContain("Required: Load Trellis Context First");
      } else {
        expect(content).toBe(replacePythonCommandLiterals(agent.content));
      }
    }
  });

  it("collectPlatformTemplates('pi') maps prompts, skills, agents, extension, and settings", () => {
    const templates = collectPlatformTemplates("pi");
    expect(templates).toBeInstanceOf(Map);
    expect(templates?.get(".pi/prompts/trellis-start.md")).toBeDefined();
    expect(templates?.get(".pi/prompts/trellis-finish-work.md")).toBeDefined();
    expect(templates?.get(".pi/prompts/trellis-continue.md")).toBeDefined();
    expect(
      templates?.get(".agents/skills/trellis-check/SKILL.md"),
    ).toBeDefined();
    expect(
      templates?.get(
        ".agents/skills/trellis-meta/references/local-architecture/overview.md",
      ),
    ).toBeDefined();
    expect(
      templates?.get(
        ".agents/skills/trellis-spec-bootstrap/references/spec-writing.md",
      ),
    ).toBeDefined();
    expect(templates?.get(".pi/agents/trellis-implement.md")).toContain(
      "Required: Load Trellis Context First",
    );
    expect(templates?.get(".pi/extensions/trellis/index.ts")).toBe(
      replacePythonCommandLiterals(getPiExtensionTemplate()),
    );
    expect(templates?.get(".pi/settings.json")).toBe(
      resolvePlaceholders(getPiSettings().content),
    );
  });

  it("collectPlatformTemplates('droid') maps commands under .factory/commands/trellis/", () => {
    const templates = collectPlatformTemplates("droid");
    expect(templates).toBeInstanceOf(Map);
    // Droid is agent-capable → start.md not emitted.
    expect(
      templates?.get(".factory/commands/trellis/start.md"),
    ).toBeUndefined();
    expect(
      templates?.get(".factory/commands/trellis/finish-work.md"),
    ).toBeDefined();
    expect(
      templates?.get(".factory/commands/trellis/continue.md"),
    ).toBeDefined();
  });

  it.each(PLATFORM_IDS)("configures %s without throwing", async (id) => {
    const platformDir = fs.mkdtempSync(
      path.join(os.tmpdir(), `trellis-cfg-${id}-`),
    );
    try {
      setWriteMode("force");
      await expect(configurePlatform(id, platformDir)).resolves.not.toThrow();
    } finally {
      fs.rmSync(platformDir, { recursive: true, force: true });
    }
  });

  it("collectPlatformTemplates('codex') resolves placeholders in hooks.json", () => {
    const templates = collectPlatformTemplates("codex");
    expect(templates).toBeInstanceOf(Map);
    expect(templates?.get(".codex/hooks.json")).toBe(
      resolveProjectHooks(getCodexHooksConfig()),
    );
  });

  it("codex hooks.json template keeps PYTHON_CMD placeholder", () => {
    const rawTemplate = getCodexHooksConfig();
    expect(rawTemplate).toContain(
      "{{PYTHON_CMD}} -X utf8 .codex/hooks/inject-workflow-state.py",
    );
  });

  it("cursor hooks.json matches both documented and native subagent tool names", () => {
    const hooksConfig = JSON.parse(getCursorHooksConfig()) as {
      hooks: { preToolUse: { matcher: string }[] };
    };

    expect(hooksConfig.hooks.preToolUse[0].matcher).toBe("Task|Subagent");
  });

  it("collectPlatformTemplates('copilot') includes tracked + discovery hooks config", () => {
    const templates = collectPlatformTemplates("copilot");
    expect(templates).toBeInstanceOf(Map);
    // Copilot is agent-capable → start.prompt.md not emitted.
    expect(templates?.get(".github/prompts/start.prompt.md")).toBeUndefined();
    expect(
      templates?.get(".github/prompts/finish-work.prompt.md"),
    ).toBeDefined();
    expect(templates?.get(".github/prompts/continue.prompt.md")).toBeDefined();
    expect(templates?.get(".github/copilot/hooks.json")).toBe(
      resolvePlaceholders(getCopilotHooksConfig()),
    );
    expect(templates?.get(".github/hooks/trellis.json")).toBe(
      resolvePlaceholders(getCopilotHooksConfig()),
    );
  });

  it("copilot hooks.json template keeps PYTHON_CMD placeholder", () => {
    const rawTemplate = getCopilotHooksConfig();
    expect(rawTemplate).toContain(
      "{{PYTHON_CMD}} .github/copilot/hooks/session-start.py",
    );
  });
});
