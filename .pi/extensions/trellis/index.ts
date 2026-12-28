import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import {
  delimiter,
  sep,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { homedir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { isUtf8 } from "node:buffer";

// ── Types ──────────────────────────────────────────────────────────────
type JsonObject = Record<string, unknown>;
type TextContent = { type: "text"; text: string };
interface PiToolResult {
  content: TextContent[];
  details?: unknown;
}
interface PiExtensionContext {
  hasUI?: boolean;
  getContextUsage?: () => { percent: number | null } | undefined;
  mode?: string;
  cwd?: string;
  hasUI?: boolean;
  model?: {
    contextWindow?: number;
    provider?: string;
    id?: string;
  };
  sessionManager?: {
    getSessionId?: () => string;
    getSessionFile?: () => string | undefined;
    getBranch?: () => { type: string; message?: { role?: string } }[];
  };
  ui?: {
    notify?: (msg: string, type?: "info" | "warning" | "error") => void;
  };
}
interface SubagentInput {
  action?: "run" | "status" | "wait" | "cancel";
  job?: string;
  background?: boolean;
  agent?: string;
  prompt?: string;
  mode?: "single" | "parallel" | "chain";
  prompts?: string[];
  model?: string;
  thinking?: string;
}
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

// ── Lazy-load pi-tui (avoid failing top-level imports) ─────────────────
let _piTui: {
  visibleWidth?: (s: string) => number;
  truncateToWidth?: (s: string, w: number, ellipsis?: string) => string;
} | null = null;
function piTui() {
  if (!_piTui) {
    try {
      _piTui = require("@earendil-works/pi-tui");
    } catch {
      _piTui = {};
    }
  }
  return _piTui;
}
function trunc(s: string, w: number) {
  const t = piTui();
  return t.truncateToWidth
    ? t.truncateToWidth(s, w, "…")
    : s.length <= w
      ? s
      : w > 1
        ? s.slice(0, w - 1) + "…"
        : s.slice(0, w);
}

// ── Constants ─────────────────────────────────────────────────────────
const TRELLIS_AGENT_JSONL: Record<string, string> = {
  "trellis-implement": "implement.jsonl",
  implement: "implement.jsonl",
  "trellis-check": "check.jsonl",
  check: "check.jsonl",
};
const CHILD_SHUTDOWN_MS = 3000;
const MAX_STDERR = 1024 * 1024;
const MAX_TAIL = 256 * 1024;
const MAX_LINE_BUFFER = 1024 * 1024;
const MAX_TOOL_ARG_CHARS = 2048;
const MAX_TOOLS = 256;
const MAX_PARALLEL_PROMPTS = 6;
const ABORT_KILL_GRACE_MS = 1500;
const SESSION_OVERVIEW_TIMEOUT_MS = 1500;
const THROTTLE_MS = 500;
const FIRST_REPLY_NOTICE = `<first-reply-notice>
On the first visible assistant reply in this session, briefly acknowledge that Trellis SessionStart context loaded.
Choose the acknowledgment language in this order:
1. Use the language of the user's current request (the user message that triggered this reply).
2. If that request has no clear natural language, use an explicitly established project communication language.
3. If neither provides a language, output the language-neutral fallback exactly: \`Trellis SessionStart ✓\`.
Continue directly with the user's request after the acknowledgment.
The acknowledgment must not alter the language used for the remainder of the response.
This notice is one-shot: do not repeat it after the first visible assistant reply in this session.
</first-reply-notice>`;

// ── State types ───────────────────────────────────────────────────────
type RunStatus = "pending" | "running" | "succeeded" | "failed" | "cancelled";
type ToolStatus = "running" | "succeeded" | "failed";

interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  ctxTokens: number;
  turns: number;
}
interface ToolTrace {
  id: string;
  name: string;
  args: string;
  status: ToolStatus;
  startedAt: number;
  finishedAt?: number;
}
interface RunState {
  id: string;
  agent: string;
  prompt: string;
  step?: number;
  status: RunStatus;
  startedAt?: number;
  finishedAt?: number;
  finalText: string;
  textTail: string;
  thinkingTail: string;
  stderrTail: string;
  tools: ToolTrace[];
  usage: Usage;
  model?: string;
  thinking?: string;
  errorMessage?: string;
}
interface ProgressDetails {
  kind: "trellis-subagent-progress";
  agent: string;
  mode: "single" | "parallel" | "chain";
  startedAt: number;
  updatedAt: number;
  final: boolean;
  runs: RunState[];
}

// ── Native partial-update card state ──────────────────────────────────
interface NativeCardHandle {
  state: JsonObject;
  invalidate: () => void;
  updatedAt: number;
}
const MAX_NATIVE_CARDS = 20;
const nativeCards = new Map<string, NativeCardHandle>();
let activeSubagentToolCallId: string | null = null;
// Latest user prompt per context key, read by the sub-agent release gate.
const lastUserPrompt = new Map<string, string>();
function rememberNativeCard(id: string, card: NativeCardHandle) {
  nativeCards.set(id, card);
  const active = activeSubagentToolCallId
    ? nativeCards.get(activeSubagentToolCallId)
    : undefined;
  if (!active || card.updatedAt >= active.updatedAt)
    activeSubagentToolCallId = id;
  for (const key of nativeCards.keys()) {
    if (nativeCards.size <= MAX_NATIVE_CARDS) break;
    if (key !== activeSubagentToolCallId) nativeCards.delete(key);
  }
}
function totalUsage(d: ProgressDetails): Usage {
  const u: Usage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    ctxTokens: 0,
    turns: 0,
  };
  for (const r of d.runs) {
    u.input += r.usage.input;
    u.output += r.usage.output;
    u.cacheRead += r.usage.cacheRead;
    u.cacheWrite += r.usage.cacheWrite;
    u.cost += r.usage.cost;
    u.ctxTokens = Math.max(u.ctxTokens, r.usage.ctxTokens);
    u.turns += r.usage.turns;
  }
  return u;
}
function activeRun(d: ProgressDetails) {
  return d.runs.find((r) => r.status === "running") ?? d.runs.at(-1);
}
function toolArgs(t: ToolTrace) {
  try {
    return JSON.parse(t.args) as Record<string, unknown>;
  } catch {
    return {};
  }
}
function bashCommand(t: ToolTrace) {
  const a = toolArgs(t);
  return String(a.command || "").toLowerCase();
}
function isSearchTool(t: ToolTrace) {
  return t.name === "read" || t.name === "grep" || t.name === "find";
}
function isMutationTool(t: ToolTrace) {
  return t.name === "edit" || t.name === "write";
}
function isValidationCommand(t: ToolTrace) {
  const c = bashCommand(t);
  return /\b(test|typecheck|lint|build|gofmt|go test|npm run|pnpm|vitest|tsc)\b/.test(
    c,
  );
}
function isInspectionCommand(t: ToolTrace) {
  const c = bashCommand(t);
  return /\b(rg|grep|find|git diff|git status|ls|tree)\b/.test(c);
}
function thinkingIntent(text: string) {
  const s = text.toLowerCase();
  if (/error|failed|failure|panic|exception|报错|失败|错误|异常/.test(s))
    return "Analyzing failure cause";
  if (/test|verify|check|typecheck|lint|验证|测试|检查/.test(s))
    return "Planning verification steps";
  if (/plan|approach|design|strategy|方案|计划|思路|设计/.test(s))
    return "Structuring the implementation approach";
  if (/implement|change|edit|modify|refactor|实现|修改|重构/.test(s))
    return "Reasoning through code changes";
  if (/inspect|search|locate|read|context|定位|搜索|阅读|上下文/.test(s))
    return "Locating relevant context";
  return "";
}
function behaviorSummary(r: RunState) {
  if (r.status === "succeeded") return "Task completed and result returned";
  if (r.status === "failed")
    return "Task failed and error details were retained";

  const runningTool = r.tools.findLast((t) => t.status === "running");
  if (runningTool) {
    if (isMutationTool(runningTool)) return "Applying the plan to code";
    if (runningTool.name === "bash" && isValidationCommand(runningTool))
      return "Verifying whether the implementation passes";
    if (runningTool.name === "bash" && isInspectionCommand(runningTool))
      return "Inspecting current code state";
    if (isSearchTool(runningTool)) return "Locating relevant code and context";
    if (runningTool.name === "bash")
      return "Validating assumptions with commands";
    return "Using tools to advance the task";
  }

  const recent = r.tools.slice(-5);
  if (recent.some((t) => t.status === "failed"))
    return "Investigating tool or command failure";
  if (recent.some(isMutationTool)) return "Reviewing recent changes";
  if (recent.some((t) => t.name === "bash" && isValidationCommand(t)))
    return "Analyzing verification results";
  if (
    recent.length >= 2 &&
    recent.every(
      (t) => isSearchTool(t) || (t.name === "bash" && isInspectionCommand(t)),
    )
  )
    return "Mapping code structure and impact";

  const intent = thinkingIntent(`${r.thinkingTail}\n${r.textTail}`);
  if (intent) return intent;
  if (!r.tools.length) return "Understanding the task and planning execution";
  return "Advancing the task and preparing next steps";
}
function progressState(d: ProgressDetails) {
  const running = d.runs.filter((r) => r.status === "running").length;
  const failed = d.runs.some((r) => r.status === "failed");
  return failed
    ? "failed"
    : d.final
      ? "completed"
      : running
        ? `${running} running`
        : "pending";
}
function progressDone(d: ProgressDetails) {
  return d.runs.filter((r) => r.status !== "pending" && r.status !== "running")
    .length;
}
function summaryText(text: string) {
  return `${text.trim().replace(/[。.!?…]+$/u, "")}...`;
}
function splitModelThinking(model?: string, fallbackThinking?: string) {
  const m = model?.match(/^(.*):(off|minimal|low|medium|high|xhigh|max)$/i);
  return {
    model: m ? m[1] : model,
    thinking: (m?.[2] ?? fallbackThinking)?.toLowerCase(),
  };
}
function modelLabel(r: RunState) {
  const { model, thinking } = splitModelThinking(r.model, r.thinking);
  if (!model) return undefined;
  return thinking && thinking !== "off" ? `${model}(${thinking})` : model;
}
function applyRunConfig(r: RunState, cfg: PiRunConfig) {
  const parsed = splitModelThinking(cfg.model, cfg.thinking);
  r.model = parsed.model;
  r.thinking = parsed.thinking;
}
function runElapsed(d: ProgressDetails, r: RunState) {
  const start = r.startedAt ?? d.startedAt;
  const end =
    r.finishedAt ?? (r.status === "running" ? Date.now() : d.updatedAt);
  return fmtDur(Math.max(0, end - start));
}
function runHeader(d: ProgressDetails, r: RunState) {
  const usage = fmtUsage(r.usage, modelLabel(r)) || fmtUsage(totalUsage(d));
  return `${r.agent} · ${progressDone(d)}/${d.runs.length} done · ${progressState(d)} · ${runElapsed(d, r)}${usage ? ` · ${usage}` : ""}`;
}
function renderRunBlock(
  lines: string[],
  d: ProgressDetails,
  run: RunState,
  expanded: boolean,
) {
  const step = run.step ? `step ${run.step} · ` : "";
  lines.push(`  - ${step}${runHeader(d, run)}`);
  const summary = behaviorSummary(run);
  if (summary) lines.push(`    › ${summaryText(summary)}`);
  const visibleTools = expanded ? run.tools.slice(-8) : run.tools.slice(-1);
  for (const t of visibleTools)
    lines.push(`    ${toolIcon(t.status)} ${toolBrief(t)}`);
  if (expanded && run.errorMessage) {
    lines.push(`    ✗ ${oneLine(run.errorMessage, 120)}`);
  }
}
function renderProgressCard(
  d: ProgressDetails,
  expanded: boolean,
  w: number,
): string[] {
  const r = activeRun(d);
  if (!r) return [];
  const spinner = ["◐", "◓", "◑", "◒"][Math.floor(Date.now() / 250) % 4]!;
  const icon = d.final
    ? d.runs.some((x) => x.status === "failed")
      ? "✗"
      : "✓"
    : spinner;
  const totalElapsed = fmtDur(
    (d.final ? d.updatedAt : Date.now()) - d.startedAt,
  );
  const lines: string[] = [
    `${icon} subagent ${d.mode} · total ${totalElapsed}`,
  ];

  if (!expanded) {
    renderRunBlock(lines, d, r, false);
    lines.push("  Alt+O expand latest subagent card");
    return lines.map((l) => trunc(l, w));
  }

  for (const run of d.runs) renderRunBlock(lines, d, run, true);
  lines.push("  Alt+O collapse latest subagent card");
  const max = 48;
  const shown =
    lines.length > max
      ? [
          ...lines.slice(0, max - 1),
          `  … ${lines.length - max + 1} lines hidden`,
        ]
      : lines;
  return shown.map((l) => trunc(l, w));
}
function progressKey(d: ProgressDetails) {
  return d.runs
    .map((r) => {
      const t = r.tools.at(-1);
      return [
        r.id,
        r.status,
        r.tools.length,
        t?.id ?? "",
        t?.status ?? "",
        r.usage.turns,
        r.usage.input,
        r.usage.output,
        r.usage.cacheRead,
        r.usage.cacheWrite,
        r.usage.ctxTokens,
        r.model ?? "",
        r.thinking ?? "",
        r.errorMessage ?? "",
      ].join("~");
    })
    .join("|");
}

// ── Utilities ─────────────────────────────────────────────────────────
function isObj(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}
function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}
function hash(s: string) {
  return createHash("sha256").update(s).digest("hex").slice(0, 24);
}
function readText(p: string) {
  try {
    return readFileSync(p, "utf-8");
  } catch {
    return "";
  }
}
function exists(p: string) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}
function shellQuote(v: string) {
  return `'${v.replace(/'/g, `'\\''`)}'`;
}
function callStr(
  cb: (() => string | undefined) | undefined,
  receiver?: unknown,
): string | null {
  if (!cb) return null;
  try {
    return str(cb.call(receiver));
  } catch {
    return null;
  }
}
function lookupStr(data: unknown, keys: string[]): string | null {
  if (!isObj(data)) return null;
  for (const k of keys) {
    const v = str(data[k]);
    if (v) return v;
  }
  for (const nk of [
    "input",
    "properties",
    "event",
    "hook_input",
    "hookInput",
  ]) {
    const nested = data[nk];
    const v = lookupStr(nested, keys);
    if (v) return v;
  }
  return null;
}
function cmdHasTrellisCtx(cmd: string) {
  const t = cmd.trimStart();
  return (
    /^export\s+TRELLIS_CONTEXT_ID=/.test(t) ||
    /^TRELLIS_CONTEXT_ID=/.test(t) ||
    /^env\s+.*TRELLIS_CONTEXT_ID=/.test(t) ||
    /^\$env:TRELLIS_CONTEXT_ID\s*=/i.test(t)
  );
}
function fmtDur(ms: number) {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m${s % 60}s`;
}
function fmtNum(n: number) {
  if (!n) return "0";
  if (Math.abs(n) < 1000) return `${n}`;
  if (Math.abs(n) < 1000000) return `${(n / 1000).toFixed(1)}k`;
  return `${(n / 1000000).toFixed(1)}m`;
}
function fmtUsage(u: Usage, m?: string) {
  const p: string[] = [];
  if (u.turns) p.push(`${u.turns}t`);
  if (u.input) p.push(`↑${fmtNum(u.input)}`);
  if (u.output) p.push(`↓${fmtNum(u.output)}`);
  if (u.cost) p.push(`$${u.cost.toFixed(3)}`);
  if (u.ctxTokens) p.push(`ctx:${fmtNum(u.ctxTokens)}`);
  if (m) p.push(m);
  return p.join(" ");
}
function statusIcon(s: RunStatus) {
  return s === "pending"
    ? "○"
    : s === "running"
      ? "●"
      : s === "succeeded"
        ? "✓"
        : s === "failed"
          ? "✗"
          : "⊘";
}
function toolIcon(s: ToolStatus) {
  return s === "running" ? "•" : s === "succeeded" ? "✓" : "✗";
}
function latest(text: string, n: number) {
  return text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim())
    .slice(-n);
}
function appendTail(cur: string, next: string, max: number) {
  if (!next) return cur;
  const c = cur + next;
  return c.length <= max ? c : c.slice(-max);
}
function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) =>
      isObj(b) && b.type === "text" && typeof b.text === "string" ? b.text : "",
    )
    .join("");
}
function extractThinking(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((b) =>
      isObj(b) && b.type === "thinking" && typeof b.thinking === "string"
        ? b.thinking
        : "",
    )
    .join("\n");
}
function newUsage(): Usage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    ctxTokens: 0,
    turns: 0,
  };
}
function newRun(
  id: string,
  agent: string,
  prompt: string,
  step?: number,
): RunState {
  return {
    id,
    agent,
    prompt: trunc(prompt.replace(/\s+/g, " ").trim(), 120) || "(empty)",
    step,
    status: "pending",
    finalText: "",
    textTail: "",
    thinkingTail: "",
    stderrTail: "",
    tools: [],
    usage: newUsage(),
  };
}
function cloneProgress(d: ProgressDetails): ProgressDetails {
  return {
    ...d,
    runs: d.runs.map((r) => ({
      ...r,
      tools: r.tools.map((t) => ({ ...t })),
      usage: { ...r.usage },
    })),
  };
}

function oneLine(v: unknown, max = 80) {
  return String(v || "...")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}
function summarizeToolArgs(name: string, args: unknown): string {
  const a = isObj(args) ? args : {};
  const summary: JsonObject = {};
  if ("path" in a) summary.path = oneLine(a.path, 240);
  if ("file_path" in a) summary.file_path = oneLine(a.file_path, 240);
  if ("command" in a) summary.command = oneLine(a.command, 240);
  if ("pattern" in a) summary.pattern = oneLine(a.pattern, 120);
  if ("limit" in a) summary.limit = a.limit;
  if ("offset" in a) summary.offset = a.offset;
  if (name === "edit" && Array.isArray(a.edits))
    summary.edits = `${a.edits.length} edit(s)`;
  if (name === "write" && "content" in a)
    summary.content = `<${String(a.content ?? "").length} chars>`;
  const json = JSON.stringify(
    Object.keys(summary).length ? summary : { tool: name },
  );
  return json.length <= MAX_TOOL_ARG_CHARS
    ? json
    : json.slice(0, MAX_TOOL_ARG_CHARS);
}
function toolBrief(t: ToolTrace): string {
  const a = toolArgs(t);
  if (t.name === "read") return `read: ${oneLine(a.path || a.file_path, 80)}`;
  if (t.name === "bash") return `bash: ${oneLine(a.command, 60)}`;
  if (t.name === "write") return `write: ${oneLine(a.path || a.file_path, 80)}`;
  if (t.name === "edit") return `edit: ${oneLine(a.path || a.file_path, 80)}`;
  if (t.name === "grep") return `grep: ${oneLine(a.pattern, 50)}`;
  if (t.name === "find") return `find: ${oneLine(a.pattern || "*", 50)}`;
  return oneLine(t.name, 50);
}

// ── Pi CLI path resolution ────────────────────────────────────────────
const PI_CLI_SEGMENTS = [
  ["node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js"],
  ["node_modules", "@mariozechner", "pi-coding-agent", "dist", "cli.js"],
];

function resolvePiCli(): { command: string; args: string[] } {
  const envCli = str(process.env.TRELLIS_PI_CLI_JS);
  if (envCli) {
    const p = resolve(envCli);
    if (!exists(p)) throw new Error(`TRELLIS_PI_CLI_JS missing: ${p}`);
    return { command: process.execPath, args: [p] };
  }
  const candidates: string[] = [];
  for (const arg of process.argv)
    if (/pi-coding-agent[\\/]dist[\\/]cli\.js$/i.test(arg))
      candidates.push(resolve(arg));
  const prefix =
    str(process.env.npm_config_prefix) ?? str(process.env.NPM_CONFIG_PREFIX);
  const appData = str(process.env.APPDATA);
  const pathVal = process.env.PATH ?? process.env.Path ?? "";
  const addBase = (base: string) => {
    for (const seg of PI_CLI_SEGMENTS) candidates.push(join(base, ...seg));
  };
  if (prefix) {
    addBase(prefix);
    addBase(join(prefix, "lib"));
  }
  if (appData) addBase(join(appData, "npm"));
  for (const entry of pathVal.split(delimiter)) {
    const e = entry.trim();
    if (!e) continue;
    addBase(e);
    addBase(dirname(e));
    addBase(join(dirname(e), "lib"));
  }
  for (const c of [...new Set(candidates)])
    if (exists(c)) return { command: process.execPath, args: [c] };
  return { command: "pi", args: [] };
}

function resolveRunCfg(
  input: SubagentInput,
  agentCfg: AgentConfig,
  inheritedThinking?: string,
  inheritedModel?: string,
): PiRunConfig {
  const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
  const normalize = (v: unknown): string | undefined => {
    const s = typeof v === "string" && v.trim() ? v.trim().toLowerCase() : "";
    return THINKING_LEVELS.includes(s) ? s : undefined;
  };
  const suffixRe = /:(off|minimal|low|medium|high|xhigh|max)$/i;
  const inputModel = str(input.model);
  const agentModel = agentCfg.model;
  const rawModel = inputModel ?? agentModel ?? str(inheritedModel);
  const inputSuffixThinking = normalize(inputModel?.match(suffixRe)?.[1]);
  const agentSuffixThinking = normalize(agentModel?.match(suffixRe)?.[1]);
  const baseModel = rawModel?.replace(suffixRe, "");
  const thinking =
    normalize(input.thinking) ??
    inputSuffixThinking ??
    normalize(agentCfg.thinking) ??
    agentSuffixThinking ??
    normalize(inheritedThinking);
  if (baseModel && thinking && thinking !== "off")
    return { model: `${baseModel}:${thinking}`, thinking, tools: agentCfg.tools };
  return { model: baseModel || rawModel, thinking, tools: agentCfg.tools };
}

function contextModelRef(ctx?: PiExtensionContext): string | undefined {
  const provider = str(ctx?.model?.provider);
  const modelId = str(ctx?.model?.id);
  return provider && modelId ? `${provider}/${modelId}` : undefined;
}

function buildPiArgs(cfg: PiRunConfig): string[] {
  const args = ["--mode", "json", "-p", "--no-session"];
  if (cfg.model)
    args.push(
      "--model",
      cfg.thinking && cfg.thinking !== "off" && !cfg.model.includes(":")
        ? `${cfg.model}:${cfg.thinking}`
        : cfg.model,
    );
  else if (cfg.thinking && cfg.thinking !== "off")
    args.push("--thinking", cfg.thinking);
  if (cfg.tools && cfg.tools.length > 0)
    args.push("--tools", cfg.tools.join(","));
  return args;
}

// ── BoundedBufferCollector ─────────────────────────────────────────────
class BBC {
  private c: Buffer[] = [];
  private len = 0;
  private trunc = 0;
  constructor(private max: number) {}
  append(b: Buffer) {
    if (b.length >= this.max) {
      this.trunc += this.len + b.length - this.max;
      this.c = [b.subarray(b.length - this.max)];
      this.len = this.max;
      return;
    }
    this.c.push(b);
    this.len += b.length;
    while (this.len > this.max) {
      const f = this.c[0]!;
      if (f.length <= this.len - this.max) {
        this.c.shift();
        this.len -= f.length;
        this.trunc += f.length;
      } else {
        const ov = this.len - this.max;
        this.c[0] = f.subarray(ov);
        this.len -= ov;
        this.trunc += ov;
        break;
      }
    }
  }
  toString() {
    const body = Buffer.concat(this.c, this.len).toString("utf-8");
    return this.trunc ? `[${this.trunc} bytes truncated]\n${body}` : body;
  }
}

// ── Context Injection Limits (issue #441) ───────────────────────────────
//
// Notice text and behavior mirrored byte-for-byte from the shared-hooks
// Python sub-agent context injection hook. Changing wording there requires
// changing it here too.
interface ContextInjectionLimits {
  max_file_bytes: number;
  max_artifact_bytes: number;
  max_total_bytes: number;
}
const DEFAULT_CONTEXT_INJECTION_LIMITS: ContextInjectionLimits = {
  max_file_bytes: 32768,
  max_artifact_bytes: 65536,
  max_total_bytes: 131072,
};

function truncateUtf8(buf: Buffer, cap: number): Buffer {
  if (cap <= 0 || buf.length <= cap) return buf;
  let i = cap;
  // Back off over continuation bytes (10xxxxxx) to find the lead byte.
  while (i > 0 && (buf[i - 1]! & 0xc0) === 0x80) i--;
  if (i === 0) return Buffer.alloc(0);
  const lead = buf[i - 1]!;
  if (lead & 0x80) {
    let seqLen = 1;
    if ((lead & 0xe0) === 0xc0) seqLen = 2;
    else if ((lead & 0xf0) === 0xe0) seqLen = 3;
    else if ((lead & 0xf8) === 0xf0) seqLen = 4;
    // Cut before the lead byte when its full sequence didn't fit;
    // otherwise the trailing sequence is complete — keep it whole.
    if (i - 1 + seqLen > cap) return buf.subarray(0, i - 1);
  }
  return buf.subarray(0, cap);
}

function stripInlineComment(value: string): string {
  let inQuote: string | null = null;
  for (let idx = 0; idx < value.length; idx++) {
    const ch = value[idx]!;
    if (inQuote) {
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      continue;
    }
    if (ch === "#" && (idx === 0 || /\s/.test(value[idx - 1]!)))
      return value.slice(0, idx);
  }
  return value;
}
function unquoteYaml(s: string): string {
  if (s.length >= 2 && s[0] === s[s.length - 1] && (s[0] === '"' || s[0] === "'"))
    return s.slice(1, -1);
  return s;
}

/** Line-based parser for ONLY the `context_injection:` block of
 * `.trellis/config.yaml`. Not a general YAML parser — mirrors
 * `common.config.get_context_injection_limits()` semantics for this
 * section only (missing keys keep the default; invalid/negative values
 * fall back to the default for that key). */
function readContextInjectionLimits(repoRoot: string): ContextInjectionLimits {
  const limits: ContextInjectionLimits = { ...DEFAULT_CONTEXT_INJECTION_LIMITS };
  const text = readText(join(repoRoot, ".trellis", "config.yaml"));
  if (!text) return limits;

  let inSection = false;
  let sectionIndent = -1;
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!inSection) {
      if (/^context_injection\s*:\s*(#.*)?$/.test(trimmed)) {
        inSection = true;
        sectionIndent = rawLine.length - rawLine.trimStart().length;
      }
      continue;
    }
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    if (indent <= sectionIndent) break;
    const m = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1]!;
    if (!(key in limits)) continue;
    const raw = unquoteYaml(stripInlineComment(m[2]!).trim()).trim();
    if (!/^-?\d+$/.test(raw)) continue; // invalid -> keep default
    const value = parseInt(raw, 10);
    if (value < 0) continue; // negative -> keep default
    (limits as unknown as Record<string, number>)[key] = value;
  }
  return limits;
}

/** Top-level `dispatch_mode` from `.trellis/config.yaml`, mirroring
 * `common.config.get_dispatch_mode()`: missing -> "auto"; "auto" and the
 * legacy "sub-agent" alias -> "auto"; any other value, including an empty
 * one, -> "inline". Only an
 * unindented key counts, so `codex.dispatch_mode` does not affect Pi. */
function readDispatchMode(repoRoot: string): "auto" | "inline" {
  const text = readText(join(repoRoot, ".trellis", "config.yaml"));
  for (const rawLine of text ? text.split(/\r?\n/) : []) {
    const m = rawLine.match(/^dispatch_mode\s*:\s*(.*)$/);
    if (!m) continue;
    const raw = unquoteYaml(stripInlineComment(m[1]!).trim()).trim().toLowerCase();
    return raw === "auto" || raw === "sub-agent" ? "auto" : "inline";
  }
  return "auto";
}

class ContextBudget {
  used = 0;
  constructor(private maxTotalBytes: number) {}
  hasRoom(size: number): boolean {
    if (this.maxTotalBytes <= 0) return true;
    return this.used + size <= this.maxTotalBytes;
  }
  add(size: number): void {
    this.used += size;
  }
}

function truncateNotice(path: string, cap: number): string {
  return `\n[Trellis: truncated at ${cap} bytes — read ${path} for the full content]`;
}
function isBinaryContent(data: Buffer): boolean {
  return data.includes(0) || !isUtf8(data);
}
function binaryNotice(path: string, size: number, reason: string): string {
  return `[Trellis: not inlined (binary file) — ${path} (${size} bytes): ${reason}]`;
}
function indexNotice(path: string, size: number, reason: string): string {
  return `[Trellis: not inlined (total context limit reached) — ${path} (${size} bytes): ${reason}]`;
}
function budgetedBlock(
  budget: ContextBudget,
  header: string,
  plainPath: string,
  content: string,
  reason: string,
  sizeForIndex: number,
): string {
  const block = `=== ${header} ===\n${content}`;
  const blockBytes = Buffer.byteLength(block, "utf-8");
  if (!budget.hasRoom(blockBytes)) {
    const notice = indexNotice(plainPath, sizeForIndex, reason);
    budget.add(Buffer.byteLength(notice, "utf-8"));
    return notice;
  }
  budget.add(blockBytes);
  return block;
}
function readFileBytes(basePath: string, filePath: string): Buffer | null {
  if (isAbsolute(filePath)) return null;
  const full = resolve(basePath, filePath);
  let realBase: string;
  let realFull: string;
  try {
    realBase =
      process.platform === "win32"
        ? realpathSync.native(basePath)
        : realpathSync(basePath);
    realFull =
      process.platform === "win32"
        ? realpathSync.native(full)
        : realpathSync(full);
  } catch {
    return null;
  }
  const rel = relative(realBase, realFull);
  if (
    !rel ||
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    isAbsolute(rel)
  ) {
    return null;
  }
  try {
    if (!statSync(realFull).isFile()) return null;
  } catch {
    return null;
  }
  try {
    return readFileSync(realFull);
  } catch {
    return null;
  }
}
function materializeFile(
  basePath: string,
  filePath: string,
  reason: string,
  limits: ContextInjectionLimits,
  budget: ContextBudget,
): string | null {
  const data = readFileBytes(basePath, filePath);
  if (data === null) return null;
  const size = data.length;
  if (isBinaryContent(data)) {
    const notice = binaryNotice(filePath, size, reason);
    budget.add(Buffer.byteLength(notice, "utf-8"));
    return notice;
  }
  const cap = limits.max_file_bytes;
  const truncated = truncateUtf8(data, cap);
  let content = truncated.toString("utf-8");
  if (truncated.length < size) content += truncateNotice(filePath, cap);
  return budgetedBlock(budget, filePath, filePath, content, reason, size);
}
function materializeArtifact(
  basePath: string,
  filePath: string,
  headerLabel: string,
  reason: string,
  limits: ContextInjectionLimits,
  budget: ContextBudget,
): string | null {
  const data = readFileBytes(basePath, filePath);
  if (data === null) return null;
  const size = data.length;
  const cap = limits.max_artifact_bytes;
  const truncated = truncateUtf8(data, cap);
  let content = truncated.toString("utf-8");
  if (truncated.length < size) content += truncateNotice(filePath, cap);
  return budgetedBlock(budget, headerLabel, filePath, content, reason, size);
}
interface JsonlEntry {
  file: string;
  type: string;
  reason: string;
}
function readJsonlEntries(basePath: string, jsonlPath: string): JsonlEntry[] {
  const text = readText(join(basePath, jsonlPath));
  if (!text) return [];
  const entries: JsonlEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try {
      const item = JSON.parse(t) as JsonObject;
      const filePath =
        (typeof item.file === "string" && item.file) ||
        (typeof item.path === "string" && item.path) ||
        "";
      if (!filePath) continue;
      entries.push({
        file: filePath,
        type: typeof item.type === "string" ? item.type : "file",
        reason: (typeof item.reason === "string" && item.reason) || "-",
      });
    } catch {}
  }
  return entries;
}

// ── Trellis Context ────────────────────────────────────────────────────
function findRoot(start: string): string {
  let c = resolve(start);
  while (true) {
    // Only a directory with `.trellis/` is a Trellis project root. A bare
    // `.pi` can be pi's global config (`~/.pi`) or an unrelated project, so
    // accepting it here made root resolution stop too early (e.g. on `~`).
    // Also reject a regular file named `.trellis` — the marker must be a
    // directory.
    const marker = join(c, ".trellis");
    if (existsSync(marker) && statSync(marker).isDirectory()) return c;
    const p = dirname(c);
    if (p === c) return resolve(start);
    c = p;
  }
}
// Resolve the project root from the session working directory when available
// (pi's ExtensionContext.cwd), falling back to the pi host process cwd.
// process.cwd() is the host's launch directory and can differ from the
// session cwd (pi-web / RPC / multi-project hosts), which made .pi/agents
// lookups fail or resolve to the wrong project.
function resolveRoot(ctx?: PiExtensionContext): string {
  return findRoot(ctx?.cwd ?? process.cwd());
}
// Cache key scoping per-session state by both the session key and the
// resolved project root. With dynamic root resolution a session can observe
// different ctx.cwd values over its lifetime (pi-web / RPC / project
// switching); keying caches by the session key alone would leak one
// project's startup/task context into another.
function cacheKey(k: string | null, ctx?: PiExtensionContext): string {
  return `${k ?? "default"}::${resolveRoot(ctx)}`;
}
function splitFM(c: string) {
  const m = c.replace(/^\uFEFF/, "").match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  return m
    ? { fm: m[1] ?? "", body: c.slice(m[0].length) }
    : { fm: "", body: c };
}
function stripFM(c: string) {
  return splitFM(c).body.trimStart();
}
function parseAgentFM(c: string): AgentConfig {
  const cfg: AgentConfig = { fallbackModels: [] };
  const { fm } = splitFM(c);
  const lines = fm.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = (lines[i] ?? "").match(/^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
    if (!m) continue;
    const k = m[1] ?? "",
      v = m[2] ?? "";
    if (k === "model")
      cfg.model = v.trim().replace(/^["']|["']$/g, "") || undefined;
    else if (k === "thinking")
      cfg.thinking = (v.trim().replace(/^["']|["']$/g, "") || undefined) as
        | string
        | undefined;
    else if (k === "fallbackModels" || k === "fallback_models") {
      if (v.trim()) {
        cfg.fallbackModels = v
          .trim()
          .replace(/^\[|\]$/g, "")
          .split(",")
          .map((s) => s.trim().replace(/^["']|["']$/g, ""))
          .filter(Boolean);
      } else {
        i++;
        while (i < lines.length && /^\s+-\s/.test(lines[i] ?? "")) {
          const item = (lines[i] ?? "")
            .trim()
            .replace(/^-\s+/, "")
            .replace(/^["']|["']$/g, "");
          if (item) cfg.fallbackModels.push(item);
          i++;
        }
        i--;
      }
    } else if (k === "tools") {
      // Pi tool names are lowercase (read, bash, edit, write, grep, find, ls).
      // Normalize to lowercase so mixed-case frontmatter still matches.
      if (v.trim()) {
        cfg.tools = v
          .trim()
          .split(",")
          .map((s) => s.trim().replace(/^["']|["']$/g, "").toLowerCase())
          .filter(Boolean);
      }
    }
  }
  return cfg;
}

function contextKey(input?: unknown, ctx?: PiExtensionContext): string | null {
  const sessionId =
    callStr(ctx?.sessionManager?.getSessionId, ctx?.sessionManager) ??
    str(process.env.PI_SESSION_ID) ??
    str(process.env.PI_SESSIONID) ??
    lookupStr(input, ["session_id", "sessionId", "sessionID"]);
  if (sessionId) {
    const normalized = sessionId.replace(/[^A-Za-z0-9._-]+/g, "_");
    if (!normalized) return `pi_${hash(sessionId)}`;
    return `pi_${normalized}${normalized === sessionId ? "" : `_${hash(sessionId)}`}`;
  }
  const transcriptPath =
    callStr(ctx?.sessionManager?.getSessionFile, ctx?.sessionManager) ??
    lookupStr(input, ["transcript_path", "transcriptPath", "transcript"]);
  if (transcriptPath) return `pi_transcript_${hash(transcriptPath)}`;
  return null;
}

/**
 * Return `candidate` when it lands inside `root`, else null.
 *
 * A session pointer is not always something the user typed. `task.py` now
 * refuses to store a ref that leaves the project, but a session file written
 * before that fix can still hold one, and `trellis update` does not rewrite
 * session files — so a poisoned pointer outlives the upgrade that closed the
 * writer. Both sides are resolved so a task directory symlinked outside is
 * refused too, but the original `candidate` is returned on success: callers do
 * `relative(root, dir)`, and handing them a realpath would break that whenever
 * `root` itself sits behind a symlink (`/tmp` does on macOS).
 */
function containInRoot(root: string, candidate: string): string | null {
  try {
    const rel = relative(realpathSync(root), realpathSync(candidate));
    if (rel !== "" && (rel.startsWith("..") || isAbsolute(rel))) return null;
    return candidate;
  } catch {
    return null;
  }
}

function readTaskDir(root: string, key: string | null): string | null {
  if (!key) return null;
  try {
    const ctx = JSON.parse(
      readText(join(root, ".trellis", ".runtime", "sessions", `${key}.json`)),
    ) as JsonObject;
    let ref = str(ctx.current_task);
    if (!ref) return null;
    ref = ref;
    ref = ref.replace(/\\/g, "/").replace(/^\.\//, "");
    if (ref.startsWith("tasks/")) ref = `.trellis/${ref}`;
    const candidate = ref.startsWith(".trellis/")
      ? join(root, ref)
      : isAbsolute(ref)
        ? ref
        : join(root, ".trellis", "tasks", ref);
    return containInRoot(root, candidate);
  } catch {
    return null;
  }
}

// ── Workflow State Breadcrumb ─────────────────────────────────────────
const WORKFLOW_ID_RE = /^[A-Za-z0-9_-]+$/;
const DEFAULT_WORKFLOW_RE =
  /^default_workflow:\s*(['"]?)([A-Za-z0-9_-]+)\1\s*(?:#.*)?$/m;

function workflowVariant(root: string, workflowId: string): string {
  if (!WORKFLOW_ID_RE.test(workflowId)) return "";
  const path = join(root, ".trellis", "workflows", `${workflowId}.md`);
  return exists(path) ? path : "";
}

function developerWorkflowId(root: string): string {
  for (const line of readText(join(root, ".trellis", ".developer")).split(
    /\r?\n/,
  )) {
    if (line.startsWith("workflow="))
      return line.slice("workflow=".length).trim();
  }
  return "";
}

function configDefaultWorkflowId(root: string): string {
  return (
    readText(join(root, ".trellis", "config.yaml")).match(
      DEFAULT_WORKFLOW_RE,
    )?.[2] ?? ""
  );
}

/** Mirrors common/workflow_selection.py without spawning another Python
 * process on every Pi turn. Invalid or missing selections fall through. */
function resolveWorkflowMd(root: string, key: string | null): string {
  const taskDir = readTaskDir(root, key);
  let workflowId = "";
  if (taskDir) {
    try {
      const task = JSON.parse(
        readText(join(taskDir, "task.json")),
      ) as JsonObject;
      workflowId = typeof task.workflow === "string" ? task.workflow : "";
    } catch {}
  }
  if (workflowId) {
    const pinned = workflowVariant(root, workflowId);
    if (pinned) return pinned;
    console.error(
      `Warning: active task selects workflow ${JSON.stringify(workflowId)} but .trellis/workflows/ has no matching file; using default workflow resolution`,
    );
  }

  const personal = workflowVariant(root, developerWorkflowId(root));
  if (personal) return personal;
  const team = workflowVariant(root, configDefaultWorkflowId(root));
  if (team) return team;
  return join(root, ".trellis", "workflow.md");
}

const WF_RE =
  /\[workflow-state:([A-Za-z0-9_-]+)\]\s*\n([\s\S]*?)\n\s*\[\/workflow-state:\1\]/g;
function workflowBreadcrumb(root: string, key: string | null): string {
  const wf = readText(resolveWorkflowMd(root, key));
  if (!wf) return "";
  const templates: Record<string, string> = {};
  for (const m of wf.matchAll(WF_RE)) {
    const s = m[1] ?? "",
      b = (m[2] ?? "").trim();
    if (s && b) templates[s] = b;
  }
  const dir = readTaskDir(root, key);
  let header = "Status: no_task",
    lookup = "no_task";
  if (dir) {
    try {
      const d = JSON.parse(readText(join(dir, "task.json"))) as JsonObject;
      const status = str(d.status) ?? "";
      const id = str(d.id) ?? dir.split(/[\\/]/).pop() ?? "";
      if (status) {
        header = `Task: ${id} (${status})`;
        lookup = status;
      }
    } catch {}
  }
  const inlineBody =
    readDispatchMode(root) === "inline" ? templates[`${lookup}-inline`] : undefined;
  const body =
    inlineBody ?? templates[lookup] ?? "Refer to workflow.md for current step.";
  return `<workflow-state>\n${header}\n${body}\n</workflow-state>`;
}

// ── Session Overview ───────────────────────────────────────────────────
function runContextScript(root: string, key: string | null, args: string[], preload?: string): string {
  const script = join(root, ".trellis", "scripts", "get_context.py");
  if (!exists(script)) return "";
  try {
    const flags = preload ? ['--require', preload] : [];
    const env = key ? { ...process.env, TRELLIS_CONTEXT_ID: key } : process.env;
    let launcher;
    // Project facts depend on the Node preload; keep their framed output intact.
    if (!preload && typeof __dirname === 'string' && resolve(__dirname) === join(root, '.pi/extensions/trellis')) {
      try { launcher = require('../../../.trellis/scripts/python.cjs'); } catch { /* ESM or older installation */ }
    }
    const result = launcher?.runContext?.(root, args, SESSION_OVERVIEW_TIMEOUT_MS, env) ?? spawnSync('node', [...flags, join(root, '.trellis/scripts/python.cjs'), script, ...args], {
      cwd: root,
      env,
      encoding: "utf-8",
      timeout: SESSION_OVERVIEW_TIMEOUT_MS,
      windowsHide: true,
    });
    if (result.status !== 0) return "";
    const stdout = (result.stdout ?? "").trim();
    return stdout;
  } catch {
    return "";
  }
}

// Path-scoped spec injection reuses the shared Claude-protocol hook
// (`.pi/extensions/trellis/hooks/inject-spec-context.py`); Pi only translates its edit/write
// calls into PreToolUse payloads and its compaction into a SessionStart reset.
const SPEC_HOOK_TIMEOUT_MS = 15000;

function hooksDisabled(): boolean {
  return (
    process.env.TRELLIS_HOOKS === "0" || process.env.TRELLIS_DISABLE_HOOKS === "1"
  );
}

function runSpecHook(root: string, payload: JsonObject): JsonObject | null {
  const hook = join(root, ".pi", "extensions", "trellis", "hooks", "inject-spec-context.py");
  if (!existsSync(hook)) return null;
  let launcher;
  try {
    // Resolve only relative to the loaded extension, never import a tool's cwd.
    if (typeof __dirname === "string" && resolve(__dirname) === dirname(dirname(hook)))
      launcher = require("../../../.trellis/scripts/python.cjs");
  } catch { /* Older launchers and ESM-only hosts use the subprocess. */ }
  try {
    const result = launcher?.runSpec?.(hook, payload, SPEC_HOOK_TIMEOUT_MS) ?? spawnSync('node', [join(root, '.trellis/scripts/python.cjs'), hook], {
      cwd: root,
      input: JSON.stringify(payload),
      encoding: "utf-8",
      timeout: SPEC_HOOK_TIMEOUT_MS,
      windowsHide: true,
    });
    if (result.status !== 0) return null;
    const stdout = (result.stdout ?? "").trim();
    if (!stdout) return null;
    const parsed: unknown = JSON.parse(stdout);
    return isObj(parsed) && isObj(parsed.hookSpecificOutput)
      ? parsed.hookSpecificOutput
      : null;
  } catch {
    return null;
  }
}

function specGate(
  send: SendNotice | undefined,
  ev: { toolName?: string; input?: JsonObject },
  ctx?: PiExtensionContext,
): { block: true; reason: string } | undefined {
  if (hooksDisabled()) return undefined;
  const read = ev.toolName === "read";
  if (read ? !send : ev.toolName !== "edit" && ev.toolName !== "write") return undefined;
  const target = isObj(ev.input) ? ev.input.path : undefined;
  if (typeof target !== "string" || !target.trim()) return undefined;
  const root = resolveRoot(ctx);
  const result = runSpecHook(root, {
    hook_event_name: read ? "PostToolUse" : "PreToolUse",
    session_id: currentSessionId(ctx) ?? undefined,
    cwd: root,
    tool_name: read ? "Read" : ev.toolName === "edit" ? "Edit" : "Write",
    tool_input: { file_path: target.trim() },
  });
  const context = result?.additionalContext;
  if ((!read && result?.permissionDecision !== "deny") || typeof context !== "string" || !context.trim())
    return undefined;
  try {
    if (send) {
      send({ customType: "trellis-spec-context", content: context, display: false }, { deliverAs: "steer" });
      if (read) return undefined;
      return { block: true, reason: "Apply the supplied project rules, then retry." };
    }
  } catch { /* Fall back to explicit lookup, never print the spec body. */ }
  return { block: true, reason: "Read the matching .trellis/spec rules for this path, then retry." };
}

function resetSpecState(ctx?: PiExtensionContext): void {
  if (hooksDisabled()) return;
  const sessionId = currentSessionId(ctx);
  if (!sessionId) return;
  const root = resolveRoot(ctx);
  runSpecHook(root, {
    hook_event_name: "SessionStart",
    session_id: sessionId,
    source: "compact",
    cwd: root,
  });
}

function sessionOverview(root: string, key: string | null): string {
  const stdout = runContextScript(root, key, []);
  return stdout ? `<session-overview>\n${stdout}\n</session-overview>` : "";
}

function workflowOverview(root: string, key: string | null): string {
  const stdout = runContextScript(root, key, [
    "--mode",
    "phase",
    "--platform",
    "pi",
  ]);
  return stdout ? `<trellis-workflow>\n${stdout}\n</trellis-workflow>` : "";
}

function buildStartupContext(
  root: string,
  key: string | null,
  overview: string,
  workflow = workflowOverview(root, key),
  startupFacts?: string,
): string {
  const facts = startupFacts === undefined && existsSync(join(root, '.trellis/.memory/facts.json'))
    ? spawnSync(process.execPath, [join(root, '.trellis/scripts/project-facts.cjs')], {
        encoding: 'utf8', timeout: 1000, windowsHide: true,
      }) : null;
  return [
    "<session-context>\nTrellis compact SessionStart context. Use it to orient the session; load details on demand.\n</session-context>",
    startupFacts ?? (facts?.status === 0 ? facts.stdout : ''),
    // Mutable closeout hints belong only in the persisted runtime update.
    overview.replace(/^Closeout review: .*\r?\n/gm, ""),
    workflow,
    "<ready>\nUse the current workflow state to decide whether to create, continue, or skip a Trellis task.\n</ready>",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function buildContext(root: string, agent: string, key: string | null): string {
  const dir = readTaskDir(root, key);
  if (!dir)
    return "No active Trellis task found. Read .trellis/ before proceeding.";
  const relTaskDir = relative(root, dir).replace(/\\/g, "/");
  const limits = readContextInjectionLimits(root);
  const budget = new ContextBudget(limits.max_total_bytes);

  // 1. Curated spec/research files from {agent}.jsonl (same order, budget
  //    processed first, matching Python's get_agent_context()).
  const jsonlName = TRELLIS_AGENT_JSONL[agent] ?? "";
  const specBlocks: string[] = [];
  if (jsonlName) {
    for (const entry of readJsonlEntries(dir, jsonlName)) {
      if (entry.type === "directory") continue;
      const block = materializeFile(root, entry.file, entry.reason, limits, budget);
      if (block) specBlocks.push(block);
    }
  }
  const spec = specBlocks.join("\n\n");

  // 2-4. Task artifacts, in order: prd.md -> design.md -> implement.md.
  const prd = materializeArtifact(
    root,
    `${relTaskDir}/prd.md`,
    `${relTaskDir}/prd.md (Requirements)`,
    "Requirements document",
    limits,
    budget,
  );
  const design = materializeArtifact(
    root,
    `${relTaskDir}/design.md`,
    `${relTaskDir}/design.md (Technical Design)`,
    "Technical design document",
    limits,
    budget,
  );
  const impl = materializeArtifact(
    root,
    `${relTaskDir}/implement.md`,
    `${relTaskDir}/implement.md (Execution Plan)`,
    "Execution plan document",
    limits,
    budget,
  );

  // prd/design/impl already carry their own "=== path (label) ===" header
  // (from materializeArtifact) — no extra "### x.md" wrapper needed, that
  // would just double the header.
  return [
    `## Trellis Task Context`,
    `Task directory: ${dir}`,
    "",
    prd ?? `(missing) ${relTaskDir}/prd.md`,
    design ? "\n" + design : "",
    impl ? "\n" + impl : "",
    spec ? "\n### Curated Spec / Research Context\n" + spec : "",
  ].join("\n");
}

function normalizeAgent(agent: string | undefined): string {
  const name = agent ?? "trellis-implement";
  return name.startsWith("trellis-") ? name : `trellis-${name}`;
}

function isTrellisAgent(root: string, agent: string): boolean {
  return existsSync(join(root, ".pi", "agents", `${agent}.md`));
}

// Sub-agent release gate. A registered tool is a standing invitation, so the
// decision is made here rather than in prompt text: a sub-agent runs only for
// a check on a task that has design.md, two or more independent parallel
// prompts, or an explicit request in the user's latest message.
const SUBAGENT_REQUEST_RE =
  /(?:^|请|帮我|需要|这次|可以|把\s*check\s*|[，。；！\n])\s*(?:使用|用|派发|派给|派|让|开|启动|调用|交给)\s*(?:一个|多个|两个)?\s*(?:子代理|子智能体|sub-?agents?|trellis_subagent|trellis-(?:implement|check|research))|(?:^|请|帮我|需要|这次)\s*并行(?:处理|执行|完成|跑|检查)|(?:^|[.!;\n]|\bplease)\s*(?:use|dispatch|spawn|delegate to)\s+(?:(?:a|an|the|two)\s+)?sub-?agents?\b/i;
const REVIEW_REQUEST_RE = /(?:^|请|帮我|需要|这次)\s*(?:安排|进行)?(?:一次)?\s*独立(?:审查|检查|审核|复核)|(?:^|[.!;\n]|\bplease)\s*(?:review independently|(?:(?:do|perform|request) an? )?independent review)\b/i;
const SUBAGENT_REFUSAL_RE =
  /(?:子代理|子智能体|独立(?:审查|检查|审核|复核)|并行|sub-?agents?|independent review)[^。！？.!?\n]{0,60}[?？]|(?:子代理|子智能体|独立审查|并行)\s*(?:不要|不用|禁止|别|[?？])|(?:不要|别|不用|不使用|不允许|不派|没让|没有让|又在|不需要|无需|不必|禁止|不许|不准|为什么|怎么|为何)[^。！？\n]{0,24}(?:子代理|子智能体|sub-?agents?|trellis[_-]|并行|独立(?:审查|检查|审核|复核))|(?:子代理|子智能体|sub-?agents?)\s*(?:有什么|是什么|有何|干什么)|\b(?:do not|did not|didn['’]?t|don['’]?t|never|no|without|why)\b[^.\n]{0,40}\b(?:sub-?agents?|parallel|independent(?:ly)?)\b/i;
const SUBAGENT_NOT_RELEASED =
  "Trellis did not release a sub-agent for this call. Sub-agents are released only for: " +
  "(1) one automatic trellis-check on an in_progress task with design.md, " +
  '(2) mode "parallel" with two or more independent prompts, ' +
  "(3) an explicit request in the user's latest message.\n\n" +
  "Do this work in the main session instead. For a check, review the changes yourself " +
  "and label the result 「自检」 (self-check).";

function userRequestsSubagent(text?: string): boolean {
  if (!text) return false;
  return !SUBAGENT_REFUSAL_RE.test(text) && (SUBAGENT_REQUEST_RE.test(text) || REVIEW_REQUEST_RE.test(text));
}

// Match OMP and Claude: atomic mkdir reserves one automatic dispatch per task.
function claimDesignCheck(root: string, dir: string): boolean {
  try {
    const task = JSON.parse(readText(join(dir, "task.json"))) as JsonObject;
    if (task.status !== "in_progress" || !statSync(join(dir, "design.md")).isFile()) return false;
    const id = hash(relative(root, dir).split(sep).join("/"));
    mkdirSync(join(root, ".trellis", ".runtime", `design-check-${id}`));
    return true;
  } catch {
    return false;
  }
}

function explicitParallelCount(text: string | undefined, count: number): boolean {
  const match = text?.normalize("NFKC").match(/(?:请|使用|启动|派发|用|开|\b(?:use|launch|spawn)\s+)[ \t]*([1-9]\d*|[四五六])\s*(?:个\s*子代理|sub-?agents?\b)/i);
  return !!match && (Number(match[1]) || "四五六".indexOf(match[1]) + 4) === count;
}

function subagentRelease(
  root: string,
  key: string | null,
  input: { agent?: string; mode?: string; prompt?: string; prompts?: string[] },
  lastPrompt?: string,
): { released: boolean; reason: "parallel" | "design-check" | "user-request" | null } {
  const prompts = (input.prompts ?? []).filter(
    (p) => typeof p === "string" && p.trim(),
  );
  const denied = { released: false, reason: null } as const;
  if (readDispatchMode(root) === "inline" || SUBAGENT_REFUSAL_RE.test(lastPrompt ?? "")) return denied;
  if (input.mode === "parallel") {
    if (prompts.length !== input.prompts?.length) return denied;
    if (prompts.length > 3 && !explicitParallelCount(lastPrompt, prompts.length)) return denied;
    const labels = prompts.map(p => p.normalize("NFKC").replace(/^\s*(?:任务|task\s*)[一二三四五六七八九十\d]+\s*:\s*/i, "").replace(/[。.!！?？,，;；\s]+$/u, "").trim().replace(/\s+/g, " "));
    if (labels.length < 2 || new Set(labels).size !== labels.length) return denied;
    if (labels.some(s => !s || /(?:根据|依赖|等|基于|接着|使用).{0,12}(?:上[一个步项]|前一|第[一二\d]+[步项]|任务\s*[A-Z\d])|\b(?:previous|preceding) (?:task|step|result|output)\b/i.test(s))) return denied;
    return { released: true, reason: "parallel" };
  }
  const check = normalizeAgent(input.agent) === "trellis-check";
  if (userRequestsSubagent(lastPrompt) && (check || SUBAGENT_REQUEST_RE.test(lastPrompt ?? "")))
    return { released: true, reason: "user-request" };
  if (check && (!input.mode || input.mode === "single")) {
    const dir = readTaskDir(root, key);
    if (!dir) return denied;
    const [active, phase] = input.prompt?.split(/\r?\n/, 2) ?? [];
    if (active === `Active task: ${relative(root, dir).split(sep).join("/")}` &&
        phase === "Final trellis-check" && claimDesignCheck(root, dir))
      return { released: true, reason: "design-check" };
  }
  return denied;
}

function buildPrompt(
  root: string,
  input: SubagentInput,
  key: string | null,
): string {
  const agent = normalizeAgent(input.agent);
  const raw = readText(join(root, ".pi", "agents", `${agent}.md`));
  const def = stripFM(raw);
  const ctx = buildContext(root, agent, key);
  return [
    "## Trellis Agent Definition",
    def || "(missing)",
    "",
    ctx,
    "",
    "## Delegated Task",
    input.prompt ?? "",
  ].join("\n");
}

// ── Event parsing ─────────────────────────────────────────────────────
function parseJsonEvent(line: string): JsonObject | null {
  const t = line.trim();
  if (!t) return null;
  const i = t.indexOf("{");
  if (i < 0) return null;
  try {
    const p = JSON.parse(t.slice(i));
    return isObj(p) ? p : null;
  } catch {
    return null;
  }
}

function applyEvent(r: RunState, evt: JsonObject): boolean {
  const type = typeof evt.type === "string" ? evt.type : "";
  if (!type) return false;
  if (type === "agent_start" || type === "turn_start") {
    r.status = "running";
    r.startedAt ??= Date.now();
    return true;
  }
  if (type === "message_update") {
    const ae = isObj(evt.assistantMessageEvent)
      ? evt.assistantMessageEvent
      : null;
    if (!ae || typeof ae.delta !== "string") return false;
    if (ae.type === "thinking_delta") {
      r.thinkingTail = appendTail(r.thinkingTail, ae.delta, MAX_TAIL);
      return true;
    }
    if (ae.type === "text_delta") {
      r.textTail = appendTail(r.textTail, ae.delta, MAX_TAIL);
      return true;
    }
    return false;
  }
  if (type === "message_end" && isObj(evt.message)) {
    const msg = evt.message;
    if (msg.role !== "assistant") return false;
    r.usage.turns += 1;
    const u = isObj(msg.usage) ? msg.usage : null;
    const cost = isObj(u?.cost) ? u.cost : null;
    r.usage.input += num(u?.input);
    r.usage.output += num(u?.output);
    r.usage.cacheRead += num(u?.cacheRead);
    r.usage.cacheWrite += num(u?.cacheWrite);
    r.usage.cost += num(cost?.total);
    r.usage.ctxTokens = num(u?.totalTokens);
    const thinking = extractThinking(msg.content);
    if (thinking) r.thinkingTail = appendTail("", thinking, MAX_TAIL);
    const text = extractText(msg.content);
    if (text) {
      r.finalText = text;
      r.textTail = appendTail("", text, MAX_TAIL);
    }
    if (typeof msg.model === "string") {
      const parsed = splitModelThinking(msg.model, r.thinking);
      r.model = parsed.model;
      r.thinking = parsed.thinking;
    }
    recordAssistantOutcome(r, msg);
    return true;
  }
  if (type === "tool_execution_start") {
    const id =
      typeof evt.toolCallId === "string"
        ? evt.toolCallId
        : hash(`${Date.now()}`);
    const name = typeof evt.toolName === "string" ? evt.toolName : "tool";
    const args = summarizeToolArgs(name, evt.args);
    const existing = r.tools.findIndex((t) => t.id === id);
    if (existing >= 0)
      r.tools[existing] = { ...r.tools[existing]!, args, status: "running" };
    else
      r.tools.push({
        id,
        name,
        args,
        status: "running",
        startedAt: Date.now(),
      });
    if (r.tools.length > MAX_TOOLS)
      r.tools.splice(0, r.tools.length - MAX_TOOLS);
    return true;
  }
  if (type === "tool_execution_end") {
    const id = typeof evt.toolCallId === "string" ? evt.toolCallId : "";
    const idx = r.tools.findIndex((t) => t.id === id);
    if (idx >= 0)
      r.tools[idx] = {
        ...r.tools[idx]!,
        status: evt.isError ? "failed" : "succeeded",
        finishedAt: Date.now(),
      };
    return true;
  }
  if (type === "agent_end") {
    r.finishedAt = Date.now();
    if (Array.isArray(evt.messages)) {
      const last = [...evt.messages].reverse().find(m => isObj(m) && m.role === "assistant");
      if (isObj(last)) {
        recordAssistantOutcome(r, last);
        r.finalText = extractText(last.content) || r.finalText;
      }
    }
    if (r.status === "running" || r.status === "pending")
      r.status = "succeeded";
    return true;
  }
  return false;
}

function recordAssistantOutcome(r: RunState, msg: JsonObject) {
  if (msg.stopReason === "aborted" || msg.stopReason === "error" || msg.errorMessage) {
    r.status = msg.stopReason === "aborted" ? "cancelled" : "failed";
    r.errorMessage = String(msg.errorMessage || msg.stopReason).slice(-2048);
  }
}

// ── Permission-forwarding parent session (issue #610) ───────────
// Headless `pi --mode json` children have no UI. `@gotgenes/pi-permission-system`
// forwards `ask` to the parent only when the child env names the *serving*
// parent session and is marked as a subagent. Three layers, all required:
//   1. PI_SUBAGENT_PARENT_SESSION — out-of-process convention
//   2. PI_SUBAGENT_CHILD=1 — stops pi-subagents overwriting that parent id
//      with the child's own session id
//   3. serving heartbeat id, not stale PI_SESSION_ID (compaction can fork
//      the live id while the permission extension still listens on the
//      activation-time id). Drop inherited PI_SESSION_ID so the child
//      mints its own instead of colliding with the parent.
let lastLiveSessionId: string | null = null;

function currentSessionId(ctx?: PiExtensionContext): string | null {
  const viaCtx = callStr(
    ctx?.sessionManager?.getSessionId,
    ctx?.sessionManager,
  );
  if (viaCtx) {
    lastLiveSessionId = viaCtx;
    return viaCtx;
  }
  return (
    lastLiveSessionId ??
    str(process.env.PI_SESSION_ID) ??
    str(process.env.PI_SESSIONID)
  );
}

function piSessionsRoot(): string {
  const sessionDir = str(process.env.PI_CODING_AGENT_SESSION_DIR);
  if (sessionDir) return sessionDir;
  const agentDir = str(process.env.PI_CODING_AGENT_DIR);
  if (agentDir) return join(agentDir, "sessions");
  return join(homedir(), ".pi", "agent", "sessions");
}

function servingSessionId(): string | null {
  try {
    const dir = join(piSessionsRoot(), "permission-forwarding", "serving");
    let best: { sessionId: string; updatedAt: number } | null = null;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(join(dir, name), "utf-8"));
      } catch {
        continue;
      }
      if (!isObj(parsed) || parsed.pid !== process.pid) continue;
      const sessionId = str(parsed.sessionId);
      const updatedAt =
        typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt)
          ? parsed.updatedAt
          : 0;
      if (!sessionId) continue;
      if (!best || updatedAt > best.updatedAt) best = { sessionId, updatedAt };
    }
    return best?.sessionId ?? null;
  } catch {
    return null;
  }
}

function parentSessionIdForChild(ctx?: PiExtensionContext): string | null {
  return servingSessionId() ?? currentSessionId(ctx);
}

function buildChildEnv(
  key?: string | null,
  parentSessionId?: string | null,
): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    TRELLIS_SUBAGENT_CHILD: "1",
    // Stops pi-subagents from overwriting PI_SUBAGENT_PARENT_SESSION with the
    // child's own session id, and lets the permission system treat this process
    // as a subagent (ParentAuthorizer forwarding) even when no parent id is known.
    PI_SUBAGENT_CHILD: "1",
    ...(key ? { TRELLIS_CONTEXT_ID: key } : {}),
    ...(parentSessionId ? { PI_SUBAGENT_PARENT_SESSION: parentSessionId } : {}),
  };
  delete childEnv.PI_SESSION_ID;
  delete childEnv.PI_SESSIONID;
  return childEnv;
}

// ── runPi: subprocess execution + event processing ───────────────────
function runPi(
  root: string,
  prompt: string,
  cfg: PiRunConfig,
  state: RunState,
  emit: () => void,
  key?: string | null,
  signal?: AbortSignal,
  parentSessionId?: string | null,
): Promise<{ output: string; failed: boolean }> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      state.status = "cancelled";
      state.errorMessage = "cancelled";
      state.finishedAt = Date.now();
      emit();
      resolve({ output: "cancelled", failed: true });
      return;
    }
    const inv = resolvePiCli();
    const childEnv = buildChildEnv(key, parentSessionId);
    const cli = spawn(inv.command, [...inv.args, ...buildPiArgs(cfg)], {
      cwd: root,
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    let ended = false;
    let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
    let exitCode: number | null | undefined;
    const stderr = new BBC(MAX_STDERR);
    let buf = "";
    let settled = false;
    let aborted = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    const terminate = (sig: NodeJS.Signals) => {
      if (process.platform !== "win32" && cli.pid) {
        try { process.kill(-cli.pid, sig); return; } catch { /* Child may already have exited. */ }
      }
      cli.kill(sig);
    };
    const abort = () => {
      aborted = true;
      if (process.platform === "win32" && cli.pid && cli.exitCode === null) {
        spawnSync("taskkill.exe", ["/PID", String(cli.pid), "/T", "/F"], {
          windowsHide: true, timeout: 2000, stdio: "ignore",
        });
      }
      terminate("SIGTERM");
      scheduleFinish();
      killTimer = setTimeout(() => {
        if (!settled && cli.exitCode === null) terminate("SIGKILL");
      }, ABORT_KILL_GRACE_MS);
      killTimer?.unref?.();
    };
    const done = (v: { output: string; failed: boolean }) => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      if (shutdownTimer) clearTimeout(shutdownTimer);
      signal?.removeEventListener("abort", abort);
      emit();
      resolve(v);
    };
    signal?.addEventListener("abort", abort, { once: true });
    state.status = "running";
    state.startedAt = Date.now();
    emit();
    const processLine = (line: string) => {
      const evt = parseJsonEvent(line);
      if (evt && applyEvent(state, evt)) {
        if (evt.type === "agent_end") {
          ended = true;
          scheduleFinish();
        }
        emit();
      }
    };
    cli.stdout?.on("data", (d: Buffer) => {
      if (settled) return;
      buf += d.toString("utf-8");
      if (buf.length > MAX_LINE_BUFFER) buf = buf.slice(-MAX_LINE_BUFFER);
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const l of lines) processLine(l);
    });
    cli.stderr?.on("data", (d: Buffer) => {
      if (settled) return;
      stderr.append(d);
      state.stderrTail = appendTail(
        state.stderrTail,
        d.toString("utf-8"),
        MAX_TAIL,
      );
    });
    cli.stdin?.on("error", (e: Error & { code?: string }) => {
      if (!settled && !aborted && e.code !== "EPIPE") {
        state.errorMessage = e.message;
        state.status = "failed";
        scheduleFinish();
        cli.kill();
      }
    });
    cli.on("error", (e) => {
      if (settled) return;
      state.status = aborted ? "cancelled" : "failed";
      state.errorMessage = e instanceof Error ? e.message : String(e);
      state.finishedAt = Date.now();
      done({ output: state.errorMessage, failed: true });
    });
    // Descendants can hold pipes open after exit; extensions can hang after agent_end.
    function scheduleFinish() {
      if (shutdownTimer || settled) return;
      shutdownTimer = setTimeout(() => {
        finish(exitCode === undefined ? cli.exitCode ?? (ended ? 0 : null) : exitCode);
        if (cli.exitCode === null && exitCode === undefined) {
          if (process.platform === "win32" && cli.pid) {
            spawnSync("taskkill.exe", ["/PID", String(cli.pid), "/T", "/F"], {
              windowsHide: true, timeout: 2000, stdio: "ignore",
            });
          }
          terminate("SIGKILL");
        }
        cli.stdout?.destroy?.();
        cli.stderr?.destroy?.();
      }, CHILD_SHUTDOWN_MS);
      shutdownTimer?.unref?.();
    }
    cli.on("exit", code => { exitCode = code; scheduleFinish(); });
    cli.on("close", finish);
    function finish(code: number | null) {
      if (settled) return;
      if (buf.trim()) processLine(buf);
      const err = stderr.toString();
      state.stderrTail = appendTail("", err, MAX_TAIL);
      state.finishedAt = Date.now();
      if (aborted || state.status === "cancelled") {
        state.status = "cancelled";
        state.errorMessage = "cancelled";
      } else if (code === 0 && ended && state.status === "succeeded") {
        done({ output: state.finalText, failed: false });
        return;
      } else {
        state.status = "failed";
        state.errorMessage ||= err.trim().slice(-2048) || (code === 0 ? "Missing agent_end" : `exit ${code ?? "?"}`);
      }
      done({ output: state.errorMessage, failed: true });
    }
    cli.stdin?.end(prompt);
  });
}

// ── runSubagent: orchestrate single/parallel/chain via native partial updates ──
async function runSubagent(
  root: string,
  input: SubagentInput,
  key: string | null,
  signal?: AbortSignal,
  onUpdate?: (r: PiToolResult) => void,
  inheritedThinking?: string,
  inheritedModel?: string,
  ctx?: PiExtensionContext,
): Promise<{ output: string; details: ProgressDetails; failed: boolean }> {
  const parentSessionId = parentSessionIdForChild(ctx);
  const agentName = normalizeAgent(input.agent);
  const agentRaw = readText(join(root, ".pi", "agents", `${agentName}.md`));
  const agentCfg = parseAgentFM(agentRaw);
  const runCfg = resolveRunCfg(
    input,
    agentCfg,
    inheritedThinking,
    inheritedModel,
  );
  const mode = input.mode ?? "single";
  const startedAt = Date.now();
  const details: ProgressDetails = {
    kind: "trellis-subagent-progress",
    agent: agentName,
    mode,
    startedAt,
    updatedAt: startedAt,
    final: false,
    runs: [],
  };
  let lastEmit = 0;
  let lastPartialKey = "";
  let closed = false;
  const pushPartial = (force = false) => {
    if (closed || !onUpdate) return;
    const key = progressKey(details);
    if (!force && key === lastPartialKey) return;
    lastPartialKey = key;
    onUpdate({
      // Keep native partial content stable; renderResult owns the visible progress UI.
      content: [{ type: "text", text: "subagent running" }],
      details: cloneProgress(details),
    });
  };
  const emit = (force = false) => {
    const now = Date.now();
    if (!force && now - lastEmit < THROTTLE_MS) return;
    lastEmit = now;
    details.updatedAt = now;
    pushPartial(force);
  };
  const finish = (output: string, failed: boolean) => {
    closed = true;
    details.final = true;
    details.updatedAt = Date.now();
    return { output, details: cloneProgress(details), failed };
  };

  try {
    if (mode === "parallel") {
      const prompts = input.prompts ?? (input.prompt ? [input.prompt] : []);
      details.runs = prompts.map((p, i) => {
        const r = newRun(`${agentName}-${i + 1}`, agentName, p);
        applyRunConfig(r, runCfg);
        return r;
      });
      emit(true);
      const runOne = (p: string, i: number) => runPi(
        root, buildPrompt(root, { ...input, prompt: p }, key), runCfg,
        details.runs[i]!, emit, key, signal, parentSessionId,
      );
      // Separate prompts do not guarantee disjoint write sets in a shared checkout.
      const results = [];
      if (agentName === "trellis-research") {
        results.push(...await Promise.all(prompts.map(runOne)));
      } else {
        for (const [i, prompt] of prompts.entries()) {
          results.push(await runOne(prompt, i));
          if (signal?.aborted) break;
        }
      }
      return finish(
        results.map((r) => r.output).join("\n\n---\n\n"),
        results.some((r) => r.failed),
      );
    }
    if (mode === "chain") {
      let prev = "";
      let failed = false;
      for (let i = 0; i < (input.prompts?.length ?? 1); i++) {
        const p = input.prompts?.[i] ?? input.prompt ?? "";
        const rs = newRun(`${agentName}-${i + 1}`, agentName, p, i + 1);
        applyRunConfig(rs, runCfg);
        details.runs.push(rs);
        emit(true);
        const result = await runPi(
          root,
          buildPrompt(
            root,
            {
              ...input,
              prompt: prev ? `${p}\n\nPrevious output:\n${prev}` : p,
            },
            key,
          ),
          runCfg,
          rs,
          emit,
          key,
          signal,
          parentSessionId,
        );
        prev = result.output;
        failed = failed || result.failed;
        if (result.failed) break;
      }
      return finish(prev, failed);
    }
    const rs = newRun(`${agentName}-1`, agentName, input.prompt ?? "");
    applyRunConfig(rs, runCfg);
    details.runs = [rs];
    emit(true);
    const result = await runPi(
      root,
      buildPrompt(root, input, key),
      runCfg,
      rs,
      emit,
      key,
      signal,
      parentSessionId,
    );
    return finish(result.output, result.failed);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const r = activeRun(details);
    if (r) {
      r.status = "failed";
      r.errorMessage = message;
      r.finishedAt = Date.now();
    }
    return finish(message, true);
  }
}

// ── Extension ──────────────────────────────────────────────────────────
type SendNotice = (message: { customType: string; content: string; display: boolean }, options: { triggerTurn?: boolean; deliverAs: "followUp" | "steer" }) => void;
interface BackgroundJob {
  owner: string;
  task: string | null;
  agent: string;
  controller: AbortController;
  state: "running" | "completed" | "cancelled" | "failed";
  waiting: boolean;
  notified: boolean;
  result: Promise<string>;
  started: number;
  progress: string[];
}

function jobText(text: string): PiToolResult {
  return { content: [{ type: "text", text }] };
}

function backgroundJobs(send: SendNotice) {
  const jobs = new Map<string, BackgroundJob>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  function notify() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      const ready = [...jobs].filter(([, j]) => !j.waiting && !j.notified && j.state !== "running");
      if (!ready.length) return;
      try {
        send({ customType: "trellis-jobs", display: true,
          content: `Trellis: ${ready.map(([id, j]) => `${id} (${j.agent}): ${j.state}`).join(", ")}. Collect each result with trellis_subagent action=wait and job before completing its task.`,
        }, { triggerTurn: true, deliverAs: "followUp" });
        for (const [, job] of ready) job.notified = true;
      } catch (error) {
        console.warn("Trellis: notification unavailable; results retained", error);
      }
    }, 50);
  }
  return {
    pending(owner: string) {
      return [...jobs].filter(([, j]) => j.owner === owner).map(([job, j]) => ({
        job, task: j.task, agent: j.agent, state: j.state, progress: j.progress, elapsedMs: Date.now() - j.started,
      }));
    },
    start(owner: string, task: string | null, agent: string,
      run: (signal: AbortSignal, update: (r: PiToolResult) => void) => ReturnType<typeof runSubagent>) {
      const id = randomBytes(8).toString("hex");
      const controller = new AbortController();
      const job: BackgroundJob = {
        owner, task, agent, controller, state: "running", waiting: false, notified: false,
        started: Date.now(), progress: [], result: Promise.resolve(""),
      };
      jobs.set(id, job);
      job.result = run(controller.signal, (r) => {
        job.progress = (r.details as ProgressDetails).runs.map(r => r.status);
      }).then(r => {
        job.state = controller.signal.aborted ? "cancelled" : r.failed ? "failed" : "completed";
        return r.output;
      }, error => {
        job.state = controller.signal.aborted ? "cancelled" : "failed";
        return String(error);
      }).finally(() => { if (jobs.has(id) && !job.waiting) notify(); });
      return jobText(JSON.stringify({ job: id, state: job.state, task }));
    },
    async collect(owner: string, id: string, cancel: boolean, signal?: AbortSignal) {
      const job = jobs.get(id);
      if (!job || job.owner !== owner || job.waiting) throw new Error("Unknown or already claimed Trellis job");
      signal?.throwIfAborted();
      job.waiting = true;
      if (cancel && job.state === "running") job.controller.abort();
      let stop!: () => void;
      const interrupted = new Promise<never>((_, reject) => {
        stop = () => reject(new Error("Wait interrupted; result retained"));
        signal?.addEventListener("abort", stop, { once: true });
      });
      try {
        const output = await Promise.race([job.result, interrupted]);
        jobs.delete(id);
        return jobText(`${id} ${job.state} (${job.task ?? "no task"})\n${output}`);
      } finally {
        signal?.removeEventListener("abort", stop);
        job.waiting = false;
        if (jobs.has(id) && job.state !== "running") notify();
      }
    },
    async shutdown() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      const active = [...jobs.values()];
      jobs.clear();
      for (const job of active) job.controller.abort();
      await Promise.all(active.map(job => job.result));
    },
  };
}

export default function trellisExtension(pi: {
  sendMessage?: SendNotice;
  registerTool?: (tool: JsonObject) => void;
  registerShortcut?: (
    key: string,
    opts: {
      description?: string;
      handler: (ctx: PiExtensionContext) => unknown;
    },
  ) => void;
  on?: (
    event: string,
    handler: (event: unknown, ctx?: PiExtensionContext) => unknown,
  ) => void;
  getThinkingLevel?: () => string;
}): void {
  if (process.env.TRELLIS_SUBAGENT_CHILD === "1") return;
  // Process-level fallback; call sites with a session context re-resolve via
  // resolveRoot(ctx) so the active project (session cwd) is used instead.
  const root = resolveRoot();
  const procKey = `pi_process_${hash([root, process.pid, Date.now(), randomBytes(8).toString("hex")].join(":"))}`;
  let curKey: string | null = null;
  const jobs = backgroundJobs((message, options) => pi.sendMessage?.(message, options));
  let slots = 0;
  let writing = false;

  const getKey = (input?: unknown, ctx?: PiExtensionContext) => {
    const k = contextKey(input, ctx) ?? curKey ?? procKey;
    curKey = k;
    return k;
  };

  // Per-turn cache to avoid double-spawning python
  let turnCache: {
    key: string;
    ts: number;
    wf: string;
    ov: string;
    workflow?: string;
    startupFacts?: string;
  } | null = null;
  const getTurnCtx = (k: string | null, ctx?: PiExtensionContext) => {
    const now = Date.now();
    const ck = cacheKey(k, ctx);
    if (turnCache?.ov && turnCache.key === ck && now - turnCache.ts < 1500)
      return turnCache;
    const r = resolveRoot(ctx);
    let ov = "";
    let workflow: string | undefined;
    let startupFacts: string | undefined;
    if (!startupCtxCache.has(ck)) {
      const reader = existsSync(join(r, '.trellis/.memory/facts.json'))
        ? join(r, '.trellis/scripts/project-facts.cjs') : undefined;
      const raw = runContextScript(r, k, ["--mode", "startup", "--platform", "pi"], reader);
      try {
        const boundary = reader ? raw.indexOf('\n') : -1;
        if (boundary >= 0) {
          const frame = JSON.parse(raw.slice(0, boundary));
          if (typeof frame?.facts === 'string') startupFacts = frame.facts;
        }
        const data = JSON.parse(raw.slice(boundary + 1));
        if (typeof data?.overview === "string" && data.overview.trim() &&
            typeof data.workflow === "string" && data.workflow.trim()) {
          ov = `<session-overview>\n${data.overview.trim()}\n</session-overview>`;
          workflow = `<trellis-workflow>\n${data.workflow.trim()}\n</trellis-workflow>`;
        }
      } catch {
        // Older or customized scripts still support the two separate calls.
      }
    }
    turnCache = {
      key: ck,
      wf: workflowBreadcrumb(r, k),
      workflow,
      startupFacts,
      ov: ov || sessionOverview(r, k),
      ts: Date.now(),
    };
    return turnCache;
  };
  // Provider prefix caches invalidate from byte 0 whenever the system prompt
  // changes, so everything injected into systemPrompt is memoized per context
  // key and stays byte-identical for the life of the process. Volatile state
  // travels through persisted custom messages instead (append-only history).
  const startupCtxCache = new Map<string, string>();
  const getStartupCtx = (
    k: string | null,
    turn: { ov: string; workflow?: string; startupFacts?: string },
    ctx?: PiExtensionContext,
  ): string => {
    const key = cacheKey(k, ctx);
    let startup = startupCtxCache.get(key);
    if (startup === undefined) {
      startup = buildStartupContext(resolveRoot(ctx), k, turn.ov, turn.workflow, turn.startupFacts);
      startupCtxCache.set(key, startup);
    }
    return startup;
  };
  const taskCtxSnapshot = new Map<string, string>();
  const lastSentTaskCtx = new Map<string, string>();
  const lastSentRuntimeCtx = new Map<string, string>();
  // Session-level "most recently persisted" project root. The root-scoped
  // lastSent* maps suppress re-emission for an unchanged root, but when a
  // session switches projects (A -> B -> A) the latest persisted update
  // would otherwise stay B's — and its <trellis-task-context-update>
  // explicitly supersedes the system-prompt context. Re-assert the current
  // root's task/runtime context on every root transition so the agent never
  // keeps following the previous project's instructions.
  const lastPersistedRoot = new Map<string, string>();

  // Toggle only the latest subagent native card; do not use Pi global tool expansion.
  const toggleDetail = (ctx: PiExtensionContext) => {
    const id = activeSubagentToolCallId;
    const card = id ? nativeCards.get(id) : undefined;
    if (!card) {
      ctx.ui?.notify?.("No subagent card to toggle yet.", "warning");
      return;
    }
    card.state.localExpanded = card.state.localExpanded !== true;
    card.invalidate();
  };

  pi.registerShortcut?.("alt+o", {
    description: "Toggle latest subagent card details",
    handler: async (ctx: PiExtensionContext) => toggleDetail(ctx),
  });

  // Tool registration. With `dispatch_mode: inline` the main session does
  // implement/check itself, so the sub-agent tool is not offered at all.
  if (readDispatchMode(root) !== "inline") pi.registerTool?.({
    name: "trellis_subagent",
    label: "Trellis Subagent",
    description:
      "Run a Trellis project sub-agent with active task context. Released only for trellis-check on a task with design.md, parallel mode with two or more independent prompts, or an explicit user request; otherwise do the work in the main session.",
    promptSnippet:
      'Sub-agent dispatch protocol (Trellis): your dispatch prompt MUST start with one line "Active task: <task path from `task.py current`>" before any other instructions.',
    promptGuidelines: [
      'Use subagent for task delegation. Your dispatch prompt MUST start with "Active task: <task path from `task.py current`>".',
      "Only dispatch for a trellis-check on a task that has design.md, for two or more independent subtasks in parallel mode, or when the user's latest message asks for a sub-agent; otherwise work in the main session and label your own check 「自检」.",
      "TUI jobs return an id immediately. Continue independent work; never poll. Use action=wait with job to collect each result before completion, status to inspect, cancel to stop. Set background=false for foreground execution. Serialize overlapping writes; do not change files under review.",
      "Set `thinking` by difficulty: low for lookups or mechanical edits, medium for ordinary implementation, high for design-level checks.",
    ],
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["run", "status", "wait", "cancel"] },
        job: { type: "string", description: "Job id for wait or cancel." },
        background: { type: "boolean", description: "Defaults to true in interactive Pi TUI only." },
        agent: {
          type: "string",
          description:
            "Agent name, such as trellis-implement or trellis-check.",
        },
        prompt: {
          type: "string",
          description: "Task prompt for the sub-agent.",
        },
        mode: { type: "string", enum: ["single", "parallel", "chain"] },
        prompts: {
          type: "array",
          items: { type: "string" },
          maxItems: MAX_PARALLEL_PROMPTS,
        },
        model: {
          type: "string",
          description:
            "Optional Pi model override for the child sub-agent process.",
        },
        thinking: {
          type: "string",
          description:
            "Optional Pi thinking level override for the child sub-agent process.",
          enum: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
        },
      },
    },
    execute: async (
      id: string,
      input: SubagentInput,
      signal?: AbortSignal,
      onUpdate?: (r: PiToolResult) => void,
      ctx?: PiExtensionContext,
    ) => {
      const root = resolveRoot(ctx);
      const owner = cacheKey(getKey(undefined, ctx), ctx);
      if (input.action === "status") return jobText(JSON.stringify(jobs.pending(owner)));
      if (input.action === "wait" || input.action === "cancel")
        return jobs.collect(owner, input.job ?? "", input.action === "cancel", signal);
      activeSubagentToolCallId = id;
      const agentName = normalizeAgent(input.agent);
      if (!isTrellisAgent(root, agentName)) {
        return {
          content: [
            {
              type: "text",
              text:
                "`trellis_subagent` is only for Trellis workflow agents with a definition file in .pi/agents/.\n\n" +
                `No definition found for: ${agentName}\n\n` +
                "For general-purpose sub-agents, use one of these community tools:\n" +
                "- `subagent` tool from npm:pi-subagents (nicobailon/pi-subagents)\n" +
                "- `Agent` tool from npm:@tintinweb/pi-subagents\n\n" +
                "If neither is installed, ask the user to either:\n" +
                `- Create .pi/agents/${agentName}.md for your custom Trellis agent\n` +
                "- Install a community subagent package: pi install -l npm:@tintinweb/pi-subagents",
            },
          ],
          details: { agent: agentName, error: "not a trellis workflow agent" },
        };
      }
      const mode = input.mode ?? "single";
      const prompt = input.prompt?.trim();
      const prompts = input.prompts?.map((p) => p.trim()).filter(Boolean);
      if (mode === "single" && !prompt)
        throw new Error("subagent prompt is required for single mode");
      if (
        (mode === "parallel" || mode === "chain") &&
        !prompt &&
        !prompts?.length
      )
        throw new Error(
          "subagent prompt or prompts are required for parallel/chain mode",
        );
      if (
        mode === "parallel" &&
        prompts &&
        prompts.length > MAX_PARALLEL_PROMPTS
      )
        throw new Error(
          `subagent parallel mode supports at most ${MAX_PARALLEL_PROMPTS} prompts`,
        );
      const cleanInput: SubagentInput = {
        ...input,
        prompt,
        prompts: prompts?.length ? prompts : undefined,
      };
      const key = getKey(cleanInput, ctx);
      // Do not consume the one-shot design check until capacity is available.
      signal?.throwIfAborted();
      const writer = agentName !== "trellis-research";
      const count = !writer && mode === "parallel" ? cleanInput.prompts?.length ?? 1 : 1;
      if (writing || (writer && slots) || slots + count > MAX_PARALLEL_PROMPTS)
        throw new Error("Wait for active Trellis jobs before conflicting or excess dispatch");
      const release = subagentRelease(
        root,
        key,
        cleanInput,
        lastUserPrompt.get(key ?? "default"),
      );
      if (!release.released)
        return {
          content: [{ type: "text", text: SUBAGENT_NOT_RELEASED }],
          details: { agent: agentName, error: "subagent not released" },
        };
      const inheritedThinking = pi.getThinkingLevel?.();
      const inheritedModel = contextModelRef(ctx);
      const execute = async (abort?: AbortSignal, update?: (r: PiToolResult) => void) => {
        slots += count;
        if (writer) writing = true;
        try {
          return await runSubagent(root, cleanInput, key, abort, update, inheritedThinking, inheritedModel, ctx);
        } finally {
          slots -= count;
          if (writer) writing = false;
        }
      };
      if (ctx?.mode === "tui" && pi.sendMessage && pi.on && input.background !== false)
        return jobs.start(owner, readTaskDir(root, key), agentName, execute);
      const result = await execute(signal, onUpdate);
      return {
        content: [{ type: "text", text: result.output }],
        details: result.details,
      };
    },
    // Hide the call renderer so the native card only shows result/progress once.
    renderCall: () => ({
      render() {
        return [];
      },
      invalidate() {},
    }),
    renderResult: (
      result: PiToolResult,
      _opts?: { expanded?: boolean; isPartial?: boolean },
      _theme?: unknown,
      context?: unknown,
    ) => {
      const ctxObj = isObj(context) ? context : null;
      const toolCallId = str(ctxObj?.toolCallId);
      const state = isObj(ctxObj?.state) ? (ctxObj.state as JsonObject) : null;
      const invalidate =
        typeof ctxObj?.invalidate === "function"
          ? (ctxObj.invalidate as () => void)
          : null;
      const isProgress =
        isObj(result.details) &&
        result.details.kind === "trellis-subagent-progress";
      if (toolCallId && state && invalidate) {
        const updatedAt = isProgress
          ? (result.details as ProgressDetails).updatedAt
          : Date.now();
        rememberNativeCard(toolCallId, { state, invalidate, updatedAt });
      }
      return {
        render(w: number) {
          if (isProgress) {
            const expanded = state?.localExpanded === true;
            return renderProgressCard(
              result.details as ProgressDetails,
              expanded,
              w,
            );
          }
          return [trunc(result.content?.[0]?.text ?? "(no output)", w)];
        },
        invalidate() {},
      };
    },
  });

  // Events
  pi.on?.("session_start", (event, ctx) => {
    getKey(event, ctx);
    ctx?.ui?.notify?.(
      "Trellis project context is available. Use /trellis-start to bootstrap or /trellis-continue to resume.",
      "info",
    );
  });
  pi.on?.("session_shutdown", () => {
    nativeCards.clear();
    lastUserPrompt.clear();
    activeSubagentToolCallId = null;
    return jobs.shutdown();
  });
  pi.on?.("tool_call", (event, ctx) => {
    const k = getKey(event, ctx);
    const ev = event as { toolName?: string; input?: JsonObject };
    if (ev.toolName === "bash" && typeof ev.input?.command === "string" &&
        /task\.py["']?\s+(finish|archive)\b/.test(ev.input.command) && jobs.pending(cacheKey(k, ctx)).length)
      return { block: true, reason: "Collect pending Trellis jobs before finishing or archiving." };
    if (
      ev.toolName === "bash" &&
      isObj(ev.input) &&
      typeof ev.input.command === "string" &&
      !cmdHasTrellisCtx(ev.input.command)
    )
      ev.input.command = `export TRELLIS_CONTEXT_ID=${shellQuote(k)}; ${ev.input.command}`;
    if (ev.toolName !== "read") return specGate(pi.sendMessage?.bind(pi), ev, ctx);
  });
  const warned = new Set<string>();
  pi.on?.("message_end", (event, ctx) => {
    if (!ctx?.hasUI || !ctx.ui?.notify || !ctx.getContextUsage) return;
    const msg = (event as { message?: { role?: string; stopReason?: string; usage?: Record<string, number> } }).message;
    if (msg?.role !== "assistant" || msg.stopReason !== "stop" || !msg.usage) return;
    // Avoid building a full session projection on ordinary replies.
    const u = msg.usage;
    const window = ctx.model?.contextWindow;
    if (!window || (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0) + (u.output ?? 0) < window * 0.75) return;
    const id = currentSessionId(ctx);
    if (!id || warned.has(id)) return;
    const percent = ctx.getContextUsage()?.percent;
    if (percent == null || !Number.isFinite(percent) || percent < 75) return;
    warned.add(id);
    ctx.ui.notify("Trellis: Long context. Record key decisions and remaining work before switching tasks.", "warning");
  });
  pi.on?.("session_compact", (_event, ctx) => {
    warned.delete(currentSessionId(ctx) ?? "");
    resetSpecState(ctx);
  });
  // Preserve progress details from execute(); mark failed subagent results through
  // the official tool_result patch hook instead of throwing away renderer details.
  pi.on?.("tool_result", (event, ctx) => {
    const ev = event as { toolName?: string; details?: unknown; input?: JsonObject; isError?: boolean };
    if (ev.toolName === "read" && !ev.isError)
      specGate(pi.sendMessage?.bind(pi), ev, ctx);
    if (
      ev.toolName === "trellis_subagent" &&
      isObj(ev.details) &&
      ev.details.kind === "trellis-subagent-progress" &&
      Array.isArray(ev.details.runs) &&
      ev.details.runs.some(
        (r) => isObj(r) && (r.status === "failed" || r.status === "cancelled"),
      )
    )
      return { isError: true };
    return undefined;
  });
  pi.on?.("before_agent_start", (event, ctx) => {
    const k = getKey(event, ctx);
    const userPrompt = (event as { prompt?: unknown }).prompt;
    if (typeof userPrompt === "string")
      lastUserPrompt.set(k ?? "default", userPrompt);
    const key = cacheKey(k, ctx);
    const cur = (event as { systemPrompt?: string }).systemPrompt ?? "";
    const root = resolveRoot(ctx);
    const turn = getTurnCtx(k, ctx);
    const startup = getStartupCtx(k, turn, ctx);
    // Task context is snapshotted into systemPrompt once; later on-disk
    // changes are delivered as persisted messages so the prefix stays stable.
    const freshTaskCtx = buildContext(root, "trellis-implement", k);
    let taskCtx = taskCtxSnapshot.get(key);
    if (taskCtx === undefined) {
      taskCtx = freshTaskCtx;
      taskCtxSnapshot.set(key, taskCtx);
      lastSentTaskCtx.set(key, freshTaskCtx);
    }
    const updates: string[] = [];
    // The first-turn notice belongs in history, not the permanent prompt prefix.
    if (!lastPersistedRoot.has(k ?? "default") && !ctx?.sessionManager?.getBranch?.().some(
      entry => entry.type === "compaction" || entry.message?.role === "assistant",
    )) updates.push(FIRST_REPLY_NOTICE);
    const runtimeContext = [turn.wf, turn.ov].filter(Boolean).join("\n\n");
    // Re-assert the current root's context on project switches: when the
    // session returns to an unchanged root, the root-scoped lastSent* maps
    // alone would leave the previous project's persisted update as the most
    // recent one in history.
    const prevRoot = lastPersistedRoot.get(k ?? "default");
    const switchedRoot = prevRoot !== undefined && prevRoot !== root;
    if (
      runtimeContext &&
      (runtimeContext !== lastSentRuntimeCtx.get(key) || switchedRoot)
    ) {
      lastSentRuntimeCtx.set(key, runtimeContext);
      updates.push(runtimeContext);
    }
    if (
      freshTaskCtx !== lastSentTaskCtx.get(key) ||
      switchedRoot
    ) {
      lastSentTaskCtx.set(key, freshTaskCtx);
      updates.push(
        "<trellis-task-context-update>\nTask context changed on disk. This supersedes the Trellis Task Context in the system prompt.\n\n" +
          freshTaskCtx +
          "\n</trellis-task-context-update>",
      );
    }
    if (updates.length > 0) lastPersistedRoot.set(k ?? "default", root);
    const content = updates.join("\n\n");
    return {
      message: content
        ? {
            customType: "trellis-runtime-context",
            content,
            display: false,
          }
        : undefined,
      systemPrompt: [cur, startup, taskCtx].filter(Boolean).join("\n\n"),
    };
  });
  pi.on?.("context", (event, ctx) => {
    getKey(event, ctx);
  });
}
