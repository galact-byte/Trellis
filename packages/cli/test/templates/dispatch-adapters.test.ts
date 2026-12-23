import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { collectPlatformTemplates } from "../../src/configurators/index.js";
import { getAllScripts } from "../../src/templates/trellis/index.js";

const cases = [
  [
    "reasonix",
    ".reasonix/settings.json",
    "UserPromptSubmit",
    "PreToolUse",
    "task",
  ],
  [
    "kiro",
    ".kiro/hooks/trellis-dispatch.json",
    "UserPromptSubmit",
    "PreToolUse",
    "invoke_sub_agent",
  ],
  [
    "copilot",
    ".github/hooks/trellis.json",
    "userPromptSubmitted",
    "preToolUse",
    "task",
  ],
  [
    "gemini",
    ".gemini/settings.json",
    "BeforeAgent",
    "BeforeTool",
    "codebase_investigator",
  ],
  ["qoder", ".qoder/settings.json", "UserPromptSubmit", "PreToolUse", "Agent"],
] as const;

for (const [platform, config, submit, before, tool] of cases) {
  it(`${platform} gates dispatch using generated commands`, () => {
    const root = mkdtempSync(join(tmpdir(), `gate-${platform}-`));
    try {
      const files = new Map(collectPlatformTemplates(platform));
      for (const [name, text] of getAllScripts())
        files.set(`.trellis/scripts/${name}`, text);
      for (const [name, text] of files) {
        mkdirSync(join(root, name, ".."), { recursive: true });
        writeFileSync(join(root, name), text);
      }
      const { hooks } = JSON.parse(files.get(config) ?? "{}");
      const run = (
        event: string,
        prompt = "",
        session = "s",
        name: string = tool,
        skill = "trellis-check",
      ) => {
        const groups = Array.isArray(hooks)
          ? hooks.filter((h) => h.trigger === event)
          : hooks[event];
        const commands: string[] = [];
        for (const group of groups) {
          if (group.match && !new RegExp(`^(${group.match})$`).test(name))
            continue;
          if (
            group.matcher &&
            group.matcher !== "subagent" &&
            !new RegExp(group.matcher).test(name)
          )
            continue;
          for (const hook of group.hooks ?? [group.action ?? group])
            commands.push(hook.command ?? hook.bash);
        }
        const command = commands.find((c) =>
          c.includes("inject-subagent-context.py"),
        );
        if (
          !command &&
          name === "read_file" &&
          (platform === "copilot" || platform === "reasonix")
        )
          return undefined;
        if (!command) throw new Error(`missing ${platform} ${event}`);
        const args =
          name === "run_skill"
            ? { name: skill }
            : { subagent_type: "custom", prompt: "请用子代理调研" };
        const payload =
          platform === "copilot" || platform === "reasonix"
            ? {
                event,
                sessionId: session,
                ...(event === submit
                  ? { prompt }
                  : { toolName: name, toolArgs: args }),
              }
            : {
                session_id: session,
                hook_event_name: event,
                ...(event === submit
                  ? { prompt }
                  : { tool_name: name, tool_input: args }),
              };
        const result = spawnSync(command, {
          cwd: root,
          shell: true,
          encoding: "utf8",
          timeout: 10000,
          input: JSON.stringify({ ...payload, cwd: root }),
        });
        if (platform === "reasonix" && result.status === 2) {
          expect(result.stderr).toMatch(/sub-agent/i);
          return "deny";
        }
        expect(result.status, result.stderr).toBe(0);
        const out = JSON.parse(result.stdout || "{}");
        return platform === "copilot"
          ? out.permissionDecision
          : platform === "gemini"
            ? out.decision
            : out.hookSpecificOutput?.permissionDecision;
      };
      expect(run(before)).toBe("deny");
      run(submit, "请用子代理调研");
      expect(run(before)).toBeUndefined();
      expect(run(before, "", "other")).toBe("deny");
      run(submit, "继续");
      expect(run(before)).toBe("deny");
      if (platform === "reasonix") {
        expect(run(before, "", "s", "fleet")).toBe("deny");
        expect(run(before, "", "s", "run_skill")).toBe("deny");
        expect(
          run(before, "", "s", "run_skill", "trellis-self-check"),
        ).toBeUndefined();
        expect(run(before, "", "s", "read_file")).toBeUndefined();
      }
      if (platform === "copilot" || platform === "gemini")
        expect(run(before, "", "s", "read_file")).toBeUndefined();
      if (platform === "gemini") {
        writeFileSync(
          join(root, ".gemini/agents/custom.md"),
          "---\nname: review_helper\n---\n",
        );
        expect(run(before, "", "s", "review_helper")).toBe("deny");
      }
      run(submit, "请用子代理调研");
      writeFileSync(
        join(root, ".trellis/config.yaml"),
        "dispatch_mode: inline\n",
      );
      expect(run(before)).toBe("deny");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60000);
}
