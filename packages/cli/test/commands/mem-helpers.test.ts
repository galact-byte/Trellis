/**
 * Tier-1 unit tests for the `trellis mem` CLI-layer helpers.
 *
 * The reusable retrieval / search / cleaning primitives moved to
 * `@galact-byte/trellis-core/mem` and are covered by `packages/core/test/mem/*`.
 * What remains here is CLI-only: argv parsing, flag → core-filter translation,
 * and terminal formatting.
 */

import { describe, it, expect, vi } from "vitest";
import * as nodePath from "node:path";

import {
  parseArgv,
  buildFilter,
  shortDate,
  shortPath,
} from "../../src/commands/mem.js";

// =============================================================================
// parseArgv
// =============================================================================

describe("parseArgv", () => {
  it("recognizes short help before and after the subcommand", () => {
    expect(parseArgv(["-h"]).cmd).toBe("help");
    expect(parseArgv(["list", "-h"]).flags.help).toBe(true);
  });
  it.each(["json", "global", "include-children"])(
    "keeps positional arguments after --%s",
    (flag) => {
      expect(parseArgv(["search", `--${flag}`, "term"])).toEqual(
        parseArgv(["search", "term", `--${flag}`]),
      );
    },
  );
  it("defaults cmd to 'list' when argv is empty", () => {
    const r = parseArgv([]);
    expect(r.cmd).toBe("list");
    expect(r.positional).toEqual([]);
    expect(r.flags).toEqual({});
  });

  it("collects positional args after the command", () => {
    const r = parseArgv(["search", "memory", "leak"]);
    expect(r.cmd).toBe("search");
    expect(r.positional).toEqual(["memory", "leak"]);
  });

  it("parses --flag value pairs and standalone --flag as boolean", () => {
    const r = parseArgv([
      "list",
      "--platform",
      "claude",
      "--global",
      "--limit",
      "10",
    ]);
    expect(r.flags.platform).toBe("claude");
    expect(r.flags.global).toBe(true);
    expect(r.flags.limit).toBe("10");
  });

  it("treats trailing --flag (no value) as boolean true", () => {
    const r = parseArgv(["list", "--json"]);
    expect(r.flags.json).toBe(true);
  });
});

// =============================================================================
// buildFilter
// =============================================================================

describe("buildFilter", () => {
  it("rejects impossible or missing dates without normalizing overflow", () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("invalid date");
    });
    try {
      for (const flag of ["since", "until"]) {
        for (const value of ["2026-02-31", "2025-02-29", true])
          expect
            .soft(() => buildFilter({ [flag]: value }))
            .toThrow("invalid date");
      }
      expect(buildFilter({ since: "2024-02-29" }).since).toEqual(
        new Date("2024-02-29"),
      );
    } finally {
      exit.mockRestore();
    }
  });
  it("defaults platform to 'all' and limit to 50, scoping to cwd", () => {
    const f = buildFilter({});
    expect(f.platform).toBe("all");
    expect(f.limit).toBe(50);
    expect(f.cwd).toBe(process.cwd());
    expect(f.since).toBeUndefined();
    expect(f.until).toBeUndefined();
  });

  it("accepts pi as a platform filter", () => {
    const f = buildFilter({ platform: "pi", global: true });
    expect(f.platform).toBe("pi");
    expect(f.cwd).toBeUndefined();
  });

  it("accepts zcode as a platform filter", () => {
    const f = buildFilter({ platform: "zcode", global: true });
    expect(f.platform).toBe("zcode");
    expect(f.cwd).toBeUndefined();
  });

  it("accepts devin as a platform filter", () => {
    const f = buildFilter({ platform: "devin", global: true });
    expect(f.platform).toBe("devin");
    expect(f.cwd).toBeUndefined();
  });

  it("rejects unknown platforms", () => {
    expect(() => buildFilter({ platform: "gemini" })).toThrow();
  });

  it("--global drops the cwd scope", () => {
    const f = buildFilter({ global: true });
    expect(f.cwd).toBeUndefined();
  });

  it("parses --since as inclusive lower bound and --until as end-of-day UTC", () => {
    const f = buildFilter({ since: "2026-04-01", until: "2026-04-30" });
    expect(f.since?.toISOString()).toBe("2026-04-01T00:00:00.000Z");
    // until gets `T23:59:59.999Z` appended so the filter is inclusive of the
    // entire day, not midnight (off-by-one trap the PRD called out).
    expect(f.until?.toISOString()).toBe("2026-04-30T23:59:59.999Z");
  });

  it("--cwd overrides process.cwd() and resolves relative paths", () => {
    const cwd = nodePath.join("some", "relative", "path");
    const f = buildFilter({ cwd });
    expect(f.cwd).toBe(nodePath.resolve(cwd));
  });
});

// =============================================================================
// shortDate / shortPath
// =============================================================================

describe("shortDate", () => {
  it("returns blank padding when iso is undefined", () => {
    expect(shortDate(undefined)).toBe("         ");
  });

  it("trims iso to 'YYYY-MM-DD HH:MM' and replaces T with space", () => {
    expect(shortDate("2026-04-15T13:30:45.123Z")).toBe("2026-04-15 13:30");
  });

  it("preserves a too-short iso without crashing", () => {
    expect(shortDate("2026")).toBe("2026");
  });
});

describe("shortPath", () => {
  it("returns '(no cwd)' for undefined", () => {
    expect(shortPath(undefined)).toBe("(no cwd)");
  });

  it("replaces $HOME with ~", async () => {
    const os = await import("node:os");
    const home = os.homedir();
    expect(shortPath(`${home}/projects/foo`)).toBe("~/projects/foo");
  });

  it("leaves paths outside HOME untouched", () => {
    expect(shortPath("/etc/hosts")).toBe("/etc/hosts");
  });
});
