import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { collectCodexTemplates } from "../../src/configurators/codex.js";
import { getAllScripts } from "../../src/templates/trellis/index.js";

it("binds generated Codex spawn hooks to the parent session and turn", () => {
  const root = mkdtempSync(join(tmpdir(), "codex-gate-"));
  const files = collectCodexTemplates();
  try {
    for (const [name, text] of getAllScripts())
      files.set(`.trellis/scripts/${name}`, text);
    for (const [name, text] of files) {
      mkdirSync(join(root, name, ".."), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    const { hooks } = JSON.parse(files.get(".codex/hooks.json") ?? "{}");
    const run = (event: string, extra = {}) => {
      const group = hooks[event].find(
        (entry: { matcher?: string }) =>
          !entry.matcher || new RegExp(entry.matcher).test("spawn_agent"),
      );
      const command = group.hooks.find((h: { command: string }) =>
        h.command.includes("inject-subagent-context.py"),
      ).command;
      return spawnSync(command, {
        shell: true,
        cwd: root,
        encoding: "utf8",
        timeout: 8000,
        input: JSON.stringify({
          hook_event_name: event,
          session_id: "s",
          turn_id: "1",
          cwd: root,
          ...extra,
        }),
      }).status;
    };
    const spawn = (extra = {}) =>
      run("PreToolUse", {
        tool_name: "spawn_agent",
        tool_input: { agent_type: "explorer", message: "请用子代理调研" },
        ...extra,
      });
    expect(spawn()).toBe(2);
    expect(run("UserPromptSubmit", { prompt: "请用子代理调研" })).toBe(0);
    expect(spawn()).toBe(0);
    expect(spawn({ turn_id: "2" })).toBe(2);
    expect(spawn({ session_id: "other" })).toBe(2);
    expect(spawn({ agent_id: "child" })).toBe(2);
    writeFileSync(
      join(root, ".trellis/config.yaml"),
      "codex:\n  dispatch_mode: inline\n",
    );
    expect(spawn()).toBe(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);
