import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import inquirer from "inquirer";
import { collectKimiTemplates } from "../configurators/kimi.js";
import { collectCursorTemplates } from "../configurators/cursor.js";

interface Registration {
  command: string;
  matcher?: string;
}
interface Config {
  version: number;
  hooks: { postToolUse?: Registration[] };
}

function checkToml(text: string): void {
  const candidates =
    process.platform === "win32"
      ? ["py", "python", "python3"]
      : ["python3", "python"];
  for (const python of candidates) {
    const result = spawnSync(
      python,
      [
        ...(python === "py" ? ["-3"] : []),
        "-I",
        "-c",
        'import sys,tomllib; tomllib.loads(sys.stdin.buffer.read().decode("utf8"))',
      ],
      { input: text, cwd: os.homedir(), windowsHide: true, timeout: 5000 },
    );
    if (result.status === 0) return;
  }
  throw new Error(
    "Cannot validate Kimi TOML. Check config syntax and Python 3.11+ availability.",
  );
}

export function specHooks(
  id: string,
  action: string,
  cwd = process.cwd(),
  home = os.homedir(),
): boolean {
  if (
    !["grok", "kimi"].includes(id) ||
    !["enable", "disable", "status"].includes(action)
  )
    throw new Error("Expected grok|kimi and enable|disable|status");
  const kimi = id === "kimi";
  const file = kimi
    ? path.join(home, ".kimi/config.toml")
    : path.join(cwd, ".cursor/hooks.json");
  const script = kimi
    ? ".kimi-code/trellis/inject-spec-context.py"
    : ".grok/trellis/inject-spec-context.py";
  const dir = path.dirname(file);
  if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink())
    throw new Error("Refusing linked configuration directory");
  const exists = fs.existsSync(file);
  if (exists && fs.lstatSync(file).isSymbolicLink())
    throw new Error("Refusing linked configuration file");
  const original = exists ? fs.readFileSync(file, "utf8") : "";
  const enable = action === "enable";
  if (enable && !fs.existsSync(path.join(cwd, script)))
    throw new Error(`Missing ${script}; initialize or update Trellis first.`);
  let next: string;
  if (kimi) {
    const root = cwd.split(path.sep).join("/");
    if (/['"`$%!\r\n\\]/.test(root))
      throw new Error("Project path requires manual Kimi registration.");
    const example = collectKimiTemplates().get(
      ".kimi-code/trellis/hooks.toml.example",
    );
    if (!example?.includes("[[hooks]]"))
      throw new Error("Missing Kimi hook template");
    const block =
      "\n# Trellis Kimi spec hook\n" +
      example
        .slice(example.indexOf("[[hooks]]"))
        .replaceAll("/absolute/project", () => root)
        .replaceAll("\r\n", "\n")
        .trim() +
      "\n";
    const crlf = block.replace(/\r?\n/g, "\r\n");
    const registered = original.includes(crlf) ? crlf : block;
    const active = original.includes(registered);
    if (action === "status" || active === enable) return active;
    if (!active && original.includes(`${root}/${script}`))
      throw new Error("Existing custom Kimi hook; review it before enabling.");
    next = enable
      ? original + (original.includes("\r\n") ? crlf : block)
      : original.replace(registered, "");
    checkToml(original);
    checkToml(next);
  } else {
    const config: Config = exists
      ? JSON.parse(original)
      : { version: 1, hooks: {} };
    const entries = config.hooks?.postToolUse ?? [];
    if (
      config.version !== 1 ||
      !config.hooks ||
      typeof config.hooks !== "object" ||
      Array.isArray(config.hooks) ||
      !Array.isArray(entries)
    )
      throw new Error("Unsupported Cursor hooks config");
    const template = collectCursorTemplates().get(".cursor/hooks.json");
    if (!template) throw new Error("Missing Cursor hook template");
    const cursor = JSON.parse(template) as Config;
    const standard = cursor.hooks.postToolUse?.find((e) =>
      e.command.endsWith(".cursor/hooks/inject-spec-context.py"),
    );
    if (!standard) throw new Error("Missing Cursor spec hook");
    const own = {
      ...standard,
      command: standard.command.replace(
        /\.cursor\/hooks\/inject-spec-context\.py$/,
        script,
      ),
    };
    const index = entries.findIndex(
      (e) =>
        (e.command === own.command ||
          e.command === `node .trellis/scripts/python.cjs ${script}`) &&
        e.matcher === own.matcher,
    );
    const shared =
      entries.some(
        (e) => e.command === standard.command && e.matcher === standard.matcher,
      ) &&
      fs.existsSync(path.join(cwd, ".cursor/hooks/inject-spec-context.py"));
    if (
      action === "status" ||
      (enable && (entries[index]?.command === own.command || shared)) ||
      (!enable && index < 0)
    )
      return index >= 0 || shared;
    if (!enable) entries.splice(index, 1);
    else if (index >= 0) entries[index].command = own.command;
    else entries.push(own);
    config.hooks.postToolUse = entries;
    next = JSON.stringify(config, null, 2) + "\n";
  }
  fs.mkdirSync(dir, { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, next, { flag: "wx", mode: kimi ? 0o600 : 0o644 });
    if (
      fs.existsSync(file) !== exists ||
      (exists && fs.readFileSync(file, "utf8") !== original)
    )
      throw new Error("Configuration changed. Retry.");
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return specHooks(id, "status", cwd, home);
}

export async function offerSpecHooks(
  id: "kimi" | "grok",
  interactive: boolean,
  cwd: string,
): Promise<void> {
  const command = `trellis spec-hooks ${id} enable`;
  if (!interactive) {
    console.log(`Optional: ${command}`);
    return;
  }
  const target =
    id === "kimi"
      ? "~/.kimi/config.toml (all sessions will execute this trusted project hook)"
      : ".cursor/hooks.json (affects Cursor and Grok Agents Window)";
  try {
    if (specHooks(id, "status", cwd)) return;
    const { enable } = await inquirer.prompt<{ enable: boolean }>([
      {
        type: "confirm",
        name: "enable",
        default: false,
        message: `Register spec injection for ${cwd} in ${target}?`,
      },
    ]);
    if (enable && specHooks(id, "enable", cwd))
      console.log(
        `Registered. Restart the client. To remove: trellis spec-hooks ${id} disable`,
      );
  } catch (error) {
    if (error instanceof Error && error.name === "ExitPromptError") throw error;
    console.warn(
      `Optional hook not registered: ${String(error)}. Retry: ${command}`,
    );
  }
}
