import { AI_TOOLS } from "../types/ai-tools.js";
import {
  collectBothTemplates,
  collectSharedHooks,
  resolveAllAsSkills,
} from "./shared.js";

/**
 * The Antigravity file set — written at init and diffed by `trellis update`.
 * - workflows/ — start + finish-work as slash commands
 * - skills/trellis-{name}/SKILL.md — auto-triggered skills from `common/skills/`
 */
export function collectAntigravityTemplates(): Map<string, string> {
  const ctx = AI_TOOLS.antigravity.templateContext;
  const files = collectBothTemplates(
    ctx,
    (n) => `.agent/workflows/${n}.md`,
    ".agent/skills",
  );
  // ACP discovers skills, while the IDE also exposes workflow files.
  for (const { name, content } of resolveAllAsSkills(ctx)) {
    if (files.has(`.agent/workflows/${name.slice("trellis-".length)}.md`)) {
      files.set(`.agent/skills/${name}/SKILL.md`, content);
    }
  }
  for (const [file, body] of collectSharedHooks(
    ".agents/hooks",
    "antigravity",
  )) {
    files.set(file, body);
  }
  const handler = {
    type: "command",
    command:
      "node .trellis/scripts/python.cjs .agents/hooks/inject-spec-context.py",
    timeout: 10,
  };
  const events = {
    SessionStart: [
      {
        type: "command",
        command: "node .trellis/scripts/project-facts.cjs antigravity",
        timeout: 10,
      },
    ],
    PreToolUse: [
      {
        matcher: "^run_command$",
        hooks: [
          {
            ...handler,
            command:
              "node .trellis/scripts/python.cjs .agents/hooks/inject-shell-session-context.py",
          },
        ],
      },
    ],
    PostToolUse: [
      { matcher: "^(read_file|write_file|edit_file)$", hooks: [handler] },
    ],
    PreInvocation: [handler],
  };
  files.set(
    ".agents/hooks.json",
    JSON.stringify({ "trellis-spec": events }, null, 2) + "\n",
  );
  return files;
}
