import fs from "node:fs";
import { trellisHome } from "@galact-byte/trellis-core";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  copyDirectoryWithStrategy,
  type TemplateStrategy,
} from "./template-fetcher.js";

const marketRoot = (): string => path.join(trellisHome(), "market");
const remote = "https://github.com/galact-byte/trellis-templates.git";
type Origin = "market" | "local";
interface LocalTemplate {
  id: string;
  name: string;
  dir: string;
}
const preference = (): string => path.join(trellisHome(), "templates.path");

function readCatalog(
  root: string,
  origin: Origin,
  type: "spec" | "workflow" = "spec",
): LocalTemplate[] {
  const base = fs.realpathSync(root);
  const index: unknown = JSON.parse(
    fs.readFileSync(path.join(base, "index.json"), "utf8"),
  );
  if (
    !index ||
    typeof index !== "object" ||
    !("templates" in index) ||
    !Array.isArray(index.templates)
  )
    throw new Error("模板索引缺少 templates 数组");
  const ids = new Set<string>();
  return index.templates
    .filter((t) => t?.type === type)
    .map((t) => {
      if (
        typeof t.id !== "string" ||
        !(type === "workflow" ? /^[\w-]+$/ : /^[\w.-]+$/).test(t.id) ||
        ids.has(t.id) ||
        typeof t.name !== "string" ||
        typeof t.path !== "string"
      )
        throw new Error("规范模板 ID 重复或索引字段无效");
      ids.add(t.id);
      const dir = fs.realpathSync(path.resolve(base, t.path));
      const rel = path.relative(base, dir);
      if (
        !rel ||
        rel.startsWith("..") ||
        path.isAbsolute(rel) ||
        (type === "spec"
          ? !fs.lstatSync(path.join(dir, "index.md")).isFile()
          : path.basename(dir) !== "workflow.md" ||
            !fs.statSync(dir).isFile() ||
            !fs.readFileSync(dir, "utf8").trim())
      )
        throw new Error(`模板目录无效：${t.id}`);
      return {
        id: `${origin}${type === "spec" ? ":" : "-"}${String(t.id)}`,
        name: String(t.name),
        dir,
      };
    });
}

export function registerLocalTemplates(root: string): void {
  const base = fs.realpathSync(root);
  if (!readCatalog(base, "local").length) throw new Error("来源没有规范模板");
  const file = preference();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) {
    if (fs.readFileSync(file, "utf8").trim() === base) return;
    throw new Error(`已登记其他目录，请先核对 ${file}`);
  }
  fs.writeFileSync(file, base, { flag: "wx" });
}

function cachedRoot(): string | undefined {
  const current = path.join(marketRoot(), "current");
  if (!fs.existsSync(current)) return;
  const name = fs.readFileSync(current, "utf8").trim();
  if (!/^snapshot-[a-zA-Z0-9]{6}$/.test(name))
    throw new Error("模板缓存指针无效");
  return path.join(marketRoot(), name);
}

export function localTemplates(
  type: "spec" | "workflow" = "spec",
): LocalTemplate[] {
  const entries: LocalTemplate[] = [];
  for (const origin of ["market", "local"] as const) {
    try {
      const root =
        origin === "market"
          ? cachedRoot()
          : fs.existsSync(preference())
            ? fs.readFileSync(preference(), "utf8").trim()
            : undefined;
      if (root) entries.push(...readCatalog(root, origin, type));
    } catch (error) {
      console.warn(`${origin} 模板不可用：${String(error)}`);
    }
  }
  return entries;
}

// Only publish a complete snapshot. A failed refresh leaves the old pointer intact.
export function ensureMarket(refresh = false): void {
  const available = localTemplates().some((t) => t.id.startsWith("market:"));
  if (!refresh && available) return;
  const root = marketRoot();
  fs.mkdirSync(root, { recursive: true });
  const previous = available ? cachedRoot() : undefined;
  const next = fs.mkdtempSync(path.join(root, "snapshot-"));
  const pointer = next + ".tmp";
  try {
    execFileSync(
      "git",
      ["clone", "--depth=1", "--branch", "main", "--quiet", remote, next],
      {
        timeout: 15000,
        stdio: "ignore",
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GCM_INTERACTIVE: "Never",
        },
      },
    );
    fs.rmSync(path.join(next, ".git"), { recursive: true, force: true });
    const specs = readCatalog(next, "market");
    if (!specs.length) throw new Error("市场没有可用规范");
    for (const spec of specs) check(spec.dir);
    readCatalog(next, "market", "workflow");
    fs.writeFileSync(path.join(next, ".trellis-cache"), remote, { flag: "wx" });
    fs.writeFileSync(pointer, path.basename(next), { flag: "wx" });
    fs.renameSync(pointer, path.join(root, "current"));
  } catch (error) {
    fs.rmSync(pointer, { force: true });
    fs.rmSync(next, { recursive: true, force: true });
    if (!available)
      throw new Error("无法读取默认市场，请检查 Git 和网络，或使用本地模板。", {
        cause: error,
      });
    throw new Error("市场更新失败，继续使用已有缓存。", { cause: error });
  }
  // Keep the preceding generation for readers that opened it during the refresh.
  try {
    for (const name of fs.readdirSync(root)) {
      if (!/^snapshot-[a-zA-Z0-9]{6}$/.test(name)) continue;
      const dir = path.join(root, name);
      if (
        dir === previous ||
        dir === next ||
        !fs.lstatSync(dir).isDirectory() ||
        fs.statSync(dir).mtimeMs >= fs.statSync(next).mtimeMs
      )
        continue;
      const marker = path.join(dir, ".trellis-cache");
      if (
        fs.existsSync(marker) &&
        fs.readFileSync(marker, "utf8") === remote &&
        dir !== cachedRoot()
      )
        fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch (error) {
    console.warn(`旧模板缓存暂未清理：${String(error)}`);
  }
}

function check(dir: string): void {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    if (item.isDirectory()) check(path.join(dir, item.name));
    else if (!item.isFile() || !item.name.endsWith(".md"))
      throw new Error(`只支持 Markdown 规范文件：${item.name}`);
  }
}

export async function installLocalTemplate(
  id: string,
  destination: string,
  strategy: TemplateStrategy,
): Promise<{ success: true; skipped: boolean; message: string }> {
  const entry = localTemplates().find((t) => t.id === id);
  if (!entry)
    throw new Error(`找不到 ${id}，请运行 trellis templates 查看可用模板。`);
  const source = entry.dir;
  const target = path.resolve(destination);
  for (const [a, b] of [
    [source, target],
    [target, source],
  ] as const) {
    const rel = path.relative(a, b);
    if (!rel || (!rel.startsWith("..") && !path.isAbsolute(rel)))
      throw new Error("模板与目标目录不能相互包含");
  }
  check(source);
  const copied = await copyDirectoryWithStrategy(source, target, strategy);
  return {
    success: true,
    skipped: !copied,
    message: copied ? `已应用 ${id}` : `已保留现有规范，跳过 ${id}`,
  };
}
