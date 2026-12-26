import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { writeFileAtomic } from "./atomic-write.js";

export const digest = (data: Buffer | string): string =>
  createHash("sha256").update(data).digest("hex");
export const fold = (key: string): string => key.normalize("NFC").toLowerCase();
export function segment(name: string): void {
  if (
    !name ||
    /[<>:"/\\|?*]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ||
    Array.from(name).some((c) => c.charCodeAt(0) < 32)
  )
    throw new Error(`Unsafe path: ${name}`);
}
export function safePath(file: string): void {
  const abs = path.resolve(file);
  let current = path.parse(abs).root;
  for (const part of abs
    .slice(current.length)
    .split(path.sep)
    .filter(Boolean)) {
    segment(part);
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (
      stat.isSymbolicLink() ||
      (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))
    )
      throw new Error(`Unsupported link or special file: ${current}`);
  }
}
const task =
  /^tasks\/(archive\/\d{4}-\d{2}\/)?[^/.][^/]*\/(task\.json|prd\.md|design\.md|implement\.md|implement\.jsonl|check\.jsonl)$/;
export function selected(key: string): boolean {
  return (
    !key.split("/").some((s) => s.startsWith(".")) &&
    (/^(config\.yaml|workflow\.md)$/.test(key) ||
      /^(spec|workflows)\/.+\.md$/.test(key) ||
      /^workspace\/([^/]+\/)?(index|journal-\d+)\.md$/.test(key) ||
      task.test(key))
  );
}
const sensitive =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|npm_|sk-)[\w-]{24,}|(?:password|passwd|secret|token|cookie|api[_-]?key)["']?\s*[:=]\s*["']?[\w./+=-]{8,}|bearer\s+[\w.-]{12,}|https?:\/\/[^/\s]+:[^/\s]+@|\w+@\w+\.\w+|[a-z]:[\\/]users[\\/]|\/home\/[^/\s]+\//i;
export type Files = Map<string, Buffer>;
export function scan(dir: string): Files {
  safePath(dir);
  const files: Files = new Map();
  const names = new Set<string>();
  function walk(folder: string, prefix: string): void {
    for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
      const key = prefix + item.name;
      if (
        item.name.startsWith(".") ||
        (!prefix &&
          ![
            "config.yaml",
            "workflow.md",
            "spec",
            "workflows",
            "tasks",
            "workspace",
          ].includes(key))
      )
        continue;
      if (item.isSymbolicLink()) throw new Error(`Unsupported link: ${key}`);
      if (item.isDirectory()) {
        if (
          prefix.startsWith("tasks/") &&
          !/^tasks\/(archive(\/\d{4}-\d{2}(\/[^/]+)?)?|[^/]+)$/.test(key)
        )
          continue;
        segment(item.name);
        walk(path.join(folder, item.name), key + "/");
        continue;
      }
      if (!selected(key)) continue;
      segment(item.name);
      if (names.has(fold(key))) throw new Error(`Case conflict: ${key}`);
      names.add(fold(key));
      const file = path.join(folder, item.name);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1048576)
        throw new Error(`Unsupported file: ${key}`);
      files.set(key, fs.readFileSync(file));
    }
  }
  if (fs.existsSync(dir)) walk(dir, "");
  return files;
}
export function validateContent(files: Files): void {
  for (const [key, data] of files) {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    } catch {
      throw new Error(`Invalid UTF-8: ${key}`);
    }
    if (data.includes(0) || sensitive.test(text))
      throw new Error(`Sensitive or binary content: ${key}`);
  }
}
export function hashes(files: Files): Record<string, string> {
  return Object.fromEntries(
    Array.from(files, ([key, value]) => [key, digest(value)]),
  );
}
export interface Change {
  key: string;
  before: string | null;
  after: string | null;
}
function readCurrent(file: string): string | null {
  safePath(file);
  return fs.existsSync(file) ? fs.readFileSync(file).toString("base64") : null;
}
function apply(
  dir: string,
  change: Change,
  undo = false,
  written?: () => void,
): void {
  const { key, before, after } = change;
  if (!selected(key)) throw new Error("Invalid transaction path");
  key.split("/").forEach(segment);
  const file = path.join(dir, key);
  const current = readCurrent(file);
  const next = undo ? before : after;
  if (undo && current === before) return;
  if (current !== (undo ? after : before))
    throw new Error(`Concurrent change: ${key}`);
  if (next === null) fs.unlinkSync(file);
  else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    safePath(file);
    writeFileAtomic(file, Buffer.from(next, "base64"));
  }
  written?.();
  if (readCurrent(file) !== next)
    throw new Error(`Verification failed: ${key}`);
}
interface Progress {
  receipts: string[];
  commit?: string;
}

function identity(file: string): string {
  safePath(file);
  const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
  return stat
    ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}:${stat.ctimeNs}`
    : "absent";
}

function rollback(dir: string, changes: Change[], receipts: string[]): void {
  const owned = changes.filter(({ key, before, after }, i) => {
    if (!selected(key)) throw new Error("Invalid transaction path");
    key.split("/").forEach(segment);
    const file = path.join(dir, key);
    const current = readCurrent(file);
    if (current === before) return false;
    if (current !== after || receipts[i] !== identity(file))
      throw new Error(
        `Cannot confirm ownership: ${key}. Preserve the journal and reconcile manually.`,
      );
    return true;
  });
  for (const change of owned.reverse()) apply(dir, change, true);
}

export function recoverTransaction(
  dir: string,
  journal: string,
  registry: string,
): void {
  if (!fs.existsSync(journal)) return;
  const pending = JSON.parse(fs.readFileSync(journal, "utf8")) as {
    version?: number;
    dir?: string;
    target?: string;
    changes: Change[];
  };
  const { version, changes } = pending;
  const expectedDir = version === 2 ? pending.target : pending.dir;
  const sameDir =
    process.platform === "win32"
      ? expectedDir?.toLowerCase() === dir.toLowerCase()
      : expectedDir === dir;
  if (!sameDir) throw new Error("Different transaction target");
  const progress = journal + ".progress";
  safePath(progress);
  if (version === 2) {
    const state = JSON.parse(fs.readFileSync(progress, "utf8")) as Progress;
    if (
      !Array.isArray(state.receipts) ||
      state.receipts.length > changes.length
    )
      throw new Error("Invalid transaction progress");
    // Registry replacement is the sync commit point. Restore commits on verification.
    if (
      state.commit !== "verified" &&
      (!state.commit || digest(fs.readFileSync(registry)) !== state.commit)
    )
      rollback(dir, changes, state.receipts);
  } else {
    if (version !== undefined && version !== 1)
      throw new Error("Unknown transaction version");
    // Old cursors were advanced before writes, so they cannot prove ownership.
    const count =
      version === 1
        ? Number(fs.readFileSync(progress, "utf8") || NaN)
        : changes.length;
    if (!Number.isSafeInteger(count) || count < 0 || count > changes.length)
      throw new Error("Invalid transaction progress");
    rollback(dir, changes.slice(0, count), []);
  }
  fs.unlinkSync(journal);
  if (version !== undefined) fs.unlinkSync(progress);
}
export function transact(
  dir: string,
  changes: Change[],
  journal: string,
  registry: string,
  finish: () => string | undefined,
): void {
  if (!changes.length) {
    const data = finish();
    if (data) writeFileAtomic(registry, data);
    return;
  }
  const progress = journal + ".progress";
  safePath(progress);
  const state: Progress = { receipts: [] };
  const checkpoint = (): void =>
    writeFileAtomic(progress, JSON.stringify(state));
  checkpoint();
  // Omit legacy 'dir' so older clients cannot treat v2 as a completed batch.
  writeFileAtomic(
    journal,
    JSON.stringify({ target: dir, changes, version: 2 }),
  );
  let unreceiptedWrite = false;
  try {
    for (const change of changes) {
      apply(dir, change, false, () => {
        unreceiptedWrite = true;
        state.receipts.push(identity(path.join(dir, change.key)));
        unreceiptedWrite = false;
      });
      checkpoint();
    }
    const data = finish();
    state.commit = data ? digest(data) : "verified";
    checkpoint();
    if (data) writeFileAtomic(registry, data);
  } catch (error) {
    // If a write occurred without a recorded receipt, preserve the journal
    // so --recover can reconcile instead of silently dropping recovery state.
    if (unreceiptedWrite) {
      throw error;
    }
    rollback(dir, changes.slice(0, state.receipts.length), state.receipts);
    fs.unlinkSync(journal);
    fs.unlinkSync(progress);
    throw error;
  }
  fs.unlinkSync(journal);
  fs.unlinkSync(progress);
}
