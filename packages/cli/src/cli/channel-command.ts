import type { Command } from "commander";

export function addChannelCommand(program: Command): Command {
  return program
    .command("channel")
    .description(
      "Multi-agent collaboration runtime — spawn / coordinate / interrupt worker agents through a shared event log",
    );
}
