import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";

afterEach(() => {
  clearManifestCache();
});

// =============================================================================
// regression: dogfood ↔ shipped Python script parity
// =============================================================================

describe("regression: .trellis/scripts stays byte-identical to templates/trellis/scripts", () => {
  // `.trellis/scripts/` is Trellis's own dogfood copy;
  // `packages/cli/src/templates/trellis/scripts/` is what ships to users.
  // They are two physical copies of the same 28 files and nothing enforced
  // parity, so one-sided edits landed silently — PR #390 changed the template's
  // `common/session_context.py` upgrade hint and left the dogfood copy on the
  // old wording for a month. This test turns that whole class of drift into a
  // build failure.
  const __dirnameParity = path.dirname(fileURLToPath(import.meta.url));
  const parityRepoRoot = path.resolve(__dirnameParity, "../../..");
  const dogfoodScriptsRoot = path.join(parityRepoRoot, ".trellis", "scripts");
  const templateScriptsRoot = path.join(
    parityRepoRoot,
    "packages/cli/src/templates/trellis/scripts",
  );

  function listScriptFiles(root: string): string[] {
    const found: string[] = [];
    function walk(dir: string, prefix: string): void {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (entry.name === "__pycache__") continue;
          walk(path.join(dir, entry.name), `${prefix}${entry.name}/`);
        } else if (entry.name.endsWith(".py") || entry.name.endsWith(".cjs")) {
          found.push(`${prefix}${entry.name}`);
        }
      }
    }
    walk(root, "");
    return found.sort();
  }

  const templateFiles = listScriptFiles(templateScriptsRoot);

  it("both trees hold the same set of .py and .cjs files", () => {
    const dogfoodFiles = listScriptFiles(dogfoodScriptsRoot);
    expect(
      dogfoodFiles,
      "`.trellis/scripts/` and `packages/cli/src/templates/trellis/scripts/` " +
        "must hold the same .py/.cjs files — a script added to (or deleted from) " +
        "one tree must be mirrored in the other.",
    ).toEqual(templateFiles);
  });

  for (const relativePath of templateFiles) {
    it(`${relativePath} is byte-identical in both trees`, () => {
      const dogfoodPath = path.join(dogfoodScriptsRoot, relativePath);
      expect(
        fs.existsSync(dogfoodPath),
        `.trellis/scripts/${relativePath} is missing (template has it)`,
      ).toBe(true);
      const dogfoodBytes = fs.readFileSync(dogfoodPath);
      const templateBytes = fs.readFileSync(
        path.join(templateScriptsRoot, relativePath),
      );
      expect(
        dogfoodBytes.equals(templateBytes),
        `.trellis/scripts/${relativePath} has drifted from ` +
          `packages/cli/src/templates/trellis/scripts/${relativePath}. ` +
          `Edit both copies, never one.`,
      ).toBe(true);
    });
  }
});

describe("regression: compat alias must not win platform detection", () => {
  // CodeBuddy, ZCode and Trae all set CLAUDE_PROJECT_DIR beside their own
  // variable. `_detect_platform` walks the map in insertion order, so a
  // CLAUDE_PROJECT_DIR entry placed before the vendor keys detects every one
  // of those hosts as `claude`. The context key then becomes
  // `claude_<their-session-id>`, which never matches the session file
  // `task.py start` wrote under the host's real name — every turn reports
  // no_task while the pointer sits on disk.
  //
  // Observed on CodeBuddy IDE 4.10.4: `codebuddy_ae54840e….json` in
  // .trellis/.runtime/sessions/ next to `update-check-claude_ae54840e….marker`
  // — same session id, two different platform prefixes.
  const HOOKS_WITH_DETECTION = ["inject-workflow-state.py", "session-start.py"];

  for (const hook of HOOKS_WITH_DETECTION) {
    it(`${hook} checks CLAUDE_PROJECT_DIR after every vendor key`, () => {
      const source = fs.readFileSync(
        path.join(
          path.resolve(__dirname, ".."),
          "src/templates/shared-hooks",
          hook,
        ),
        "utf-8",
      );
      const block = /env_map\s*=\s*\{([\s\S]*?)\}/.exec(source);
      expect(block, `${hook}: no env_map found`).not.toBeNull();

      const keys = [
        ...(block?.[1] ?? "").matchAll(/"([A-Z_]+_PROJECT_DIR)"/g),
      ].map((m) => m[1]);
      expect(keys.length).toBeGreaterThan(3);
      expect(
        keys.indexOf("CLAUDE_PROJECT_DIR"),
        `${hook}: CLAUDE_PROJECT_DIR is a compat alias several hosts also set; ` +
          `it must be checked last or they are all detected as claude`,
      ).toBe(keys.length - 1);
    });
  }
});
