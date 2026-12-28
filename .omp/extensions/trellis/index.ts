import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { closeSync, existsSync, mkdirSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, statSync, readSync } from "node:fs";
import { join, dirname, basename, isAbsolute, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

// ---------------------------------------------------------------------------
// Project root detection
// ---------------------------------------------------------------------------

function findProjectRoot(startDir: string): string | null {
   let current = startDir;
   while (true) {
      if (existsSync(join(current, ".trellis"))) return current;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
   }
   return null;
}

// ---------------------------------------------------------------------------
// Session identity helpers (mirrors Python _sanitize_key / _hash_value / _context_key)
// ---------------------------------------------------------------------------

function sanitizeKey(raw: string): string {
   const safe = raw.trim().replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._-]+|[._-]+$/g, "");
   return safe ? safe.slice(0, 160) : "";
}

function hashValue(raw: string): string {
   return createHash("sha256").update(raw).digest("hex").slice(0, 24);
}

function buildContextKey(platformName: string, kind: string, value: string): string {
   if (kind === "transcript") {
      return `${platformName}_transcript_${hashValue(value)}`;
   }
   const safeValue = sanitizeKey(value);
   return safeValue ? `${platformName}_${safeValue}` : `${platformName}_${hashValue(value)}`;
}

function deriveContextKey(ctx?: { sessionManager?: { getSessionId?: () => string | undefined; getSessionFile?: () => string | undefined } }): string | null {
   const sessionId = ctx?.sessionManager?.getSessionId?.();
   if (sessionId) {
      return buildContextKey("omp", "session", sessionId);
   }
   const sessionFile = ctx?.sessionManager?.getSessionFile?.();
   if (sessionFile) {
      return buildContextKey("omp", "transcript", sessionFile);
   }
   const override = process.env.TRELLIS_CONTEXT_ID?.trim();
   return override ? sanitizeKey(override) || hashValue(override) : null;
}

function isInsideRoot(root: string, candidate: string): boolean {
   const rel = relative(root, candidate);
   return rel === "" || (rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\") && !isAbsolute(rel));
}

// ---------------------------------------------------------------------------
// Trusted context roots (mirrors packages/cli/src/commands/channel/context-trust.ts;
// standalone copy since templates don't import from the CLI package).
// ---------------------------------------------------------------------------

const AUTO_TRUST_ENTRIES = ["tasks", "workspace"];

function stripTrustValue(s: string): string {
   return s.trim().replace(/\s*#.*$/, "").trim().replace(/^['"]|['"]$/g, "");
}

function parseChannelTrustSection(content: string): { trustedDirs: string[]; autoTrustSymlinks?: boolean } {
   const lines = content.split("\n");
   const trustedDirs: string[] = [];
   let autoTrustSymlinks: boolean | undefined;
   let inChannel = false;
   let inList = false;

   for (const raw of lines) {
      const line = raw.replace(/\r$/, "");
      const trimmed = line.trimEnd();
      if (trimmed.trim().startsWith("#")) continue;

      if (/^channel:\s*$/.test(trimmed)) {
         inChannel = true;
         inList = false;
         continue;
      }
      if (!inChannel) continue;

      if (trimmed.trim() !== "" && /^\S/.test(line)) {
         inChannel = false;
         inList = false;
         continue;
      }
      if (trimmed.trim() === "") continue;

      if (inList) {
         const item = trimmed.match(/^ {4}-\s*(.+)$/);
         if (item) {
            const val = stripTrustValue(item[1]!);
            if (val) trustedDirs.push(val);
            continue;
         }
         inList = false;
      }

      if (/^ {2}trusted_context_dirs:\s*$/.test(trimmed)) {
         inList = true;
         continue;
      }

      const boolMatch = trimmed.match(/^ {2}auto_trust_trellis_symlinks:\s*(.+)$/);
      if (boolMatch) {
         const val = stripTrustValue(boolMatch[1]!).toLowerCase();
         if (val === "false") autoTrustSymlinks = false;
         else if (val === "true") autoTrustSymlinks = true;
         else process.stderr.write(`[channel] channel.auto_trust_trellis_symlinks: invalid value '${val}', ignoring\n`);
         continue;
      }
   }

   return { trustedDirs, autoTrustSymlinks };
}

function resolveTrustedRoots(projectRoot: string): string[] {
   const configPath = join(projectRoot, ".trellis", "config.yaml");
   let config: { trustedDirs: string[]; autoTrustSymlinks?: boolean } = { trustedDirs: [] };
   if (existsSync(configPath)) {
      try {
         config = parseChannelTrustSection(readFileSync(configPath, "utf-8"));
      } catch {
         // ignore
      }
   }

   const roots: string[] = [];
   for (const entry of config.trustedDirs) {
      try {
         roots.push(realpathSync(resolve(projectRoot, entry)));
      } catch {
         // entry not found or invalid — skip
      }
   }

   if (config.autoTrustSymlinks !== false) {
      for (const entryName of AUTO_TRUST_ENTRIES) {
         const entryPath = join(projectRoot, ".trellis", entryName);
         try {
            if (lstatSync(entryPath).isSymbolicLink()) {
               roots.push(realpathSync(entryPath));
            }
         } catch {
            // missing / broken symlink — nothing to trust
         }
      }
   }

   return [...new Set(roots)];
}

function resolveProjectFile(
   projectRoot: string,
   file: string,
   trustedRoots: string[],
): string | null {
   try {
      const rootReal = realpathSync(projectRoot);
      const targetReal = realpathSync(resolve(projectRoot, file));
      if (isInsideRoot(rootReal, targetReal)) return targetReal;
      if (trustedRoots.some((root) => isInsideRoot(root, targetReal))) return targetReal;
      return null;
   } catch {
      return null;
   }
}

function displayProjectPath(projectRoot: string, filePath: string, taskDir?: string): string {
   const direct = relative(projectRoot, filePath).split("\\").join("/");
   if (direct && !direct.startsWith("../") && !isAbsolute(direct)) return direct;
   if (taskDir) {
      const taskRelative = relative(projectRoot, taskDir).split("\\").join("/");
      const taskLabel = taskRelative && !taskRelative.startsWith("../") && !isAbsolute(taskRelative)
         ? taskRelative
         : `.trellis/tasks/${basename(taskDir)}`;
      const withinTask = relative(taskDir, filePath).split("\\").join("/");
      if (withinTask && !withinTask.startsWith("../") && !isAbsolute(withinTask)) {
         return `${taskLabel}/${withinTask}`;
      }
   }
   try {
      return relative(realpathSync(projectRoot), realpathSync(filePath)).split("\\").join("/");
   } catch {
      return relative(projectRoot, filePath).split("\\").join("/");
   }
}

// ---------------------------------------------------------------------------
// Active task resolution
// ---------------------------------------------------------------------------

function resolveActiveTaskStatus(
   projectRoot: string,
   contextKey: string | null,
): { status: string; taskDir: string | null; taskTitle: string | null } {
   const sessionsDir = join(projectRoot, ".trellis", ".runtime", "sessions");
   if (!existsSync(sessionsDir)) return { status: "no_task", taskDir: null, taskTitle: null };

   // --- 通过 context key 解析 session 文件 ---
   let sessionFilePath: string | null = null;

   if (contextKey) {
      const candidate = join(sessionsDir, `${contextKey}.json`);
      if (existsSync(candidate)) {
         sessionFilePath = candidate;
      } else {
         return { status: "no_task", taskDir: null, taskTitle: null };
      }
   } else {
      // No identity: use single-session fallback only when there is exactly one session file.
      let sessionFiles: string[];
      try {
         sessionFiles = readdirSync(sessionsDir).filter((f) => f.endsWith(".json"));
      } catch {
         return { status: "no_task", taskDir: null, taskTitle: null };
      }
      if (sessionFiles.length === 1) {
         sessionFilePath = join(sessionsDir, sessionFiles[0]);
      } else {
         return { status: "no_task", taskDir: null, taskTitle: null };
      }
   }

   // --- 读取 session 数据 ---
   let sessionData: Record<string, unknown>;
   try {
      sessionData = JSON.parse(readFileSync(sessionFilePath, "utf-8"));
   } catch {
      return { status: "no_task", taskDir: null, taskTitle: null };
   }

   const currentTask = sessionData.current_task;
   if (typeof currentTask !== "string" || !currentTask)
      return { status: "no_task", taskDir: null, taskTitle: null };

   // Same jail the jsonl-referenced files already go through below. `task.py`
   // now refuses to store a ref that leaves the project, but a session file
   // written before that fix can still hold one, and `trellis update` does not
   // rewrite session files — so a poisoned pointer outlives the upgrade that
   // closed the writer.
   const taskDir = resolveProjectFile(projectRoot, currentTask, resolveTrustedRoots(projectRoot));
   if (!taskDir) return { status: "no_task", taskDir: null, taskTitle: null };
   const taskJsonPath = join(taskDir, "task.json");
   if (!existsSync(taskJsonPath)) return { status: "no_task", taskDir: null, taskTitle: null };

   let taskData: Record<string, unknown>;
   try {
      taskData = JSON.parse(readFileSync(taskJsonPath, "utf-8"));
   } catch {
      return { status: "no_task", taskDir: null, taskTitle: null };
   }

   return {
      status: typeof taskData.status === "string" ? taskData.status : "planning",
      taskDir,
      taskTitle: typeof taskData.title === "string" ? taskData.title : null,
   };
}

// ---------------------------------------------------------------------------
// Session context — spawns get_context.py default mode (same as Claude hook)
// ---------------------------------------------------------------------------

const SESSION_CONTEXT_TIMEOUT_MS = 5000;

function buildSessionContext(projectRoot: string, contextKey: string | null): string {
   const script = join(projectRoot, ".trellis", "scripts", "get_context.py");
   if (!existsSync(script)) return "";

   try {
      const result = spawnSync('node', [join(projectRoot, '.trellis/scripts/python.cjs'), script], {
         cwd: projectRoot,
         encoding: "utf-8",
         env: contextKey
            ? { ...process.env, TRELLIS_CONTEXT_ID: contextKey }
            : process.env,
         timeout: SESSION_CONTEXT_TIMEOUT_MS,
         windowsHide: true,
      });
      if (result.status !== 0 || !result.stdout?.trim()) {
         return "";
      }
      const facts = existsSync(join(projectRoot, '.trellis/.memory/facts.json'))
         ? spawnSync('node', [join(projectRoot, '.trellis/scripts/project-facts.cjs')], {
              encoding: 'utf8', timeout: 1000, windowsHide: true,
           }) : null;
      const prefix = facts?.status === 0 && facts.stdout ? `${facts.stdout}\n\n` : '';
      return `<session-context>\n${prefix}${result.stdout.trim()}\n</session-context>`;
   } catch {
      return "";
   }
}

// ---------------------------------------------------------------------------
// Task context — prd.md, info.md, and jsonl-referenced spec/research files
// ---------------------------------------------------------------------------

type AgentType = "trellis-implement" | "trellis-check" | "trellis-research" | null;

function taskContextJsonlNames(agentType?: AgentType): string[] {
   if (agentType === "trellis-implement") return ["implement.jsonl"];
   if (agentType === "trellis-check") return ["check.jsonl"];
   if (agentType === "trellis-research") return [];
   return ["implement.jsonl", "check.jsonl"];
}

function taskContextInputPaths(projectRoot: string, taskDir: string, agentType?: AgentType): string[] {
   const trustedRoots = resolveTrustedRoots(projectRoot);
   const paths = new Set<string>([
      join(projectRoot, ".trellis", "config.yaml"),
      join(taskDir, "prd.md"),
      join(taskDir, "info.md"),
   ]);
   for (const jsonlName of taskContextJsonlNames(agentType)) {
      const jsonlPath = join(taskDir, jsonlName);
      paths.add(jsonlPath);
      if (!existsSync(jsonlPath)) continue;
      const displayPath = displayProjectPath(projectRoot, jsonlPath, taskDir);
      const { lines } = readJsonlLines(jsonlPath, displayPath);
      for (const line of lines) {
         try {
            const row = JSON.parse(line.trim()) as Record<string, unknown>;
            const file = typeof row.file === "string" ? row.file.trim() : "";
            const candidatePath = file ? resolve(projectRoot, file) : "";
            if (candidatePath && isInsideRoot(resolve(projectRoot), candidatePath)) paths.add(candidatePath);
            const targetPath = file ? resolveProjectFile(projectRoot, file, trustedRoots) : null;
            if (targetPath) paths.add(targetPath);
         } catch {
            // Seed rows and malformed lines do not contribute referenced files.
         }
      }
   }
   return [...paths];
}

function taskContextSignature(projectRoot: string, taskDir: string, agentType?: AgentType): string {
   return taskContextInputPaths(projectRoot, taskDir, agentType).map((filePath) => {
      try {
         const stat = statSync(filePath);
         return `${filePath}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
      } catch {
         return `${filePath}:missing`;
      }
   }).join("\n");
}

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
const MAX_JSONL_BYTES = 1024 * 1024;

function stripInlineComment(value: string): string {
   let quote: string | null = null;
   for (let i = 0; i < value.length; i++) {
      const char = value[i];
      if (quote) {
         if (char === quote) quote = null;
         continue;
      }
      if (char === "'" || char === '"') {
         quote = char;
         continue;
      }
      if (char === "#" && (i === 0 || /\s/.test(value[i - 1]!))) {
         return value.slice(0, i);
      }
   }
   return value;
}

function unquoteYaml(value: string): string {
   return value.length >= 2 && value[0] === value[value.length - 1] &&
      (value[0] === "'" || value[0] === '"')
      ? value.slice(1, -1)
      : value;
}

function readContextInjectionLimits(projectRoot: string): ContextInjectionLimits {
   const limits = { ...DEFAULT_CONTEXT_INJECTION_LIMITS };
   let config = "";
   try { config = readFileSync(join(projectRoot, ".trellis", "config.yaml"), "utf-8"); } catch { return limits; }

   let inSection = false;
   let sectionIndent = -1;
   for (const rawLine of config.split(/\r?\n/)) {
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
      const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/);
      if (!match || !(match[1] in limits)) continue;
      const rawValue = unquoteYaml(stripInlineComment(match[2]!).trim()).trim();
      if (!/^\d+$/.test(rawValue)) continue;
      (limits as unknown as Record<string, number>)[match[1]!] = Number.parseInt(rawValue, 10);
   }
   return limits;
}

class ContextBudget {
   private totalBytesUsed: number;
   private terminalSummaryEmitted = false;
   private stopped = false;
   constructor(private readonly maxTotalBytes: number, initialUsed = 0) {
      this.totalBytesUsed = initialUsed;
   }

   get used(): number {
      return this.totalBytesUsed;
   }

   hasRoom(bytes: number): boolean {
      return !this.stopped && (this.maxTotalBytes <= 0 || this.totalBytesUsed + bytes <= this.maxTotalBytes);
   }

   emit(text: string): string | null {
      const bytes = Buffer.byteLength(text, "utf-8");
      if (!this.hasRoom(bytes)) return null;
      this.totalBytesUsed += bytes;
      return text;
   }

   emitCandidate(primary: string | null, fallback: string | null): string | null {
      if (primary !== null) {
         const direct = this.emit(primary);
         if (direct !== null) return direct;
      }
      if (fallback !== null) {
         const notice = this.emit(fallback);
         if (notice !== null) return notice;
      }
      return this.emitTerminalSummary();
   }

   private emitTerminalSummary(): string | null {
      if (this.terminalSummaryEmitted) return null;
      this.terminalSummaryEmitted = true;
      this.stopped = true;
      const summary = "[Trellis: context limit reached; omitted entries remain authoritative on disk and require_read paths above.]";
      if (this.maxTotalBytes <= 0) {
         this.totalBytesUsed += Buffer.byteLength(summary, "utf-8");
         return summary;
      }
      const remaining = this.maxTotalBytes - this.totalBytesUsed;
      if (remaining <= 0) return null;
      const bounded = truncateUtf8(Buffer.from(summary, "utf-8"), remaining).toString("utf-8");
      this.totalBytesUsed += Buffer.byteLength(bounded, "utf-8");
      return bounded;
   }
}

type Utf8Status = "valid" | "incomplete" | "invalid";

function utf8Status(data: Buffer): Utf8Status {
   for (let index = 0; index < data.length; index++) {
      const lead = data[index]!;
      if (lead <= 0x7f) continue;

      let length: number;
      let secondMin = 0x80;
      let secondMax = 0xbf;
      if (lead >= 0xc2 && lead <= 0xdf) length = 2;
      else if (lead >= 0xe0 && lead <= 0xef) {
         length = 3;
         if (lead === 0xe0) secondMin = 0xa0;
         if (lead === 0xed) secondMax = 0x9f;
      } else if (lead >= 0xf0 && lead <= 0xf4) {
         length = 4;
         if (lead === 0xf0) secondMin = 0x90;
         if (lead === 0xf4) secondMax = 0x8f;
      } else return "invalid";

      if (index + length > data.length) {
         for (let tail = index + 1; tail < data.length; tail++) {
            const min = tail === index + 1 ? secondMin : 0x80;
            const max = tail === index + 1 ? secondMax : 0xbf;
            if (data[tail]! < min || data[tail]! > max) return "invalid";
         }
         return "incomplete";
      }
      const second = data[index + 1]!;
      if (second < secondMin || second > secondMax) return "invalid";
      for (let continuation = index + 2; continuation < index + length; continuation++) {
         const byte = data[continuation]!;
         if (byte < 0x80 || byte > 0xbf) return "invalid";
      }
      index += length - 1;
   }
   return "valid";
}

function truncateUtf8(data: Buffer, cap: number): Buffer {
   if (cap <= 0 || data.length <= cap) return data;
   if (utf8Status(data.subarray(0, cap)) === "valid") return data.subarray(0, cap);
   // A bounded read has already been validated as a complete UTF-8 stream.
   // Only its final, incomplete code point may make the cap prefix invalid.
   for (let end = cap - 1; end >= Math.max(0, cap - 4); end--) {
      const candidate = data.subarray(0, end);
      if (utf8Status(candidate) === "valid") return candidate;
   }
   return Buffer.alloc(0);
}

function isUtf8(data: Buffer): boolean {
   return utf8Status(data) === "valid";
}

function readFilePrefix(filePath: string, maxBytes: number): { data: Buffer; size: number } | null {
   let fd: number | null = null;
   try {
      fd = openSync(filePath, "r");
      if (maxBytes <= 0) {
         const data = readFileSync(fd);
         return { data, size: fstatSync(fd).size };
      }
      // Read a few extra bytes so a UTF-8 sequence crossing the cap can be
      // validated before truncateUtf8 removes its incomplete suffix. The
      // descriptor keeps the read bounded if the path is replaced or grows.
      const data = Buffer.allocUnsafe(maxBytes + 4);
      const bytesRead = readFully(fd, data);
      return { data: data.subarray(0, bytesRead), size: fstatSync(fd).size };
   } catch {
      return null;
   } finally {
      if (fd !== null) closeSync(fd);
   }
}

function readFully(fd: number, buffer: Buffer): number {
   let total = 0;
   while (total < buffer.length) {
      const bytesRead = readSync(fd, buffer, total, buffer.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
   }
   return total;
}

function omittedNotice(file: string, size: number | null, reason: string): string {
   const sizeText = size === null ? "unknown bytes" : `${size} bytes`;
   return `### ${file} [omitted]\n\n[Trellis: omitted (${reason}) — ${file} (${sizeText}); required_read: ${file}]`;
}

interface MaterializedFile {
   block: string | null;
   notice: string;
}

function materialize(
   targetPath: string,
   displayPath: string,
   reason: string,
   maxBytes: number,
   kind: "file" | "artifact",
): MaterializedFile {
   const file = readFilePrefix(targetPath, maxBytes);
   if (!file) {
      return { block: null, notice: omittedNotice(displayPath, null, `${kind} is missing or unreadable`) };
   }
   const { data, size } = file;
   const encodingStatus = utf8Status(data);
   if (data.includes(0) || encodingStatus === "invalid" || (encodingStatus === "incomplete" && size <= data.length)) {
      return { block: null, notice: omittedNotice(displayPath, size, `binary or non-UTF-8 ${kind}: ${reason}`) };
   }
   const truncated = truncateUtf8(data, maxBytes);
   let content = truncated.toString("utf-8");
   let status: "inline" | "truncated" = "inline";
   if (truncated.length < size) {
      status = "truncated";
      content += `\n[Trellis: truncated at ${maxBytes} bytes — read ${displayPath} for the full content]`;
   }
   return {
      block: `### ${displayPath} [${status}]\n\n${content}`,
      notice: omittedNotice(displayPath, size, `total context limit reached: ${reason}`),
   };
}

function readJsonlLines(jsonlPath: string, displayPath: string): { lines: string[]; omitted: string | null } {
   let fd: number | null = null;
   try {
      fd = openSync(jsonlPath, "r");
      const data = Buffer.allocUnsafe(MAX_JSONL_BYTES + 1);
      const bytesRead = readFully(fd, data);
      const size = fstatSync(fd).size;
      if (bytesRead > MAX_JSONL_BYTES || size > MAX_JSONL_BYTES) {
         return {
            lines: [],
            omitted: omittedNotice(displayPath, size, `manifest exceeds ${MAX_JSONL_BYTES} byte parse limit`),
         };
      }
      const content = data.subarray(0, bytesRead);
      if (!isUtf8(content)) {
         return { lines: [], omitted: omittedNotice(displayPath, size, "manifest is not valid UTF-8") };
      }
      return { lines: content.toString("utf-8").split(/\r?\n/), omitted: null };
   } catch {
      return { lines: [], omitted: omittedNotice(displayPath, null, "manifest is missing or unreadable") };
   } finally {
      if (fd !== null) closeSync(fd);
   }
}

function buildTaskContext(projectRoot: string, taskDir: string, agentType?: AgentType): string {
   const parts: string[] = [];
   // Resolved once per call (not per referenced file) — avoids re-parsing
   // config.yaml for every jsonl row.
   const trustedRoots = resolveTrustedRoots(projectRoot);
   const limits = readContextInjectionLimits(projectRoot);
   const prefix = "<task-context>\nContext is bounded by .trellis/config.yaml. Files marked [truncated] or [omitted] remain authoritative on disk; use their required_read path before relying on missing detail.\n\n";
   const suffix = "\n</task-context>";
   const wrapperBytes = Buffer.byteLength(prefix + suffix, "utf-8");
   if (limits.max_total_bytes > 0 && limits.max_total_bytes < wrapperBytes) return "";
   const budget = new ContextBudget(limits.max_total_bytes, wrapperBytes);

   const appendCandidate = (primary: string | null, fallback: string | null = null): void => {
      const separator = parts.length > 0 ? "\n\n" : "";
      const output = budget.emitCandidate(
         primary === null ? null : separator + primary,
         fallback === null ? null : separator + fallback,
      );
      if (output !== null) parts.push(output);
   };

   // prd.md and info.md — always included
   const prdPath = join(taskDir, "prd.md");
   const relativePrdPath = displayProjectPath(projectRoot, prdPath, taskDir);
   if (existsSync(prdPath)) {
      const artifact = materialize(prdPath, relativePrdPath, "Requirements document", limits.max_artifact_bytes, "artifact");
      appendCandidate(artifact.block, artifact.notice);
   }
   const infoPath = join(taskDir, "info.md");
   const relativeInfoPath = displayProjectPath(projectRoot, infoPath, taskDir);
   if (existsSync(infoPath)) {
      const artifact = materialize(infoPath, relativeInfoPath, "Task information", limits.max_artifact_bytes, "artifact");
      appendCandidate(artifact.block, artifact.notice);
   }

   // Determine which jsonl files to read based on agent type
   const jsonlNames = taskContextJsonlNames(agentType);

   // A file may be referenced by both manifests. Use the resolved real path so
   // relative aliases and symlinked paths cannot consume the context budget twice.
   const includedPaths = new Set<string>();

   for (const jsonlName of jsonlNames) {
      const jsonlPath = join(taskDir, jsonlName);
      if (!existsSync(jsonlPath)) continue;

      const relativeJsonlPath = displayProjectPath(projectRoot, jsonlPath, taskDir);
      const manifest = readJsonlLines(jsonlPath, relativeJsonlPath);
      if (manifest.omitted) {
         appendCandidate(`## ${jsonlName}\n\n${manifest.omitted}`);
         continue;
      }

      const fileChunks: string[] = [];
      let sectionHeaderEmitted = false;
      for (const line of manifest.lines) {
         const trimmed = line.trim();
         if (!trimmed) continue;
         try {
            const row = JSON.parse(trimmed) as Record<string, unknown>;
            const file = typeof row.file === "string" ? row.file.trim() : "";
            if (!file) continue;
            const targetPath = resolveProjectFile(projectRoot, file, trustedRoots);
            if (!targetPath) continue;
            if (includedPaths.has(targetPath)) continue;
            includedPaths.add(targetPath);
            const materialized = materialize(targetPath, file, typeof row.reason === "string" ? row.reason : "-", limits.max_file_bytes, "file");
            const sectionPrefix = sectionHeaderEmitted
               ? "\n\n---\n\n"
               : `${parts.length > 0 ? "\n\n" : ""}## ${jsonlName}\n\n`;
            const output = budget.emitCandidate(
               materialized.block === null ? null : `${sectionPrefix}${materialized.block}`,
               `${sectionPrefix}${materialized.notice}`,
            );
            if (output !== null) {
               fileChunks.push(output);
               sectionHeaderEmitted = true;
            }
         } catch {
            // seed rows and malformed lines are non-fatal
         }
      }

      if (fileChunks.length > 0) parts.push(fileChunks.join(""));
   }

   if (parts.length === 0) return "";
   const context = `${prefix}${parts.join("")}${suffix}`;
   if (limits.max_total_bytes <= 0 || Buffer.byteLength(context, "utf-8") <= limits.max_total_bytes) return context;
   const suffixBytes = Buffer.byteLength(suffix, "utf-8");
   const bodyLimit = Math.max(0, limits.max_total_bytes - suffixBytes);
   const body = truncateUtf8(Buffer.from(`${prefix}${parts.join("")}`, "utf-8"), bodyLimit).toString("utf-8");
   return `${body}${suffix}`;
}

// ---------------------------------------------------------------------------
// Prompt injection config (escape hatch)
// ---------------------------------------------------------------------------

// Mirrors DEFAULT_PROMPT_INJECTION_SKIP_KEYWORD in inject-workflow-state.py:
// the skip keyword defaults to "no-trellis"; an explicit "" disables the
// escape hatch entirely.
const DEFAULT_PROMPT_INJECTION_SKIP_KEYWORD = "no-trellis";

// PyYAML-compatible resolution of scalars that parse as non-strings: null
// (empty, ~, null variants), bool (YAML 1.1 set), and numbers. Quoted scalars
// never reach this check and stay strings.
function isYamlNonStringScalar(raw: string): boolean {
   if (raw === "" || raw === "~" || /^(?:null|Null|NULL)$/.test(raw)) return true;
   if (/^(?:true|True|TRUE|false|False|FALSE|yes|Yes|YES|no|No|NO|on|On|ON|off|Off|OFF)$/.test(raw)) return true;
   // PyYAML int resolver: binary/octal/decimal/hex; leading-zero decimals are not ints.
   if (/^[-+]?(?:0[bB][01_]+|0[0-7_]+|0[xX][0-9a-fA-F_]+|[1-9][\d_]*|0)$/.test(raw)) return true;
   // PyYAML float resolver: requires a dot and a signed exponent ("1.5e+3",
   // not "1.5e3" — the latter stays a string in PyYAML).
   return /^[-+]?(?:\d[\d_]*\.[\d_]*|\.[\d_]+)(?:[eE][-+]\d+)?$/.test(raw) ||
      /^[-+]?\.(?:inf|Inf|INF)$/.test(raw) ||
      /^\.(?:nan|NaN|NAN)$/.test(raw);
}

function readPromptInjectionSkipKeyword(projectRoot: string): string {
   let config = "";
   try { config = readFileSync(join(projectRoot, ".trellis", "config.yaml"), "utf-8"); } catch { return DEFAULT_PROMPT_INJECTION_SKIP_KEYWORD; }

   let inSection = false;
   let sectionIndent = -1;
   for (const rawLine of config.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!inSection) {
         if (/^prompt_injection\s*:\s*(#.*)?$/.test(trimmed)) {
            inSection = true;
            sectionIndent = rawLine.length - rawLine.trimStart().length;
         }
         continue;
      }
      if (!trimmed || trimmed.startsWith("#")) continue;
      const indent = rawLine.length - rawLine.trimStart().length;
      if (indent <= sectionIndent) break;
      const match = trimmed.match(/^skip_keyword\s*:\s*(.*)$/);
      if (!match) continue;
      const rawValue = stripInlineComment(match[1]!).trim();
      const unquoted = unquoteYaml(rawValue);
      // Preserve YAML scalar typing, mirroring _resolve_skip_keyword's
      // isinstance(raw, str) check: a bare non-string scalar (bool/null/
      // number, including an empty value) falls back to the default, while
      // quoted scalars — including an explicit "" — stay strings.
      if (unquoted === rawValue && isYamlNonStringScalar(rawValue)) {
         return DEFAULT_PROMPT_INJECTION_SKIP_KEYWORD;
      }
      return unquoted.trim();
   }
   return DEFAULT_PROMPT_INJECTION_SKIP_KEYWORD;
}

// Mirrors prompt_has_skip_keyword() in inject-workflow-state.py: hyphen counts
// as a word char so "no-trellisx" / "xno-trellis" / "foo-no-trellis" don't
// match, but punctuation/whitespace boundaries do. Empty keyword never matches.
function shouldSkipWorkflowState(
   userInput: string,
   skipKeyword: string,
): boolean {
   if (!skipKeyword) return false;
   const escapedKeyword = skipKeyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
   const pattern = new RegExp(`(?<![\\w-])${escapedKeyword}(?![\\w-])`, "i");
   return pattern.test(userInput);
}

// ---------------------------------------------------------------------------
// Per-turn cache — prevents redundant workflow-state resolution within a
// single event cascade (input, before_agent_start, and context fire closely)
// ---------------------------------------------------------------------------

const SESSION_OVERVIEW_TEXT =
   "Trellis workflow system active. Use skills and agents as directed by the workflow state.";

function selectedWorkflow(root: string, taskDir: string | null): string {
   const dir = join(root, ".trellis");
   const read = (path: string): string => {
      try { return readFileSync(path, "utf-8"); } catch { return ""; }
   };
   let pinned: unknown;
   if (taskDir) {
      try { pinned = JSON.parse(read(join(taskDir, "task.json"))).workflow; } catch { }
   }
   const personal = read(join(dir, ".developer")).match(/^workflow=(.*)$/m)?.[1].trim();
   const team = read(join(dir, "config.yaml")).match(/^default_workflow:\s*(['"]?)([A-Za-z0-9_-]+)\1\s*(?:#.*)?$/m)?.[2];
   for (const id of [pinned, personal, team]) {
      if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) continue;
      const variant = join(dir, "workflows", `${id}.md`);
      if (existsSync(variant)) return variant;
   }
   return join(dir, "workflow.md");
}

class TurnContextCache {
   private key: string | null = null;
   private timestamp = 0;
   private workflowMsg = "";
   private skipThisTurn = false;
   private static readonly TTL_MS = 1500;

   // Called once per user turn (input event) with the skip decision for that
   // turn; invalidates the cache so every reader in the cascade
   // (before_agent_start, context) resolves the same turn state.
   beginTurn(skipThisTurn: boolean): void {
      this.skipThisTurn = skipThisTurn;
      this.key = null;
   }

   get(projectRoot: string, contextKey: string | null): { workflowMsg: string } {
      const now = Date.now();
      const cacheKey = `${projectRoot}:${contextKey ?? ""}`;
      if (
         this.key === cacheKey &&
         now - this.timestamp < TurnContextCache.TTL_MS
      ) {
         return { workflowMsg: this.workflowMsg };
      }

      const { status, taskDir } = resolveActiveTaskStatus(projectRoot, contextKey);

      const workflowPath = selectedWorkflow(projectRoot, taskDir);
      let workflowMd = "";
      try { workflowMd = readFileSync(workflowPath, "utf-8"); } catch { }

      let workflowBody = "";
      if (workflowMd) {
         const blocks = parseWorkflowStateBlocks(workflowMd);
         const inline = isInlineDispatch(projectRoot) && blocks.find((b) => b.status === `${status}-inline`);
         const activeBlock = inline || blocks.find((b) => b.status === status);
         if (activeBlock) {
            workflowBody = `[workflow-state:${activeBlock.status}]\n${activeBlock.content}\n[/workflow-state:${activeBlock.status}]`;
         }
      }
      if (!workflowBody) {
         workflowBody = "Refer to workflow.md for current step.";
      }

      // When skip keyword is present, skip workflow state injection this turn
      this.workflowMsg = this.skipThisTurn
         ? ""
         : `<workflow-state>\n${workflowBody}\n</workflow-state>\n\n<session-overview>\n${SESSION_OVERVIEW_TEXT}\n</session-overview>`;

      this.key = cacheKey;
      this.timestamp = now;
      return { workflowMsg: this.workflowMsg };
   }
}

// ---------------------------------------------------------------------------
// Workflow-state tag parsing
// ---------------------------------------------------------------------------

const WORKFLOW_STATE_RE =
   /\[workflow-state:([A-Za-z0-9_-]+)\]\s*\n([\s\S]*?)\n\s*\[\/workflow-state:\1\]/g;

interface WorkflowStateBlock {
   status: string;
   content: string;
}

function parseWorkflowStateBlocks(markdown: string): WorkflowStateBlock[] {
   const blocks: WorkflowStateBlock[] = [];
   for (const match of markdown.matchAll(WORKFLOW_STATE_RE)) {
      blocks.push({
         status: match[1],
         content: match[2].trim(),
      });
   }
   return blocks;
}

// ---------------------------------------------------------------------------
// Sub-agent detection
// ---------------------------------------------------------------------------

const TRELLIS_AGENTS = new Set(["trellis-implement", "trellis-check", "trellis-research"]);

function detectAgentType(): AgentType {
   const blocked = process.env.PI_BLOCKED_AGENT;
   if (blocked && TRELLIS_AGENTS.has(blocked)) {
      return blocked as AgentType;
   }
   return null;
}

// ---------------------------------------------------------------------------
// Sub-agent release gate
// ---------------------------------------------------------------------------

// The host task tool stays registered, so the decision is made on each call:
// a Trellis sub-agent runs only for a check on a task that has design.md, a
// batch of two or more independent tasks, or an explicit request in the
// user's latest message. Non-Trellis agents are left to the host.
const SUBAGENT_REQUEST_RE =
   /(?:^|请|帮我|需要|这次|可以|把\s*check\s*|[，。；！\n])\s*(?:使用|用|派发|派给|派|让|开|启动|调用|交给)\s*(?:一个|多个|两个)?\s*(?:子代理|子智能体|sub-?agents?|trellis_subagent|trellis-(?:implement|check|research))|(?:^|请|帮我|需要|这次)\s*并行(?:处理|执行|完成|跑|检查)|(?:^|[.!;\n]|\bplease)\s*(?:use|dispatch|spawn|delegate to)\s+(?:(?:a|an|the|two)\s+)?sub-?agents?\b/i;
const REVIEW_REQUEST_RE = /(?:^|请|帮我|需要|这次)\s*(?:安排|进行)?(?:一次)?\s*独立(?:审查|检查|审核|复核)|(?:^|[.!;\n]|\bplease)\s*(?:review independently|(?:(?:do|perform|request) an? )?independent review)\b/i;
const SUBAGENT_REFUSAL_RE =
   /(?:子代理|子智能体|独立(?:审查|检查|审核|复核)|并行|sub-?agents?|independent review)[^。！？.!?\n]{0,60}[?？]|(?:子代理|子智能体|独立审查|并行)\s*(?:不要|不用|禁止|别|[?？])|(?:不要|别|不用|不使用|不允许|不派|没让|没有让|又在|不需要|无需|不必|禁止|不许|不准|为什么|怎么|为何)[^。！？\n]{0,24}(?:子代理|子智能体|sub-?agents?|trellis[_-]|并行|独立(?:审查|检查|审核|复核))|(?:子代理|子智能体|sub-?agents?)\s*(?:有什么|是什么|有何|干什么)|\b(?:do not|did not|didn['’]?t|don['’]?t|never|no|without|why)\b[^.\n]{0,40}\b(?:sub-?agents?|parallel|independent(?:ly)?)\b/i;
const SUBAGENT_NOT_RELEASED =
   "Trellis did not release a sub-agent for this call. Sub-agents are released only for: " +
   "(1) one automatic trellis-check on an in_progress task with design.md, " +
   "(2) a batch of two or more independent tasks, " +
   "(3) an explicit request in the user's latest message.\n\n" +
   "Do this work in the main session instead. For a check, review the changes yourself " +
   "and label the result 「自检」 (self-check).";

function userRequestsSubagent(text?: string): boolean {
   if (!text) return false;
   return SUBAGENT_REQUEST_RE.test(text) && !SUBAGENT_REFUSAL_RE.test(text);
}

function trellisAgentName(agent: unknown): string | null {
   if (typeof agent !== "string") return null;
   const name = agent.trim();
   const full = name.startsWith("trellis-") ? name : `trellis-${name}`;
   return TRELLIS_AGENTS.has(full) ? full : null;
}

function taskToolAgents(input: unknown): unknown[] {
   if (!input || typeof input !== "object") return [];
   const params = input as { agent?: unknown; tasks?: unknown };
   if (Array.isArray(params.tasks))
      return params.tasks.map((t) => (t && typeof t === "object" ? (t as { agent?: unknown }).agent : undefined));
   return [params.agent];
}

function isInlineDispatch(root: string): boolean {
   const file = join(root, ".trellis", "config.yaml");
   if (!existsSync(file)) return false;
   try {
      const line = readFileSync(file, "utf8").split(/\r?\n/).find((s) => /^dispatch_mode\s*:/.test(s));
      if (!line) return false;
      const value = unquoteYaml(stripInlineComment(line.slice(line.indexOf(":") + 1)).trim()).trim().toLowerCase();
      return value !== "auto" && value !== "sub-agent";
   } catch {
      return true;
   }
}

// Atomic across OMP, Pi and Claude processes sharing this task.
function claimDesignCheck(root: string, dir: string): boolean {
   try {
      if (!statSync(join(dir, "design.md")).isFile()) return false;
      const id = hashValue(relative(root, dir).replace(/\\/g, "/"));
      mkdirSync(join(root, ".trellis", ".runtime", `design-check-${id}`));
      return true;
   } catch {
      return false;
   }
}

function subagentBlockReason(
   projectRoot: string,
   contextKey: string | null,
   input: unknown,
   lastPrompt?: string,
): string | null {
   const agents = taskToolAgents(input).map(trellisAgentName);
   if (!agents.length) return SUBAGENT_NOT_RELEASED;
   if (isInlineDispatch(projectRoot) || SUBAGENT_REFUSAL_RE.test(lastPrompt ?? "")) return SUBAGENT_NOT_RELEASED;
   if (agents.length >= 2) {
      if (agents.length > 3) {
         const match = lastPrompt?.normalize("NFKC").match(/(?:请|使用|启动|派发|用|开|\b(?:use|launch|spawn)\s+)[ \t]*([1-9]\d*|[四五六])\s*(?:个\s*子代理|sub-?agents?\b)/i);
         if (!match || (Number(match[1]) || "四五六".indexOf(match[1]) + 4) !== agents.length) return SUBAGENT_NOT_RELEASED;
      }
      const { tasks } = input as { tasks: { task?: unknown }[] };
      const labels = tasks.map((t) => typeof t?.task === "string" ? t.task.normalize("NFKC").replace(/^\s*(?:任务|task\s*)[一二三四五六七八九十\d]+\s*:\s*/i, "").replace(/[。.!！?？,，;；\s]+$/u, "").trim().replace(/\s+/g, " ") : "");
      if (labels.some(s => !s || /(?:根据|依赖|等|基于|接着|使用).{0,12}(?:上[一个步项]|前一|第[一二\d]+[步项]|任务\s*[A-Z\d])|\b(?:previous|preceding) (?:task|step|result|output)\b/i.test(s))) return SUBAGENT_NOT_RELEASED;
      return new Set(labels).size === tasks.length ? null : SUBAGENT_NOT_RELEASED;
   }
   if (userRequestsSubagent(lastPrompt) && (agents[0] === "trellis-check" || SUBAGENT_REQUEST_RE.test(lastPrompt ?? ""))) return null;
   if (agents[0] === "trellis-check") {
      if (REVIEW_REQUEST_RE.test(lastPrompt ?? "")) return null;
      const { taskDir, status } = resolveActiveTaskStatus(projectRoot, contextKey);
      const args = input as { task?: unknown; tasks?: { task?: unknown }[] };
      const text = args.tasks?.[0]?.task ?? args.task;
      const [active, phase] = typeof text === "string" ? text.split(/\r?\n/, 2) : [];
      if (taskDir && status === "in_progress" && phase === "Final trellis-check" &&
         active === `Active task: ${relative(projectRoot, taskDir).split("\\").join("/")}` &&
         claimDesignCheck(projectRoot, taskDir)) return null;
   }
   return SUBAGENT_NOT_RELEASED;
}

interface TaskContextCache {
   projectRoot: string;
   taskDir: string;
   agentType: AgentType;
   signature: string;
   content: string;
}

// ---------------------------------------------------------------------------
// Extension entry point
// ---------------------------------------------------------------------------

export default function(pi: ExtensionAPI): void {
   let projectRoot: string | null = null;
   const turnCache = new TurnContextCache();
   const agentType = detectAgentType();
   const isSubAgent = agentType !== null;
   let taskContextCache: TaskContextCache | null = null;

   // Tracks compaction boundaries — context handler skips scanning when no
   // compaction has occurred since last injection.
   let lastCompactionTs = 0;
   let lastInjectionTs = 0;
   let lateTask: { key: string; index: number; timestamp: number } | undefined;
   // Latest user input per context key, read by the sub-agent release gate.
   const lastUserPrompt = new Map<string, string>();

   const rememberContextKey = (ctx?: { sessionManager?: { getSessionId?: () => string | undefined; getSessionFile?: () => string | undefined } }): string | null => {
      const key = deriveContextKey(ctx);
      if (!key) return null;
      return key;
   };

   const getTaskContext = (taskDir: string, root: string): string => {
      const signature = taskContextSignature(root, taskDir, agentType);
      if (taskContextCache?.projectRoot === root && taskContextCache.taskDir === taskDir && taskContextCache.agentType === agentType && taskContextCache.signature === signature) {
         return taskContextCache.content;
      }
      const content = buildTaskContext(root, taskDir, agentType);
      taskContextCache = { projectRoot: root, taskDir, agentType, signature, content };
      return content;
   };

   pi.on("session_start", async (_event, ctx) => {
      lateTask = undefined;
      projectRoot = findProjectRoot(ctx.cwd);
      const contextKey = rememberContextKey(ctx);

      if (!projectRoot) return;

      if (isSubAgent) {
         // Sub-agent: inject precise task context once
         const { taskDir } = resolveActiveTaskStatus(projectRoot, contextKey);
         if (taskDir) {
            const taskContext = getTaskContext(taskDir, projectRoot);
            if (taskContext) {
               await pi.sendMessage({
                  customType: "trellis-task-context",
                  content: taskContext,
                  display: false,
               });
            }
         }
      } else {
         // Main session: inject session context (global map) + task context
         const sessionContext = buildSessionContext(projectRoot, contextKey);
         if (sessionContext) {
            await pi.sendMessage({
               customType: "trellis-session-context",
               content: sessionContext,
               display: false,
            });
         }

         const { taskDir } = resolveActiveTaskStatus(projectRoot, contextKey);
         if (taskDir) {
            const taskContext = getTaskContext(taskDir, projectRoot);
            if (taskContext) {
               await pi.sendMessage({
                  customType: "trellis-task-context",
                  content: taskContext,
                  display: false,
               });
            }
         }

         ctx.ui.notify("Trellis workflow system available", "info");
      }
   });

   async function specContext(root: string, key: string | null, event: Record<string, unknown>) {
      const script = join(root, ".omp/extensions/trellis/hooks/inject-spec-context.py");
      if (!key || !existsSync(script)) return;
      let launcher;
      try {
         if (typeof __dirname === "string" && resolve(__dirname) === dirname(dirname(script)))
            launcher = require("../../../.trellis/scripts/python.cjs");
      } catch { /* Older launchers and ESM-only hosts use the subprocess. */ }
      const payload = { cwd: root, session_id: key, ...event };
      const env = { ...process.env, TRELLIS_CONTEXT_ID: key };
      const result = launcher?.runSpec?.(script, payload, 10000, env) ?? spawnSync("node", [join(root, ".trellis/scripts/python.cjs"), script], {
         cwd: root, encoding: "utf8", timeout: 10000, windowsHide: true,
         input: JSON.stringify(payload), env,
      });
      if (result.status !== 0 || !result.stdout.trim()) return;
      try {
         const out = JSON.parse(result.stdout).hookSpecificOutput;
         const read = event.tool_name === "Read";
         if ((read || out?.permissionDecision === "deny") && typeof out?.additionalContext === "string" && out.additionalContext.trim()) {
            try {
               await pi.sendMessage({ customType: "trellis-spec-context", content: out.additionalContext, display: false });
               if (read) return;
               return { block: true, reason: "Apply the supplied project rules, then retry." };
            } catch {
               return { block: true, reason: "Read the matching .trellis/spec rules for this path, then retry." };
            }
         }
      } catch { /* A malformed hook response must not block edits. */ }
   }

   pi.on("session_before_compact", async (_event, ctx) => {
      const root = projectRoot ?? findProjectRoot(ctx?.cwd ?? process.cwd());
      if (root) await specContext(root, rememberContextKey(ctx), { hook_event_name: "SessionStart", source: "compact" });
      lastCompactionTs = Date.now();
      lateTask = undefined;
   });

   pi.on("before_agent_start", async (_event, ctx) => {
      if (!projectRoot) {
         projectRoot = findProjectRoot(ctx.cwd);
      }
      if (!projectRoot) return;
      const contextKey = rememberContextKey(ctx);

      // Persistent injection: workflow state for this turn
      const cached = turnCache.get(projectRoot, contextKey);
      lastInjectionTs = Date.now();

      // Skip turn: inject nothing (escape hatch)
      if (!cached.workflowMsg) return;

      return {
         message: {
            customType: "trellis-workflow-state",
            content: cached.workflowMsg,
            display: false,
         },
      };
   });

   // context fires before EVERY LLM API call (including tool-use continuations
   // and post-compaction agent.continue() paths). Acts as a safety net when
   // before_agent_start's persisted message was removed by compaction.
   pi.on("context", async (event, ctx) => {
      if (!projectRoot) return;
      const contextKey = rememberContextKey(ctx);

      const messages = event.messages as { role?: string; customType?: string; content?: string }[];
      const { taskDir } = resolveActiveTaskStatus(projectRoot, contextKey);
      const currentTaskContext = taskDir ? getTaskContext(taskDir, projectRoot) : "";
      const taskContextIndexes = messages
         .map((message, index) => message.customType === "trellis-task-context" ? index : -1)
         .filter((index) => index >= 0);
      const existingTaskContext = taskContextIndexes.length > 0
         ? messages[taskContextIndexes[0]]?.content ?? ""
         : "";
      const taskContextChanged = existingTaskContext !== currentTaskContext || taskContextIndexes.length > 1;
      let projectedMessages = messages;
      if (!currentTaskContext || taskContextIndexes.length) lateTask = undefined;
      if (taskContextChanged) {
         const replacement = currentTaskContext
            ? { role: "custom" as const, customType: "trellis-task-context", content: currentTaskContext, display: false, timestamp: Date.now() }
            : null;
         let replaced = false;
         projectedMessages = messages.flatMap((message) => {
            if (message.customType !== "trellis-task-context") return [message];
            if (replaced || !replacement) return [];
            replaced = true;
            return [replacement];
         });
         if (replacement && !replaced) {
            // Project late-bound context at a stable boundary as history grows (#595).
            const key = JSON.stringify([contextKey, taskDir]);
            if (lateTask?.key !== key || lateTask.index > projectedMessages.length) {
               lateTask = { key, index: projectedMessages.length, timestamp: replacement.timestamp };
            }
            replacement.timestamp = lateTask.timestamp;
            projectedMessages.splice(lateTask.index, 0, replacement);
         }
      }

      // Resolve the turn state before the fast path: a skip turn must still
      // run breadcrumb cleanup even when nothing else changed.
      const cached = turnCache.get(projectRoot, contextKey);
      const skipping = !cached.workflowMsg;

      // Fast path: no task change, no compaction, not skipping — all persisted context is current.
      if (!taskContextChanged && !skipping && lastInjectionTs > lastCompactionTs) return;

      if (skipping) {
         // Skip turn (escape hatch): drop any persisted breadcrumb from an
         // earlier turn so the skip actually takes effect.
         const withoutBreadcrumb = projectedMessages.filter(
            (message) => !(message.role === "custom" && message.customType === "trellis-workflow-state"),
         );
         if (withoutBreadcrumb.length === projectedMessages.length && !taskContextChanged) return;
         lastInjectionTs = Date.now();
         return { messages: withoutBreadcrumb };
      }

      // Post-compaction: reverse-scan to confirm absence before injecting
      for (let i = projectedMessages.length - 1; i >= 0; i--) {
         if (projectedMessages[i].role === "custom" && projectedMessages[i].customType === "trellis-workflow-state") {
            lastInjectionTs = Date.now();
            return taskContextChanged ? { messages: projectedMessages } : undefined;
         }
      }

      lastInjectionTs = Date.now();
      return {
         messages: [
            ...projectedMessages,
            {
               role: "custom" as const,
               customType: "trellis-workflow-state",
               content: cached.workflowMsg,
               display: false,
               timestamp: Date.now(),
            },
         ],
      };
   });

   // OMP passes Bash event.input through to the tool execution parameters, so
   // inject the session key through the shell-agnostic env field. An explicit
   // per-call value wins over the derived key.
   pi.on("tool_result", async (event, ctx) => {
      if (event.toolName !== "read" || event.isError || !pi.sendMessage) return;
      const file = event.input?.path;
      if (typeof file !== "string" || !file.trim()) return;
      const root = projectRoot ?? findProjectRoot(ctx?.cwd ?? process.cwd());
      if (root) await specContext(root, rememberContextKey(ctx), {
         hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { file_path: file },
      });
   });

   pi.on("tool_call", (event, ctx) => {
      if (event.toolName === "edit" || event.toolName === "write") {
         const file = (event.input as { path?: unknown })?.path;
         if (typeof file !== "string" || !file.trim()) return;
         const root = projectRoot ?? findProjectRoot(ctx?.cwd ?? process.cwd());
         if (root) return specContext(root, rememberContextKey(ctx), {
            hook_event_name: "PreToolUse", tool_name: event.toolName === "edit" ? "Edit" : "Write",
            tool_input: { file_path: file },
         });
         return;
      }
      if (event.toolName === "task" && !isSubAgent) {
         const root = projectRoot ?? findProjectRoot((ctx as { cwd?: string } | undefined)?.cwd ?? process.cwd());
         if (!root) return;
         const key = rememberContextKey(ctx);
         const reason = subagentBlockReason(root, key, event.input, lastUserPrompt.get(key ?? "default"));
         return reason ? { block: true, reason } : undefined;
      }
      if (event.toolName !== "bash") return;
      const contextKey = rememberContextKey(ctx);
      if (!contextKey) return;
      const input = event.input as { env?: Record<string, string> };
      input.env = {
         TRELLIS_CONTEXT_ID: contextKey,
         ...input.env,
      };
   });

   pi.on("input", async (event, ctx) => {
      if (typeof event.text === "string")
         lastUserPrompt.set(rememberContextKey(ctx) ?? "default", event.text);
      if (!projectRoot) {
         projectRoot = findProjectRoot(ctx.cwd);
      }
      // Resolve projectRoot on first input if session_start missed it
      if (!projectRoot) return;
      const contextKey = rememberContextKey(ctx);

      // Check if this turn should skip workflow state injection
      const skipKeyword = readPromptInjectionSkipKeyword(projectRoot);
      const skipThisTurn = shouldSkipWorkflowState(event.text ?? "", skipKeyword);

      // Record the turn's skip decision and pre-warm the cache so
      // before_agent_start and context can use it
      turnCache.beginTurn(skipThisTurn);
      turnCache.get(projectRoot, contextKey);
   });
}
