import fs from "node:fs";
import path from "node:path";
import chalk from "chalk";
import { Command } from "commander";
import { addChannelCommand } from "./channel-command.js";
import { DIR_NAMES } from "../constants/paths.js";
import { PACKAGE_NAME, VERSION } from "../constants/version.js";
import { compareVersions } from "../utils/compare-versions.js";

// Re-export for backwards compatibility (consumers should prefer constants/version.js)
export { VERSION, PACKAGE_NAME };

/**
 * Check if a Trellis update is available (compare project version with CLI version)
 */
function checkForUpdates(cwd: string): void {
  const versionFile = path.join(cwd, DIR_NAMES.WORKFLOW, ".version");

  if (!fs.existsSync(versionFile)) return;

  const projectVersion = fs.readFileSync(versionFile, "utf-8").trim();
  const cliVersion = VERSION;
  const comparison = compareVersions(cliVersion, projectVersion);

  if (comparison > 0) {
    // CLI is newer than project - update available
    console.log(
      chalk.yellow(
        `\n⚠️  Trellis update available: ${projectVersion} → ${cliVersion}`,
      ),
    );
    console.log(chalk.gray(`   Run: trellis update\n`));
  } else if (comparison < 0) {
    // CLI is older than project - CLI needs updating
    console.log(
      chalk.yellow(
        `\n⚠️  Your CLI (${cliVersion}) is older than project (${projectVersion})`,
      ),
    );
    console.log(chalk.gray(`   Run: trellis upgrade\n`));
  }
}

// Check for updates at CLI startup (only if .trellis exists)
const cwd = process.cwd();
if (
  !["mem", "-v", "--version"].includes(process.argv[2] ?? "") &&
  !process.argv.includes("--json") &&
  fs.existsSync(path.join(cwd, DIR_NAMES.WORKFLOW))
) {
  checkForUpdates(cwd);
}

const program = new Command();

program
  .name("trellis")
  .description(
    "AI-assisted development workflow framework for Cursor, Claude Code and more",
  )
  .version(VERSION, "-v, --version", "output the version number");

program
  .command("templates")
  .description("列出默认市场和本机的规范与工作流")
  .option("--refresh", "更新默认市场缓存")
  .option("--add <directory>", "登记个人模板仓库的本地目录")
  .action(async ({ add, refresh }: { add?: string; refresh?: boolean }) => {
    const { localTemplates, registerLocalTemplates, ensureMarket } =
      await import("../utils/local-templates.js");
    if (add) registerLocalTemplates(add);
    if (!add || refresh) {
      try {
        ensureMarket(refresh);
      } catch (error) {
        console.warn(String(error));
        if (refresh || !localTemplates().length) process.exitCode = 1;
      }
    }
    for (const entry of localTemplates())
      console.log(`${entry.id}\t${entry.name}`);
    for (const entry of localTemplates("workflow"))
      console.log(`--workflow ${entry.id}\t${entry.name}`);
    console.log("使用 trellis init -t <id>，或交互选择上游市场和自定义源。");
  });

const workspaces = program
  .command("workspace")
  .description("Manage local project records and external snapshots");
for (const action of ["init", "list", "status", "sync", "restore"]) {
  const cmd = workspaces.command(action).option("--json", "Print JSON");
  if (action !== "list")
    cmd.option("--project <path>", "Local project directory");
  if (action === "init" || action === "restore")
    cmd
      .option("--root <directory>", "Local snapshot repository")
      .option("--name <id>", "Snapshot directory name");
  if (action === "init")
    cmd
      .option("--mode <mode>", "project, external or local")
      .option("--exclude <files...>", "Exclude selected relative paths");
  if (action === "sync" || action === "restore")
    cmd.option("--recover", "Roll back interrupted transaction");
  if (action === "sync" || action === "status")
    cmd.option("--include <files...>", "Accept reviewed exclusions");
  if (action === "restore") cmd.option("--apply", "Write missing files");
  cmd.action(async (options: Record<string, unknown>) => {
    try {
      if (action === "restore" && !options.project)
        throw new Error("Specify --project for restore");
      const { workspace } = await import("../commands/workspace.js");
      const result = workspace(action, options);
      if (options.json) console.log(JSON.stringify(result));
      else {
        console.log(`Workspace: ${result.mode}`);
        for (const entry of result.projects ?? [])
          console.log(entry.mode, entry.project, entry.mirror ?? "");
        for (const key of ["writes", "moves", "excluded", "conflicts"] as const)
          for (const item of result[key]) console.log(`${key}: ${item}`);
        if (action === "restore" && !options.apply && !options.recover)
          console.log("Preview only. Use --apply to restore missing files.");
      }
      if (result.conflicts.length) process.exitCode = 1;
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  });
}
program
  .command("init")
  .option("--workspace-mode <mode>", "project (default), local or external")
  .option("--workspace-root <directory>", "Local snapshot repository")
  .option("--workspace-name <id>", "Snapshot directory name")
  .description("Initialize trellis in the current project")
  .option("--cursor", "Include Cursor commands")
  .option("--claude", "Include Claude Code commands")
  .option("--opencode", "Include OpenCode commands")
  .option("--codex", "Include Codex skills")
  .option("--kilo", "Include Kilo CLI commands")
  .option("--kiro", "Include Kiro Code skills")
  .option("--gemini", "Include Gemini CLI commands")
  .option("--antigravity", "Include Antigravity workflows")
  .option("--devin", "Include Devin workflows")
  .option("--windsurf", "Deprecated alias for --devin (Windsurf was renamed)")
  .option("--qoder", "Include Qoder commands")
  .option("--codebuddy", "Include CodeBuddy commands")
  .option("--copilot", "Include GitHub Copilot hooks")
  .option("--droid", "Include Factory Droid commands")
  .option("--pi", "Include Pi Agent extension assets")
  .option("--reasonix", "Include Reasonix skills")
  .option("--zcode", "Include ZCode commands")
  .option("--omp", "Include Oh My Pi extension assets")
  .option("--trae", "Include Trae IDE commands")
  .option("--grok", "Include Grok Build skills and agents")
  .option("--kimi", "Include Kimi Code skills")
  .option("--snow", "Include Snow CLI skills and commands")
  .option("--dsh", "Include DeepSeek Harness skills")
  .option(
    "--with-statusline",
    "Install the Trellis statusLine for Claude Code (off by default)",
  )
  .option("-y, --yes", "Skip prompts and use defaults")
  .option(
    "-u, --user <name>",
    "Initialize developer identity with specified name",
  )
  .option("-f, --force", "Overwrite existing files without asking")
  .option("-s, --skip-existing", "Skip existing files without asking")
  .option("--monorepo", "Force monorepo mode")
  .option("--no-monorepo", "Skip monorepo detection")
  .option(
    "-t, --template <name>",
    "Choose a local or remote spec (see trellis templates; e.g., market:python-cli)",
  )
  .option(
    "--overwrite",
    "Overwrite existing spec directory when using template",
  )
  .option("--append", "Only add missing files when using template")
  .option(
    "-r, --registry <source>",
    "Use a custom template registry (e.g., gh:myorg/myrepo/specs)",
  )
  .option(
    "--workflow <id>",
    "Workflow template id for .trellis/workflow.md (default: native; e.g., tdd, channel-driven-subagent-dispatch)",
  )
  .option(
    "--workflow-source <source>",
    "Custom marketplace source for the --workflow lookup (e.g., gh:myorg/myrepo/marketplace)",
  )
  .action(async (options: Record<string, unknown>) => {
    try {
      // Deprecated alias: --windsurf → --devin (Windsurf was renamed to Devin).
      if (options.windsurf) {
        console.log(
          chalk.yellow(
            "⚠ --windsurf is deprecated (Windsurf was renamed to Devin). Use --devin instead.",
          ),
        );
        options.devin = true;
        delete options.windsurf;
      }
      const { init } = await import("../commands/init.js");
      await init(options);
    } catch (error) {
      console.error(
        chalk.red("Error:"),
        error instanceof Error ? error.message : error,
      );
      if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
        console.error(error instanceof Error ? error.stack : error);
      }
      process.exit(1);
    }
  });

program
  .command("update")
  .description("Update trellis configuration and commands to latest version")
  .option("--dry-run", "Preview changes without applying them")
  .option("-f, --force", "Overwrite all changed files without asking")
  .option("-s, --skip-all", "Skip all changed files without asking")
  .option("-n, --create-new", "Create .new copies for all changed files")
  .option("--allow-downgrade", "Allow downgrading to an older version")
  .option("--migrate", "Apply pending file migrations (renames/deletions)")
  .action(async (options: Record<string, unknown>) => {
    try {
      const { update } = await import("../commands/update.js");
      await update({
        dryRun: options.dryRun as boolean,
        force: options.force as boolean,
        skipAll: options.skipAll as boolean,
        createNew: options.createNew as boolean,
        allowDowngrade: options.allowDowngrade as boolean,
        migrate: options.migrate as boolean,
      });
    } catch (error) {
      console.error(
        chalk.red("Error:"),
        error instanceof Error ? error.message : error,
      );
      if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
        console.error(error instanceof Error ? error.stack : error);
      }
      process.exit(1);
    }
  });

program
  .command("upgrade")
  .description("Upgrade the global Trellis CLI package")
  .option(
    "--tag <tag>",
    "npm dist-tag or version to install (default follows current channel: latest, beta, or rc)",
  )
  .option("--dry-run", "Print the install command without running it")
  .action(async (options: Record<string, unknown>) => {
    try {
      const { upgrade } = await import("../commands/upgrade.js");
      await upgrade({
        tag: options.tag as string | undefined,
        dryRun: options.dryRun as boolean,
      });
    } catch (error) {
      console.error(
        chalk.red("Error:"),
        error instanceof Error ? error.message : error,
      );
      if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
        console.error(error instanceof Error ? error.stack : error);
      }
      process.exit(1);
    }
  });

program
  .command("uninstall")
  .description(
    "Remove all trellis files (managed platform files + .trellis/) from this project",
  )
  .option("-y, --yes", "Skip confirmation prompt")
  .option("--dry-run", "List what would be removed without changing anything")
  .action(async (options: Record<string, unknown>) => {
    try {
      const { uninstall } = await import("../commands/uninstall.js");
      await uninstall({
        yes: options.yes as boolean,
        dryRun: options.dryRun as boolean,
      });
    } catch (error) {
      console.error(
        chalk.red("Error:"),
        error instanceof Error ? error.message : error,
      );
      if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
        console.error(error instanceof Error ? error.stack : error);
      }
      process.exit(1);
    }
  });

program
  .command("ablate")
  .description(
    "Temporarily remove all project Trellis surfaces with an external recovery transaction",
  )
  .option("-y, --yes", "Skip confirmation prompt")
  .option("--dry-run", "Preview full ablation without changing files or state")
  .action(async (options: Record<string, unknown>) => {
    try {
      const { ablate } = await import("../commands/ablate.js");
      await ablate({
        yes: options.yes as boolean,
        dryRun: options.dryRun as boolean,
      });
    } catch (error) {
      console.error(
        chalk.red("Error:"),
        error instanceof Error ? error.message : error,
      );
      if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
        console.error(error instanceof Error ? error.stack : error);
      }
      process.exit(1);
    }
  });

program
  .command("restore")
  .description("Restore the exact project state saved by `trellis ablate`")
  .option("-y, --yes", "Skip confirmation prompt")
  .option("--dry-run", "Preview restoration and check conflicts")
  .action(async (options: Record<string, unknown>) => {
    try {
      const { restore } = await import("../commands/ablate.js");
      await restore({
        yes: options.yes as boolean,
        dryRun: options.dryRun as boolean,
      });
    } catch (error) {
      console.error(
        chalk.red("Error:"),
        error instanceof Error ? error.message : error,
      );
      if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
        console.error(error instanceof Error ? error.stack : error);
      }
      process.exit(1);
    }
  });

program
  .command("mem")
  .description(
    "Recall project documents and search AI session history (run 'trellis mem help' for subcommands and flags)",
  )
  .allowUnknownOption(true)
  .helpOption(false)
  .argument(
    "[args...]",
    "subcommand and arguments (list|search|context|extract|projects|help)",
  )
  .action(async (args: string[] = []) => {
    try {
      const { runMem } = await import("../commands/mem.js");
      runMem(args);
    } catch (error) {
      console.error(
        chalk.red("Error:"),
        error instanceof Error ? error.message : error,
      );
      if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
        console.error(error instanceof Error ? error.stack : error);
      }
      process.exit(1);
    }
  });

const workflowCommand = program
  .command("workflow")
  .description(
    "List or switch the project's .trellis/workflow.md template (native, tdd, channel-driven-subagent-dispatch, or marketplace)",
  )
  .option(
    "-t, --template <id>",
    "Workflow template id (e.g., native, tdd, channel-driven-subagent-dispatch)",
  )
  .option(
    "-m, --marketplace <source>",
    "Custom marketplace source (e.g., gh:myorg/myrepo/marketplace)",
  )
  .option("--list", "List available workflow templates and exit")
  .option("-f, --force", "Overwrite a modified workflow.md without asking")
  .option(
    "-n, --create-new",
    "Write .trellis/workflow.md.new instead of replacing the active workflow",
  )
  .option(
    "-s, --save <id>",
    "Save a template to the per-task library (.trellis/workflows/<id>.md) without touching workflow.md",
  )
  .action(async (options: Record<string, unknown>) => {
    const { runWorkflowCommand, WorkflowCommandError } =
      await import("../commands/workflow.js");
    try {
      await runWorkflowCommand({
        template: options.template as string | undefined,
        marketplace: options.marketplace as string | undefined,
        list: options.list as boolean | undefined,
        force: options.force as boolean | undefined,
        createNew: options.createNew as boolean | undefined,
        save: options.save as string | undefined,
      });
    } catch (error) {
      if (error instanceof WorkflowCommandError) {
        console.error(chalk.red("Error:"), error.message);
        process.exit(1);
      }
      console.error(
        chalk.red("Error:"),
        error instanceof Error ? error.message : error,
      );
      if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
        console.error(error instanceof Error ? error.stack : error);
      }
      process.exit(1);
    }
  });

workflowCommand
  .command("create <workflow-id>")
  .description(
    "Create .trellis/workflows/<workflow-id>.md from the native workflow",
  )
  .option(
    "--skip-defaults",
    "Create the workflow without project or personal default prompts",
  )
  .action(
    async (
      workflowId: string,
      options: { skipDefaults?: boolean },
    ): Promise<void> => {
      try {
        const { runCreateWorkflowCommand } =
          await import("../commands/workflow.js");
        await runCreateWorkflowCommand(workflowId, options);
      } catch (error) {
        console.error(
          chalk.red("Error:"),
          error instanceof Error ? error.message : error,
        );
        if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
          console.error(error instanceof Error ? error.stack : error);
        }
        process.exit(1);
      }
    },
  );

program
  .command("spec-hooks <platform> <action>")
  .description(
    "Manage optional spec hooks: grok (shared with Cursor) or kimi (user config); enable, disable, status",
  )
  .action(async (platform: string, action: string) => {
    try {
      const { specHooks } = await import("../commands/spec-hooks.js");
      const registered = specHooks(platform, action);
      console.log(
        `${platform}: ${registered ? "registered" : "not registered"}`,
      );
    } catch (error) {
      console.error(
        chalk.red("Error:"),
        error instanceof Error ? error.message : error,
      );
      if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
        console.error(error instanceof Error ? error.stack : error);
      }
      process.exit(1);
    }
  });

program
  .command("platforms")
  .description(
    "Show which AI platforms are configured (active) in the current project",
  )
  .option("--json", "Output machine-readable JSON")
  .action(async (options: Record<string, unknown>) => {
    try {
      const { getConfiguredPlatforms } =
        await import("../configurators/index.js");
      const { AI_TOOLS } = await import("../types/ai-tools.js");
      const configured = getConfiguredPlatforms(cwd);
      const platforms = [...configured].map((id) => ({
        id,
        displayName: AI_TOOLS[id].name,
        configDir: AI_TOOLS[id].configDir,
      }));

      if (options.json) {
        console.log(JSON.stringify({ platforms }, null, 2));
        return;
      }

      if (platforms.length === 0) {
        console.log(chalk.gray("No platforms configured in this project."));
        return;
      }

      console.log(chalk.bold("Configured platforms:"));
      for (const p of platforms) {
        console.log(`  ${p.displayName} (${p.id}) — ${p.configDir}`);
      }
    } catch (error) {
      console.error(
        chalk.red("Error:"),
        error instanceof Error ? error.message : error,
      );
      if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
        console.error(error instanceof Error ? error.stack : error);
      }
      process.exit(1);
    }
  });

// Commander renders `help channel` without invoking preSubcommand hooks.
// Use the token only as a loading hint; Commander still parses all arguments.
if (process.argv.slice(2).includes("channel")) {
  const { registerChannelCommand } =
    await import("../commands/channel/index.js");
  registerChannelCommand(program);
} else {
  addChannelCommand(program);
}

await program.parseAsync();
