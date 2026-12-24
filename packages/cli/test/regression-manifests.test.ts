import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearManifestCache,
  getAllMigrationVersions,
  getMigrationsForVersion,
} from "../src/migrations/index.js";
import { collectPlatformTemplates } from "../src/configurators/index.js";

afterEach(() => {
  clearManifestCache();
});

// =============================================================================
// 6. Cross-version Migration Consistency
// =============================================================================

describe("regression: prerelease→stable version stamp (rc.6→0.3.0)", () => {
  it("[0.3.0] rc→stable upgrade returns no migrations (all already applied)", () => {
    const migrations = getMigrationsForVersion("0.3.0-rc.6", "0.3.0");
    expect(migrations).toEqual([]);
  });

  it("[0.3.0] 0.3.0 manifest exists and is well-formed", () => {
    const versions = getAllMigrationVersions();
    expect(versions).toContain("0.3.0");
  });

  it("[0.3.0] prerelease sorts before stable in version ordering", () => {
    const versions = getAllMigrationVersions();
    const rcIdx = versions.indexOf("0.3.0-rc.6");
    const stableIdx = versions.indexOf("0.3.0");
    expect(rcIdx).not.toBe(-1);
    expect(stableIdx).not.toBe(-1);
    expect(rcIdx).toBeLessThan(stableIdx);
  });
});

describe("regression: migration manifest consistency", () => {
  it("all manifest JSON files are loaded", () => {
    const manifestDir = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "../src/migrations/manifests",
    );
    const jsonFiles = fs
      .readdirSync(manifestDir)
      .filter((f) => f.endsWith(".json"));
    const versions = getAllMigrationVersions();
    expect(versions.length).toBe(jsonFiles.length);
    expect(versions.length).toBeGreaterThan(0);
  });

  it("version ordering is strictly ascending", () => {
    const versions = getAllMigrationVersions();
    // Check known ordering constraints
    const knownOrder = [
      "0.1.9",
      "0.2.0",
      "0.2.12",
      "0.2.13",
      "0.2.14",
      "0.2.15",
      "0.3.0-beta.0",
      "0.3.0-beta.1",
      "0.3.0-beta.2",
      "0.3.0-beta.3",
      "0.3.0-beta.4",
      "0.3.0-beta.5",
    ];
    for (let i = 0; i < knownOrder.length; i++) {
      const idx = versions.indexOf(knownOrder[i]);
      expect(idx, `${knownOrder[i]} should be in versions`).not.toBe(-1);
      if (i > 0) {
        const prevIdx = versions.indexOf(knownOrder[i - 1]);
        expect(
          idx,
          `${knownOrder[i]} should come after ${knownOrder[i - 1]}`,
        ).toBeGreaterThan(prevIdx);
      }
    }
  });

  it("[beta.0] shell-to-python migration uses only renames (no deletes)", () => {
    const migrations = getMigrationsForVersion("0.2.15", "0.3.0-beta.0");
    const renames = migrations.filter((m) => m.type === "rename");
    const deletes = migrations.filter((m) => m.type === "delete");
    expect(renames.length).toBeGreaterThan(0);
    expect(deletes.length).toBe(0);
  });

  it("[#57] shell archive migrations use rename type with correct from/to paths", () => {
    const migrations = getMigrationsForVersion("0.2.15", "0.3.0-beta.0");
    const shellArchives = migrations.filter((m) =>
      m.to?.includes("scripts-shell-archive"),
    );
    // 19 shell scripts should be archived
    expect(shellArchives.length).toBe(19);
    for (const m of shellArchives) {
      expect(m.type).toBe("rename");
      expect(m.from).toMatch(/\.trellis\/scripts\/.*\.sh$/);
      expect(m.to).toMatch(/\.trellis\/scripts-shell-archive\/.*\.sh$/);
      // The filename should be preserved
      const fromFile = m.from.split("/").pop();
      const toFile = (m.to as string).split("/").pop();
      expect(toFile).toBe(fromFile);
    }
  });

  it("[#57] shell archive covers all three subdirectories", () => {
    const migrations = getMigrationsForVersion("0.2.15", "0.3.0-beta.0");
    const shellArchives = migrations.filter((m) =>
      m.to?.includes("scripts-shell-archive"),
    );
    const topLevel = shellArchives.filter(
      (m) => !m.from.includes("/common/") && !m.from.includes("/multi-agent/"),
    );
    const common = shellArchives.filter((m) => m.from.includes("/common/"));
    const multiAgent = shellArchives.filter((m) =>
      m.from.includes("/multi-agent/"),
    );
    expect(topLevel.length).toBe(6);
    expect(common.length).toBe(8);
    expect(multiAgent.length).toBe(5);
  });

  it("[0.2.14] command namespace migration renames exist", () => {
    const migrations = getMigrationsForVersion("0.2.13", "0.2.14");
    expect(migrations.length).toBeGreaterThan(0);
    // Should include commands moved to trellis/ subdirectory
    const claudeRenames = migrations.filter(
      (m) => m.type === "rename" && m.from.startsWith(".claude/commands/"),
    );
    expect(claudeRenames.length).toBeGreaterThan(0);
  });

  // v0.5.0-beta.0: 5 user-facing commands became auto-triggered skills across all platforms.
  // Manifest must contain 13 source layers × 5 commands = 65 rename entries so upgraders
  // don't end up with old command files alongside new skill files.
  describe("[0.5.0-beta.0] command→skill rename coverage", () => {
    const COMMANDS = [
      "before-dev",
      "brainstorm",
      "break-loop",
      "check",
      "update-spec",
    ] as const;

    type PathFn = (name: string) => string;
    const PLATFORMS: { id: string; from: PathFn; to: PathFn }[] = [
      {
        id: "claude",
        from: (n) => `.claude/commands/trellis/${n}.md`,
        to: (n) => `.claude/skills/trellis-${n}/SKILL.md`,
      },
      {
        id: "cursor",
        from: (n) => `.cursor/commands/trellis-${n}.md`,
        to: (n) => `.cursor/skills/trellis-${n}/SKILL.md`,
      },
      {
        id: "opencode",
        from: (n) => `.opencode/commands/trellis/${n}.md`,
        to: (n) => `.opencode/skills/trellis-${n}/SKILL.md`,
      },
      {
        id: "codebuddy",
        from: (n) => `.codebuddy/commands/trellis/${n}.md`,
        to: (n) => `.codebuddy/skills/trellis-${n}/SKILL.md`,
      },
      {
        id: "droid",
        from: (n) => `.factory/commands/trellis/${n}.md`,
        to: (n) => `.factory/skills/trellis-${n}/SKILL.md`,
      },
      {
        id: "gemini",
        from: (n) => `.gemini/commands/trellis/${n}.toml`,
        to: (n) => `.gemini/skills/trellis-${n}/SKILL.md`,
      },
      {
        id: "copilot",
        from: (n) => `.github/prompts/${n}.prompt.md`,
        to: (n) => `.github/skills/trellis-${n}/SKILL.md`,
      },
      {
        id: "kilo",
        from: (n) => `.kilocode/workflows/${n}.md`,
        to: (n) => `.kilocode/skills/trellis-${n}/SKILL.md`,
      },
      {
        id: "antigravity",
        from: (n) => `.agent/workflows/${n}.md`,
        to: (n) => `.agent/skills/trellis-${n}/SKILL.md`,
      },
      {
        // Devin shipped as "windsurf" (.windsurf/) at 0.5.0-beta.0 — this
        // historical manifest predates the Windsurf → Devin rename, so the
        // rename entries here are still keyed on the old .windsurf/ paths.
        id: "devin (legacy .windsurf/)",
        from: (n) => `.windsurf/workflows/trellis-${n}.md`,
        to: (n) => `.windsurf/skills/trellis-${n}/SKILL.md`,
      },
      {
        id: "kiro",
        from: (n) => `.kiro/skills/${n}/SKILL.md`,
        to: (n) => `.kiro/skills/trellis-${n}/SKILL.md`,
      },
      {
        id: "qoder",
        from: (n) => `.qoder/skills/${n}/SKILL.md`,
        to: (n) => `.qoder/skills/trellis-${n}/SKILL.md`,
      },
      {
        id: "shared",
        from: (n) => `.agents/skills/${n}/SKILL.md`,
        to: (n) => `.agents/skills/trellis-${n}/SKILL.md`,
      },
    ];

    it("has at least 65 rename entries for command→skill (13 platforms × 5 commands)", () => {
      const migrations = getMigrationsForVersion("0.4.0", "0.5.0-beta.0");
      const renames = migrations.filter((m) => m.type === "rename");
      // >= because additional non-command→skill renames may exist (e.g. finish-work
      // relocation under trellis- namespace on skill-only platforms).
      expect(renames.length).toBeGreaterThanOrEqual(
        PLATFORMS.length * COMMANDS.length,
      );
    });

    it("every platform × command pair has a matching rename entry", () => {
      const migrations = getMigrationsForVersion("0.4.0", "0.5.0-beta.0");
      const renames = migrations.filter((m) => m.type === "rename");
      const index = new Map(renames.map((m) => [m.from, m.to]));

      for (const p of PLATFORMS) {
        for (const c of COMMANDS) {
          const expectedFrom = p.from(c);
          const expectedTo = p.to(c);
          expect(
            index.has(expectedFrom),
            `missing rename for ${p.id}:${c} (${expectedFrom})`,
          ).toBe(true);
          expect(index.get(expectedFrom)).toBe(expectedTo);
        }
      }
    });

    it("breaking + recommendMigrate flags are both set (drives gate)", () => {
      // The update.ts breaking-change gate only fires when BOTH flags are true.
      // If either gets dropped accidentally, users upgrading from 0.4.x can half-migrate
      // by running `trellis update` without `--migrate`.
      const manifestPath = path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "../src/migrations/manifests/0.5.0-beta.0.json",
      );
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as {
        breaking?: boolean;
        recommendMigrate?: boolean;
      };
      expect(manifest.breaking).toBe(true);
      expect(manifest.recommendMigrate).toBe(true);
    });
  });
});

// =============================================================================
// 7. collectTemplates Path Consistency
// =============================================================================

describe("regression: collectTemplates paths match init directory structure (0.3.1)", () => {
  it("[0.3.1] all platforms with commands use consistent trellis/ subdirectory", () => {
    const platformsWithCommands = ["claude-code", "gemini"] as const;
    for (const id of platformsWithCommands) {
      const templates = collectPlatformTemplates(id);
      if (!templates) continue;
      const commandKeys = [...templates.keys()].filter((k) =>
        k.includes("/commands/"),
      );
      for (const key of commandKeys) {
        expect(
          key,
          `${id} command path should include trellis/ subdirectory: ${key}`,
        ).toContain("/commands/trellis/");
      }
    }
  });

  it("[0.3.4] kilo uses workflows/ for commands and skills/ for skills", () => {
    const templates = collectPlatformTemplates("kilo");
    expect(templates).toBeInstanceOf(Map);
    if (!templates) return;
    const keys = [...templates.keys()];
    for (const key of keys) {
      expect(
        key.startsWith(".kilocode/workflows/") ||
          key.startsWith(".kilocode/skills/") ||
          [
            ".kilocode/plugin/trellis-spec.js",
            ".kilocode/lib/spec-context.js",
            ".kilocode/hooks/inject-spec-context.py",
          ].includes(key),
        `kilo path should use workflows/ or skills/: ${key}`,
      ).toBe(true);
    }
  });

  it("[devin] devin uses workflows/ instead of commands/trellis/", () => {
    const templates = collectPlatformTemplates("devin");
    expect(templates).toBeInstanceOf(Map);
    if (!templates) return;
    const keys = [...templates.keys()];
    for (const key of keys) {
      expect(
        key.startsWith(".devin/workflows/") ||
          key.startsWith(".devin/skills/") ||
          [
            ".devin/hooks.v1.json",
            ".devin/hooks/inject-spec-context.py",
            ".devin/hooks/inject-shell-session-context.py",
          ].includes(key),
        `devin path should use workflows/ or skills/: ${key}`,
      ).toBe(true);
    }
  });

  it("[codex] collectTemplates tracks both .agents skills and .codex assets", () => {
    const templates = collectPlatformTemplates("codex");
    expect(templates).toBeInstanceOf(Map);
    if (!templates) return;

    const keys = [...templates.keys()];
    expect(keys.some((key) => key.startsWith(".agents/skills/"))).toBe(true);
    expect(keys.some((key) => key.startsWith(".codex/agents/"))).toBe(true);
    expect(keys.some((key) => key.startsWith(".codex/hooks/"))).toBe(true);
    expect(keys).toContain(".codex/hooks.json");
    expect(keys).toContain(".codex/config.toml");
  });

  it("[copilot] collectTemplates tracks hooks and VS Code discovery config", () => {
    const templates = collectPlatformTemplates("copilot");
    expect(templates).toBeInstanceOf(Map);
    if (!templates) return;

    const keys = [...templates.keys()];
    expect(keys.some((key) => key.startsWith(".github/prompts/"))).toBe(true);
    // Copilot is agent-capable → start.prompt.md is not generated;
    // session-start hook injects workflow overview instead.
    expect(keys).not.toContain(".github/prompts/start.prompt.md");
    expect(keys).toContain(".github/prompts/finish-work.prompt.md");
    expect(keys).toContain(".github/prompts/continue.prompt.md");
    expect(keys.some((key) => key.startsWith(".github/copilot/hooks/"))).toBe(
      true,
    );
    expect(keys).toContain(".github/copilot/hooks.json");
    expect(keys).toContain(".github/hooks/trellis.json");
  });

  it("[zcode] collectTemplates tracks hooks + config.json and filters start command", () => {
    const templates = collectPlatformTemplates("zcode");
    expect(templates).toBeInstanceOf(Map);
    if (!templates) return;

    const keys = [...templates.keys()];
    // Shared hooks written to .zcode/hooks/
    expect(keys).toContain(".zcode/hooks/session-start.py");
    expect(keys).toContain(".zcode/hooks/inject-workflow-state.py");
    expect(keys).toContain(".zcode/hooks/inject-subagent-context.py");
    // Workspace hook registration
    expect(keys).toContain(".zcode/config.json");
    // agentCapable && hasHooks → start command is filtered out.
    expect(keys).not.toContain(".zcode/commands/trellis/start.md");
    expect(keys).toContain(".zcode/commands/trellis/finish-work.md");
    expect(keys).toContain(".zcode/commands/trellis/continue.md");
  });
});
