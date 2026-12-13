import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { writeFileAtomic } from "../utils/atomic-write.js";
import {
  fold,
  hashes,
  rollback,
  safePath,
  scan,
  segment,
  transact,
  validateContent,
  type Change,
  type Files,
} from "../utils/workspace-files.js";

interface Binding {
  project: string;
  mode: "external" | "local";
  mirror?: string;
  base: Record<string, string>;
  excluded: string[];
}
interface Options {
  project?: string;
  root?: string;
  name?: string;
  mode?: string;
  apply?: boolean;
  recover?: boolean;
  exclude?: string[];
  include?: string[];
}
interface Result {
  mode: string;
  projects?: { project: string; mode: string; mirror?: string }[];
  writes: string[];
  moves: string[];
  excluded: string[];
  conflicts: string[];
}
function empty(mode: string): Result {
  return { mode, writes: [], moves: [], excluded: [], conflicts: [] };
}
function location(project: string, options: Options): string {
  const { root, name } = options;
  if (!root || !name || name.startsWith("."))
    throw new Error("Specify --root <local directory> and --name <project id>");
  segment(name);
  const dest = path.resolve(root, name);
  safePath(dest);
  for (const base of [project, path.join(os.homedir(), ".trellis")]) {
    const a = fold(base + path.sep),
      b = fold(dest + path.sep);
    if (a.startsWith(b) || b.startsWith(a))
      throw new Error("Workspace paths overlap");
  }
  return dest;
}
export function validateMode(project: string, options: Options): void {
  if (options.mode === "external") {
    location(project, options);
    return;
  }
  if (
    !["project", "local"].includes(options.mode ?? "") ||
    options.name ||
    options.root ||
    options.exclude
  )
    throw new Error(
      "Choose --mode project, local or external; snapshot options require external",
    );
}
function archiveKey(
  key: string,
  source: Files,
  target: Files,
): string | undefined {
  const match = /^tasks\/([^/]+)\/([^/]+)$/.exec(key);
  if (!match) return;
  const [, name, file] = match;
  const original = target.get(`tasks/${name}/task.json`);
  if (!original || source.has(`tasks/${name}/task.json`)) return;
  const candidates = [...source.keys()].filter(
    (k) =>
      /^tasks\/archive\/\d{4}-\d{2}\/[^/]+\/task\.json$/.test(k) &&
      k.endsWith(`/${name}/task.json`),
  );
  if (candidates.length !== 1) return;
  const id = (x: Buffer): unknown => {
    try {
      return (JSON.parse(x.toString("utf8")) as { id?: unknown }).id;
    } catch {
      return undefined;
    }
  };
  const old = id(original);
  const archived = source.get(candidates[0]);
  if (!archived || typeof old !== "string" || !old || id(archived) !== old)
    return;
  return candidates[0].slice(0, -9) + file;
}
function filter(source: Files, excluded: string[]): Files {
  for (const key of excluded) source.delete(key);
  return source;
}
function plan(
  source: Files,
  target: Files,
  binding: Binding,
  restore: boolean,
): Result {
  const result = empty(binding.mode);
  result.excluded = [...binding.excluded];
  for (const key of binding.excluded) {
    const moved = archiveKey(key, source, target);
    if (moved) result.excluded.push(moved);
    // A whole task may have been omitted from the old snapshot, including its id.
    if (/^tasks\/[^/]+\/[^/]+$/.test(key))
      for (const candidate of source.keys()) {
        if (
          candidate.replace(/^tasks\/archive\/\d{4}-\d{2}\//, "tasks/") ===
            key &&
          candidate !== key
        )
          result.excluded.push(candidate);
      }
  }
  result.excluded = [...new Set(result.excluded)];
  filter(source, result.excluded);
  validateContent(source);
  validateContent(target);
  if (!source.has("config.yaml")) throw new Error("Source missing config.yaml");
  const src = hashes(source),
    dst = hashes(target);
  const names = new Set<string>();
  for (const key of new Set([
    ...source.keys(),
    ...target.keys(),
    ...Object.keys(binding.base),
  ])) {
    if (names.has(fold(key))) throw new Error(`Case conflict: ${key}`);
    names.add(fold(key));
    if (src[key] && src[key] === dst[key]) continue;
    if (!src[key]) {
      if (restore) continue;
      const moved = archiveKey(key, source, target);
      if (
        moved &&
        src[moved] &&
        !dst[moved] &&
        dst[key] &&
        binding.base[key] === dst[key]
      )
        result.moves.push(key);
      else result.conflicts.push(key);
    } else if (!dst[key] && !binding.base[key]) result.writes.push(key);
    else if (!restore && dst[key] && binding.base[key] === dst[key])
      result.writes.push(key);
    else result.conflicts.push(key);
  }
  return result;
}
function locked<T>(
  dir: string,
  recover: boolean,
  action: (journal: string) => T,
): T {
  safePath(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = path.join(dir, "workspace.lock"),
    journal = path.join(dir, "workspace.pending.json");
  safePath(lock);
  safePath(journal);
  if (recover && fs.existsSync(lock)) {
    const pid = Number(fs.readFileSync(lock, "utf8"));
    if (!Number.isSafeInteger(pid) || pid < 1) throw new Error("Invalid lock");
    try {
      process.kill(pid, 0);
      throw new Error("Workspace operation still running");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
    }
    fs.unlinkSync(lock);
  }
  fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
  try {
    if (!recover && fs.existsSync(journal))
      throw new Error(
        "Interrupted transaction; inspect workspace.pending.json before --recover",
      );
    return action(journal);
  } finally {
    fs.unlinkSync(lock);
  }
}
export function workspace(command: string, options: Options = {}): Result {
  const dir = path.join(os.homedir(), ".trellis");
  const registry = path.join(dir, "workspaces.json");
  safePath(registry);
  const project = path.resolve(options.project ?? process.cwd());
  const local = path.join(project, ".trellis");
  safePath(local);
  const run = (journal?: string): Result => {
    if (
      !journal &&
      command !== "list" &&
      fs.existsSync(path.join(dir, "workspace.pending.json"))
    )
      throw new Error(
        "Interrupted transaction; inspect workspace.pending.json before --recover",
      );
    const bindings: Binding[] = fs.existsSync(registry)
      ? (JSON.parse(fs.readFileSync(registry, "utf8")) as Binding[])
      : [];
    if (!Array.isArray(bindings)) throw new Error("Invalid workspace registry");
    const existing = bindings.find((b) => fold(b.project) === fold(project));
    const others = bindings.filter((b) => b !== existing);
    function checkOverlap(mirror: string, restoring = false): void {
      const overlaps = (a: string, b: string): boolean =>
        [a, b].some((p, i) =>
          fold(p + path.sep).startsWith(fold((i ? a : b) + path.sep)),
        );
      for (const b of bindings) {
        if (
          overlaps(b.project, mirror) ||
          (b.mirror &&
            (overlaps(project, b.mirror) ||
              (overlaps(mirror, b.mirror) &&
                !(restoring && mirror === b.mirror))))
        )
          throw new Error("Workspace already bound or overlapping");
      }
    }
    const save = (binding?: Binding): void => {
      const list = binding ? [...others, binding] : others;
      if (!isDeepStrictEqual(list, bindings))
        writeFileAtomic(registry, JSON.stringify(list, null, 2) + "\n");
    };
    if (command === "list")
      return {
        ...empty("list"),
        projects: bindings.map(({ project, mode, mirror }) => ({
          project,
          mode,
          mirror,
        })),
      };
    if (command === "init") {
      validateMode(project, options);
      if (!fs.existsSync(path.join(local, "config.yaml")))
        throw new Error("Run trellis init first");
      if (options.mode === "project") {
        save();
        return empty("project");
      }
      if (!["local", "external"].includes(options.mode ?? ""))
        throw new Error("Choose --mode project, local or external");
      for (const file of [
        "common/config.py",
        "common/task_store.py",
        "add_session.py",
      ]) {
        const script = path.join(local, "scripts", file);
        safePath(script);
        if (
          !fs.existsSync(script) ||
          !fs.readFileSync(script, "utf8").includes("skip_workspace_commit(")
        )
          throw new Error("Update Trellis scripts before binding");
      }
      const next: Binding = {
        project,
        mode: options.mode === "local" ? "local" : "external",
        base: {},
        excluded: [],
      };
      if (next.mode === "external") {
        const mirror = location(project, options);
        next.mirror = mirror;
        checkOverlap(mirror);
        if (existing?.mirror === mirror)
          throw new Error("Already bound; use workspace status");
        const src = scan(local),
          dst = scan(mirror);
        const current = hashes(src),
          saved = hashes(dst);
        next.excluded = [
          ...new Set([
            ...(options.exclude ?? []),
            ...(dst.size ? [...src.keys()].filter((k) => !dst.has(k)) : []),
          ]),
        ];
        for (const key of next.excluded)
          if (!src.has(key) || dst.has(key))
            throw new Error(`Invalid exclusion: ${key}`);
        for (const key of dst.keys())
          if (current[key] === saved[key]) next.base[key] = saved[key];
        const preview = plan(src, dst, next, false);
        save(next);
        return preview;
      }
      save(next);
      return empty(next.mode);
    }
    if (command === "status" && !existing?.mirror)
      return empty(existing?.mode ?? "project");
    const restore = command === "restore";
    if (!restore && command !== "sync" && command !== "status")
      throw new Error("Unknown workspace command");
    const mirror = restore ? location(project, options) : existing?.mirror;
    if (!mirror) throw new Error("No external workspace bound");
    if (restore) checkOverlap(mirror, true);
    else if (
      !path.isAbsolute(mirror) ||
      location(project, {
        root: path.dirname(mirror),
        name: path.basename(mirror),
      }) !== mirror
    )
      throw new Error("Invalid workspace target");
    const targetDir = restore ? local : mirror,
      srcDir = restore ? mirror : local;
    if (options.recover && journal) {
      if (fs.existsSync(journal)) {
        const pending = JSON.parse(fs.readFileSync(journal, "utf8")) as {
          dir: string;
          changes: Change[];
          version?: number;
        };
        if (pending.dir !== targetDir)
          throw new Error("Different transaction target");
        const progress = journal + ".progress";
        safePath(progress);
        const count =
          pending.version === 1
            ? Number(fs.readFileSync(progress, "utf8"))
            : pending.changes.length;
        if (
          !Number.isSafeInteger(count) ||
          count < 0 ||
          count > pending.changes.length
        )
          throw new Error("Invalid transaction progress");
        rollback(targetDir, pending.changes.slice(0, count));
        fs.unlinkSync(journal);
        if (pending.version === 1) fs.unlinkSync(progress);
      }
      return empty("recovered");
    }
    const binding: Binding =
      restore || !existing
        ? { project, mode: "external", base: {}, excluded: [] }
        : existing;
    if (options.include) {
      for (const key of options.include)
        if (!binding.excluded.includes(key))
          throw new Error(`Not excluded: ${key}`);
      binding.excluded = binding.excluded.filter(
        (k) => !options.include?.includes(k),
      );
    }
    const src = scan(srcDir),
      dst = scan(targetDir);
    const result = plan(src, dst, binding, restore);
    if (command === "status" || (restore && !options.apply)) return result;
    if (result.conflicts.length)
      throw new Error(`Workspace conflict: ${result.conflicts.join(", ")}`);
    if (!journal) throw new Error("Missing transaction lock");
    const changes = [...result.writes, ...result.moves].map((key) => ({
      key,
      before: dst.get(key)?.toString("base64") ?? null,
      after: src.get(key)?.toString("base64") ?? null,
    }));
    const base = hashes(src);
    transact(targetDir, changes, journal, () => {
      if (
        !isDeepStrictEqual(base, hashes(filter(scan(srcDir), result.excluded)))
      )
        throw new Error("Source changed during sync");
      const actual = hashes(scan(targetDir));
      if (
        Object.keys(base).some((k) => base[k] !== actual[k]) ||
        (!restore && Object.keys(actual).length !== src.size)
      )
        throw new Error("Snapshot verification failed");
      if (
        !restore &&
        (!isDeepStrictEqual(base, binding.base) ||
          !isDeepStrictEqual(result.excluded, binding.excluded))
      )
        save({ ...binding, base, excluded: result.excluded });
    });
    return result;
  };
  if (options.recover && command !== "sync" && command !== "restore")
    throw new Error("Recovery requires sync or restore");
  return command === "init" ||
    command === "sync" ||
    (command === "restore" && (options.apply || options.recover))
    ? locked(dir, !!options.recover, run)
    : run();
}
