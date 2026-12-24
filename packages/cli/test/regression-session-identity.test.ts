import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearManifestCache } from "../src/migrations/index.js";
import { taskRepoFixture } from "./task-repo-fixture.js";

afterEach(() => {
  clearManifestCache();
});
describe("regression: current-task path normalization", () => {
  let tmpDir: string;
  const {
    pythonCmd,
    writeProjectFile,
    writeLegacyCurrentTask,
    sessionEnv,
    setupTaskRepo,
  } = taskRepoFixture(() => tmpDir);

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-current-task-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("[zcode-session-key] hook input and shell env resolve the same runtime key", () => {
    setupTaskRepo();
    const probePath = path.join(tmpDir, "zcode-context-key-probe.py");
    writeProjectFile(
      "zcode-context-key-probe.py",
      [
        "import json",
        "import sys",
        `sys.path.insert(0, ${JSON.stringify(path.join(tmpDir, ".trellis", "scripts"))})`,
        "from common.active_task import resolve_context_key",
        'value = "sess-zcode-review"',
        "print(json.dumps({",
        '  "hook": resolve_context_key({"session_id": value}, platform="zcode"),',
        '  "shell": resolve_context_key(),',
        "}))",
      ].join("\n"),
    );

    const result = JSON.parse(
      execSync(`${pythonCmd} ${JSON.stringify(probePath)}`, {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ CLAUDE_SESSION_ID: "sess-zcode-review" }),
      }),
    ) as { hook: string; shell: string };

    expect(result).toEqual({
      hook: "claude_sess-zcode-review",
      shell: "claude_sess-zcode-review",
    });
  });

  it("[grok] Python CLIAdapter executes Grok paths, commands, and detection", () => {
    setupTaskRepo();
    fs.mkdirSync(path.join(tmpDir, ".grok"), { recursive: true });
    const probe = `
import json
import sys
from pathlib import Path

root = Path.cwd()
sys.path.insert(0, str(root / ".trellis" / "scripts"))
from common.cli_adapter import CLIAdapter, detect_platform

adapter = CLIAdapter("grok")
print(json.dumps({
    "config_dir_name": adapter.config_dir_name,
    "commands_path": adapter.get_commands_path(root, "trellis", "start.md").relative_to(root).as_posix(),
    "command_path": adapter.get_trellis_command_path("start"),
    "run": adapter.build_run_command("implement", "test prompt"),
    "resume": adapter.build_resume_command("ignored-session-id"),
    "detected": detect_platform(root),
}))
`;

    const result = spawnSync(pythonCmd, ["-c", probe], {
      cwd: tmpDir,
      encoding: "utf-8",
      env: sessionEnv(),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      config_dir_name: ".grok",
      commands_path: ".grok/commands/trellis-start.md",
      command_path: ".grok/commands/trellis-start.md",
      run: ["grok", "-p", "test prompt", "--yolo"],
      resume: ["grok", "-c"],
      detected: "grok",
    });
  });

  it("[kimi] Python CLIAdapter executes Kimi paths, commands, and detection", () => {
    setupTaskRepo();
    fs.mkdirSync(path.join(tmpDir, ".kimi-code"), { recursive: true });
    const probe = `
import json
import sys
from pathlib import Path

root = Path.cwd()
sys.path.insert(0, str(root / ".trellis" / "scripts"))
from common.cli_adapter import CLIAdapter, detect_platform

adapter = CLIAdapter("kimi")
print(json.dumps({
    "config_dir_name": adapter.config_dir_name,
    "commands_path": adapter.get_commands_path(root, "trellis", "start.md").relative_to(root).as_posix(),
    "command_path": adapter.get_trellis_command_path("start"),
    "run": adapter.build_run_command("implement", "test prompt"),
    "resume": adapter.build_resume_command("session-abc"),
    "detected": detect_platform(root),
}))
`;

    const result = spawnSync(pythonCmd, ["-c", probe], {
      cwd: tmpDir,
      encoding: "utf-8",
      env: sessionEnv(),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      config_dir_name: ".kimi-code",
      commands_path: ".kimi-code/skills/trellis-start/SKILL.md",
      command_path: ".kimi-code/skills/trellis-start/SKILL.md",
      run: ["kimi", "-p", "test prompt", "--yolo"],
      resume: ["kimi", "--session", "session-abc"],
      detected: "kimi",
    });
  });

  it("[dsh] Python CLIAdapter executes DSH paths, commands, and detection", () => {
    setupTaskRepo();
    fs.mkdirSync(path.join(tmpDir, ".dsh"), { recursive: true });
    const probe = `
import json
import sys
from pathlib import Path

root = Path.cwd()
sys.path.insert(0, str(root / ".trellis" / "scripts"))
from common.cli_adapter import CLIAdapter, detect_platform

adapter = CLIAdapter("dsh")
print(json.dumps({
    "config_dir_name": adapter.config_dir_name,
    "commands_path": adapter.get_commands_path(root, "trellis", "start.md").relative_to(root).as_posix(),
    "command_path": adapter.get_trellis_command_path("start"),
    "agent_path": adapter.get_agent_path("trellis-implement", root).relative_to(root).as_posix(),
    "run": adapter.build_run_command("implement", "test prompt"),
    "resume": adapter.build_resume_command("session-abc"),
    "detected": detect_platform(root),
}))
`;

    const result = spawnSync(pythonCmd, ["-c", probe], {
      cwd: tmpDir,
      encoding: "utf-8",
      env: sessionEnv(),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      config_dir_name: ".dsh",
      commands_path: ".dsh/skills/trellis-start/SKILL.md",
      command_path: ".dsh/skills/trellis-start/SKILL.md",
      agent_path: ".dsh/skills/trellis-agent-implement/SKILL.md",
      run: ["dsh", "--profile", "headless", "test prompt"],
      resume: ["dsh", "--profile", "tui", "--resume", "session-abc"],
      detected: "dsh",
    });
  });

  it("[grok] binds create and start despite an inherited Codex thread", () => {
    setupTaskRepo();
    const run = (id: string, ...args: string[]) =>
      spawnSync(pythonCmd, [".trellis/scripts/task.py", ...args], {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({
          GROK_AGENT: "1",
          GROK_SESSION_ID: id,
          CODEX_THREAD_ID: "outer",
        }),
      });
    const created = run("a", "create", "example", "--description", "test");
    expect(created.status, created.stderr).toBe(0);
    const current = run("a", "current", "--source").stdout;
    expect(current).toContain("session:grok_a");
    expect(current).toContain("-example");
    expect(run("b", "current", "--source").stdout).toContain("Source: none");
    const start = run("a", "start", ".trellis/tasks/issue-106");
    expect(start.status, start.stderr).toBe(0);
    expect(run("a", "current", "--source").stdout).toContain("issue-106");
    const sessions = path.join(tmpDir, ".trellis", ".runtime", "sessions");
    expect(fs.readdirSync(sessions)).toEqual(["grok_a.json"]);
  });

  it("[grok] task.py start ignores GROK_SESSION_ID without the agent marker", () => {
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} start ${JSON.stringify(".trellis/tasks/issue-106")}`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ GROK_SESSION_ID: "native-a" }),
      },
    );

    expect(output).toContain("Session identity not available");
    expect(output).toContain("degraded");
    expect(output).not.toContain("session:grok_native-a");
    const sessionsDir = path.join(tmpDir, ".trellis", ".runtime", "sessions");
    expect(fs.existsSync(path.join(sessionsDir, "grok_native-a.json"))).toBe(
      false,
    );
  });

  it("[session-current-task] task.py start uses Codex Desktop CODEX_THREAD_ID", () => {
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} start ${JSON.stringify(".trellis/tasks/issue-106")}`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ CODEX_THREAD_ID: "thread-a" }),
      },
    );

    expect(output).toContain("Source: session:codex_thread-a");
    const contextPath = path.join(
      tmpDir,
      ".trellis",
      ".runtime",
      "sessions",
      "codex_thread-a.json",
    );
    const context = JSON.parse(fs.readFileSync(contextPath, "utf-8")) as {
      current_task: string;
    };
    expect(context.current_task).toBe(".trellis/tasks/issue-106");
  });

  it("[session-current-task] task.py start uses DeepSeek Harness DSH_SESSION_ID", () => {
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} start ${JSON.stringify(".trellis/tasks/issue-106")}`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ DSH_SESSION_ID: "session-a" }),
      },
    );

    expect(output).toContain("Source: session:dsh_session-a");
    const contextPath = path.join(
      tmpDir,
      ".trellis",
      ".runtime",
      "sessions",
      "dsh_session-a.json",
    );
    const context = JSON.parse(fs.readFileSync(contextPath, "utf-8")) as {
      current_task: string;
    };
    expect(context.current_task).toBe(".trellis/tasks/issue-106");
  });

  it("[session-current-task] DSH_SESSION_ID outranks an inherited outer Codex identity", () => {
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} start ${JSON.stringify(".trellis/tasks/issue-106")}`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({
          CODEX_THREAD_ID: "outer-codex",
          DSH_SESSION_ID: "inner-dsh",
        }),
      },
    );

    expect(output).toContain("Source: session:dsh_inner-dsh");
    const sessionsDir = path.join(tmpDir, ".trellis", ".runtime", "sessions");
    expect(fs.existsSync(path.join(sessionsDir, "dsh_inner-dsh.json"))).toBe(
      true,
    );
    expect(
      fs.existsSync(path.join(sessionsDir, "codex_outer-codex.json")),
    ).toBe(false);
  });

  it("[session-current-task] managed DSH context outranks an inherited outer Trellis override", () => {
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} start ${JSON.stringify(".trellis/tasks/issue-106")}`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({
          TRELLIS_CONTEXT_ID: "claude_outer-session",
          DSH_TRELLIS_CONTEXT_ID: "dsh_inner-session",
          DSH_SESSION_ID: "inner-session",
        }),
      },
    );

    expect(output).toContain("Source: session:dsh_inner-session");
    const sessionsDir = path.join(tmpDir, ".trellis", ".runtime", "sessions");
    expect(
      fs.existsSync(path.join(sessionsDir, "dsh_inner-session.json")),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(sessionsDir, "claude_outer-session.json")),
    ).toBe(false);
  });

  it("[session-current-task] managed DSH shell outranks an inherited outer Trellis override without the plugin", () => {
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} start ${JSON.stringify(".trellis/tasks/issue-106")}`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({
          TRELLIS_CONTEXT_ID: "claude_outer-session",
          DSH_SHELL: "1",
          DSH_SESSION_ID: "inner-session",
        }),
      },
    );

    expect(output).toContain("Source: session:dsh_inner-session");
    const sessionsDir = path.join(tmpDir, ".trellis", ".runtime", "sessions");
    expect(
      fs.existsSync(path.join(sessionsDir, "dsh_inner-session.json")),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(sessionsDir, "claude_outer-session.json")),
    ).toBe(false);
  });

  it("[session-current-task] DSH_SESSION_ID alone does not displace an explicit Trellis override", () => {
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} start ${JSON.stringify(".trellis/tasks/issue-106")}`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({
          TRELLIS_CONTEXT_ID: "claude_outer-session",
          DSH_SESSION_ID: "unmanaged-session",
        }),
      },
    );

    expect(output).toContain("Source: session:claude_outer-session");
    const sessionsDir = path.join(tmpDir, ".trellis", ".runtime", "sessions");
    expect(
      fs.existsSync(path.join(sessionsDir, "claude_outer-session.json")),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(sessionsDir, "dsh_unmanaged-session.json")),
    ).toBe(false);
  });

  it("[session-current-task] task.py start ignores OPENCODE_RUN_ID and enters degraded mode", () => {
    // A run ID is not the native session ID exported by OpenCode 2.6.7.
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} start ${JSON.stringify(".trellis/tasks/issue-106")}`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ OPENCODE_RUN_ID: "run-a" }),
      },
    );

    expect(output).toContain("Session identity not available");
    expect(output).toContain("degraded");
    expect(output).not.toContain("session:opencode_run-a");
    const sessionsDir = path.join(tmpDir, ".trellis", ".runtime", "sessions");
    expect(fs.existsSync(path.join(sessionsDir, "opencode_run-a.json"))).toBe(
      false,
    );
  });

  it("[session-current-task] the OpenCode plugin's TRELLIS_CONTEXT_ID prefix still activates the task", () => {
    // Older clients still rely on the plugin's explicit command prefix.
    setupTaskRepo();
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} start ${JSON.stringify(".trellis/tasks/issue-106")}`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ TRELLIS_CONTEXT_ID: "opencode_run-a" }),
      },
    );

    expect(output).toContain("Source: session:opencode_run-a");
    const context = JSON.parse(
      fs.readFileSync(
        path.join(
          tmpDir,
          ".trellis",
          ".runtime",
          "sessions",
          "opencode_run-a.json",
        ),
        "utf-8",
      ),
    ) as { current_task: string };
    expect(context.current_task).toBe(".trellis/tasks/issue-106");
  });

  // ==========================================================================
  // [env-name-purge] active_task.py's env tables may only name real variables
  // ==========================================================================
  // A 2026-08-05 audit checked all 21 platforms against vendor docs, shipped
  // binaries and live shells (see .trellis/tasks/08-05-session-identity-
  // propagation/research/platform-session-identity.md). 12 of the 21 declared
  // session env var names had never existed on any platform — they were
  // pattern-guessed from a `<PLATFORM>_SESSION_ID` shape no vendor agreed to,
  // and three of them entered in a single bulk commit with no per-platform
  // evidence. The tests below exist so that re-adding one by pattern-matching
  // its neighbours fails loudly instead of shipping as a silent no-op.

  // Runs a probe against the *installed* resolver in tmpDir, with a JSON
  // payload as argv[1] and the parsed JSON stdout as the result.
  function runActiveTaskProbe(
    fileName: string,
    bodyLines: string[],
    payload: unknown,
  ): unknown {
    writeProjectFile(
      fileName,
      [
        "import json",
        "import os",
        "import sys",
        `sys.path.insert(0, ${JSON.stringify(path.join(tmpDir, ".trellis", "scripts"))})`,
        "from common.active_task import (",
        "    _ENV_CONVERSATION_KEYS,",
        "    _ENV_SESSION_KEYS,",
        "    _ENV_TRANSCRIPT_KEYS,",
        "    _iter_env_keys,",
        "    resolve_context_key,",
        ")",
        "",
        "payload = json.loads(sys.argv[1])",
        "",
        "# Hermetic: drop every name the tables know about plus the override, so",
        "# the host session running this suite (itself an AI CLI) cannot answer",
        "# for the platform under test.",
        "for _table in (_ENV_SESSION_KEYS, _ENV_CONVERSATION_KEYS, _ENV_TRANSCRIPT_KEYS):",
        "    for _entry_name, _entry_keys in _table:",
        "        for _key in _entry_keys:",
        "            os.environ.pop(_key, None)",
        'os.environ.pop("TRELLIS_CONTEXT_ID", None)',
        'os.environ.pop("DSH_TRELLIS_CONTEXT_ID", None)',
        'os.environ.pop("DSH_SHELL", None)',
        ...bodyLines,
      ].join("\n"),
    );

    const result = spawnSync(
      pythonCmd,
      [path.join(tmpDir, fileName), JSON.stringify(payload)],
      { cwd: tmpDir, encoding: "utf-8", env: sessionEnv() },
    );
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  }

  // [platform, env var name] pairs deleted from active_task.py on 2026-08-05.
  const PURGED_ENV_NAMES: readonly (readonly [string, string])[] = [
    // Verified absent from a live Claude Code 2.1.221 bash child and from
    // code.claude.com/docs/en/env-vars. CLAUDE_CODE_SESSION_ID survives.
    ["claude", "CLAUDE_SESSION_ID"],
    // Verified absent from a live `codex exec` env. CODEX_THREAD_ID survives.
    ["codex", "CODEX_SESSION_ID"],
    // Empty in a live cursor-agent shell. Cursor keeps CURSOR_CONVERSATION_ID
    // and the beforeShellExecution ticket.
    ["cursor", "CURSOR_SESSION_ID"],
    // OpenCode 2.6.7 exports OPENCODE_SESSION_ID, not these aliases.
    ["opencode", "OPENCODE_SESSIONID"],
    ["opencode", "OPENCODE_RUN_ID"],
    // Absent from Factory's docs and from droid 0.100.0's binary (the only
    // SESSION_ID strings in it are OpenSSL error constants).
    ["droid", "FACTORY_SESSION_ID"],
    ["droid", "DROID_SESSION_ID"],
    // Absent from codebuddy.ai's env-vars and hooks references; its hooks get
    // only CODEBUDDY_PROJECT_DIR / CODEBUDDY_PLUGIN_ROOT / CLAUDE_PROJECT_DIR.
    ["codebuddy", "CODEBUDDY_SESSION_ID"],
    // Absent from docs.trae.cn's hook reference; hooks get TRAE_PROJECT_DIR,
    // CLAUDE_PROJECT_DIR and TRAE_ENV_FILE.
    ["trae", "TRAE_SESSION_ID"],
    // Pi exposes PI_SESSION_ID, not the alternative spelling below.
    ["pi", "PI_SESSIONID"],
    // Transcript-table inventions, both checked: absent from docs and from
    // live envs.
    ["claude", "CLAUDE_TRANSCRIPT_PATH"],
    ["codex", "CODEX_TRANSCRIPT_PATH"],
  ];

  it("[env-name-purge] a purged env var name resolves no context key for its platform", () => {
    setupTaskRepo();

    const result = runActiveTaskProbe(
      "purged-env-names-probe.py",
      [
        'value = "purge-probe"',
        "out = {}",
        "for platform, name in payload:",
        "    os.environ.pop(name, None)",
        "for platform, name in payload:",
        "    os.environ[name] = value",
        "    try:",
        "        out[platform + ':' + name] = {",
        '            "scoped": resolve_context_key(None, platform=platform),',
        '            "unscoped": resolve_context_key(),',
        "        }",
        "    finally:",
        "        os.environ.pop(name, None)",
        "print(json.dumps(out))",
      ],
      PURGED_ENV_NAMES,
    );

    // "scoped" is the hook path (platform already known); "unscoped" is the
    // bash-child path that scans every entry. Both must come back empty.
    const expected: Record<
      string,
      { scoped: string | null; unscoped: string | null }
    > = {};
    for (const [platform, name] of PURGED_ENV_NAMES) {
      expected[`${platform}:${name}`] = { scoped: null, unscoped: null };
    }
    // One deliberate exception: CLAUDE_SESSION_ID is gone from the *claude*
    // entry but retained as ZCode's fallback, so an unscoped scan still finds
    // it there — and _CONTEXT_KEY_PLATFORM_ALIASES canonicalizes zcode to
    // claude, which is why the key reads `claude_`. Deleting it outright would
    // take away ZCode's only remaining candidate.
    expected["claude:CLAUDE_SESSION_ID"].unscoped = "claude_purge-probe";

    expect(result).toEqual(expected);
  });

  it("[env-name-purge] a platform absent from an env table yields no keys and does not raise", () => {
    // Purging left five platforms with no session-table entry at all. This is
    // the code path that makes that safe: _iter_env_keys filters by name, so an
    // absent platform produces an empty tuple and the caller's loop never runs.
    setupTaskRepo();

    const result = runActiveTaskProbe(
      "absent-platform-probe.py",
      [
        "out = {}",
        "for platform in payload:",
        "    out[platform] = {",
        '        "session": [n for n, _ in _iter_env_keys(_ENV_SESSION_KEYS, platform)],',
        '        "conversation": [n for n, _ in _iter_env_keys(_ENV_CONVERSATION_KEYS, platform)],',
        '        "transcript": [n for n, _ in _iter_env_keys(_ENV_TRANSCRIPT_KEYS, platform)],',
        '        "resolved": resolve_context_key(None, platform=platform),',
        "    }",
        "print(json.dumps(out))",
      ],
      ["opencode", "pi", "trae", "droid", "codebuddy", "cursor", "no-such-cli"],
    );

    expect(result).toEqual({
      // Pi's shell fallback runs after ticket matching, outside these tables.
      opencode: {
        session: [],
        conversation: [],
        transcript: [],
        resolved: null,
      },
      pi: { session: [], conversation: [], transcript: [], resolved: null },
      trae: { session: [], conversation: [], transcript: [], resolved: null },
      // Session entry gone; their never-researched transcript names stay.
      droid: {
        session: [],
        conversation: [],
        transcript: ["droid"],
        resolved: null,
      },
      codebuddy: {
        session: [],
        conversation: [],
        transcript: ["codebuddy"],
        resolved: null,
      },
      // Cursor keeps the conversation and transcript rows; its session row is
      // gone. `resolved` is null because no cursor shell ticket exists here.
      cursor: {
        session: [],
        conversation: ["cursor"],
        transcript: ["cursor"],
        resolved: null,
      },
      // A platform no table has ever heard of behaves identically.
      "no-such-cli": {
        session: [],
        conversation: [],
        transcript: [],
        resolved: null,
      },
    });
  });

  it("[env-name-purge] every surviving env var name still resolves for its platform", () => {
    // The mirror image of the purge test: proof that the deletions did not
    // take a working name with them, and that ZCode now prefers Claude Code's
    // real variable over the historical invented one.
    setupTaskRepo();

    const result = runActiveTaskProbe(
      "surviving-env-names-probe.py",
      [
        "out = {}",
        "for label, env, platform in payload:",
        "    for key in list(env):",
        "        os.environ[key] = env[key]",
        "    try:",
        "        out[label] = resolve_context_key(None, platform=platform)",
        "    finally:",
        "        for key in list(env):",
        "            os.environ.pop(key, None)",
        "print(json.dumps(out))",
      ],
      [
        ["claude", { CLAUDE_CODE_SESSION_ID: "probe" }, "claude"],
        ["codex", { CODEX_THREAD_ID: "probe" }, "codex"],
        ["gemini", { GEMINI_SESSION_ID: "probe" }, "gemini"],
        ["qoder", { QODER_SESSION_ID: "probe" }, "qoder"],
        ["kiro", { KIRO_SESSION_ID: "probe" }, "kiro"],
        ["copilot", { COPILOT_SESSION_ID: "probe" }, "copilot"],
        ["copilot-alt", { COPILOT_SESSIONID: "probe" }, "copilot"],
        ["snow", { SNOW_SESSION_ID: "probe" }, "snow"],
        ["pi", { PI_SESSION_ID: "probe" }, "pi"],
        ["pi-shell", { PI_SESSION_ID: "probe" }, null],
        ["open-shell", { OPENCODE_SESSION_ID: "ses_a" }, null],
        ["open-foreign", { OPENCODE_SESSION_ID: "ses_a" }, "cursor"],
        [
          "omp-shell",
          { PI_SESSION_ID: "probe", OMP_BASH_SESSION: "probe@123" },
          null,
        ],
        [
          "omp-stale",
          { PI_SESSION_ID: "probe", OMP_BASH_SESSION: "old@123" },
          null,
        ],
        ["pi-foreign", { PI_SESSION_ID: "probe" }, "cursor"],
        [
          "pi-explicit",
          { PI_SESSION_ID: "probe", TRELLIS_CONTEXT_ID: "manual" },
          null,
        ],
        [
          "pi-parent",
          { PI_SESSION_ID: "probe", CODEX_THREAD_ID: "child" },
          null,
        ],
        ["cursor-conversation", { CURSOR_CONVERSATION_ID: "probe" }, "cursor"],
        [
          "cursor-transcript",
          { CURSOR_TRANSCRIPT_PATH: "/tmp/t.md" },
          "cursor",
        ],
        // ZCode: the real Claude Code name, the historical fallback, and both
        // at once — the last one pins the ordering.
        ["zcode-real", { CLAUDE_CODE_SESSION_ID: "probe" }, "zcode"],
        ["zcode-legacy", { CLAUDE_SESSION_ID: "probe" }, "zcode"],
        [
          "zcode-prefers-real",
          { CLAUDE_CODE_SESSION_ID: "real", CLAUDE_SESSION_ID: "legacy" },
          "zcode",
        ],
        ["dsh", { DSH_SESSION_ID: "probe" }, "dsh"],
        // DSH ships no hook, so the shell path resolves with no platform hint
        // and walks the whole table. A DSH launched from Codex inherits
        // CODEX_THREAD_ID; without DSH sitting first this returned a foreign
        // `codex_outer` pointer (reported by @SajoLuo against DSH 0.1.0-rc.6).
        [
          "dsh-inherits-codex",
          { DSH_SESSION_ID: "own", CODEX_THREAD_ID: "outer" },
          null,
        ],
      ],
    );

    expect(result).toEqual({
      claude: "claude_probe",
      codex: "codex_probe",
      gemini: "gemini_probe",
      qoder: "qoder_probe",
      kiro: "kiro_probe",
      copilot: "copilot_probe",
      "copilot-alt": "copilot_probe",
      snow: "snow_probe",
      pi: "pi_probe",
      "pi-shell": "pi_probe",
      "open-shell": "opencode_ses_a",
      "open-foreign": null,
      "omp-shell": "omp_probe",
      "omp-stale": "pi_probe",
      "pi-foreign": null,
      "pi-explicit": "manual",
      "pi-parent": "codex_child",
      "cursor-conversation": "cursor_probe",
      "cursor-transcript": expect.stringMatching(
        /^cursor_transcript_[0-9a-f]{24}$/,
      ),
      // zcode keys canonicalize to `claude_` via _CONTEXT_KEY_PLATFORM_ALIASES
      // so the hook path and the shell path land on the same runtime file.
      "zcode-real": "claude_probe",
      "zcode-legacy": "claude_probe",
      "zcode-prefers-real": "claude_real",
      dsh: "dsh_probe",
      "dsh-inherits-codex": "dsh_own",
    });
  });

  it("[session-current-task] task.py finish ignores legacy .current-task when no session task is set", () => {
    setupTaskRepo();
    writeLegacyCurrentTask(".trellis/tasks/issue-106");
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} finish`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ TRELLIS_CONTEXT_ID: "session-fallback" }),
      },
    );

    expect(output).toContain("No current task set");
    expect(fs.existsSync(path.join(tmpDir, ".trellis", ".current-task"))).toBe(
      true,
    );
  });

  it("[session-current-task] task.py current ignores legacy .current-task without context key", () => {
    setupTaskRepo();
    writeLegacyCurrentTask(".trellis/tasks/issue-106");
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    let output = "";
    let status = 0;
    try {
      execSync(
        `${pythonCmd} ${JSON.stringify(taskScriptPath)} current --source`,
        {
          cwd: tmpDir,
          encoding: "utf-8",
          env: sessionEnv(),
        },
      );
    } catch (error) {
      status =
        typeof (error as { status?: unknown }).status === "number"
          ? (error as { status: number }).status
          : 1;
      output = String((error as { stdout?: unknown }).stdout ?? "");
    }

    expect(status).toBe(1);
    expect(output).toContain("Current task: (none)");
    expect(output).toContain("Source: none");
  });

  it("[session-current-task] stale session task does not fall back to legacy .current-task", () => {
    setupTaskRepo();
    writeLegacyCurrentTask(".trellis/tasks/issue-106");
    writeProjectFile(
      path.join(".trellis", ".runtime", "sessions", "session-b.json"),
      JSON.stringify(
        { current_task: ".trellis/tasks/missing-task", platform: "test" },
        null,
        2,
      ),
    );
    const taskScriptPath = path.join(tmpDir, ".trellis", "scripts", "task.py");

    const output = execSync(
      `${pythonCmd} ${JSON.stringify(taskScriptPath)} current --source`,
      {
        cwd: tmpDir,
        encoding: "utf-8",
        env: sessionEnv({ TRELLIS_CONTEXT_ID: "session-b" }),
      },
    );

    expect(output).toContain("Current task: .trellis/tasks/missing-task");
    expect(output).toContain("Source: session:session-b");
    expect(output).toContain("State: stale");
    expect(output).not.toContain("issue-106");
  });
});
