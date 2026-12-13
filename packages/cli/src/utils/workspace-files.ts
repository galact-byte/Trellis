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
export function rollback(dir: string, changes: Change[]): void {
  for (const change of [...changes].reverse()) apply(dir, change, true);
}
export function transact(
  dir: string,
  changes: Change[],
  journal: string,
  finish: () => void,
): void {
  if (!changes.length) {
    finish();
    return;
  }
  const progress = journal + ".progress";
  safePath(progress);
  // Keep one backup and advance a small cursor rather than rewriting the batch.
  writeFileAtomic(progress, "0");
  writeFileAtomic(journal, JSON.stringify({ dir, changes, version: 1 }));
  const completed: Change[] = [];
  try {
    for (const change of changes) {
      writeFileAtomic(progress, String(completed.length + 1));
      apply(dir, change, false, () => completed.push(change));
    }
    finish();
  } catch (error) {
    writeFileAtomic(progress, String(completed.length));
    rollback(dir, completed);
    fs.unlinkSync(journal);
    fs.unlinkSync(progress);
    throw error;
  }
  fs.unlinkSync(journal);
  fs.unlinkSync(progress);
}
