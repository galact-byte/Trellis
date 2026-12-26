import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";

afterEach(() => {
  clearManifestCache();
});

describe("regression: configSectionsAdded (issue-codex-dispatch-mode)", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-config-section-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("[config-sections] extractConfigSection returns content between matching separator and next separator", async () => {
    const { extractConfigSection } = await import("../src/commands/update.js");
    const fake = [
      "# Header preamble",
      "",
      "#-------------------------------------------------------------------------------",
      "# First Section",
      "#-------------------------------------------------------------------------------",
      "first_key: value",
      "",
      "#-------------------------------------------------------------------------------",
      "# Second Section",
      "#-------------------------------------------------------------------------------",
      "# second_key: comment",
      "second_key: 2",
      "",
      "#-------------------------------------------------------------------------------",
      "# Third Section",
      "#-------------------------------------------------------------------------------",
      "third_key: 3",
    ].join("\n");

    const second = extractConfigSection(fake, "Second Section");
    expect(second).not.toBeNull();
    expect(second).toContain("# Second Section");
    expect(second).toContain("second_key: 2");
    // Must stop before the next separator block
    expect(second).not.toContain("Third Section");
    expect(second).not.toContain("third_key: 3");

    // Last section runs to EOF
    const third = extractConfigSection(fake, "Third Section");
    expect(third).not.toBeNull();
    expect(third).toContain("third_key: 3");

    // Missing heading returns null
    expect(extractConfigSection(fake, "Nonexistent Section")).toBeNull();
  });

  it("[config-sections] applyConfigSectionsAdded appends section when sentinel missing, idempotent on rerun", async () => {
    const { applyConfigSectionsAdded } =
      await import("../src/commands/update.js");
    const trellisDir = path.join(tmpDir, ".trellis");
    fs.mkdirSync(trellisDir, { recursive: true });
    const userConfigPath = path.join(trellisDir, "config.yaml");
    const userConfig = [
      "# Trellis Configuration",
      'session_commit_message: "chore: record journal"',
      "",
    ].join("\n");
    fs.writeFileSync(userConfigPath, userConfig);

    const bundledTemplate = [
      "# Trellis Configuration",
      'session_commit_message: "chore: record journal"',
      "",
      "#-------------------------------------------------------------------------------",
      "# Codex (sub-agent dispatch behavior)",
      "#-------------------------------------------------------------------------------",
      "# codex:",
      "#   dispatch_mode: sub-agent",
      "",
    ].join("\n");

    const entries = [
      {
        file: ".trellis/config.yaml",
        sentinel: "codex:",
        sectionHeading: "Codex (sub-agent dispatch behavior)",
      },
    ];
    const bundled = new Map<string, string>([
      [".trellis/config.yaml", bundledTemplate],
    ]);

    const first = applyConfigSectionsAdded(entries, tmpDir, bundled);
    expect(first.appended).toBe(1);
    const after = fs.readFileSync(userConfigPath, "utf-8");
    expect(after).toContain("# Codex (sub-agent dispatch behavior)");
    expect(after).toContain("codex:");
    expect(after).toContain("dispatch_mode: sub-agent");

    // Rerun: sentinel now present, no append.
    const second = applyConfigSectionsAdded(entries, tmpDir, bundled);
    expect(second.appended).toBe(0);
    const after2 = fs.readFileSync(userConfigPath, "utf-8");
    expect(after2).toBe(after);
  });

  it("[config-sections] applyConfigSectionsAdded skips when target file does not exist", async () => {
    const { applyConfigSectionsAdded } =
      await import("../src/commands/update.js");
    const result = applyConfigSectionsAdded(
      [
        {
          file: ".trellis/config.yaml",
          sentinel: "codex:",
          sectionHeading: "Codex (sub-agent dispatch behavior)",
        },
      ],
      tmpDir,
      new Map<string, string>([[".trellis/config.yaml", "# fake template"]]),
    );
    expect(result.appended).toBe(0);
  });

  it.each(["0.5.6", "0.5.7", "0.5.11"])(
    "restores missing Codex guidance exactly once from %s",
    async (version) => {
      const { getConfigSectionsAddedBetween } =
        await import("../src/migrations/index.js");
      const { applyConfigSectionsAdded } =
        await import("../src/commands/update.js");
      const entries = getConfigSectionsAddedBetween(version, "0.6.0").filter(
        (entry) => entry.sentinel === "codex:",
      );
      const file = ".trellis/config.yaml";
      const target = path.join(tmpDir, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, "dispatch_mode: inline\n");
      const bundled = new Map([
        [file, fs.readFileSync("src/templates/trellis/config.yaml", "utf8")],
      ]);
      expect(applyConfigSectionsAdded(entries, tmpDir, bundled).appended).toBe(
        1,
      );
      expect(applyConfigSectionsAdded(entries, tmpDir, bundled).appended).toBe(
        0,
      );
      expect(fs.readFileSync(target, "utf8")).toMatch(
        /^dispatch_mode: inline\n[\s\S]*# codex:/,
      );
    },
  );

  it("[config-sections] manifest 0.5.7 declares the codex dispatch_mode section", () => {
    const manifestPath = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "src",
      "migrations",
      "manifests",
      "0.5.7.json",
    );
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as {
      version: string;
      configSectionsAdded?: {
        file: string;
        sentinel: string;
        sectionHeading: string;
      }[];
    };
    expect(manifest.version).toBe("0.5.7");
    expect(manifest.configSectionsAdded).toBeDefined();
    const entry = manifest.configSectionsAdded?.[0];
    expect(entry?.file).toBe(".trellis/config.yaml");
    expect(entry?.sentinel).toBe("codex:");
    expect(entry?.sectionHeading).toBe("Codex (dispatch behavior)");
  });

  it("[config-sections] bundled config.yaml template contains the new Codex section", () => {
    // Ensures the section the manifest points at actually exists in the
    // bundled template — protects against renaming heading without updating
    // the manifest entry.
    const tmplPath = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "src",
      "templates",
      "trellis",
      "config.yaml",
    );
    const tmpl = fs.readFileSync(tmplPath, "utf-8");
    expect(tmpl).toContain("# Codex (dispatch behavior)");
    expect(tmpl).toContain("dispatch_mode");
  });
});
