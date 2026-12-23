import { execSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { collectCursorTemplates } from "../../src/configurators/cursor.js";
import { getAllScripts } from "../../src/templates/trellis/index.js";

it("gates Cursor dispatch by parent turn before any role starts", () => {
  const root = mkdtempSync(join(tmpdir(), "cursor-gate-"));
  const put = (file: string, text: string) => {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  try {
    const files = collectCursorTemplates();
    for (const [name, text] of files) put(name, text);
    for (const [name, text] of getAllScripts())
      put(`.trellis/scripts/${name}`, text);
    const { hooks } = JSON.parse(files.get(".cursor/hooks.json") ?? "{}");
    const fire = (event: string, fields: Record<string, unknown>) => {
      const input = {
        hook_event_name: event,
        conversation_id: "a",
        generation_id: "1",
        cursor_version: "test",
        cwd: root,
        ...fields,
      };
      return JSON.parse(
        execSync(hooks[event][0].command, {
          cwd: root,
          input: JSON.stringify(input),
          encoding: "utf8",
          timeout: 8000,
        }),
      );
    };
    const submit = (prompt: string) =>
      expect(fire("beforeSubmitPrompt", { prompt }).continue).toBe(true);
    const spawn = (subagent_type: string, extra = {}) =>
      fire("subagentStart", { subagent_type, ...extra }).permission;
    submit("查一下代码");
    for (const role of [
      "explore",
      "custom",
      "trellis-implement",
      "trellis-check",
    ]) {
      expect(
        spawn(role, { task: "请使用子代理", is_parallel_worker: true }),
      ).toBe("deny");
    }
    submit("请使用子代理");
    expect(spawn("explore")).toBe("allow");
    expect(spawn("custom", { generation_id: "2" })).toBe("deny");
    expect(spawn("custom", { parent_conversation_id: "b" })).toBe("deny");
    put(".trellis/config.yaml", "dispatch_mode: inline\n");
    expect(spawn("custom")).toBe("deny");
    put(".trellis/config.yaml", "dispatch_mode: auto\n");
    const task = ".trellis/tasks/demo";
    put(
      ".trellis/.runtime/sessions/cursor_a.json",
      JSON.stringify({ current_task: task }),
    );
    put(`${task}/task.json`, JSON.stringify({ status: "in_progress" }));
    const finalCheck = () =>
      spawn("trellis-check", {
        task: `Active task: ${task}\nFinal trellis-check\nReview changes`,
      });
    submit("继续");
    expect(spawn("custom")).toBe("deny");
    expect(finalCheck()).toBe("deny");
    put(`${task}/design.md`, "# Design");
    submit("不要使用子代理");
    expect(finalCheck()).toBe("deny");
    submit("继续");
    expect(spawn("trellis-check")).toBe("deny");
    put(`${task}/task.json`, JSON.stringify({ status: "planning" }));
    expect(finalCheck()).toBe("deny");
    put(`${task}/task.json`, JSON.stringify({ status: "in_progress" }));
    put(`${task}/prd.md`, "Review requirement");
    const injected = fire("preToolUse", {
      tool_name: "Task",
      tool_input: {
        subagent_type: "trellis-check",
        prompt: `Active task: ${task}\nFinal trellis-check\nReview changes`,
      },
    });
    expect(injected.updated_input.prompt).toContain("Review requirement");
    expect(
      spawn("trellis-check", { task: injected.updated_input.prompt }),
    ).toBe("allow");
    expect(finalCheck()).toBe("deny");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);
