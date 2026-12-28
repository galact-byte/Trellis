/* global process */
/**
 * Trellis Dynamic Spec Injection Plugin
 *
 * OpenCode tool hooks cannot add context to the current model turn. A FULL
 * spec emission therefore blocks the write once with a model-visible error;
 * the shared Python engine records the emission, so the model's retry proceeds.
 */

import { execFileSync } from "child_process";
import { existsSync } from "fs";
import { dirname, join } from "path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

function runSpecHook(directory, payload, configDir, debugLog) {
  const hookPath = join(
    directory,
    configDir,
    "hooks",
    "inject-spec-context.py",
  );
  if (!existsSync(hookPath)) return null;

  let launcher;
  try {
    if (dirname(fileURLToPath(import.meta.url)) === join(directory, configDir, "lib")) {
      launcher = createRequire(import.meta.url)("../../.trellis/scripts/python.cjs");
    }
  } catch { /* Older launchers and bundled plugins use the subprocess. */ }
  try {
    const direct = launcher?.runSpec?.(hookPath, payload, 15000);
    if (direct && direct.status !== 0) throw direct.error ?? new Error(`Spec hook exited ${direct.status}`);
    const stdout = direct?.stdout ?? execFileSync(
      "node",
      [join(directory, ".trellis/scripts/python.cjs"), hookPath],
      {
        cwd: directory,
        encoding: "utf-8",
        input: JSON.stringify(payload),
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 15000,
      },
    );
    if (!stdout.trim()) return null;
    const parsed = JSON.parse(stdout);
    return parsed?.hookSpecificOutput ?? null;
  } catch (error) {
    debugLog?.(
      "spec",
      "Spec hook failed open:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

function buildToolPayload(directory, input, output) {
  const tool = input?.tool?.toLowerCase();
  const args = output?.args;
  if (!args) return null;

  if (tool === "edit" || tool === "write") {
    if (typeof args.filePath !== "string" || !args.filePath.trim()) return null;
    return {
      hook_event_name: "PreToolUse",
      session_id: input?.sessionID,
      cwd: directory,
      tool_name: tool === "edit" ? "Edit" : "Write",
      tool_input: { file_path: args.filePath },
    };
  }

  if (tool === "apply_patch") {
    if (typeof args.patchText !== "string" || !args.patchText.trim())
      return null;
    return {
      hook_event_name: "PreToolUse",
      session_id: input?.sessionID,
      cwd: directory,
      tool_name: "apply_patch",
      tool_input: { command: args.patchText },
    };
  }

  return null;
}

export const specPlugin =
  (configDir, debugLog) =>
  async ({ directory }) => {
    const specs = new Map();
    return {
      "experimental.chat.messages.transform": async (_, { messages }) => {
        // Only the provider copy gets a synthetic part. Never mutate a stored tool result.
        if (!Array.isArray(messages) || !specs.size) return;
        let end = messages.length;
        for (let i = messages.length - 1; i >= 0; --i) {
          const { info, parts } = messages[i];
          if (info?.role !== "user") continue;
          const session = specs.get(info.sessionID);
          const turn = messages.slice(i + 1, end);
          end = i;
          if (!session || !Array.isArray(parts)) continue;
          const extra = [];
          for (const message of turn) {
            for (const part of message.parts ?? []) {
              if (part.type !== "tool" || part.sessionID !== info.sessionID)
                continue;
              const text = session.get(part.callID);
              if (text && !parts.some((p) => p.synthetic && p.text === text))
                extra.push({ type: "text", synthetic: true, text });
            }
          }
          if (extra.length)
            messages[i] = { ...messages[i], parts: [...extra, ...parts] };
        }
      },
      event: async ({ event }) => {
        if (
          process.env.TRELLIS_HOOKS === "0" ||
          process.env.TRELLIS_DISABLE_HOOKS === "1"
        ) {
          return;
        }
        if (event?.type === "session.deleted")
          specs.delete(event.properties?.info?.id);
        if (
          event?.type !== "session.compacted" ||
          !event?.properties?.sessionID
        ) {
          return;
        }

        specs.delete(event.properties.sessionID);
        runSpecHook(
          directory,
          {
            hook_event_name: "SessionStart",
            session_id: event.properties.sessionID,
            source: "compact",
            cwd: directory,
          },
          configDir,
          debugLog,
        );
      },

      "tool.execute.after": async (input, output) => {
        if (
          process.env.TRELLIS_HOOKS === "0" ||
          process.env.TRELLIS_DISABLE_HOOKS === "1"
        )
          return;
        if (
          input?.tool !== "read" ||
          !input.sessionID ||
          !input.callID ||
          output?.error
        )
          return;
        const path = input.args?.filePath;
        if (typeof path !== "string" || !path.trim()) return;
        const result = runSpecHook(
          directory,
          {
            hook_event_name: "PostToolUse",
            session_id: input.sessionID,
            cwd: directory,
            tool_name: "Read",
            tool_input: { file_path: path },
          },
          configDir,
          debugLog,
        );
        if (
          typeof result?.additionalContext !== "string" ||
          !result.additionalContext.trim()
        )
          return;
        const session = specs.get(input.sessionID) ?? new Map();
        session.set(input.callID, result.additionalContext);
        specs.set(input.sessionID, session);
      },

      "tool.execute.before": async (input, output) => {
        if (
          process.env.TRELLIS_HOOKS === "0" ||
          process.env.TRELLIS_DISABLE_HOOKS === "1"
        ) {
          return;
        }

        const payload = buildToolPayload(directory, input, output);
        if (!payload) return;

        const result = runSpecHook(directory, payload, configDir, debugLog);
        const context = result?.additionalContext;
        if (
          result?.permissionDecision !== "deny" ||
          typeof context !== "string" ||
          !context.trim()
        ) {
          return;
        }

        if (!input.sessionID || !input.callID) {
          throw new Error(
            "Read the matching .trellis/spec rules for this path, then retry.",
          );
        }
        const session = specs.get(input.sessionID) ?? new Map();
        session.set(input.callID, context);
        specs.set(input.sessionID, session);
        throw new Error("Apply the supplied project rules, then retry.");
      },
    };
  };
