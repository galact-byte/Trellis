# `trellis mem` CLI Reference

Full flag reference for the seven subcommands. Pin this as the authoritative source — `trellis mem help` prints the same content at runtime, so anything here that drifts is a bug.

## Subcommands

| Command                | Purpose                                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `recall <query>`       | Search project Markdown by default (`--source history\|all` adds conversations). Source-linked excerpts; default `3` hits. |
| `read <ref...>`        | Expand one or more refs copied from `recall`, sharing one output budget.                                               |
| `list`                 | List sessions. Default subcommand when none is given.                                                                  |
| `search <keyword>`     | Find sessions whose contents match a keyword.                                                                          |
| `context <session-id>` | Drill into one session: top-N hit turns + surrounding context. Pair with `--grep` for keyword anchoring.               |
| `extract <session-id>` | Dump cleaned dialogue. Combine with `--phase` / `--grep` to slice.                                                     |
| `projects`             | List active project `cwd` values with session counts. Use this to discover which `--cwd` to pass to other subcommands. |

## Flags (apply where meaningful)

| Flag                                          | Subcommands       | Meaning                                                                                                                                                    |
| --------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--source docs\|history\|all`                 | recall            | Project documents (default), past conversations, or both.                                                                                                  |
| `--platform claude\|codex\|devin\|grok\|opencode\|pi\|zcode\|droid\|antigravity\|all` | all               | Default `all`; filters conversation sources. `devin` is Cognition Devin CLI (`sessions.db`), not `trellis init --devin` (Desktop). |
| `--since YYYY-MM-DD`                          | list / search     | Inclusive lower date bound.                                                                                                                                |
| `--until YYYY-MM-DD`                          | list / search     | Inclusive upper date bound.                                                                                                                                |
| `--global`                                    | list / search     | Include sessions from every project on this machine. Default is the current project `cwd`.                                                                 |
| `--cwd <path>`                                | recall / read / list / search | Force a specific project cwd instead of inferring from where you are. Pass the same value to `recall` and `read`.                              |
| `--limit N`                                   | recall / list / search | Cap output rows. Defaults: recall `3`, list/search `50`. `recall` does not support `--global`.                                                    |
| `--grep KW`                                   | extract / context | Filter turns by keyword. Multi-token AND when whitespace-separated.                                                                                        |
| `--phase brainstorm\|implement\|all`          | extract           | Slice session by Trellis task boundaries. `brainstorm` = `[task.py create, task.py start)`. `implement` = turns outside brainstorm windows. Default `all`. |
| `--turns N`                                   | context           | Number of hit turns to return. Default `3`.                                                                                                                |
| `--around N`                                  | context           | Surrounding turns to include per hit. Default `1`.                                                                                                         |
| `--max-chars N`                               | recall / read / context | Character budget. Defaults: recall stdout `3000`, read stdout `4000`, context text `6000`.                                                         |
| `--include-children`                          | search / context  | Merge OpenCode, Droid, or Antigravity sub-agent sessions into their parent session.                                                                        |
| `--json`                                      | all               | Emit machine-parseable JSON instead of human-readable output.                                                                                              |

## Common one-liners

```bash
# Was a convention or decision already written down in this project?
trellis mem recall "idempotency key"

# Find the original discussion, then expand only the ref that lacks context.
trellis mem recall "deadlock" --source history
trellis mem read "<ref copied from recall>"

# What past sessions discussed "deadlock" anywhere on this machine?
trellis mem search "deadlock" --global --limit 20

# Inside a specific session, surface the top 5 turns that mention "lock contention"
# plus 2 turns of surrounding context.
trellis mem context 5842592d --grep "lock contention" --turns 5 --around 2

# Recover the brainstorm window for a session — useful when continuing a task
# the user started a week ago.
trellis mem extract 5842592d --phase brainstorm

# List every project this machine has Trellis sessions for, with counts.
trellis mem projects
```

## Output shapes

- **Default human output** (no `--json`): wrapped to a terminal, with session ids highlighted and turn markers visible. Suitable to read inline but messy to paste into a markdown file.
- **`--json`**: stable schema, safe to parse and process. When piping `mem` output into a follow-up step (e.g. summarizing for a Lessons section), prefer `--json`.

## Caveats

- **OpenCode V2, CodeBuddy, Cursor, and DeepSeek Harness raw history are not parsed.** Use `recall` for saved project knowledge, or read a Markdown/text export the user supplies.
- **Refs are fingerprinted.** Copy them verbatim from `recall`; if the source changed or moved, `read` reports it and you should recall again.
- **`--platform devin` is Cognition Devin CLI** (`~/.local/share/devin/cli/sessions.db`). It is not `trellis init --devin` (Devin Desktop / Cascade) and not Factory Droid.
- **`--phase` slicing depends on `task.py create` / `task.py start` invocations appearing in the recorded bash calls of the session.** Sessions where the user ran `task.py` from a different terminal — outside the recorded AI loop — will not have phase boundaries. `--phase all` is the safe fallback.
- **`mem` indexes platform JSONL files directly.** If the user has cleared their Claude / Codex / Pi session storage, `mem` cannot recover what is no longer on disk.
- **`mem` is read-only.** No remote sync, no edits to platform JSONL. Any write you do based on `mem` findings is your own follow-up call into the editing tools available to you.

## When you need more than this reference

Run `trellis mem help` in the user's shell. The runtime help is authoritative and will be ahead of this reference during fast-moving beta releases.
