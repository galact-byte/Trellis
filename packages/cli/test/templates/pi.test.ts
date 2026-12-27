import { describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import vm from "node:vm";
import { refusals, reviewRequest, dependent } from "../dispatch-cases.js";
import ts from "typescript";
import { collectPiTemplates } from "../../src/configurators/pi.js";
import {
  getAllAgents,
  getExtensionTemplate,
  getSettingsTemplate,
} from "../../src/templates/pi/index.js";

interface AgentConfig {
  model?: string;
  thinking?: string;
  tools?: string[];
  fallbackModels: string[];
}

interface PiRunConfig {
  model?: string;
  thinking?: string;
  tools?: string[];
}

interface ContextInjectionLimits {
  max_file_bytes: number;
  max_artifact_bytes: number;
  max_total_bytes: number;
}

interface RegisteredPiTool {
  execute: (
    id: string,
    input: {
      action?: string;
      job?: string;
      background?: boolean;
      agent?: string;
      prompt?: string;
      mode?: "single" | "parallel" | "chain";
      prompts?: string[];
    },
    signal?: AbortSignal,
    onUpdate?: (result: unknown) => void,
    ctx?: {
      cwd?: string;
      model?: { provider?: string; id?: string };
      sessionManager?: { getSessionId?: () => string };
    },
  ) => Promise<{
    content: { type: "text"; text: string }[];
    details?: { error?: string };
  }>;
}

interface PiExtensionInternals {
  normalizeAgent: (agent: string | undefined) => string;
  isTrellisAgent: (root: string, agent: string) => boolean;
  parseAgentFM: (content: string) => AgentConfig;
  buildPiArgs: (config: PiRunConfig) => string[];
  splitModelThinking: (
    model?: string,
    fallbackThinking?: string,
  ) => { model?: string; thinking?: string };
  resolveRunCfg: (
    input: { model?: string; thinking?: string },
    agentCfg: AgentConfig,
    inheritedThinking?: string,
    inheritedModel?: string,
  ) => PiRunConfig;
  contextModelRef: (ctx?: {
    model?: { provider?: string; id?: string };
  }) => string | undefined;
  cmdHasTrellisCtx: (cmd: string) => boolean;
  shellQuote: (v: string) => string;
  trellisExtension: (pi: {
    sendMessage?: (message: unknown) => void;
    registerTool?: (tool: unknown) => void;
    registerShortcut?: (key: string, opts: unknown) => void;
    getThinkingLevel?: () => string;
    on?: (
      event: string,
      handler: (event: unknown, ctx?: unknown) => unknown,
    ) => void;
  }) => void;
  truncateUtf8: (buf: Buffer, cap: number) => Buffer;
  readContextInjectionLimits: (repoRoot: string) => ContextInjectionLimits;
  buildContextForTest: (
    root: string,
    agent: string,
    key: string | null,
  ) => string;
  workflowBreadcrumbForTest: (root: string, key: string | null) => string;
  servingSessionId: () => string | null;
  currentSessionId: (ctx?: {
    sessionManager?: { getSessionId?: () => string };
  }) => string | null;
  parentSessionIdForChild: (ctx?: {
    sessionManager?: { getSessionId?: () => string };
  }) => string | null;
  buildChildEnv: (
    key?: string | null,
    parentSessionId?: string | null,
  ) => NodeJS.ProcessEnv;
  subagentRelease: (
    root: string,
    key: string | null,
    input: {
      agent?: string;
      mode?: string;
      prompt?: string;
      prompts?: string[];
    },
    lastPrompt?: string,
  ) => { released: boolean; reason: string | null };
  userRequestsSubagent: (text?: string) => boolean;
}

type MaxThinkingInternals = Pick<
  PiExtensionInternals,
  "buildPiArgs" | "resolveRunCfg" | "splitModelThinking"
>;

const compiledExtensions = new Map<string, vm.Script>();

function evaluateExtension<T>(
  source: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): T {
  let compiled = compiledExtensions.get(source);
  if (!compiled) {
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    });
    compiled = new vm.Script(outputText);
    compiledExtensions.set(source, compiled);
  }
  const require = createRequire(import.meta.url);
  const moduleObject: { exports: Record<string, unknown> } = { exports: {} };
  const sandboxProcess = Object.create(process) as NodeJS.Process;
  const sandboxEnv = { ...process.env, ...env };
  delete sandboxEnv.TRELLIS_SUBAGENT_CHILD;
  Object.defineProperty(sandboxProcess, "cwd", { value: () => cwd });
  Object.defineProperty(sandboxProcess, "env", { value: sandboxEnv });
  const sandbox = vm.createContext({
    Buffer,
    AbortController,
    console,
    exports: moduleObject.exports,
    module: moduleObject,
    setTimeout,
    clearTimeout,
    process: sandboxProcess,
    require,
  });
  compiled.runInContext(sandbox);
  return moduleObject.exports as T;
}

it("compiles identical extension sources once without sharing sandbox state", () => {
  const source = "module.exports = { cwd: process.cwd() }";
  const one = evaluateExtension<{ cwd: string }>(source, "first", {});
  const script = compiledExtensions.get(source);
  expect(script).toBeDefined();
  const two = evaluateExtension<{ cwd: string }>(source, "second", {});
  expect(one.cwd).toBe("first");
  expect(two.cwd).toBe("second");
  expect(compiledExtensions.get(source)).toBe(script);
});

it.each([
  "success",
  "missing",
  "error",
  "aborted",
  "exit-only",
  "end-only",
  "failure",
  "terminal-error",
])("Pi child completion: %s (#625/626/636/662)", async (mode) => {
  const src =
    getExtensionTemplate().replace(
      "import { spawn, spawnSync }",
      "import { spawnSync }",
    ) +
    `\nlet child;function spawn(){return child} export function invoke(c){child=c;return runPi(process.cwd(),'test',{},newRun('id','check','test'),()=>{});}`;
  vi.useFakeTimers();
  try {
    const api = evaluateExtension<{
      invoke: (c: EventEmitter) => Promise<{ failed: boolean; output: string }>;
    }>(src, process.cwd(), {});
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      kill: vi.fn(),
      exitCode: null,
    });
    const result = Promise.resolve(api.invoke(child));
    const message = {
      role: "assistant",
      content: [{ type: "text", text: "result" }],
      stopReason:
        mode === "error" || mode === "terminal-error"
          ? "error"
          : mode === "aborted"
            ? "aborted"
            : "stop",
    };
    function send(data: object) {
      child.stdout.emit("data", Buffer.from(JSON.stringify(data) + "\n"));
    }
    send({ type: "session", metadata: "private-event" });
    if (!["terminal-error", "failure"].includes(mode))
      send({ type: "message_end", message });
    if (!["missing", "failure"].includes(mode))
      send({ type: "agent_end", messages: [message] });
    if (mode !== "end-only")
      child.emit(
        mode === "exit-only" ? "exit" : "close",
        mode === "failure" ? 1 : 0,
      );
    await vi.advanceTimersByTimeAsync(15000);
    const value = await Promise.race([result, Promise.resolve(null)]);
    expect(value).not.toBeNull();
    expect(value?.output).not.toContain("private-event");
    expect(value?.failed).toBe(
      !["success", "exit-only", "end-only"].includes(mode),
    );
    if (!value?.failed) expect(value?.output).toBe("result");
  } finally {
    vi.useRealTimers();
  }
});

function loadExtensionInternals(
  cwd = process.cwd(),
  env: NodeJS.ProcessEnv = {},
): PiExtensionInternals {
  const source = `${getExtensionTemplate()}

export {
  normalizeAgent,
  isTrellisAgent,
  parseAgentFM,
  buildPiArgs,
  splitModelThinking,
  resolveRunCfg,
  contextModelRef,
  cmdHasTrellisCtx,
  shellQuote,
  trellisExtension,
  truncateUtf8,
  readContextInjectionLimits,
  buildContext as buildContextForTest,
  workflowBreadcrumb as workflowBreadcrumbForTest,
  servingSessionId,
  currentSessionId,
  parentSessionIdForChild,
  buildChildEnv,
  subagentRelease,
  userRequestsSubagent,
};
`;
  return evaluateExtension<PiExtensionInternals>(source, cwd, env);
}

function loadMaxThinkingInternals(
  extensionSource: string,
): MaxThinkingInternals {
  const source = `${extensionSource}

export { buildPiArgs, resolveRunCfg, splitModelThinking };
`;
  return evaluateExtension<MaxThinkingInternals>(source, process.cwd(), {});
}

function createMinimalTrellisRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "trellis-pi-355-"));
  mkdirSync(join(root, ".pi"), { recursive: true });
  installRuntimeLauncher(root);
  writeFileSync(
    join(root, ".trellis", "workflow.md"),
    [
      "[workflow-state:no_task]",
      "No active task. First classify the current turn and ask for task-creation consent before creating any Trellis task.",
      "[/workflow-state:no_task]",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(root, ".trellis", "scripts", "get_context.py"),
    [
      "#!/usr/bin/env python3",
      "import sys",
      "if '--mode' in sys.argv and 'phase' in sys.argv:",
      "    print('## Phase Index\\nPhase 1: Plan')",
      "else:",
      "    print('SESSION CONTEXT\\nCurrent task: none.\\nCloseout review: example')",
      "",
    ].join("\n"),
  );
  return root;
}

describe("pi templates", () => {
  it("provides the three Trellis sub-agent definitions", () => {
    const agents = getAllAgents();
    expect(agents.map((agent) => agent.name).sort()).toEqual([
      "trellis-check",
      "trellis-implement",
      "trellis-research",
    ]);

    for (const agent of agents) {
      expect(agent.content).toContain(`name: ${agent.name}`);
      expect(agent.content).not.toContain("inject-subagent-context.py");
    }
  });

  it("settings no longer list a private skills root — Pi discovers shared .agents/skills/ natively (#447)", () => {
    const settings = JSON.parse(getSettingsTemplate().content) as {
      enableSkillCommands?: boolean;
      extensions?: string[];
      skills?: string[];
      prompts?: string[];
      packages?: unknown[];
    };

    expect(settings.enableSkillCommands).toBe(true);
    expect(settings.extensions).toEqual(["./extensions/trellis/index.ts"]);
    expect(settings.skills).toBeUndefined();
    expect(settings.prompts).toEqual(["./prompts"]);
    expect(settings.packages).toBeUndefined();
  });

  it("writes shared skills to .agents/skills/, not a private .pi/skills/ root (#447)", () => {
    const templates = collectPiTemplates();

    expect(
      templates.get(".agents/skills/trellis-check/SKILL.md"),
    ).toBeDefined();
    for (const key of templates.keys()) {
      expect(key.startsWith(".pi/skills/")).toBe(false);
    }
  });

  it("collects a manual trellis-start prompt for Pi fallback bootstrap", () => {
    const templates = collectPiTemplates();

    expect(templates.get(".pi/prompts/trellis-start.md")).toContain(
      "# Start Session",
    );
    expect(templates.get(".pi/prompts/trellis-continue.md")).toContain(
      "get_context.py --mode phase",
    );
    expect(templates.get(".pi/prompts/trellis-finish-work.md")).toContain(
      "finish-work",
    );
  });

  it("extension registers the trellis_subagent tool with mode+thinking schema", () => {
    const extension = getExtensionTemplate();

    // Tool name + label avoid collision with community subagent packages.
    expect(extension).toContain('name: "trellis_subagent"');
    expect(extension).toContain('label: "Trellis Subagent"');

    // Schema must declare the three dispatch modes and the thinking enum so the LLM
    // can pick a valid mode and override thinking per call.
    expect(extension).toContain('enum: ["single", "parallel", "chain"]');
    expect(extension).toContain(
      'enum: ["off", "minimal", "low", "medium", "high", "xhigh", "max"]',
    );

    // Dispatch protocol carries the "Active task: <path>" prefix rule.
    expect(extension).toContain("Active task:");
  });

  it("extension wires the Pi events Trellis needs for context flow", () => {
    const extension = getExtensionTemplate();

    // session_start: notify-only welcome
    expect(extension).toContain('pi.on?.("session_start"');
    // input: not used; Trellis must not rewrite submitted user text
    expect(extension).not.toContain('pi.on?.("input"');
    // before_agent_start: preserves system prompt context and persists hidden runtime context
    expect(extension).toContain('pi.on?.("before_agent_start"');
    // context: preserves the existing context-key establishment behavior only
    expect(extension).toContain('pi.on?.("context"');
    // tool_call: inject TRELLIS_CONTEXT_ID into bash commands
    expect(extension).toContain('pi.on?.("tool_call"');
    // tool_result: mark failed/cancelled subagent runs as errors
    expect(extension).toContain('pi.on?.("tool_result"');
  });

  it("keeps user input clean while persisting hidden runtime context", () => {
    const root = createMinimalTrellisRoot();
    const { trellisExtension } = loadExtensionInternals(root);
    const handlers = new Map<
      string,
      (event: unknown, ctx?: unknown) => unknown
    >();

    trellisExtension({
      registerTool: vi.fn(),
      registerShortcut: vi.fn(),
      on(event, handler) {
        handlers.set(event, handler);
      },
    });

    const ctx = {
      sessionManager: { getSessionId: () => "pi-unit-355" },
      ui: { notify: vi.fn() },
    };

    expect(handlers.has("input")).toBe(false);

    const beforeAgentStart = handlers.get("before_agent_start");
    const first = beforeAgentStart?.(
      {
        type: "before_agent_start",
        prompt: "Adjust service routing",
        systemPrompt: "BASE",
        systemPromptOptions: {},
      },
      ctx,
    ) as {
      systemPrompt?: string;
      message: { customType?: string; content?: string; display?: boolean };
    };

    expect(first.systemPrompt).toContain("BASE");
    expect(first.systemPrompt).toContain(
      "Trellis compact SessionStart context",
    );
    expect(first.systemPrompt).not.toContain("<first-reply-notice>");
    const notice = first.message.content;
    expect(notice).toContain("<first-reply-notice>");
    expect(notice).toContain("the user's current request");
    expect(notice).toContain("the user message that triggered this reply");
    expect(notice).toContain("has no clear natural language");
    expect(notice).toContain(
      "explicitly established project communication language",
    );
    expect(notice).toContain("Trellis SessionStart ✓");
    expect(notice).toContain("Continue directly with the user's request");
    expect(notice).toContain(
      "must not alter the language used for the remainder of the response",
    );
    expect(notice).toContain("This notice is one-shot");
    expect(first.systemPrompt).not.toContain("say once in Chinese");
    expect(first.systemPrompt).not.toContain(
      "exactly one short Chinese sentence",
    );
    expect(first.systemPrompt).not.toContain(
      "Trellis SessionStart 已注入：workflow、当前任务状态、开发者身份、git 状态、active tasks、spec 索引已加载。",
    );
    expect(first.systemPrompt).toContain("<trellis-workflow>");
    expect(first.systemPrompt).toContain("Phase 1: Plan");
    expect(first.systemPrompt).toContain("No active Trellis task found");
    expect(first.systemPrompt).not.toContain("<workflow-state>");
    // The system prompt carries startup's session-overview snapshot.
    expect(first.systemPrompt).toContain("<session-overview>");
    expect(first.message).toEqual(
      expect.objectContaining({
        customType: "trellis-runtime-context",
        display: false,
      }),
    );
    expect("role" in first.message).toBe(false);
    expect("timestamp" in first.message).toBe(false);
    expect(first.message.content).not.toContain("BASE");
    expect(first.message.content).not.toContain(
      "Trellis compact SessionStart context",
    );
    expect(first.message.content).toContain("<workflow-state>");
    expect(first.message.content).toContain("Status: no_task");
    expect(first.message.content).toContain("<session-overview>");
    expect(first.message.content).toContain("Closeout review: example");
    expect(first.systemPrompt).not.toContain("Closeout review: example");

    const second = beforeAgentStart?.(
      {
        type: "before_agent_start",
        prompt: "Continue",
        systemPrompt: "BASE",
        systemPromptOptions: {},
      },
      ctx,
    ) as {
      systemPrompt?: string;
      message?: { customType?: string; content?: string; display?: boolean };
    };

    // Provider prefix caches invalidate from byte 0 on any systemPrompt
    // change, so later turns must return the exact same bytes as turn one.
    expect(second.systemPrompt).toBe(first.systemPrompt);
    // Unchanged runtime context is not re-sent: the persisted message from
    // turn one is already in the session history.
    expect(second.message).toBeUndefined();
    const notify = vi.fn();
    const interactive = {
      ...ctx,
      hasUI: true,
      ui: { notify },
      getContextUsage: vi.fn<() => { percent: number | null }>(),
    };
    for (const percent of [null, 20, 74, 75, 83, 91, 94]) {
      interactive.getContextUsage.mockReturnValue({ percent });
      handlers.get("message_end")?.(
        {
          message: {
            role: "assistant",
            stopReason: "stop",
            usage: { input: 80000 },
          },
        },
        { ...interactive, model: { contextWindow: 100000 } },
      );
      expect(notify).toHaveBeenCalledTimes(
        percent !== null && percent >= 75 ? 1 : 0,
      );
    }
    handlers.get("session_compact")?.({}, ctx);
    const next = {
      type: "before_agent_start",
      prompt: "Continue",
      systemPrompt: "BASE",
    };
    expect(JSON.stringify(beforeAgentStart?.(next, ctx))).not.toContain(
      "<first-reply-notice>",
    );
    for (const entry of [
      { type: "compaction" },
      { type: "message", message: { role: "assistant" } },
    ]) {
      const resumed = {
        ...ctx,
        sessionManager: {
          getSessionId: () => `resumed-${entry.type}`,
          getBranch: () => [entry],
        },
      };
      expect(JSON.stringify(beforeAgentStart?.(next, resumed))).not.toContain(
        "<first-reply-notice>",
      );
    }
    expect(handlers.has("context")).toBe(true);
  });

  it("resolves Pi workflow breadcrumbs by task, personal, team, then global", () => {
    const root = createMinimalTrellisRoot();
    const { workflowBreadcrumbForTest } = loadExtensionInternals(root);
    const workflowsDir = join(root, ".trellis", "workflows");
    mkdirSync(workflowsDir, { recursive: true });
    const writeWorkflow = (id: string, marker: string) =>
      writeFileSync(
        join(workflowsDir, `${id}.md`),
        [
          "[workflow-state:no_task]",
          marker,
          "[/workflow-state:no_task]",
          "[workflow-state:in_progress]",
          marker,
          "[/workflow-state:in_progress]",
          "",
        ].join("\n"),
      );
    writeWorkflow("team", "TEAM WORKFLOW");
    writeWorkflow("personal", "PERSONAL WORKFLOW");
    writeWorkflow("task", "TASK WORKFLOW");

    expect(workflowBreadcrumbForTest(root, null)).toContain(
      "No active task. First classify",
    );

    writeFileSync(
      join(root, ".trellis", "config.yaml"),
      'default_workflow: "team" # team default\n',
    );
    expect(workflowBreadcrumbForTest(root, null)).toContain("TEAM WORKFLOW");

    writeFileSync(join(root, ".trellis", ".developer"), "workflow=personal\n");
    expect(workflowBreadcrumbForTest(root, null)).toContain(
      "PERSONAL WORKFLOW",
    );

    const taskDir = join(root, ".trellis", "tasks", "07-28-pi-workflow");
    mkdirSync(taskDir, { recursive: true });
    writeFileSync(
      join(taskDir, "task.json"),
      JSON.stringify({
        id: "07-28-pi-workflow",
        status: "in_progress",
        workflow: "task",
      }),
    );
    mkdirSync(join(root, ".trellis", ".runtime", "sessions"), {
      recursive: true,
    });
    writeFileSync(
      join(root, ".trellis", ".runtime", "sessions", "pi-test.json"),
      JSON.stringify({ current_task: "tasks/07-28-pi-workflow" }),
    );
    expect(workflowBreadcrumbForTest(root, "pi-test")).toContain(
      "TASK WORKFLOW",
    );

    writeFileSync(
      join(taskDir, "task.json"),
      JSON.stringify({
        id: "07-28-pi-workflow",
        status: "in_progress",
        workflow: "../../outside",
      }),
    );
    const warning = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    expect(workflowBreadcrumbForTest(root, "pi-test")).toContain(
      "PERSONAL WORKFLOW",
    );
    expect(warning).toHaveBeenCalledOnce();
    warning.mockRestore();

    writeFileSync(join(root, ".trellis", ".developer"), "workflow=missing\n");
    expect(workflowBreadcrumbForTest(root, null)).toContain("TEAM WORKFLOW");

    writeFileSync(
      join(root, ".trellis", "config.yaml"),
      "# default_workflow: team\n",
    );
    expect(workflowBreadcrumbForTest(root, null)).toContain(
      "No active task. First classify",
    );
  });

  it("delivers task context changes as persisted messages, not systemPrompt churn", () => {
    const root = createMinimalTrellisRoot();
    const { trellisExtension } = loadExtensionInternals(root);
    const handlers = new Map<
      string,
      (event: unknown, ctx?: unknown) => unknown
    >();

    trellisExtension({
      registerTool: vi.fn(),
      registerShortcut: vi.fn(),
      on(event, handler) {
        handlers.set(event, handler);
      },
    });

    const ctx = {
      sessionManager: { getSessionId: () => "pi-unit-task-update" },
      ui: { notify: vi.fn() },
    };
    const beforeAgentStart = handlers.get("before_agent_start");
    const fire = () =>
      beforeAgentStart?.(
        {
          type: "before_agent_start",
          prompt: "Continue",
          systemPrompt: "BASE",
          systemPromptOptions: {},
        },
        ctx,
      ) as {
        systemPrompt?: string;
        message?: { customType?: string; content?: string; display?: boolean };
      };

    const first = fire();
    expect(first.systemPrompt).toContain("No active Trellis task found");

    // A task is created and activated mid-session.
    const taskDir = join(root, ".trellis", "tasks", "07-07-cache-fix");
    mkdirSync(taskDir, { recursive: true });
    writeFileSync(join(taskDir, "prd.md"), "# PRD\nStable prefix matters.");
    writeFileSync(
      join(taskDir, "task.json"),
      JSON.stringify({ id: "07-07-cache-fix", status: "in_progress" }),
    );
    mkdirSync(join(root, ".trellis", ".runtime", "sessions"), {
      recursive: true,
    });
    writeFileSync(
      join(
        root,
        ".trellis",
        ".runtime",
        "sessions",
        "pi_pi-unit-task-update.json",
      ),
      JSON.stringify({ current_task: "tasks/07-07-cache-fix" }),
    );

    const second = fire();
    // systemPrompt keeps the turn-one snapshot byte-for-byte...
    expect(second.systemPrompt).toBe(first.systemPrompt);
    // ...and the new task context arrives as a persisted hidden message.
    expect(second.message?.customType).toBe("trellis-runtime-context");
    expect(second.message?.content).toContain("<trellis-task-context-update>");
    expect(second.message?.content).toContain("Stable prefix matters.");

    // No further changes -> nothing new to persist.
    const third = fire();
    expect(third.systemPrompt).toBe(first.systemPrompt);
    expect(third.message).toBeUndefined();
  });

  it("keeps a native Pi session isolated from a foreign context key (#512)", () => {
    const root = createMinimalTrellisRoot();
    const taskDir = join(root, ".trellis", "tasks", "foreign-task");
    const sessionsDir = join(root, ".trellis", ".runtime", "sessions");
    mkdirSync(taskDir, { recursive: true });
    mkdirSync(sessionsDir, { recursive: true });
    writeFileSync(join(taskDir, "prd.md"), "FOREIGN TASK CONTENT");
    writeFileSync(
      join(taskDir, "task.json"),
      JSON.stringify({ id: "foreign-task", status: "in_progress" }),
    );
    writeFileSync(
      join(sessionsDir, "pi_process_foreign.json"),
      JSON.stringify({ current_task: "tasks/foreign-task" }),
    );

    try {
      const { trellisExtension } = loadExtensionInternals(root, {
        TRELLIS_CONTEXT_ID: "pi_process_foreign",
      });
      const handlers = new Map<
        string,
        (event: unknown, ctx?: unknown) => unknown
      >();
      trellisExtension({
        registerTool: vi.fn(),
        registerShortcut: vi.fn(),
        on(event, handler) {
          handlers.set(event, handler);
        },
      });
      const ctx = {
        sessionManager: {
          sessionId: "native-window-b",
          getSessionId(this: { sessionId: string }) {
            return this.sessionId;
          },
        },
        ui: { notify: vi.fn() },
      };

      handlers.get("session_start")?.({ type: "session_start" }, ctx);
      const bashEvent = {
        toolName: "bash",
        input: { command: "printf safe" },
      };
      handlers.get("tool_call")?.(bashEvent, ctx);
      expect(bashEvent.input.command).toBe(
        "export TRELLIS_CONTEXT_ID='pi_native-window-b'; printf safe",
      );

      const collisionKeys = ["native/window", "native:window"].map(
        (sessionId) => {
          const collisionHandlers = new Map<
            string,
            (event: unknown, ctx?: unknown) => unknown
          >();
          loadExtensionInternals(root).trellisExtension({
            on(event, handler) {
              collisionHandlers.set(event, handler);
            },
          });
          const event = {
            toolName: "bash",
            input: { command: "printf collision" },
          };
          collisionHandlers.get("tool_call")?.(event, {
            sessionManager: { getSessionId: () => sessionId },
          });
          return event.input.command.match(
            /^export TRELLIS_CONTEXT_ID='([^']+)'/,
          )?.[1];
        },
      );
      expect(collisionKeys[0]).toMatch(/^pi_native_window_[a-f0-9]{24}$/);
      expect(collisionKeys[1]).toMatch(/^pi_native_window_[a-f0-9]{24}$/);
      expect(collisionKeys[0]).not.toBe(collisionKeys[1]);

      const beforeAgentStart = handlers.get("before_agent_start")?.(
        { type: "before_agent_start", systemPrompt: "BASE" },
        ctx,
      ) as { systemPrompt?: string; message?: { content?: string } };
      expect(beforeAgentStart.systemPrompt).not.toContain(
        "FOREIGN TASK CONTENT",
      );
      expect(beforeAgentStart.message?.content).not.toContain(
        "FOREIGN TASK CONTENT",
      );

      const fallbackHandlers = new Map<
        string,
        (event: unknown, ctx?: unknown) => unknown
      >();
      loadExtensionInternals(root, {
        TRELLIS_CONTEXT_ID: "pi_process_foreign",
      }).trellisExtension({
        on(event, handler) {
          fallbackHandlers.set(event, handler);
        },
      });
      const firstFallback = {
        toolName: "bash",
        input: { command: "printf one" },
      };
      const secondFallback = {
        toolName: "bash",
        input: { command: "printf two" },
      };
      fallbackHandlers.get("tool_call")?.(firstFallback);
      fallbackHandlers.get("tool_call")?.(secondFallback);
      const fallbackKey = firstFallback.input.command.match(
        /^export TRELLIS_CONTEXT_ID='([^']+)'/,
      )?.[1];
      expect(fallbackKey).toMatch(/^pi_process_[a-f0-9]{24}$/);
      expect(fallbackKey).not.toBe("pi_process_foreign");
      expect(secondFallback.input.command).toContain(
        `TRELLIS_CONTEXT_ID='${fallbackKey}'`,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("scopes per-session caches by resolved root when ctx.cwd changes", () => {
    const root1 = createMinimalTrellisRoot();
    const root2 = createMinimalTrellisRoot();
    const sessionsDir1 = join(root1, ".trellis", ".runtime", "sessions");
    const sessionsDir2 = join(root2, ".trellis", ".runtime", "sessions");
    const taskDir1 = join(root1, ".trellis", "tasks", "shared-task");
    const taskDir2 = join(root2, ".trellis", "tasks", "shared-task");
    mkdirSync(sessionsDir1, { recursive: true });
    mkdirSync(sessionsDir2, { recursive: true });
    mkdirSync(taskDir1, { recursive: true });
    mkdirSync(taskDir2, { recursive: true });
    writeFileSync(join(taskDir1, "prd.md"), "ROOT ONE PRD CONTENT");
    writeFileSync(join(taskDir2, "prd.md"), "ROOT TWO PRD CONTENT");
    const sessionRef = JSON.stringify({ current_task: "tasks/shared-task" });
    writeFileSync(join(sessionsDir1, "pi_shared-session.json"), sessionRef);
    writeFileSync(join(sessionsDir2, "pi_shared-session.json"), sessionRef);

    try {
      const { trellisExtension } = loadExtensionInternals();
      const handlers = new Map<
        string,
        (event: unknown, ctx?: unknown) => unknown
      >();
      trellisExtension({
        registerTool: vi.fn(),
        registerShortcut: vi.fn(),
        on(event, handler) {
          handlers.set(event, handler);
        },
      });
      const fire = (cwd: string) =>
        handlers.get("before_agent_start")?.(
          { type: "before_agent_start", systemPrompt: "BASE" },
          { cwd, sessionManager: { getSessionId: () => "shared-session" } },
        ) as { systemPrompt?: string; message?: { content?: string } };

      const first = fire(root1);
      expect(first.systemPrompt).toContain("ROOT ONE PRD CONTENT");

      // Same session key but a different session cwd must NOT reuse the
      // first project's cached startup/task context.
      const second = fire(root2);
      expect(second.systemPrompt).toContain("ROOT TWO PRD CONTENT");
      expect(second.systemPrompt).not.toContain("ROOT ONE PRD CONTENT");
    } finally {
      rmSync(root1, { recursive: true, force: true });
      rmSync(root2, { recursive: true, force: true });
    }
  });

  it("re-asserts the current root's task context when a session switches back", () => {
    const root1 = createMinimalTrellisRoot();
    const root2 = createMinimalTrellisRoot();
    const sessionsDir1 = join(root1, ".trellis", ".runtime", "sessions");
    const sessionsDir2 = join(root2, ".trellis", ".runtime", "sessions");
    const taskDir1 = join(root1, ".trellis", "tasks", "shared-task");
    const taskDir2 = join(root2, ".trellis", "tasks", "shared-task");
    mkdirSync(sessionsDir1, { recursive: true });
    mkdirSync(sessionsDir2, { recursive: true });
    mkdirSync(taskDir1, { recursive: true });
    mkdirSync(taskDir2, { recursive: true });
    writeFileSync(join(taskDir1, "prd.md"), "ROOT ONE PRD CONTENT");
    writeFileSync(join(taskDir2, "prd.md"), "ROOT TWO PRD CONTENT");
    const sessionRef = JSON.stringify({ current_task: "tasks/shared-task" });
    writeFileSync(join(sessionsDir1, "pi_shared-session.json"), sessionRef);
    writeFileSync(join(sessionsDir2, "pi_shared-session.json"), sessionRef);

    try {
      const { trellisExtension } = loadExtensionInternals();
      const handlers = new Map<
        string,
        (event: unknown, ctx?: unknown) => unknown
      >();
      trellisExtension({
        registerTool: vi.fn(),
        registerShortcut: vi.fn(),
        on(event, handler) {
          handlers.set(event, handler);
        },
      });
      const fire = (cwd: string) =>
        handlers.get("before_agent_start")?.(
          { type: "before_agent_start", systemPrompt: "BASE" },
          { cwd, sessionManager: { getSessionId: () => "shared-session" } },
        ) as { systemPrompt?: string; message?: { content?: string } };

      // A: first visit seeds the snapshot into the system prompt; the
      // persisted history carries only the runtime context.
      const a1 = fire(root1);
      expect(a1.message?.content ?? "").not.toContain(
        "<trellis-task-context-update>",
      );

      // A -> B: the switch re-asserts B's task context as a persisted
      // update (it supersedes the system-prompt context).
      const b = fire(root2);
      expect(b.message?.content).toContain("<trellis-task-context-update>");
      expect(b.message?.content).toContain("ROOT TWO PRD CONTENT");

      // B -> A with unchanged A on disk: A's task context must be re-emitted
      // so the most recent persisted update belongs to A, not B.
      const a2 = fire(root1);
      expect(a2.message?.content).toContain("<trellis-task-context-update>");
      expect(a2.message?.content).toContain("ROOT ONE PRD CONTENT");
      expect(a2.message?.content).not.toContain("ROOT TWO PRD CONTENT");
    } finally {
      rmSync(root1, { recursive: true, force: true });
      rmSync(root2, { recursive: true, force: true });
    }
  });

  it("extension tool_result handler marks failed/cancelled subagent runs as errors", () => {
    const extension = getExtensionTemplate();

    expect(extension).toContain('ev.toolName === "trellis_subagent"');
    expect(extension).toContain('r.status === "failed"');
    expect(extension).toContain('r.status === "cancelled"');
    expect(extension).toContain("isError: true");
  });

  it("normalizeAgent prefixes bare names with trellis- and leaves prefixed names alone", () => {
    const { normalizeAgent } = loadExtensionInternals();

    expect(normalizeAgent("implement")).toBe("trellis-implement");
    expect(normalizeAgent("check")).toBe("trellis-check");
    expect(normalizeAgent("trellis-research")).toBe("trellis-research");
    expect(normalizeAgent(undefined)).toBe("trellis-implement");
    expect(normalizeAgent("trellis-custom")).toBe("trellis-custom");
  });

  it("isTrellisAgent gates on a real .pi/agents/*.md definition file", () => {
    const { isTrellisAgent } = loadExtensionInternals();

    const root = mkdtempSync(join(tmpdir(), "trellis-pi-test-"));
    mkdirSync(join(root, ".pi", "agents"), { recursive: true });
    writeFileSync(
      join(root, ".pi", "agents", "trellis-implement.md"),
      "---\nname: trellis-implement\n---\n",
    );

    expect(isTrellisAgent(root, "trellis-implement")).toBe(true);
    expect(isTrellisAgent(root, "trellis-foo")).toBe(false);
    expect(existsSync(root)).toBe(true);
  });

  it("parseAgentFM reads model/thinking/fallbackModels/tools from agent frontmatter", () => {
    const { parseAgentFM } = loadExtensionInternals();

    // Mixed-case tool names in frontmatter must be normalized to lowercase:
    // Pi's built-in tools are lowercase (read, bash, edit, write, grep, find, ls)
    // and pi applies the allowlist without case normalization, so uppercase names
    // would silently fail to enable any tool.
    const cfg = parseAgentFM(`---
name: reviewer
model: anthropic/claude-sonnet-4
thinking: high
tools: Read, Write, Bash, find, Grep
fallbackModels:
  - openai/gpt-5-mini
  - "google/gemini-2.5-pro"
---
# Reviewer
`);

    expect(cfg).toEqual({
      model: "anthropic/claude-sonnet-4",
      thinking: "high",
      tools: ["read", "write", "bash", "find", "grep"],
      fallbackModels: ["openai/gpt-5-mini", "google/gemini-2.5-pro"],
    });
    // Belt-and-suspenders: no tool name survives with uppercase letters.
    expect(cfg.tools?.every((t) => t === t.toLowerCase())).toBe(true);
  });

  it("buildPiArgs maps PiRunConfig onto Pi CLI args", () => {
    const { buildPiArgs } = loadExtensionInternals();

    // model + thinking → composes "model:thinking" suffix when not already present
    expect(
      buildPiArgs({ model: "anthropic/claude-sonnet-4", thinking: "high" }),
    ).toEqual([
      "--mode",
      "json",
      "-p",
      "--no-session",
      "--model",
      "anthropic/claude-sonnet-4:high",
    ]);

    // model already has thinking suffix → passed through unchanged
    expect(
      buildPiArgs({ model: "anthropic/claude-sonnet-4:low", thinking: "high" }),
    ).toEqual([
      "--mode",
      "json",
      "-p",
      "--no-session",
      "--model",
      "anthropic/claude-sonnet-4:low",
    ]);

    // thinking-only (no model) → standalone --thinking flag
    expect(buildPiArgs({ thinking: "minimal" })).toEqual([
      "--mode",
      "json",
      "-p",
      "--no-session",
      "--thinking",
      "minimal",
    ]);

    // thinking=off is suppressed
    expect(buildPiArgs({ model: "gpt-5", thinking: "off" })).toEqual([
      "--mode",
      "json",
      "-p",
      "--no-session",
      "--model",
      "gpt-5",
    ]);

    // tools → --tools flag
    expect(
      buildPiArgs({ tools: ["Read", "Write", "Bash", "find", "Grep"] }),
    ).toEqual([
      "--mode",
      "json",
      "-p",
      "--no-session",
      "--tools",
      "Read,Write,Bash,find,Grep",
    ]);
  });

  it("supports max thinking for GPT-5.6 subagents (#470)", () => {
    const agentCfg: AgentConfig = {
      model: "openai/gpt-5.6-sol",
      thinking: "max",
      fallbackModels: [],
    };
    const dogfoodExtension = readFileSync(
      join(
        process.cwd(),
        "..",
        "..",
        ".pi",
        "extensions",
        "trellis",
        "index.ts",
      ),
      "utf-8",
    );

    for (const extensionSource of [getExtensionTemplate(), dogfoodExtension]) {
      const { buildPiArgs, resolveRunCfg, splitModelThinking } =
        loadMaxThinkingInternals(extensionSource);
      const config = resolveRunCfg({}, agentCfg);

      expect(config).toEqual({
        model: "openai/gpt-5.6-sol:max",
        thinking: "max",
      });
      expect(buildPiArgs(config)).toEqual([
        "--mode",
        "json",
        "-p",
        "--no-session",
        "--model",
        "openai/gpt-5.6-sol:max",
      ]);
      expect(splitModelThinking(config.model)).toEqual({
        model: "openai/gpt-5.6-sol",
        thinking: "max",
      });
    }
  });

  it("inherits the invoking Pi model after per-call and agent defaults", () => {
    const { buildPiArgs, contextModelRef, resolveRunCfg } =
      loadExtensionInternals();

    const agentCfg: AgentConfig = {
      model: "anthropic/claude-sonnet-4",
      thinking: "high",
      tools: ["Read", "Write", "Edit", "Bash", "find", "Grep"],
      fallbackModels: [],
    };

    // Per-call model + thinking win over agent config
    expect(
      resolveRunCfg(
        { model: "openai/gpt-5", thinking: "xhigh" },
        agentCfg,
        "medium",
        "google/gemini-2.5-pro",
      ),
    ).toEqual({
      model: "openai/gpt-5:xhigh",
      thinking: "xhigh",
      tools: agentCfg.tools,
    });

    // Agent config wins over the invoking session model.
    expect(
      resolveRunCfg({}, agentCfg, "medium", "google/gemini-2.5-pro"),
    ).toEqual({
      model: "anthropic/claude-sonnet-4:high",
      thinking: "high",
      tools: agentCfg.tools,
    });

    // With no stronger model, use the provider-qualified invoking session model.
    const inheritedModel = contextModelRef({
      model: { provider: "openai-proxy", id: "gpt-5.6-sol" },
    });
    const inheritedCfg = resolveRunCfg(
      {},
      { fallbackModels: [] },
      "xhigh",
      inheritedModel,
    );
    expect(inheritedCfg).toEqual({
      model: "openai-proxy/gpt-5.6-sol:xhigh",
      thinking: "xhigh",
    });
    expect(buildPiArgs(inheritedCfg)).toEqual([
      "--mode",
      "json",
      "-p",
      "--no-session",
      "--model",
      "openai-proxy/gpt-5.6-sol:xhigh",
    ]);

    // Incomplete context preserves the previous no-model behavior.
    expect(contextModelRef()).toBeUndefined();
    expect(contextModelRef({ model: { id: "gpt-5.6-sol" } })).toBeUndefined();
  });

  it("passes the invoking Pi model to the spawned child process", async () => {
    const hostRoot = createMinimalTrellisRoot();
    const sessionRoot = createMinimalTrellisRoot();
    const agentDir = join(sessionRoot, ".pi", "agents");
    const fakeCli = join(sessionRoot, "fake-pi.cjs");
    const capturedArgs = join(sessionRoot, "child-args.json");
    const capturedCwd = join(sessionRoot, "child-cwd.txt");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      join(agentDir, "trellis-implement.md"),
      "---\nname: trellis-implement\n---\nImplement the task.\n",
    );
    writeFileSync(
      fakeCli,
      [
        'const { writeFileSync } = require("node:fs");',
        `writeFileSync(${JSON.stringify(capturedArgs)}, JSON.stringify(process.argv.slice(2)));`,
        `writeFileSync(${JSON.stringify(capturedCwd)}, process.cwd());`,
        'console.log(JSON.stringify({type:"agent_end",messages:[{role:"assistant",content:[{type:"text",text:"fake child ok"}]}]}));',
        "",
      ].join("\n"),
    );

    try {
      const { trellisExtension } = loadExtensionInternals(hostRoot, {
        TRELLIS_PI_CLI_JS: fakeCli,
      });
      let registeredTool: RegisteredPiTool | undefined;
      const handlers = new Map<
        string,
        (event: unknown, ctx?: unknown) => unknown
      >();
      trellisExtension({
        registerTool(tool) {
          registeredTool = tool as RegisteredPiTool;
        },
        getThinkingLevel: () => "xhigh",
        on(event, handler) {
          handlers.set(event, handler);
        },
      });
      expect(registeredTool).toBeDefined();
      if (!registeredTool)
        throw new Error("trellis_subagent was not registered");
      handlers.get("before_agent_start")?.(
        { prompt: "Use a sub-agent to implement the task", systemPrompt: "" },
        { cwd: sessionRoot },
      );

      const result = await registeredTool.execute(
        "model-inheritance-test",
        { agent: "trellis-implement", prompt: "Implement the task" },
        undefined,
        undefined,
        {
          cwd: sessionRoot,
          model: { provider: "openai-proxy", id: "gpt-5.6-sol" },
        },
      );

      expect(result.content[0]?.text).toBe("fake child ok");
      expect(realpathSync(readFileSync(capturedCwd, "utf-8"))).toBe(
        realpathSync(sessionRoot),
      );
      expect(JSON.parse(readFileSync(capturedArgs, "utf-8"))).toEqual([
        "--mode",
        "json",
        "-p",
        "--no-session",
        "--model",
        "openai-proxy/gpt-5.6-sol:xhigh",
      ]);
    } finally {
      rmSync(hostRoot, { recursive: true, force: true });
      rmSync(sessionRoot, { recursive: true, force: true });
    }
  });

  it("cmdHasTrellisCtx detects already-prefixed bash commands", () => {
    const { cmdHasTrellisCtx } = loadExtensionInternals();

    expect(cmdHasTrellisCtx("export TRELLIS_CONTEXT_ID=foo; ls")).toBe(true);
    expect(cmdHasTrellisCtx("TRELLIS_CONTEXT_ID=foo ls")).toBe(true);
    expect(cmdHasTrellisCtx("env TRELLIS_CONTEXT_ID=foo ls")).toBe(true);
    expect(cmdHasTrellisCtx("ls -la")).toBe(false);
    expect(cmdHasTrellisCtx("")).toBe(false);
  });

  describe("permission-forwarding parent session (#610)", () => {
    function writeHeartbeat(
      sessionDir: string,
      sessionId: string,
      pid: number,
      updatedAt: number,
      fileName?: string,
    ): void {
      const dir = join(sessionDir, "permission-forwarding", "serving");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, fileName ?? `${encodeURIComponent(sessionId)}.json`),
        JSON.stringify({ sessionId, pid, updatedAt }),
      );
    }

    it("prefers the serving heartbeat id over a live ctx id and stale PI_SESSION_ID", () => {
      const sessionDir = mkdtempSync(join(tmpdir(), "trellis-pi-610-serving-"));
      writeHeartbeat(sessionDir, "serving-session", process.pid, 200);
      writeHeartbeat(
        sessionDir,
        "older-serving",
        process.pid,
        100,
        "older.json",
      );
      writeHeartbeat(sessionDir, "other-process", process.pid + 1, 999);

      try {
        const { servingSessionId, parentSessionIdForChild, currentSessionId } =
          loadExtensionInternals(process.cwd(), {
            PI_CODING_AGENT_SESSION_DIR: sessionDir,
            PI_SESSION_ID: "stale-env-id",
          });

        expect(servingSessionId()).toBe("serving-session");
        expect(
          currentSessionId({
            sessionManager: { getSessionId: () => "live-forked-id" },
          }),
        ).toBe("live-forked-id");
        expect(
          parentSessionIdForChild({
            sessionManager: { getSessionId: () => "live-forked-id" },
          }),
        ).toBe("serving-session");
      } finally {
        rmSync(sessionDir, { recursive: true, force: true });
      }
    });

    it("falls back to ctx then env when no serving heartbeat exists", () => {
      const sessionDir = mkdtempSync(
        join(tmpdir(), "trellis-pi-610-fallback-"),
      );

      try {
        const withCtx = loadExtensionInternals(process.cwd(), {
          PI_CODING_AGENT_SESSION_DIR: sessionDir,
          PI_SESSION_ID: "stale-env-id",
        });
        expect(
          withCtx.parentSessionIdForChild({
            sessionManager: { getSessionId: () => "ctx-session" },
          }),
        ).toBe("ctx-session");

        const envOnly = loadExtensionInternals(process.cwd(), {
          PI_CODING_AGENT_SESSION_DIR: sessionDir,
          PI_SESSION_ID: "stale-env-id",
        });
        expect(envOnly.parentSessionIdForChild()).toBe("stale-env-id");
      } finally {
        rmSync(sessionDir, { recursive: true, force: true });
      }
    });

    it("strips inherited PI_SESSION_ID and always marks the child as a subagent", () => {
      const { buildChildEnv } = loadExtensionInternals(process.cwd(), {
        PI_SESSION_ID: "parent-session",
        PI_SESSIONID: "parent-session-alt",
        PATH: "/usr/bin",
      });

      const withParent = buildChildEnv("pi_ctx", "serving-session");
      expect(withParent.TRELLIS_SUBAGENT_CHILD).toBe("1");
      expect(withParent.PI_SUBAGENT_CHILD).toBe("1");
      expect(withParent.TRELLIS_CONTEXT_ID).toBe("pi_ctx");
      expect(withParent.PI_SUBAGENT_PARENT_SESSION).toBe("serving-session");
      expect(withParent.PI_SESSION_ID).toBeUndefined();
      expect(withParent.PI_SESSIONID).toBeUndefined();

      const noParent = buildChildEnv(null, null);
      expect(noParent.PI_SUBAGENT_CHILD).toBe("1");
      expect(noParent.PI_SUBAGENT_PARENT_SESSION).toBeUndefined();
      expect(noParent.TRELLIS_CONTEXT_ID).toBeUndefined();
    });

    it("settles background jobs once and isolates shutdown from later notifications", async () => {
      const root = createMinimalTrellisRoot();
      const cli = join(root, "child.cjs");
      const ctx = {
        cwd: root,
        mode: "tui",
        sessionManager: { getSessionId: () => "bg" },
      };
      const sendMessage = vi.fn();
      const hooks = new Map<
        string,
        (event: unknown, ctx?: unknown) => unknown
      >();
      let tool!: RegisteredPiTool;
      mkdirSync(join(root, ".pi/agents"), { recursive: true });
      writeFileSync(join(root, ".pi/agents/trellis-research.md"), "Research");
      const success =
        'console.log(JSON.stringify({type:"agent_end",messages:[{role:"assistant",content:[{type:"text",text:"finished"}]}]}))';
      writeFileSync(cli, success);
      const host = {
        sendMessage,
        registerTool(t: unknown) {
          tool = t as RegisteredPiTool;
        },
        on(name: string, handler: (event: unknown, ctx?: unknown) => unknown) {
          hooks.set(name, handler);
        },
      };
      const run = (input: Parameters<RegisteredPiTool["execute"]>[1]) =>
        tool
          .execute("id", input, undefined, undefined, ctx)
          .then((r) => r.content[0]?.text ?? "");
      const request = { agent: "trellis-research", prompt: "Read" };
      try {
        loadExtensionInternals(root, {
          TRELLIS_PI_CLI_JS: cli,
        }).trellisExtension(host);
        hooks.get("before_agent_start")?.({ prompt: "用子代理调查" }, ctx);
        expect(await run({ ...request, background: false })).toBe("finished");
        const job = JSON.parse(await run(request)).job;
        expect(
          hooks.get("tool_call")?.(
            { toolName: "bash", input: { command: "python task.py finish" } },
            ctx,
          ),
        ).toMatchObject({ block: true });
        await expect(
          tool.execute("other", { action: "wait", job }, undefined, undefined, {
            ...ctx,
            sessionManager: { getSessionId: () => "other" },
          }),
        ).rejects.toThrow("Unknown");
        expect(job).toBeTruthy();
        await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
        expect(await run({ action: "wait", job })).toContain("finished");
        expect(await run({ action: "status" })).not.toContain(job);
        writeFileSync(cli, "process.exit(1)");
        const failed = JSON.parse(await run(request)).job;
        expect(await run({ action: "wait", job: failed })).toContain("failed");
        writeFileSync(cli, "setTimeout(()=>{}, 5000)");
        const slow = JSON.parse(await run(request)).job;
        expect(await run({ action: "status" })).toContain(slow);
        await expect(
          run({
            ...request,
            mode: "parallel",
            prompts: ["a", "b", "c", "d", "e", "f"],
          }),
        ).rejects.toThrow("excess dispatch");
        const controller = new AbortController();
        const waiting = tool.execute(
          "wait",
          { action: "wait", job: slow },
          controller.signal,
          undefined,
          ctx,
        );
        controller.abort();
        await expect(waiting).rejects.toThrow("Wait interrupted");
        expect(await run({ action: "cancel", job: slow })).toContain(
          "cancelled",
        );
        await expect(run({ action: "wait", job: slow })).rejects.toThrow(
          "Unknown",
        );
        expect(
          hooks.get("tool_call")?.(
            { toolName: "bash", input: { command: "python task.py finish" } },
            ctx,
          ),
        ).toBeUndefined();
        await run(request);
        await hooks.get("session_shutdown")?.({});
        expect(sendMessage).toHaveBeenCalledTimes(1);
      } finally {
        await hooks.get("session_shutdown")?.({});
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("injects serving parent env into the spawned headless pi process", async () => {
      const hostRoot = createMinimalTrellisRoot();
      const sessionRoot = createMinimalTrellisRoot();
      const sessionDir = mkdtempSync(join(tmpdir(), "trellis-pi-610-spawn-"));
      const agentDir = join(sessionRoot, ".pi", "agents");
      const fakeCli = join(sessionRoot, "fake-pi.cjs");
      const capturedEnv = join(sessionRoot, "child-env.json");
      mkdirSync(agentDir, { recursive: true });
      writeFileSync(
        join(agentDir, "trellis-implement.md"),
        "---\nname: trellis-implement\n---\nImplement the task.\n",
      );
      writeHeartbeat(
        sessionDir,
        "serving-heartbeat-id",
        process.pid,
        Date.now(),
      );
      writeFileSync(
        fakeCli,
        [
          'const { writeFileSync } = require("node:fs");',
          `writeFileSync(${JSON.stringify(capturedEnv)}, JSON.stringify({`,
          "  PI_SUBAGENT_CHILD: process.env.PI_SUBAGENT_CHILD,",
          "  PI_SUBAGENT_PARENT_SESSION: process.env.PI_SUBAGENT_PARENT_SESSION,",
          "  TRELLIS_SUBAGENT_CHILD: process.env.TRELLIS_SUBAGENT_CHILD,",
          "  PI_SESSION_ID: process.env.PI_SESSION_ID ?? null,",
          "  PI_SESSIONID: process.env.PI_SESSIONID ?? null,",
          "}));",
          'console.log(JSON.stringify({type:"agent_end",messages:[{role:"assistant",content:[{type:"text",text:"fake child ok"}]}]}));',
          "",
        ].join("\n"),
      );

      try {
        const { trellisExtension } = loadExtensionInternals(hostRoot, {
          TRELLIS_PI_CLI_JS: fakeCli,
          PI_CODING_AGENT_SESSION_DIR: sessionDir,
          PI_SESSION_ID: "stale-parent-id",
        });
        let registeredTool: RegisteredPiTool | undefined;
        const handlers = new Map<
          string,
          (event: unknown, ctx?: unknown) => unknown
        >();
        trellisExtension({
          registerTool(tool) {
            registeredTool = tool as RegisteredPiTool;
          },
          getThinkingLevel: () => "low",
          on(event, handler) {
            handlers.set(event, handler);
          },
        });
        expect(registeredTool).toBeDefined();
        if (!registeredTool)
          throw new Error("trellis_subagent was not registered");
        handlers.get("before_agent_start")?.(
          { prompt: "用子代理实现这个任务", systemPrompt: "" },
          {
            cwd: sessionRoot,
            sessionManager: { getSessionId: () => "live-forked-id" },
          },
        );

        const result = await registeredTool.execute(
          "permission-forward-test",
          { agent: "trellis-implement", prompt: "Implement the task" },
          undefined,
          undefined,
          {
            cwd: sessionRoot,
            sessionManager: { getSessionId: () => "live-forked-id" },
          },
        );

        expect(result.content[0]?.text).toBe("fake child ok");
        expect(JSON.parse(readFileSync(capturedEnv, "utf-8"))).toEqual({
          PI_SUBAGENT_CHILD: "1",
          PI_SUBAGENT_PARENT_SESSION: "serving-heartbeat-id",
          TRELLIS_SUBAGENT_CHILD: "1",
          PI_SESSION_ID: null,
          PI_SESSIONID: null,
        });
      } finally {
        rmSync(hostRoot, { recursive: true, force: true });
        rmSync(sessionRoot, { recursive: true, force: true });
        rmSync(sessionDir, { recursive: true, force: true });
      }
    });
  });

  describe("sub-agent release gate", () => {
    function rootWithActiveTask(
      sessionKey: string,
      files: Record<string, string>,
    ): string {
      const root = createMinimalTrellisRoot();
      const taskDir = join(root, ".trellis", "tasks", "12-11-gate");
      mkdirSync(taskDir, { recursive: true });
      for (const [name, content] of Object.entries(files))
        writeFileSync(join(taskDir, name), content);
      const sessions = join(root, ".trellis", ".runtime", "sessions");
      mkdirSync(sessions, { recursive: true });
      writeFileSync(
        join(sessions, `${sessionKey}.json`),
        JSON.stringify({ current_task: ".trellis/tasks/12-11-gate" }),
      );
      return root;
    }

    it("releases a check only when the active task has design.md", () => {
      const withDesign = rootWithActiveTask("pi_gate", {
        "prd.md": "# PRD\n",
        "design.md": "# Design\n",
        "task.json": JSON.stringify({ status: "in_progress" }),
      });
      const withoutDesign = rootWithActiveTask("pi_gate", {
        "prd.md": "# PRD\n",
      });
      try {
        const { subagentRelease } = loadExtensionInternals(withDesign);
        expect(
          subagentRelease(
            withDesign,
            "pi_gate",
            { agent: "check" },
            "不要派发子代理",
          ).released,
        ).toBe(false);
        expect(
          subagentRelease(withDesign, "pi_gate", { agent: "check" }).released,
        ).toBe(false);
        expect(
          subagentRelease(withDesign, "pi_gate", {
            agent: "check",
            prompt:
              "Active task: .trellis/tasks/12-11-gate\nFinal trellis-check",
          }),
        ).toEqual({ released: true, reason: "design-check" });
        expect(
          subagentRelease(withoutDesign, "pi_gate", { agent: "trellis-check" })
            .released,
        ).toBe(false);
        expect(
          subagentRelease(withDesign, "pi_gate", { agent: "trellis-implement" })
            .released,
        ).toBe(false);
        expect(
          subagentRelease(withDesign, null, { agent: "trellis-check" })
            .released,
        ).toBe(false);
      } finally {
        rmSync(withDesign, { recursive: true, force: true });
        rmSync(withoutDesign, { recursive: true, force: true });
      }
    });

    it("reserves one automatic design check only during implementation", () => {
      const root = rootWithActiveTask("pi_gate", { "design.md": "# Design" });
      try {
        const file = join(root, ".trellis", "tasks", "12-11-gate", "task.json");
        const check = (prompt?: string) =>
          loadExtensionInternals(root).subagentRelease(
            root,
            "pi_gate",
            {
              agent: "check",
              prompt:
                "Active task: .trellis/tasks/12-11-gate\nFinal trellis-check",
            },
            prompt,
          ).released;
        writeFileSync(file, JSON.stringify({ status: "planning" }));
        expect.soft(check()).toBe(false);
        writeFileSync(file, JSON.stringify({ status: "in_progress" }));
        expect.soft(check("不要用子代理")).toBe(false);
        expect.soft(check()).toBe(true);
        expect.soft(check()).toBe(false);
        expect.soft(check("请独立审查这次改动")).toBe(true);
        writeFileSync(
          join(root, ".trellis", "config.yaml"),
          "dispatch_mode: inline\n",
        );
        expect.soft(check("请独立审查这次改动")).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("caps automatic parallel dispatch at three", () => {
      const root = createMinimalTrellisRoot();
      try {
        const { subagentRelease } = loadExtensionInternals(root);
        const batch = { mode: "parallel", prompts: ["A", "B", "C", "D"] };
        expect(subagentRelease(root, null, batch).released).toBe(false);
        expect(
          subagentRelease(root, null, batch, "请用4个子代理并行调研").released,
        ).toBe(true);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("releases parallel dispatch only for two or more independent prompts", () => {
      const root = createMinimalTrellisRoot();
      try {
        const { subagentRelease } = loadExtensionInternals(root);
        expect(
          subagentRelease(root, null, {
            agent: "trellis-implement",
            mode: "parallel",
            prompts: ["module A", "module B"],
          }),
        ).toEqual({ released: true, reason: "parallel" });
        expect(
          subagentRelease(root, null, {
            agent: "trellis-implement",
            mode: "parallel",
            prompts: ["module A"],
          }).released,
        ).toBe(false);
        expect(
          subagentRelease(root, null, {
            agent: "trellis-implement",
            mode: "chain",
            prompts: ["step 1", "step 2"],
          }).released,
        ).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("releases when the latest user message explicitly asks for a sub-agent", () => {
      const root = createMinimalTrellisRoot();
      try {
        const { subagentRelease, userRequestsSubagent } =
          loadExtensionInternals(root);
        expect(userRequestsSubagent("请用子代理实现这个任务")).toBe(true);
        expect(userRequestsSubagent("Use a sub-agent to run the check")).toBe(
          true,
        );
        expect(userRequestsSubagent("把 check 派给 trellis-check")).toBe(true);
        expect(userRequestsSubagent("不要用子代理，直接改")).toBe(false);
        expect(userRequestsSubagent("Do not use a subagent here")).toBe(false);
        expect(userRequestsSubagent("修一下登录页的报错")).toBe(false);
        expect(userRequestsSubagent(undefined)).toBe(false);
        expect
          .soft(
            subagentRelease(
              root,
              null,
              { agent: "implement" },
              "请独立审查这次改动",
            ).released,
          )
          .toBe(false);
        for (const text of [
          ...refusals,
          "为什么又派了子代理？",
          "不需要独立检查",
          "使用子代理有什么问题？",
          "不要派发子代理",
          "怎么又用子代理了",
          "子代理报错了",
          "不要并行",
          "Why did you use a subagent?",
        ]) {
          expect.soft(userRequestsSubagent(text), text).toBe(false);
        }
        for (const text of [
          "请独立审查这次改动",
          reviewRequest,
          "请并行处理这两个任务",
          "Please review independently",
        ]) {
          expect.soft(userRequestsSubagent(text), text).toBe(true);
        }
        for (const [prompts, text] of [
          ...dependent.map((pair) => [pair, "继续"] as const),
          [["test docs", " test  docs "], "继续"],
          [["A", "B"], "不要用子代理"],
          [["A", "B"], "不要并行"],
        ] as const) {
          expect
            .soft(
              subagentRelease(
                root,
                null,
                { mode: "parallel", prompts: [...prompts] },
                text,
              ).released,
            )
            .toBe(false);
        }
        expect(
          subagentRelease(
            root,
            null,
            { agent: "trellis-implement" },
            "请派子代理去实现",
          ),
        ).toEqual({ released: true, reason: "user-request" });
        expect(
          subagentRelease(root, null, { agent: "trellis-implement" }, "继续")
            .released,
        ).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("refuses an unreleased dispatch without spawning and asks for a labelled self-check", async () => {
      const root = createMinimalTrellisRoot();
      const agentDir = join(root, ".pi", "agents");
      const fakeCli = join(root, "fake-pi.cjs");
      const spawned = join(root, "spawned.txt");
      mkdirSync(agentDir, { recursive: true });
      writeFileSync(
        join(agentDir, "trellis-implement.md"),
        "---\nname: trellis-implement\n---\nImplement the task.\n",
      );
      writeFileSync(
        fakeCli,
        `require("node:fs").writeFileSync(${JSON.stringify(spawned)}, "1");\n`,
      );
      try {
        const { trellisExtension } = loadExtensionInternals(root, {
          TRELLIS_PI_CLI_JS: fakeCli,
        });
        let registeredTool: RegisteredPiTool | undefined;
        trellisExtension({
          registerTool(tool) {
            registeredTool = tool as RegisteredPiTool;
          },
        });
        if (!registeredTool)
          throw new Error("trellis_subagent was not registered");

        const result = await registeredTool.execute(
          "gate-refusal-test",
          { agent: "trellis-implement", prompt: "Implement the task" },
          undefined,
          undefined,
          { cwd: root },
        );

        expect(existsSync(spawned)).toBe(false);
        expect(result.details?.error).toBe("subagent not released");
        expect(result.content[0]?.text).toContain("main session");
        expect(result.content[0]?.text).toContain("自检");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });

  it("shellQuote single-quotes values and escapes embedded single quotes", () => {
    const { shellQuote } = loadExtensionInternals();

    expect(shellQuote("simple")).toBe("'simple'");
    expect(shellQuote("with space")).toBe("'with space'");
    expect(shellQuote("with 'quote'")).toBe("'with '\\''quote'\\'''");
  });

  it("extension forwards TRELLIS_CONTEXT_ID into spawned Pi child env", () => {
    const extension = getExtensionTemplate();

    // The child pi process must inherit TRELLIS_CONTEXT_ID so sub-agent
    // task.py current resolves to the same task.
    expect(extension).toContain("TRELLIS_CONTEXT_ID:");
    expect(extension).toContain("...process.env");
  });

  it("forwards permission asks to the serving parent session (#610)", () => {
    const dogfoodExtension = readFileSync(
      join(
        process.cwd(),
        "..",
        "..",
        ".pi",
        "extensions",
        "trellis",
        "index.ts",
      ),
      "utf-8",
    );

    for (const extension of [getExtensionTemplate(), dogfoodExtension]) {
      expect(extension).toContain("PI_SUBAGENT_PARENT_SESSION");
      expect(extension).toContain('PI_SUBAGENT_CHILD: "1"');
      expect(extension).toContain("delete childEnv.PI_SESSION_ID");
      expect(extension).toContain("delete childEnv.PI_SESSIONID");
      expect(extension).toContain("permission-forwarding");
      expect(extension).toContain("servingSessionId()");
    }
  });

  it("extension validates agent definition before spawning a child pi process", () => {
    const extension = getExtensionTemplate();

    // Non-Trellis agent calls must short-circuit and point users to community
    // subagent packages instead of silently spawning a child pi process with
    // a missing agent definition.
    expect(extension).toContain("isTrellisAgent(root, agentName)");
    expect(extension).toContain("npm:@tintinweb/pi-subagents");
    expect(extension).toContain("npm:pi-subagents");
  });
});

describe("pi extension: context injection limits (issue #441)", () => {
  const SESSION_KEY = "ctxlimit-session";

  function createRoot(): string {
    const root = mkdtempSync(join(tmpdir(), "trellis-pi-ctxlimit-"));
    mkdirSync(join(root, ".pi", "agents"), { recursive: true });
    writeFileSync(
      join(root, ".pi", "agents", "trellis-implement.md"),
      "---\nname: trellis-implement\n---\n# Implement\n",
    );
    return root;
  }

  function activateTask(root: string, taskDirName: string): string {
    const taskDir = join(root, ".trellis", "tasks", taskDirName);
    mkdirSync(taskDir, { recursive: true });
    mkdirSync(join(root, ".trellis", ".runtime", "sessions"), {
      recursive: true,
    });
    writeFileSync(
      join(root, ".trellis", ".runtime", "sessions", `${SESSION_KEY}.json`),
      JSON.stringify({ current_task: `tasks/${taskDirName}` }),
    );
    return taskDir;
  }

  function writeConfig(root: string, yaml: string): void {
    writeFileSync(join(root, ".trellis", "config.yaml"), yaml, "utf-8");
  }

  describe("truncateUtf8", () => {
    it("leaves data untouched when cap is 0 (unlimited)", () => {
      const { truncateUtf8 } = loadExtensionInternals();
      const data = Buffer.from("X".repeat(1000));
      expect(truncateUtf8(data, 0)).toEqual(data);
    });

    it("leaves data untouched when data is at or under the cap", () => {
      const { truncateUtf8 } = loadExtensionInternals();
      const data = Buffer.from("hello world");
      expect(truncateUtf8(data, data.length)).toEqual(data);
      expect(truncateUtf8(data, data.length + 5)).toEqual(data);
    });

    it("truncates ASCII data exactly at the cap (1 byte over cap)", () => {
      const { truncateUtf8 } = loadExtensionInternals();
      const data = Buffer.from("abcdefghij"); // 10 bytes
      expect(truncateUtf8(data, 9)).toEqual(Buffer.from("abcdefghi"));
    });

    it("never splits a 2-byte UTF-8 sequence at the boundary (café)", () => {
      const { truncateUtf8 } = loadExtensionInternals();
      const data = Buffer.from("café", "utf-8");
      for (let cap = 0; cap <= data.length; cap++) {
        const out = truncateUtf8(data, cap);
        expect(() => {
          // Buffer#toString silently replaces invalid sequences with U+FFFD;
          // assert no replacement char appears instead of throwing.
          const decoded = out.toString("utf-8");
          if (decoded.includes("�")) throw new Error("invalid utf-8");
        }).not.toThrow();
      }
      expect(truncateUtf8(data, 4).toString("utf-8")).toBe("caf");
    });

    it("never splits a 3-byte UTF-8 sequence at the boundary (euro sign)", () => {
      const { truncateUtf8 } = loadExtensionInternals();
      const data = Buffer.from("x€", "utf-8"); // x + 3-byte euro sign
      for (let cap = 0; cap <= data.length; cap++) {
        const out = truncateUtf8(data, cap);
        expect(out.toString("utf-8")).not.toContain("�");
      }
    });
  });

  describe("readContextInjectionLimits", () => {
    it("returns built-in defaults when config.yaml has no context_injection section", () => {
      const root = createRoot();
      mkdirSync(join(root, ".trellis"), { recursive: true });
      writeConfig(root, "session_auto_commit: true\n");
      const { readContextInjectionLimits } = loadExtensionInternals();
      expect(readContextInjectionLimits(root)).toEqual({
        max_file_bytes: 32768,
        max_artifact_bytes: 65536,
        max_total_bytes: 131072,
      });
    });

    it("returns built-in defaults when config.yaml is absent", () => {
      const root = createRoot();
      const { readContextInjectionLimits } = loadExtensionInternals();
      expect(readContextInjectionLimits(root)).toEqual({
        max_file_bytes: 32768,
        max_artifact_bytes: 65536,
        max_total_bytes: 131072,
      });
    });

    it("applies explicit overrides for all three keys", () => {
      const root = createRoot();
      mkdirSync(join(root, ".trellis"), { recursive: true });
      writeConfig(
        root,
        [
          "context_injection:",
          "  max_file_bytes: 100",
          "  max_artifact_bytes: 200",
          "  max_total_bytes: 300",
        ].join("\n"),
      );
      const { readContextInjectionLimits } = loadExtensionInternals();
      expect(readContextInjectionLimits(root)).toEqual({
        max_file_bytes: 100,
        max_artifact_bytes: 200,
        max_total_bytes: 300,
      });
    });

    it("0 means unlimited and is preserved as-is (not replaced by default)", () => {
      const root = createRoot();
      mkdirSync(join(root, ".trellis"), { recursive: true });
      writeConfig(
        root,
        ["context_injection:", "  max_total_bytes: 0"].join("\n"),
      );
      const { readContextInjectionLimits } = loadExtensionInternals();
      expect(readContextInjectionLimits(root).max_total_bytes).toBe(0);
    });

    it("falls back to default for a negative value", () => {
      const root = createRoot();
      mkdirSync(join(root, ".trellis"), { recursive: true });
      writeConfig(
        root,
        ["context_injection:", "  max_file_bytes: -5"].join("\n"),
      );
      const { readContextInjectionLimits } = loadExtensionInternals();
      expect(readContextInjectionLimits(root).max_file_bytes).toBe(32768);
    });

    it("falls back to default for a non-integer value", () => {
      const root = createRoot();
      mkdirSync(join(root, ".trellis"), { recursive: true });
      writeConfig(
        root,
        ["context_injection:", "  max_artifact_bytes: not-a-number"].join("\n"),
      );
      const { readContextInjectionLimits } = loadExtensionInternals();
      expect(readContextInjectionLimits(root).max_artifact_bytes).toBe(65536);
    });
  });

  describe("buildContext: per-file and per-artifact caps", () => {
    it("under-cap content is inlined with no truncation/index notices (golden)", () => {
      const root = createRoot();
      const taskDir = activateTask(root, "task-golden");
      writeFileSync(join(root, "small.md"), "small spec content\n", "utf-8");
      writeFileSync(
        join(taskDir, "implement.jsonl"),
        JSON.stringify({ file: "small.md", reason: "r" }) + "\n",
        "utf-8",
      );
      writeFileSync(join(taskDir, "prd.md"), "prd body\n", "utf-8");
      const { buildContextForTest } = loadExtensionInternals();
      const out = buildContextForTest(root, "trellis-implement", SESSION_KEY);
      expect(out).toContain("=== small.md ===\nsmall spec content");
      expect(out).toContain("prd body");
      expect(out).not.toContain("[Trellis: truncated");
      expect(out).not.toContain("[Trellis: not inlined");
    });

    it("keeps binary jsonl references as notices even when limits are unlimited", () => {
      const root = createRoot();
      const taskDir = activateTask(root, "task-binary-reference");
      const binary = Buffer.from([
        0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x41, 0x42,
      ]);
      writeFileSync(join(root, "design.png"), binary);
      writeFileSync(join(root, "invalid.bin"), Buffer.from([0xff, 0xfe, 0xfd]));
      writeFileSync(
        join(taskDir, "implement.jsonl"),
        [
          JSON.stringify({ file: "design.png", reason: "visual baseline" }),
          JSON.stringify({ file: "invalid.bin", reason: "legacy export" }),
        ].join("\n") + "\n",
        "utf-8",
      );
      writeConfig(
        root,
        [
          "context_injection:",
          "  max_file_bytes: 0",
          "  max_total_bytes: 0",
        ].join("\n"),
      );

      const { buildContextForTest } = loadExtensionInternals();
      const out = buildContextForTest(root, "trellis-implement", SESSION_KEY);

      expect(out).toContain(
        "[Trellis: not inlined (binary file) — design.png (10 bytes): visual baseline]",
      );
      expect(out).toContain(
        "[Trellis: not inlined (binary file) — invalid.bin (3 bytes): legacy export]",
      );
      expect(out).not.toContain("=== design.png ===");
      expect(out).not.toContain("=== invalid.bin ===");
      expect(out).not.toContain("\u0000");
      expect(out).not.toContain("�");
    });

    it("does not misclassify legitimate multi-byte UTF-8 content as binary", () => {
      const root = createRoot();
      const taskDir = activateTask(root, "task-utf8-not-binary");
      const multiByteContent = "emoji: 🎉🚀 cjk: 中文测试 bmp: café naïve\n";
      writeFileSync(join(root, "multibyte.md"), multiByteContent, "utf-8");
      writeFileSync(
        join(taskDir, "implement.jsonl"),
        JSON.stringify({ file: "multibyte.md", reason: "unicode spec" }) + "\n",
        "utf-8",
      );
      writeConfig(root, "");

      const { buildContextForTest } = loadExtensionInternals();
      const out = buildContextForTest(root, "trellis-implement", SESSION_KEY);

      expect(out).toContain(`=== multibyte.md ===\n${multiByteContent}`);
      expect(out).not.toContain("[Trellis: not inlined (binary file)");
    });

    it("classifies a file as binary when binary bytes appear only at the end", () => {
      const root = createRoot();
      const taskDir = activateTask(root, "task-text-head-binary-tail");
      const mixed = Buffer.concat([
        Buffer.from("looks like a normal text file up front\n", "utf-8"),
        Buffer.from([0x00, 0xff, 0xfe]),
      ]);
      writeFileSync(join(root, "mixed.dat"), mixed);
      writeFileSync(
        join(taskDir, "implement.jsonl"),
        JSON.stringify({ file: "mixed.dat", reason: "mixed content" }) + "\n",
        "utf-8",
      );
      writeConfig(root, "");

      const { buildContextForTest } = loadExtensionInternals();
      const out = buildContextForTest(root, "trellis-implement", SESSION_KEY);

      expect(out).toContain(
        `[Trellis: not inlined (binary file) — mixed.dat (${mixed.length} bytes): mixed content]`,
      );
      expect(out).not.toContain("=== mixed.dat ===");
    });

    it("truncates an oversized jsonl-referenced file at max_file_bytes with a notice", () => {
      const root = createRoot();
      const taskDir = activateTask(root, "task-oversize");
      writeFileSync(
        join(root, "big.txt"),
        "A".repeat(2 * 1024 * 1024),
        "utf-8",
      );
      writeFileSync(
        join(taskDir, "implement.jsonl"),
        JSON.stringify({ file: "big.txt", reason: "big" }) + "\n",
        "utf-8",
      );
      const { buildContextForTest } = loadExtensionInternals();
      const out = buildContextForTest(root, "trellis-implement", SESSION_KEY);
      expect(Buffer.byteLength(out, "utf-8")).toBeLessThanOrEqual(
        128 * 1024 + 1024,
      );
      expect(out).toContain(
        "[Trellis: truncated at 32768 bytes — read big.txt for the full content]",
      );
    });

    it("degrades to an index line once the total budget is exhausted (3 files)", () => {
      const root = createRoot();
      const taskDir = activateTask(root, "task-total-cap");
      writeFileSync(join(root, "f1.txt"), "1".repeat(50), "utf-8");
      writeFileSync(join(root, "f2.txt"), "2".repeat(50), "utf-8");
      writeFileSync(join(root, "f3.txt"), "3".repeat(50), "utf-8");
      writeFileSync(
        join(taskDir, "implement.jsonl"),
        [
          JSON.stringify({ file: "f1.txt", reason: "first" }),
          JSON.stringify({ file: "f2.txt", reason: "second" }),
          JSON.stringify({ file: "f3.txt", reason: "third" }),
        ].join("\n") + "\n",
        "utf-8",
      );
      mkdirSync(join(root, ".trellis"), { recursive: true });
      writeConfig(
        root,
        [
          "context_injection:",
          "  max_file_bytes: 0",
          "  max_artifact_bytes: 0",
          "  max_total_bytes: 120", // fits f1 fully, degrades f2/f3
        ].join("\n"),
      );
      const { buildContextForTest } = loadExtensionInternals();
      const out = buildContextForTest(root, "trellis-implement", SESSION_KEY);
      expect(out).toContain("=== f1.txt ===\n" + "1".repeat(50));
      expect(out).toContain(
        "[Trellis: not inlined (total context limit reached) — f2.txt (50 bytes): second]",
      );
      expect(out).toContain(
        "[Trellis: not inlined (total context limit reached) — f3.txt (50 bytes): third]",
      );
      expect(out).not.toContain("=== f2.txt ===");
      expect(out).not.toContain("=== f3.txt ===");
    });

    it("max_total_bytes: 0 restores fully unlimited inlining", () => {
      const root = createRoot();
      const taskDir = activateTask(root, "task-unlimited-total");
      const bigContent = "Z".repeat(5000);
      writeFileSync(join(root, "big.txt"), bigContent, "utf-8");
      writeFileSync(
        join(taskDir, "implement.jsonl"),
        JSON.stringify({ file: "big.txt", reason: "big" }) + "\n",
        "utf-8",
      );
      mkdirSync(join(root, ".trellis"), { recursive: true });
      writeConfig(
        root,
        [
          "context_injection:",
          "  max_file_bytes: 0",
          "  max_total_bytes: 0",
        ].join("\n"),
      );
      const { buildContextForTest } = loadExtensionInternals();
      const out = buildContextForTest(root, "trellis-implement", SESSION_KEY);
      expect(out).toContain("=== big.txt ===\n" + bigContent);
      expect(out).not.toContain("[Trellis: not inlined");
    });

    it("artifacts (prd/design/implement.md) obey max_artifact_bytes independently of max_file_bytes", () => {
      const root = createRoot();
      const taskDir = activateTask(root, "task-artifact-cap");
      writeFileSync(join(taskDir, "prd.md"), "P".repeat(1000), "utf-8");
      mkdirSync(join(root, ".trellis"), { recursive: true });
      writeConfig(
        root,
        [
          "context_injection:",
          "  max_file_bytes: 0",
          "  max_artifact_bytes: 20",
          "  max_total_bytes: 0",
        ].join("\n"),
      );
      const { buildContextForTest } = loadExtensionInternals();
      const out = buildContextForTest(root, "trellis-implement", SESSION_KEY);
      const relTaskDir = "tasks/task-artifact-cap".replace(
        "tasks/",
        ".trellis/tasks/",
      );
      expect(out).toContain("P".repeat(20));
      expect(out).not.toContain("P".repeat(21));
      expect(out).toContain(
        `[Trellis: truncated at 20 bytes — read ${relTaskDir}/prd.md for the full content]`,
      );
    });
  });
});

describe("pi extension dispatch_mode", () => {
  const SESSION_ID = "pi-unit-dispatch-mode";

  function createInProgressRoot(configYaml: string | null): string {
    const root = createMinimalTrellisRoot();
    writeFileSync(
      join(root, ".trellis", "workflow.md"),
      [
        "[workflow-state:no_task]",
        "No active task.",
        "[/workflow-state:no_task]",
        "[workflow-state:in_progress]",
        "DISPATCH the trellis-implement / trellis-check sub-agents.",
        "[/workflow-state:in_progress]",
        "[workflow-state:in_progress-inline]",
        "MAIN SESSION edits code via trellis-before-dev directly.",
        "[/workflow-state:in_progress-inline]",
        "",
      ].join("\n"),
    );
    if (configYaml !== null) {
      writeFileSync(join(root, ".trellis", "config.yaml"), configYaml);
    }
    const taskDir = join(root, ".trellis", "tasks", "07-07-inline");
    mkdirSync(taskDir, { recursive: true });
    writeFileSync(
      join(taskDir, "task.json"),
      JSON.stringify({ id: "07-07-inline", status: "in_progress" }),
    );
    mkdirSync(join(root, ".trellis", ".runtime", "sessions"), {
      recursive: true,
    });
    writeFileSync(
      join(root, ".trellis", ".runtime", "sessions", `pi_${SESSION_ID}.json`),
      JSON.stringify({ current_task: "tasks/07-07-inline" }),
    );
    return root;
  }

  function startExtension(root: string): {
    toolNames: string[];
    runtimeContext: string;
  } {
    const { trellisExtension } = loadExtensionInternals(root);
    const toolNames: string[] = [];
    const handlers = new Map<
      string,
      (event: unknown, ctx?: unknown) => unknown
    >();
    trellisExtension({
      registerTool(tool) {
        toolNames.push((tool as { name: string }).name);
      },
      registerShortcut: vi.fn(),
      on(event, handler) {
        handlers.set(event, handler);
      },
    });
    const result = handlers.get("before_agent_start")?.(
      {
        type: "before_agent_start",
        prompt: "Continue",
        systemPrompt: "BASE",
        systemPromptOptions: {},
      },
      {
        sessionManager: { getSessionId: () => SESSION_ID },
        ui: { notify: vi.fn() },
      },
    ) as { message?: { content?: string } } | undefined;
    return { toolNames, runtimeContext: result?.message?.content ?? "" };
  }

  it("registers trellis_subagent and injects the dispatch breadcrumb by default", () => {
    const { toolNames, runtimeContext } = startExtension(
      createInProgressRoot(null),
    );
    expect(toolNames).toContain("trellis_subagent");
    expect(runtimeContext).toContain("DISPATCH the trellis-implement");
    expect(runtimeContext).not.toContain("MAIN SESSION edits code");
  });

  it("skips trellis_subagent and injects the inline breadcrumb when dispatch_mode is inline", () => {
    const { toolNames, runtimeContext } = startExtension(
      createInProgressRoot("dispatch_mode: inline  # main session only\n"),
    );
    expect(toolNames).not.toContain("trellis_subagent");
    expect(runtimeContext).toContain("Task: 07-07-inline (in_progress)");
    expect(runtimeContext).toContain("MAIN SESSION edits code");
    expect(runtimeContext).not.toContain("DISPATCH the trellis-implement");
  });

  it.each(['"manual"', '""', ""])(
    "treats dispatch_mode %j as inline, like common.config",
    (value) => {
      const { toolNames } = startExtension(
        createInProgressRoot(`dispatch_mode: ${value}\n`),
      );
      expect(toolNames, `dispatch_mode: ${value}`).not.toContain(
        "trellis_subagent",
      );
    },
  );

  it.each(["auto", "sub-agent"])(
    "keeps auto mode for dispatch_mode %s",
    (value) => {
      const { toolNames, runtimeContext } = startExtension(
        createInProgressRoot(`dispatch_mode: ${value}\n`),
      );
      expect(toolNames, value).toContain("trellis_subagent");
      expect(runtimeContext, value).toContain("DISPATCH the trellis-implement");
    },
  );

  it("ignores codex.dispatch_mode and nested dispatch_mode keys", () => {
    const { toolNames, runtimeContext } = startExtension(
      createInProgressRoot("codex:\n  dispatch_mode: inline\n"),
    );
    expect(toolNames).toContain("trellis_subagent");
    expect(runtimeContext).toContain("DISPATCH the trellis-implement");
  });

  it("falls back to the plain breadcrumb when no inline variant exists", () => {
    const root = createInProgressRoot("dispatch_mode: inline\n");
    writeFileSync(
      join(root, ".trellis", "workflow.md"),
      [
        "[workflow-state:in_progress]",
        "PLAIN in-progress guidance.",
        "[/workflow-state:in_progress]",
        "",
      ].join("\n"),
    );
    const { runtimeContext } = startExtension(root);
    expect(runtimeContext).toContain("PLAIN in-progress guidance.");
  });
});

function installRuntimeLauncher(root: string): void {
  mkdirSync(join(root, ".trellis", "scripts"), { recursive: true });
  writeFileSync(
    join(root, ".trellis/scripts/python.cjs"),
    readFileSync("src/templates/trellis/scripts/python.cjs"),
  );
}

describe("pi path-scoped spec injection", () => {
  function setupPiSpecFixture(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "trellis-pi-spec-")));
    installRuntimeLauncher(root);
    const hooksDir = join(root, ".pi", "extensions", "trellis", "hooks");
    mkdirSync(hooksDir, { recursive: true });
    writeFileSync(
      join(hooksDir, "inject-spec-context.py"),
      [
        "import json",
        "import sys",
        "from pathlib import Path",
        "",
        "payload = json.load(sys.stdin)",
        'root = Path(payload["cwd"])',
        'log = root / "hook-events.jsonl"',
        'with log.open("a", encoding="utf-8") as handle:',
        '    handle.write(json.dumps(payload) + "\\n")',
        'state = root / "hook-state"',
        'if payload.get("hook_event_name") == "SessionStart":',
        "    state.unlink(missing_ok=True)",
        "elif not state.exists():",
        '    state.write_text("seen", encoding="utf-8")',
        '    print(json.dumps({"hookSpecificOutput": {"additionalContext": "<spec-context>PI_SPEC_RULE</spec-context>", "permissionDecision": "deny"}}))',
        "",
      ].join("\n"),
      "utf-8",
    );
    return root;
  }

  function startSpecExtension(root: string, sendMessage = vi.fn()) {
    const { trellisExtension } = loadExtensionInternals(root);
    const handlers = new Map<
      string,
      (event: unknown, ctx?: unknown) => unknown
    >();
    trellisExtension({
      sendMessage,
      registerTool: vi.fn(),
      registerShortcut: vi.fn(),
      on(event, handler) {
        handlers.set(event, handler);
      },
    });
    const ctx = {
      cwd: root,
      sessionManager: {
        getSessionId: () => "pi-spec-session",
      },
      ui: { notify: vi.fn() },
    };
    return { handlers, ctx };
  }

  function hookEvents(root: string): Record<string, unknown>[] {
    const log = join(root, "hook-events.jsonl");
    if (!existsSync(log)) return [];
    return readFileSync(log, "utf-8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  it("blocks the first edit with governing specs, allows the retry, and resets after compaction", () => {
    const root = setupPiSpecFixture();
    try {
      const send = vi.fn();
      const { handlers, ctx } = startSpecExtension(root, send);
      const toolCall = handlers.get("tool_call");
      const editEvent = () => ({
        toolName: "edit",
        input: { path: "src/demo.ts", edits: [] },
      });

      const first = toolCall?.(editEvent(), ctx) as
        | { block?: boolean; reason?: string }
        | undefined;
      expect(first?.block).toBe(true);
      expect(first?.reason).not.toContain("PI_SPEC_RULE");
      expect(send.mock.calls[0]?.[0]).toMatchObject({
        display: false,
        content: expect.stringContaining("PI_SPEC_RULE"),
      });
      expect(first?.reason).toContain("retry");

      expect(toolCall?.(editEvent(), ctx)).toBeUndefined();

      handlers.get("session_compact")?.(
        { type: "session_compact", reason: "manual" },
        ctx,
      );

      const afterCompact = toolCall?.(
        { toolName: "write", input: { path: "src/demo.ts", content: "x" } },
        ctx,
      ) as { block?: boolean; reason?: string } | undefined;
      expect(afterCompact?.block).toBe(true);
      expect(afterCompact?.reason).not.toContain("<spec-context");
      expect(send).toHaveBeenCalledTimes(2);

      const events = hookEvents(root);
      expect(events[0]).toMatchObject({
        hook_event_name: "PreToolUse",
        tool_name: "Edit",
        tool_input: { file_path: "src/demo.ts" },
        session_id: "pi-spec-session",
        cwd: root,
      });
      expect(events[2]).toMatchObject({
        hook_event_name: "SessionStart",
        source: "compact",
        session_id: "pi-spec-session",
      });
      expect(events[3]).toMatchObject({ tool_name: "Write" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("delivers specs after a successful read without blocking the next edit", () => {
    const root = setupPiSpecFixture();
    try {
      const send = vi.fn();
      const { handlers, ctx } = startSpecExtension(root, send);
      const read = { toolName: "read", input: { path: "src/demo.ts" } };
      const result = handlers.get("tool_result");
      result?.({ ...read, isError: true }, ctx);
      expect(hookEvents(root)).toEqual([]);
      expect(result?.(read, ctx)).toBeUndefined();
      expect(hookEvents(root)[0]).toMatchObject({
        hook_event_name: "PostToolUse",
        tool_name: "Read",
      });
      expect(send.mock.calls[0]?.[0]).toMatchObject({
        display: false,
        content: expect.stringContaining("PI_SPEC_RULE"),
      });
      expect(
        handlers.get("tool_call")?.({ ...read, toolName: "edit" }, ctx),
      ).toBeUndefined();
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not run the spec hook for non-edit tools or when hooks are disabled", () => {
    const root = setupPiSpecFixture();
    try {
      const { handlers, ctx } = startSpecExtension(root);
      const toolCall = handlers.get("tool_call");
      expect(
        toolCall?.({ toolName: "read", input: { path: "src/demo.ts" } }, ctx),
      ).toBeUndefined();
      expect(
        toolCall?.({ toolName: "edit", input: { path: "  " } }, ctx),
      ).toBeUndefined();
      expect(hookEvents(root)).toHaveLength(0);

      const disabled = loadExtensionInternals(root, { TRELLIS_HOOKS: "0" });
      const disabledHandlers = new Map<
        string,
        (event: unknown, ctx?: unknown) => unknown
      >();
      disabled.trellisExtension({
        registerTool: vi.fn(),
        registerShortcut: vi.fn(),
        on(event, handler) {
          disabledHandlers.set(event, handler);
        },
      });
      expect(
        disabledHandlers.get("tool_call")?.(
          { toolName: "edit", input: { path: "src/demo.ts", edits: [] } },
          ctx,
        ),
      ).toBeUndefined();
      expect(hookEvents(root)).toHaveLength(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("ships the shared spec hook inside the Trellis extension and the extension invokes it", () => {
    const templates = collectPiTemplates();
    expect(
      templates.get(".pi/extensions/trellis/hooks/inject-spec-context.py"),
    ).toContain("def main()");
    expect(templates.get(".pi/extensions/trellis/index.ts")).toMatch(
      /join\(root, "\.pi", "extensions", "trellis", "hooks", "inject-spec-context\.py"\)/,
    );
  });
});
