/**
 * Reasonix configurator.
 *
 * Reasonix (DeepSeek-Reasonix) stores skills as `.reasonix/skills/<name>/SKILL.md`
 * with YAML frontmatter (name + description). Slash commands are code-built-in,
 * so no commands directory is generated.
 *
 * Workflow templates are surfaced as skills with `trellis-` prefix (invocable
 * via `/skill trellis-start`, `/skill trellis-continue`, etc.).
 * Subagent skills (trellis-implement, trellis-check) use `runAs: subagent`
 * frontmatter so Reasonix spawns them as isolated subagent loops.
 */

import { AI_TOOLS } from "../types/ai-tools.js";
import { getAllAgents } from "../templates/reasonix/index.js";
import {
  collectSharedHooks,
  collectSkillTemplates,
  resolvePlaceholders,
  resolveAllAsSkills,
  resolveBundledSkills,
} from "./shared.js";

/**
 * The Reasonix file set — written at init and diffed by `trellis update`.
 */
export function collectReasonixTemplates(): Map<string, string> {
  const config = AI_TOOLS.reasonix;
  const ctx = config.templateContext;
  const files = new Map<string, string>();

  // Subagent skill names that replace common-skill equivalents.
  const agentNames = new Set(getAllAgents().map((a) => a.name));

  // Workflow skills filtered to avoid collision with subagent skills.
  const skills = resolveAllAsSkills(ctx)
    .map(({ name, content }) => {
      // The original check name is reserved for the isolated reviewer.
      if (name === "trellis-check" || name === "trellis-start") {
        return {
          name: name === "trellis-check" ? "trellis-self-check" : name,
          content: content.replaceAll("trellis-check", "trellis-self-check"),
        };
      }
      return { name, content };
    })
    .filter((s) => !agentNames.has(s.name));

  for (const [filePath, content] of collectSkillTemplates(
    ".reasonix/skills",
    skills,
    resolveBundledSkills(ctx),
  )) {
    files.set(filePath, content);
  }

  // Subagent skills (trellis-implement, trellis-check) — written with
  // runAs: subagent frontmatter for isolated subagent loops.
  for (const agent of getAllAgents()) {
    files.set(`.reasonix/skills/${agent.name}/SKILL.md`, agent.content);
  }

  for (const [path, content] of collectSharedHooks(
    ".reasonix/hooks",
    "reasonix",
  )) {
    files.set(path, content);
  }
  const command = resolvePlaceholders(
    "{{PYTHON_CMD}} .reasonix/hooks/inject-subagent-context.py",
  );
  const hooks = {
    SessionStart: [
      { command: "node .trellis/scripts/project-facts.cjs", timeout: 10000 },
    ],
    UserPromptSubmit: [{ command, timeout: 10000 }],
    PreToolUse: [
      {
        match:
          "task|read_only_task|parallel_tasks|fleet|explore|locate|research|review|security_review|run_skill|read_only_skill",
        command,
        timeout: 10000,
      },
      {
        match: "bash",
        command: resolvePlaceholders(
          "{{PYTHON_CMD}} .reasonix/hooks/inject-shell-session-context.py",
        ),
        timeout: 10000,
      },
    ],
  };
  files.set(
    ".reasonix/settings.json",
    JSON.stringify({ hooks }, null, 2) + "\n",
  );
  return files;
}
