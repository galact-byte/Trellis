import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";
import { settingsTemplate as claudeSettingsTemplate } from "../src/templates/claude/index.js";
import {
  commonGitContext,
  commonSessionContext,
  getAllScripts,
} from "../src/templates/trellis/index.js";

afterEach(() => {
  clearManifestCache();
});

describe("regression: hook JSON format (beta.7)", () => {
  it("[beta.7] Claude settings.json is valid JSON", () => {
    expect(() => JSON.parse(claudeSettingsTemplate)).not.toThrow();
  });

  it("[beta.7] Claude settings.json has correct hook structure", () => {
    const settings = JSON.parse(claudeSettingsTemplate);
    expect(settings).toHaveProperty("hooks");
    expect(settings).not.toHaveProperty("statusLine");
    expect(settings.hooks).toHaveProperty("SessionStart");
    expect(Array.isArray(settings.hooks.SessionStart)).toBe(true);

    // Each hook entry should have matcher and hooks array
    for (const entry of settings.hooks.SessionStart) {
      expect(entry).toHaveProperty("hooks");
      expect(Array.isArray(entry.hooks)).toBe(true);
      for (const hook of entry.hooks) {
        expect(hook).toHaveProperty("type", "command");
        expect(hook).toHaveProperty("command");
        expect(hook).toHaveProperty("timeout");
      }
    }
  });

  it("[beta.7] hook commands use {{PYTHON_CMD}} placeholder (not hardcoded python3)", () => {
    const settings = JSON.parse(claudeSettingsTemplate);
    const allHookEntries = [
      ...settings.hooks.SessionStart,
      ...settings.hooks.PreToolUse,
      ...settings.hooks.PostToolUse,
    ];
    for (const entry of allHookEntries) {
      for (const hook of entry.hooks) {
        expect(hook.command).toContain("{{PYTHON_CMD}}");
        expect(hook.command).not.toMatch(/^python3?\s/);
      }
    }
  });
});

describe("regression: SessionStart reinject on clear/compact (MIN-231)", () => {
  it("[MIN-231] Claude SessionStart hooks cover startup, clear, and compact", () => {
    const settings = JSON.parse(claudeSettingsTemplate);
    const matchers = settings.hooks.SessionStart.map(
      (e: { matcher: string }) => e.matcher,
    );
    expect(matchers).toEqual(
      expect.arrayContaining(["startup", "clear", "compact"]),
    );
  });

  it("[MIN-231] all SessionStart matchers invoke session-start.py", () => {
    const settings = JSON.parse(claudeSettingsTemplate);
    for (const entry of settings.hooks.SessionStart) {
      expect(
        entry.hooks[0].command,
        `claude ${entry.matcher} should invoke session-start.py`,
      ).toContain("session-start.py");
    }
  });

  it("[MIN-231] clear and compact record a spec reset; startup does not", () => {
    const settings = JSON.parse(claudeSettingsTemplate);
    const commandsByMatcher = Object.fromEntries(
      settings.hooks.SessionStart.map(
        (entry: { matcher: string; hooks: { command: string }[] }) => [
          entry.matcher,
          entry.hooks.map((hook) => hook.command),
        ],
      ),
    );
    expect(
      commandsByMatcher.startup.some((command: string) =>
        command.includes("inject-spec-context.py"),
      ),
    ).toBe(false);
    for (const source of ["clear", "compact"]) {
      expect(commandsByMatcher[source]).toEqual(
        expect.arrayContaining([
          expect.stringContaining("inject-spec-context.py"),
        ]),
      );
    }
  });
});

describe("regression: agent-session Trellis update hint", () => {
  let tmpDir: string;
  const pythonCmd = process.platform === "win32" ? "python" : "python3";

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-update-hint-"));
    const scriptsDir = path.join(tmpDir, ".trellis", "scripts");
    for (const [relativePath, content] of getAllScripts()) {
      const absPath = path.join(scriptsDir, relativePath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, "utf-8");
    }
    fs.mkdirSync(path.join(tmpDir, ".trellis", "tasks"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, ".trellis", ".developer"),
      "name=test-dev\ninitialized_at=2026-05-09T00:00:00Z\n",
      "utf-8",
    );
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function runContextWithTrellisOutput(
    currentVersion: string,
    trellisVersionOutput: string | null,
  ): string {
    fs.writeFileSync(
      path.join(tmpDir, ".trellis", ".version"),
      `${currentVersion}\n`,
      "utf-8",
    );
    const runnerPath = path.join(tmpDir, "run-context.py");
    fs.writeFileSync(
      runnerPath,
      [
        "import os",
        "import sys",
        "from pathlib import Path",
        "sys.path.insert(0, str(Path.cwd() / '.trellis' / 'scripts'))",
        "from common import session_context",
        "output = os.environ.get('TRELLIS_VERSION_OUTPUT')",
        "session_context._fetch_trellis_version_output = lambda: None if output == '__NONE__' else output",
        "session_context.output_text(Path.cwd())",
        "",
      ].join("\n"),
      "utf-8",
    );
    return execSync(`${pythonCmd} ${JSON.stringify(runnerPath)}`, {
      cwd: tmpDir,
      encoding: "utf-8",
      env: {
        ...process.env,
        TRELLIS_VERSION_OUTPUT: trellisVersionOutput ?? "__NONE__",
        TRELLIS_CONTEXT_ID: "test-update-session",
      },
    });
  }

  function pythonFunctionBody(source: string, name: string): string {
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = source.match(
      new RegExp(`def ${escapedName}\\([\\s\\S]*?\\n(?=def |# =|$)`),
    );
    return match?.[0] ?? "";
  }

  it("shows a concise update hint when trellis --version reports a newer version", () => {
    const output = runContextWithTrellisOutput(
      "0.5.0",
      "Trellis update available: 0.5.0 → 0.5.9\nRun: trellis update\n0.5.9",
    );

    expect(output).toContain("Trellis update available: 0.5.0 -> 0.5.9");
    expect(output).toContain("run trellis update");
    expect(output).not.toContain("run trellis upgrade");
    expect(output).toContain("SESSION CONTEXT");
  });

  it("does not show a hint when installed version is equal or newer", () => {
    expect(runContextWithTrellisOutput("0.5.9", "0.5.9")).not.toContain(
      "Trellis update available",
    );
    fs.rmSync(path.join(tmpDir, ".trellis", ".runtime"), {
      recursive: true,
      force: true,
    });
    expect(runContextWithTrellisOutput("0.6.0", "0.5.9")).not.toContain(
      "Trellis update available",
    );
  });

  it("silently skips the hint when trellis --version fails or version parsing fails", () => {
    expect(runContextWithTrellisOutput("0.5.0", null)).not.toContain(
      "Trellis update available",
    );
    fs.rmSync(path.join(tmpDir, ".trellis", ".runtime"), {
      recursive: true,
      force: true,
    });
    expect(runContextWithTrellisOutput("not-a-version", "0.5.9")).not.toContain(
      "Trellis update available",
    );
  });

  it("does not burn the once-per-session marker when version lookup fails", () => {
    expect(runContextWithTrellisOutput("0.5.0", null)).not.toContain(
      "Trellis update available",
    );

    const output = runContextWithTrellisOutput("0.5.0", "0.5.9");

    expect(output).toContain("Trellis update available: 0.5.0 -> 0.5.9");
  });

  it("uses the final trellis --version token when no update line is present", () => {
    const output = runContextWithTrellisOutput("0.5.0", "0.5.9");

    expect(output).toContain("Trellis update available: 0.5.0 -> 0.5.9");
  });

  it("only attempts the default text update hint once per session", () => {
    const first = runContextWithTrellisOutput("0.5.0", "0.5.9");
    const second = runContextWithTrellisOutput("0.5.0", "0.5.9");

    expect(first).toContain("Trellis update available: 0.5.0 -> 0.5.9");
    expect(second).not.toContain("Trellis update available");
    expect(
      fs.existsSync(
        path.join(
          tmpDir,
          ".trellis",
          ".runtime",
          "update-check-test-update-session.marker",
        ),
      ),
    ).toBe(true);
  });

  it("keeps the update hint out of JSON, record, packages, and phase paths", () => {
    expect(pythonFunctionBody(commonSessionContext, "output_text")).toContain(
      "get_update_hint",
    );
    for (const functionName of [
      "get_context_json",
      "output_json",
      "get_context_record_json",
      "get_context_text_record",
    ]) {
      expect(
        pythonFunctionBody(commonSessionContext, functionName),
        `${functionName} should not check Trellis updates`,
      ).not.toContain("get_update_hint");
    }
    expect(commonGitContext).toContain('if args.mode == "record":');
    expect(commonGitContext).toContain('elif args.mode == "packages":');
    const phaseBranch = commonGitContext
      .split('elif args.mode in ("phase", "startup"):')[1]
      ?.split('elif args.mode == "spec":')[0];
    expect(phaseBranch).toBeDefined();
    const [phase, startup] = phaseBranch.split('if args.mode == "startup":');
    expect(phase).not.toContain("output_text()");
    expect(startup.match(/output_text\(\)/g)).toHaveLength(1);
    expect(startup.split("else:").at(-1)).not.toContain("output_text()");
    expect(commonGitContext).toContain("else:");
    expect(commonGitContext).toContain("output_text()");
  });
});

describe("regression: issue #252 polyrepo Git context", () => {
  let tmpDir: string;
  const pythonCmd = process.platform === "win32" ? "python" : "python3";

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-polyrepo-git-"));
    const scriptsDir = path.join(tmpDir, ".trellis", "scripts");
    for (const [relativePath, content] of getAllScripts()) {
      const absPath = path.join(scriptsDir, relativePath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, "utf-8");
    }
    fs.mkdirSync(path.join(tmpDir, ".trellis", "tasks"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, ".trellis", "workspace", "test-dev"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(tmpDir, ".trellis", ".developer"),
      "name=test-dev\n",
      "utf-8",
    );
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writeConfigYaml(content: string): void {
    fs.writeFileSync(
      path.join(tmpDir, ".trellis", "config.yaml"),
      content,
      "utf-8",
    );
  }

  function initChildRepo(relativePath: string, commitMessage: string): void {
    const repoPath = path.join(tmpDir, relativePath);
    fs.mkdirSync(repoPath, { recursive: true });
    execSync("git init -q", { cwd: repoPath });
    execSync("git config user.email test@example.com", { cwd: repoPath });
    execSync("git config user.name Test", { cwd: repoPath });
    fs.writeFileSync(path.join(repoPath, "README.md"), `${commitMessage}\n`);
    execSync("git add README.md", { cwd: repoPath });
    execSync(`git commit -q -m ${JSON.stringify(commitMessage)}`, {
      cwd: repoPath,
    });
  }

  function runSessionContext(kind: "text" | "record" | "json"): string {
    const runnerPath = path.join(tmpDir, "run-context.py");
    let expression = "print(session_context.get_context_text(Path.cwd()))";
    if (kind === "record") {
      expression = "print(session_context.get_context_text_record(Path.cwd()))";
    } else if (kind === "json") {
      expression =
        "print(json.dumps(session_context.get_context_json(Path.cwd())))";
    }
    fs.writeFileSync(
      runnerPath,
      [
        "import json",
        "import sys",
        "from pathlib import Path",
        "sys.path.insert(0, str(Path.cwd() / '.trellis' / 'scripts'))",
        "from common import session_context",
        expression,
        "",
      ].join("\n"),
      "utf-8",
    );
    return execSync(`${pythonCmd} ${JSON.stringify(runnerPath)}`, {
      cwd: tmpDir,
      encoding: "utf-8",
    });
  }

  it("does not render root as unknown/clean when configured package repos exist", () => {
    writeConfigYaml(
      [
        "packages:",
        "  module_a:",
        "    path: module-a",
        "    git: true",
        "",
      ].join("\n"),
    );
    initChildRepo("module-a", "init module a");

    const output = runSessionContext("text");
    const rootBlock = output.slice(
      output.indexOf("## GIT STATUS"),
      output.indexOf("## GIT STATUS (module_a: module-a)"),
    );

    expect(rootBlock).toContain("Root is not a Git repository.");
    expect(rootBlock).toContain(
      "Run Git commands from the package repository paths listed below.",
    );
    expect(rootBlock).not.toContain("Branch: unknown");
    expect(rootBlock).not.toContain("Working directory: Clean");
    expect(output).toContain("## GIT STATUS (module_a: module-a)");
    expect(output).toContain("init module a");
  });

  it("uses the same non-Git root rendering in record mode", () => {
    writeConfigYaml(
      [
        "packages:",
        "  module_a:",
        "    path: module-a",
        "    git: true",
        "",
      ].join("\n"),
    );
    initChildRepo("module-a", "init module a");

    const output = runSessionContext("record");
    const rootBlock = output.slice(
      output.indexOf("## GIT STATUS"),
      output.indexOf("## GIT STATUS (module_a: module-a)"),
    );

    expect(rootBlock).toContain("Root is not a Git repository.");
    expect(rootBlock).not.toContain("Branch: unknown");
    expect(rootBlock).not.toContain("Working directory: Clean");
  });

  it("discovers unconfigured child Git repos when root is not a Git repo", () => {
    writeConfigYaml("# no packages configured\n");
    initChildRepo("module-a", "init module a");
    initChildRepo(path.join("services", "module-b"), "init module b");

    const output = runSessionContext("text");

    expect(output).toContain("Root is not a Git repository.");
    expect(output).toContain("## GIT STATUS (module-a: module-a)");
    expect(output).toContain(
      "## GIT STATUS (services_module-b: services/module-b)",
    );
    expect(output).toContain("init module a");
    expect(output).toContain("init module b");
  });

  it("skips automatic Git status when too many child repos are discovered", () => {
    writeConfigYaml("# no packages configured\n");
    for (let i = 0; i < 9; i++) {
      fs.mkdirSync(path.join(tmpDir, `repo-${i}`, ".git"), {
        recursive: true,
      });
    }

    const output = runSessionContext("text");
    const rerun = spawnSync(pythonCmd, [path.join(tmpDir, "run-context.py")], {
      cwd: tmpDir,
      encoding: "utf-8",
    });

    expect(output).not.toContain("## GIT STATUS (repo-");
    expect(rerun.status).toBe(0);
    expect(rerun.stderr).toContain("found more than 8 child Git repositories");
    expect(rerun.stderr).toContain(
      "Configure explicit packages entries with path and git: true",
    );
  });

  it("passes probe timeouts through the shared Git runner", () => {
    const runnerPath = path.join(tmpDir, "run-git-timeout.py");
    fs.writeFileSync(
      runnerPath,
      [
        "import json",
        "import subprocess",
        "import sys",
        "from pathlib import Path",
        "sys.path.insert(0, str(Path.cwd() / '.trellis' / 'scripts'))",
        "from common.git import run_git",
        "captured = {}",
        "def fake_run(*args, **kwargs):",
        "    captured['timeout'] = kwargs.get('timeout')",
        "    raise subprocess.TimeoutExpired(args[0], kwargs.get('timeout'))",
        "subprocess.run = fake_run",
        "rc, out, err = run_git(['status'], timeout=0.25)",
        "from common import session_context",
        "root_calls = []",
        "def fake_git(args, cwd=None, timeout=None):",
        "    root_calls.append({'args': args, 'timeout': timeout})",
        "    if args == ['status', '--porcelain']:",
        "        return (1, '', 'timed out')",
        "    return (0, 'true\\n' if args[0] == 'rev-parse' else '', '')",
        "session_context.run_git = fake_git",
        "root_info = session_context._collect_root_git_info(Path.cwd())",
        "print(json.dumps({'rc': rc, 'out': out, 'err': err, 'rootCalls': root_calls, 'rootInfo': root_info, **captured}))",
        "",
      ].join("\n"),
      "utf-8",
    );

    const result = JSON.parse(
      execSync(`${pythonCmd} ${JSON.stringify(runnerPath)}`, {
        cwd: tmpDir,
        encoding: "utf-8",
      }),
    ) as {
      rc: number;
      out: string;
      err: string;
      timeout: number;
      rootCalls: { args: string[]; timeout: number }[];
      rootInfo: { isClean: boolean };
    };

    expect(result).toEqual(
      expect.objectContaining({
        rc: 1,
        out: "",
        timeout: 0.25,
      }),
    );
    expect(result.err).toContain("timed out");
    expect(result.rootCalls.map((call) => call.args[0])).toEqual([
      "rev-parse",
      "branch",
      "status",
      "status",
      "log",
    ]);
    expect(result.rootCalls.every((call) => call.timeout === 2)).toBe(true);
    expect(result.rootInfo.isClean).toBe(false);
  });

  it("marks JSON root Git state as non-repo instead of clean", () => {
    writeConfigYaml(
      [
        "packages:",
        "  module_a:",
        "    path: module-a",
        "    git: true",
        "",
      ].join("\n"),
    );
    initChildRepo("module-a", "init module a");

    const context = JSON.parse(runSessionContext("json")) as {
      git: { isRepo: boolean; branch: string; isClean: boolean };
      packageGit: { name: string; path: string }[];
    };

    expect(context.git).toEqual(
      expect.objectContaining({
        isRepo: false,
        branch: "",
        isClean: false,
      }),
    );
    expect(context.packageGit).toEqual([
      expect.objectContaining({ name: "module_a", path: "module-a" }),
    ]);
  });
});
