import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  getManagedBlock,
  mergeManagedBlockContent,
} from "../src/commands/managed-blocks.js";
import { scrubManagedMarkdownBlock } from "../src/utils/uninstall-scrubbers.js";
import {
  replacePythonCommandLiterals,
  resolveProjectHooks,
  setResolvedPythonCommand,
} from "../src/configurators/shared.js";
import {
  TRELLIS_BLOCK_END,
  TRELLIS_BLOCK_START,
} from "../src/utils/managed-paths.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function pythonExe(): string {
  return process.platform === "win32" ? "python" : "python3";
}

afterEach(() => {
  setResolvedPythonCommand("python3");
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("audit regressions: managed blocks, configurators, and shared hooks", () => {
  it("ignores managed markers inside fenced code blocks and rejects orphan markers", () => {
    const template = `${TRELLIS_BLOCK_START}\nmanaged v2\n${TRELLIS_BLOCK_END}\n`;
    const withCodeExample = [
      "# User Doc",
      "```markdown",
      TRELLIS_BLOCK_START,
      "example only",
      "```",
      "",
      "Important user text",
    ].join("\n");

    expect(
      getManagedBlock(withCodeExample, TRELLIS_BLOCK_START, TRELLIS_BLOCK_END),
    ).toBeNull();
    const merged = mergeManagedBlockContent(
      withCodeExample,
      template,
      TRELLIS_BLOCK_START,
      TRELLIS_BLOCK_END,
    );
    expect(merged).toContain("Important user text");
    expect(merged).toContain("managed v2");

    const orphan = `# User Doc\n${TRELLIS_BLOCK_START}\nImportant user text\n`;
    expect(() =>
      mergeManagedBlockContent(
        orphan,
        template,
        TRELLIS_BLOCK_START,
        TRELLIS_BLOCK_END,
      ),
    ).toThrow(/Malformed or duplicate managed block markers/);

    // Inline multi-backtick code span must not open an unclosed fence
    const inlineTicks = [
      "```inline```",
      "Keep me",
      TRELLIS_BLOCK_START,
      "old managed",
      TRELLIS_BLOCK_END,
    ].join("\n");
    const updated = mergeManagedBlockContent(
      inlineTicks,
      template,
      TRELLIS_BLOCK_START,
      TRELLIS_BLOCK_END,
    );
    expect(updated).toContain("managed v2");
    expect(updated).not.toContain("old managed");

    // Scrubbing ignores marker examples inside fenced blocks
    const scrubDoc = [
      "```md",
      TRELLIS_BLOCK_START,
      "```",
      "User prose",
      TRELLIS_BLOCK_START,
      "managed v2",
      TRELLIS_BLOCK_END,
    ].join("\n");
    const scrubbed = scrubManagedMarkdownBlock(
      scrubDoc,
      TRELLIS_BLOCK_START,
      TRELLIS_BLOCK_END,
    );
    expect(scrubbed.content).toContain("User prose");
    expect(scrubbed.content).not.toContain("managed v2");
  });

  it("does not corrupt quoted JS python3 ternaries in replacePythonCommandLiterals", () => {
    setResolvedPythonCommand("python");
    const js = 'const PYTHON_CMD = platform() === "win32" ? "python" : "python3"\n';
    expect(replacePythonCommandLiterals(js)).toBe(js);

    const cmd = 'run python3 -X utf8 custom.py\n';
    expect(replacePythonCommandLiterals(cmd)).toBe("run python -X utf8 custom.py\n");
  });

  it("wraps devin hooks in resolveProjectHooks", () => {
    const raw = '{"command": "{{PYTHON_CMD}} .devin/hooks/session-start.py"}';
    const resolved = resolveProjectHooks(raw);
    expect(resolved).toContain(".trellis/scripts/python.cjs");
    expect(resolved).toContain(".devin/hooks/session-start.py");
  });

  it("parses compound and quoted task.py commands in inject-shell-session-context.py", () => {
    const script = path.join(
      repoRoot,
      "packages/cli/src/templates/shared-hooks/inject-shell-session-context.py",
    );
    const pyCode = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("hook", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
print(json.dumps([
  mod._extract_task_subcommands('python .trellis/scripts/task.py start 01-21-foo; echo ok'),
  mod._extract_task_subcommands('python .trellis/scripts/task.py start "01-21-bar" && echo done'),
  mod._extract_task_subcommands('python .trellis/scripts/task.py create fix#123 --no-start'),
]))
`;
    const out = execFileSync(pythonExe(), ["-c", pyCode, script], {
      encoding: "utf-8",
      windowsHide: true,
    });
    const [first, second, third] = JSON.parse(out) as { name: string; task_ref?: string }[][];
    expect(first?.[0]?.name).toBe("start");
    expect(first?.[0]?.task_ref).toBe("01-21-foo");
    expect(second?.[0]?.name).toBe("start");
    expect(second?.[0]?.task_ref).toBe("01-21-bar");
    expect(third).toEqual([]);
  });

  it("blocks unauthorized subagent when host reports cwd='/' or cwd=null", () => {
    const dir = makeTempDir("trellis-hook-cwd-");
    fs.mkdirSync(path.join(dir, ".trellis", "scripts"), { recursive: true });
    fs.cpSync(
      path.join(repoRoot, "packages/cli/src/templates/trellis/scripts"),
      path.join(dir, ".trellis", "scripts"),
      { recursive: true },
    );
    fs.writeFileSync(
      path.join(dir, ".trellis", "config.yaml"),
      "dispatch_mode: inline\n",
      "utf-8",
    );

    const hookDir = path.join(dir, ".claude", "hooks");
    fs.mkdirSync(hookDir, { recursive: true });
    const hook = path.join(hookDir, "inject-subagent-context.py");
    fs.copyFileSync(
      path.join(
        repoRoot,
        "packages/cli/src/templates/shared-hooks/inject-subagent-context.py",
      ),
      hook,
    );

    for (const badCwd of ["/", null]) {
      const payload = JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Task",
        cwd: badCwd,
        tool_input: { subagent_type: "implement", prompt: "do work" },
      });
      const out = execFileSync(pythonExe(), [hook], {
        cwd: dir,
        input: payload,
        encoding: "utf-8",
        windowsHide: true,
      }).trim();
      const parsed = JSON.parse(out) as {
        hookSpecificOutput?: { permissionDecision?: string };
      };
      expect(parsed.hookSpecificOutput?.permissionDecision).toBe("deny");
    }
  });
});
