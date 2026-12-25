import { AI_TOOLS } from "../types/ai-tools.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getOpenCodeTemplatePath } from "../templates/extract.js";
import { collectBothTemplates, collectSharedHooks } from "./shared.js";

/**
 * The Kilo CLI file set — written at init and diffed by `trellis update`.
 * - workflows/ — start + finish-work as slash commands
 * - skills/trellis-{name}/SKILL.md — auto-triggered skills from `common/skills/`
 */
export function collectKiloTemplates(): Map<string, string> {
  const files = collectBothTemplates(
    AI_TOOLS.kilo.templateContext,
    (n) => `.kilocode/workflows/${n}.md`,
    ".kilocode/skills",
  );
  for (const [file, content] of collectSharedHooks(".kilocode/hooks", "kilo")) {
    files.set(file, content);
  }
  files.set(
    ".kilocode/lib/spec-context.js",
    readFileSync(
      join(getOpenCodeTemplatePath(), "lib/spec-context.js"),
      "utf8",
    ),
  );
  files.set(
    ".kilocode/plugin/trellis-spec.js",
    `import { specPlugin } from "../lib/spec-context.js";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const specs = specPlugin(".kilocode");
export default {
  id: "trellis-spec",
  async server(ctx) {
    return {
      ...await specs(ctx),
      "experimental.chat.system.transform": async (_, { system }) => {
        if (!ctx.directory || !existsSync(join(ctx.directory, ".trellis/.memory/facts.json"))) return;
        try {
          const facts = execFileSync("node", [join(ctx.directory, ".trellis/scripts/project-facts.cjs")], {
            encoding: "utf8", timeout: 1000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
          });
          if (facts && !system.includes(facts)) system.push(facts);
        } catch { /* Optional facts must not block the model request. */ }
      },
      "shell.env": async ({ sessionID }, { env }) => {
        if (typeof sessionID === "string" && /^[A-Za-z0-9_-]{1,155}$/.test(sessionID) && !env.TRELLIS_CONTEXT_ID) {
          env.TRELLIS_CONTEXT_ID = "kilo_" + sessionID;
        }
      },
    };
  },
};
`,
  );
  return files;
}
