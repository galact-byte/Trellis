import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import inquirer from "inquirer";

const bridge = "@deepseek-ai/dsh-hooks-claude-code";

function packageVersion(dir: string, name: string): string | undefined {
  const file = path.join(dir, "package.json");
  if (!fs.existsSync(file)) return;
  const pkg = JSON.parse(fs.readFileSync(file, "utf8")) as Record<
    string,
    unknown
  >;
  if (
    pkg.name !== name ||
    typeof pkg.version !== "string" ||
    !/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(pkg.version)
  ) {
    throw new Error("Invalid package metadata");
  }
  return pkg.version;
}

// Resolve the installed npm entry, not a shell command from the project.
function findDsh(): { version: string; entry: string } | undefined {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (
      !path.isAbsolute(dir) ||
      dir === process.cwd() ||
      dir.includes("node_modules")
    )
      continue;
    const win = process.platform === "win32";
    const shim = path.join(dir, win ? "dsh.cmd" : "dsh");
    if (!fs.existsSync(shim)) continue;
    const root = win
      ? path.join(dir, "node_modules/@deepseek-ai/dsh")
      : path.resolve(path.dirname(fs.realpathSync(shim)), "../..");
    const version = packageVersion(root, "@deepseek-ai/dsh");
    const entry = path.join(root, "lib/bin.js");
    if (version && fs.existsSync(entry)) return { version, entry };
    return;
  }
}

export async function offerDshBridge(interactive: boolean): Promise<void> {
  const configured = process.env.DSH_HOME?.trim() ?? "";
  const home = configured.length > 0 ? configured : "~/.dsh";
  const base =
    home === "~" || /^~[/\\]/.test(home)
      ? path.join(os.homedir(), home.slice(1))
      : home;
  const profile = path.resolve(base, "profiles/tui");
  const installed = (): string | undefined =>
    packageVersion(path.join(profile, "node_modules", bridge), bridge);
  const guide =
    "See .dsh/DSH.md to configure configPath and restart. Installation alone does not enable hooks.";
  try {
    const current = installed();
    if (current) {
      console.log(`DSH tui: ${bridge}@${current} installed. ${guide}`);
      return;
    }
    const host = findDsh();
    if (!host) {
      console.log(
        `DSH tui: ${bridge} not found. Cannot verify the DSH npm installation; skipping download. ${guide}`,
      );
      return;
    }
    const spec = `${bridge}@${host.version}`;
    const args = ["plugin", "--profile", "tui", "add", spec];
    console.log(
      `DSH tui: missing ${spec}. Optional install: dsh ${args.join(" ")}`,
    );
    if (!interactive) return;
    const { install } = await inquirer.prompt<{ install: boolean }>([
      {
        type: "confirm",
        name: "install",
        default: false,
        message: `Download and install ${spec} into ${profile} (shared by all tui projects)?`,
      },
    ]);
    if (!install) return;
    const result = spawnSync(process.execPath, [host.entry, ...args], {
      cwd: os.homedir(),
      env: { ...process.env, DSH_HOME: path.resolve(base) },
      windowsHide: true,
      stdio: "inherit",
      timeout: 120000,
    });
    if (result.status !== 0 || installed() !== host.version) {
      console.log(
        `DSH tui: could not verify installation. Check the profile before retrying. ${guide}`,
      );
      return;
    }
    console.log(`DSH tui: installed ${spec}. ${guide}`);
  } catch (error) {
    if (error instanceof Error && error.name === "ExitPromptError") throw error;
    console.log(
      `DSH tui: unable to verify ${bridge}. Check the profile manually. ${guide}`,
    );
  }
}
