import { AI_TOOLS } from "../types/ai-tools.js";
import {
  collectBothTemplates,
  collectSharedHooks,
  resolveProjectHooks,
} from "./shared.js";

/**
 * The Devin (formerly Windsurf) file set — written at init and diffed by
 * `trellis update`.
 * - workflows/ — start + finish-work as slash commands
 * - skills/trellis-{name}/SKILL.md — auto-triggered skills from `common/skills/`
 */
export function collectDevinTemplates(): Map<string, string> {
  const files = collectBothTemplates(
    AI_TOOLS.devin.templateContext,
    (n) => `.devin/workflows/trellis-${n}.md`,
    ".devin/skills",
  );
  for (const [file, content] of collectSharedHooks(".devin/hooks", "devin")) {
    files.set(file, content);
  }
  const command = "{{PYTHON_CMD}} .devin/hooks/inject-spec-context.py";
  const config = {
    SessionStart: [
      {
        hooks: [
          {
            type: "command",
            command: "node .trellis/scripts/project-facts.cjs session",
          },
        ],
      },
    ],
    PreToolUse: [
      {
        matcher: "^exec$",
        hooks: [
          {
            type: "command",
            command:
              "{{PYTHON_CMD}} .devin/hooks/inject-shell-session-context.py",
          },
        ],
      },
    ],
    PostToolUse: [
      { matcher: "^(read|edit|write)$", hooks: [{ type: "command", command }] },
    ],
  };
  files.set(
    ".devin/hooks.v1.json",
    resolveProjectHooks(JSON.stringify(config, null, 2) + "\n"),
  );
  return files;
}
