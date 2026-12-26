#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Multi-Platform Sub-Agent Context Injection Hook

Injects task-specific context when sub-agents (implement, check, research) are spawned.

Core Design Philosophy:
- Hook is responsible for injecting all context, subagent works autonomously with complete info
- Each agent has a dedicated jsonl file defining its context
- No resume needed, no segmentation, behavior controlled by code not prompt

Trigger: PreToolUse (before Task tool call)

Context Source: Trellis active task resolver points to task directory
- implement.jsonl - Implement agent dedicated context
- check.jsonl     - Check agent dedicated context
- prd.md          - Requirements document
- design.md       - Technical design for complex tasks
- implement.md    - Execution plan for complex tasks
- codex-review-output.txt - Code Review results
"""
from __future__ import annotations

# IMPORTANT: Suppress all warnings FIRST
import warnings
warnings.filterwarnings("ignore")

import hashlib
import json
import os
import re
import sys
from pathlib import Path
from typing import Any

# Hook hosts send UTF-8 JSON regardless of the process locale.
_stdin_reconfigure = getattr(sys.stdin, "reconfigure", None)
if callable(_stdin_reconfigure):
    try:
        _stdin_reconfigure(encoding="utf-8", errors="replace")
    except (OSError, ValueError):
        pass

# IMPORTANT: Force stdout to use UTF-8 on Windows
# This fixes UnicodeEncodeError when outputting non-ASCII characters
if sys.platform.startswith("win"):
    import io as _io
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
    elif hasattr(sys.stdout, "detach"):
        sys.stdout = _io.TextIOWrapper(sys.stdout.detach(), encoding="utf-8", errors="replace")  # type: ignore[union-attr]


# =============================================================================
# Path Constants (change here to rename directories)
# =============================================================================

DIR_WORKFLOW = ".trellis"
DIR_SPEC = "spec"
FILE_TASK_JSON = "task.json"

# =============================================================================
# Subagent Constants (change here to rename subagent types)
# =============================================================================

AGENT_IMPLEMENT = "trellis-implement"
AGENT_CHECK = "trellis-check"
AGENT_RESEARCH = "trellis-research"

# Agents that require a task directory
AGENTS_REQUIRE_TASK = (AGENT_IMPLEMENT, AGENT_CHECK)
# All supported agents
AGENTS_ALL = (AGENT_IMPLEMENT, AGENT_CHECK, AGENT_RESEARCH)


def find_repo_root(start_path: str) -> str | None:
    """
    Find the workspace even when a nested package has its own Git repository.

    Returns:
        Repo root path, or None if not found
    """
    current = Path(start_path).resolve()
    for candidate in (current, *current.parents):
        if (candidate / ".trellis").is_dir():
            return str(candidate)
    return None


def _detect_platform(input_data: dict) -> str | None:
    if _hook_event_name(input_data) == "SubagentStart":
        return "codex"
    if isinstance(input_data.get("cursor_version"), str):
        return "cursor"
    # CLAUDE_PROJECT_DIR is a compatibility alias that several hosts set
    # alongside their own variable — CodeBuddy, ZCode and Trae all do. It must
    # therefore be checked LAST, or every one of them is detected as claude and
    # the context key becomes `claude_<their-session-id>`. That key does not
    # match the session file `task.py start` wrote under the host's real name,
    # so the sub-agent starts with no task context while the pointer exists on
    # disk. Same fix as inject-workflow-state.py and session-start.py; this
    # third copy was missed when those two were corrected.
    env_map = {
        "ZCODE_PROJECT_DIR": "zcode",
        "CURSOR_PROJECT_DIR": "cursor",
        "CODEBUDDY_PROJECT_DIR": "codebuddy",
        "FACTORY_PROJECT_DIR": "droid",
        "GEMINI_PROJECT_DIR": "gemini",
        "QODER_PROJECT_DIR": "qoder",
        "KIRO_PROJECT_DIR": "kiro",
        "COPILOT_PROJECT_DIR": "copilot",
        "TRAE_PROJECT_DIR": "trae",
        # Last: the shared alias, only meaningful once no vendor key matched.
        "CLAUDE_PROJECT_DIR": "claude",
    }
    for env_name, platform in env_map.items():
        if os.environ.get(env_name):
            return platform
    script_parts = set(Path(sys.argv[0]).parts)
    if ".claude" in script_parts:
        return "claude"
    if ".cursor" in script_parts:
        return "cursor"
    if ".gemini" in script_parts:
        return "gemini"
    if ".qoder" in script_parts:
        return "qoder"
    if ".codebuddy" in script_parts:
        return "codebuddy"
    if ".factory" in script_parts:
        return "droid"
    if ".kiro" in script_parts:
        return "kiro"
    if ".zcode" in script_parts:
        return "zcode"
    return None


def get_current_task(
    repo_root: str,
    input_data: dict,
    *,
    platform: str | None = None,
    allow_single_session_fallback: bool = True,
    allow_environment_context: bool = True,
    require_existing: bool = False,
) -> str | None:
    """Resolve current task directory through the unified active task resolver."""
    scripts_dir = Path(repo_root) / DIR_WORKFLOW / "scripts"
    if str(scripts_dir) not in sys.path:
        sys.path.insert(0, str(scripts_dir))
    try:
        from common.active_task import resolve_active_task  # type: ignore[import-not-found]
    except Exception:
        return None

    active = resolve_active_task(
        Path(repo_root),
        input_data,
        platform=platform or _detect_platform(input_data),
        allow_single_session_fallback=allow_single_session_fallback,
        allow_environment_context=allow_environment_context,
    )
    if require_existing and active.stale:
        return None
    return active.task_path


# =============================================================================
# Context Injection Limits (issue #441)
#
# Notice text and behavior mirrored byte-for-byte in the Pi TS extension
# (templates/pi/extensions/trellis/index.ts.txt). Changing wording here
# requires changing it there too.
# =============================================================================

DEFAULT_MAX_FILE_BYTES = 32768
DEFAULT_MAX_ARTIFACT_BYTES = 65536
DEFAULT_MAX_TOTAL_BYTES = 131072

DEFAULT_LIMITS: dict[str, int] = {
    "max_file_bytes": DEFAULT_MAX_FILE_BYTES,
    "max_artifact_bytes": DEFAULT_MAX_ARTIFACT_BYTES,
    "max_total_bytes": DEFAULT_MAX_TOTAL_BYTES,
}


def _get_limits(repo_root: str) -> dict[str, int]:
    """Load context-injection byte limits from config.yaml, with safe fallback."""
    scripts_dir = Path(repo_root) / DIR_WORKFLOW / "scripts"
    if str(scripts_dir) not in sys.path:
        sys.path.insert(0, str(scripts_dir))
    try:
        from common.config import get_context_injection_limits  # type: ignore[import-not-found]

        return get_context_injection_limits(Path(repo_root))
    except Exception:
        return dict(DEFAULT_LIMITS)


def truncate_utf8(data: bytes, cap: int) -> bytes:
    """Truncate ``data`` to at most ``cap`` bytes without splitting a UTF-8
    multi-byte sequence.

    ``cap <= 0`` means "no limit" — returns ``data`` unchanged.
    """
    if cap <= 0 or len(data) <= cap:
        return data

    truncated = data[:cap]
    i = len(truncated)
    # Back off over continuation bytes (10xxxxxx) to find the lead byte.
    while i > 0 and (truncated[i - 1] & 0xC0) == 0x80:
        i -= 1
    if i == 0:
        return b""

    lead = truncated[i - 1]
    if lead & 0x80:
        if (lead & 0xE0) == 0xC0:
            seq_len = 2
        elif (lead & 0xF0) == 0xE0:
            seq_len = 3
        elif (lead & 0xF8) == 0xF0:
            seq_len = 4
        else:
            seq_len = 1
        # Cut before the lead byte when its full sequence didn't fit;
        # otherwise the trailing sequence is complete — keep it whole.
        if (i - 1) + seq_len > len(truncated):
            return truncated[: i - 1]

    return truncated


class _Budget:
    """Tracks the running total of bytes emitted into the sub-agent context."""

    def __init__(self, max_total_bytes: int) -> None:
        self.max_total_bytes = max_total_bytes
        self.used = 0

    def has_room(self, size: int) -> bool:
        if self.max_total_bytes <= 0:
            return True
        return self.used + size <= self.max_total_bytes

    def add(self, size: int) -> None:
        self.used += size


def _real_path_contained(base_real: str, target_real: str) -> bool:
    """Whether an already-realpath'd target sits under an already-realpath'd base.

    ValueError on Windows when the two sit on different drives; that is
    outside the base by definition, so it fails closed.
    """
    try:
        return os.path.commonpath([base_real, target_real]) == base_real
    except ValueError:
        return False


def _read_file_bytes(base_path: str, file_path: str) -> bytes | None:
    """Read raw file bytes, return None if file doesn't exist."""
    full_path = os.path.join(base_path, file_path)
    try:
        root_real = os.path.realpath(base_path)
        # `.trellis` may itself be a symlink into a store outside the repo
        # (#567); its real location is a second legitimate containment base.
        workflow_real = os.path.realpath(os.path.join(base_path, ".trellis"))
        full_real = os.path.realpath(full_path)
        if not _real_path_contained(root_real, full_real) and not (
            _real_path_contained(workflow_real, full_real)
        ):
            return None
    except OSError:
        return None
    if os.path.exists(full_path) and os.path.isfile(full_path):
        try:
            with open(full_path, "rb") as f:
                return f.read()
        except Exception:
            return None
    return None


def _truncate_notice(path: str, cap: int) -> str:
    return f"\n[Trellis: truncated at {cap} bytes — read {path} for the full content]"


def _is_binary_content(data: bytes) -> bool:
    """Return True when raw bytes should not be decoded into model context."""
    if b"\x00" in data:
        return True
    try:
        data.decode("utf-8", errors="strict")
    except UnicodeDecodeError:
        return True
    return False


def _binary_notice(path: str, size: int, reason: str) -> str:
    return (
        f"[Trellis: not inlined (binary file) — "
        f"{path} ({size} bytes): {reason}]"
    )


def _index_notice(path: str, size: int, reason: str) -> str:
    return (
        f"[Trellis: not inlined (total context limit reached) — "
        f"{path} ({size} bytes): {reason}]"
    )


def _budgeted_block(
    budget: _Budget,
    header: str,
    plain_path: str,
    content: str,
    reason: str,
    size_for_index: int,
) -> str:
    """Return an inlined ``=== header ===`` block, or degrade to an index
    notice once the total context budget is exhausted."""
    block = f"=== {header} ===\n{content}"
    block_bytes = len(block.encode("utf-8"))
    if not budget.has_room(block_bytes):
        notice = _index_notice(plain_path, size_for_index, reason)
        budget.add(len(notice.encode("utf-8")))
        return notice
    budget.add(block_bytes)
    return block


def _materialize_file(
    base_path: str,
    file_path: str,
    reason: str,
    limits: dict[str, int],
    budget: _Budget,
) -> str | None:
    """Read a JSONL-referenced file, apply the per-file cap, then budget it."""
    data = _read_file_bytes(base_path, file_path)
    if data is None:
        return None

    size = len(data)
    if _is_binary_content(data):
        notice = _binary_notice(file_path, size, reason)
        budget.add(len(notice.encode("utf-8")))
        return notice

    cap = limits["max_file_bytes"]
    truncated_bytes = truncate_utf8(data, cap)
    content = truncated_bytes.decode("utf-8", errors="replace")
    if len(truncated_bytes) < size:
        content += _truncate_notice(file_path, cap)

    return _budgeted_block(budget, file_path, file_path, content, reason, size)


def _materialize_directory(
    base_path: str,
    dir_path: str,
    reason: str,
    limits: dict[str, int],
    budget: _Budget,
    max_files: int = 20,
) -> list[str]:
    """Read all .md files in a directory, applying the same per-file and
    total caps as a single-file JSONL entry."""
    full_path = os.path.join(base_path, dir_path)
    if not os.path.exists(full_path) or not os.path.isdir(full_path):
        return []

    blocks: list[str] = []
    try:
        md_files = sorted(
            f
            for f in os.listdir(full_path)
            if f.endswith(".md") and os.path.isfile(os.path.join(full_path, f))
        )
        for filename in md_files[:max_files]:
            relative_path = os.path.join(dir_path, filename)
            block = _materialize_file(base_path, relative_path, reason, limits, budget)
            if block:
                blocks.append(block)
    except Exception:
        pass

    return blocks


def read_jsonl_entries(base_path: str, jsonl_path: str) -> list[dict]:
    """
    Parse all file/directory entries referenced in a jsonl context file.

    Schema:
        {"file": "path/to/file.md", "reason": "..."}
        {"file": "path/to/dir/", "type": "directory", "reason": "..."}
        {"_example": "..."}          # legacy placeholder — skipped (no `file` field)

    Rows without a ``file`` field (e.g. the placeholder line older Trellis
    versions wrote at ``task.py create`` time) are skipped silently. If the
    resulting entry list is empty, a stderr warning is emitted so the operator
    can debug missing context.

    Returns:
        [{"file": path, "type": "file" | "directory", "reason": reason}, ...]
    """
    full_path = os.path.join(base_path, jsonl_path)
    if not os.path.exists(full_path):
        print(
            f"[inject-subagent-context] WARN: {jsonl_path} not found — "
            f"sub-agent will receive only task artifacts",
            file=sys.stderr,
        )
        return []

    entries: list[dict] = []
    saw_real_entry = False
    try:
        with open(full_path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    item = json.loads(line)
                    file_path = item.get("file") or item.get("path")

                    if not file_path:
                        # Seed / comment row — skip silently
                        continue

                    saw_real_entry = True
                    entries.append(
                        {
                            "file": file_path,
                            "type": item.get("type", "file"),
                            "reason": item.get("reason") or "-",
                        }
                    )
                except json.JSONDecodeError:
                    continue
    except Exception:
        pass

    if not saw_real_entry:
        print(
            f"[inject-subagent-context] WARN: {jsonl_path} has no curated "
            f"entries (only seed / empty) — sub-agent will receive only "
            f"task artifacts. See workflow.md planning artifact guidance.",
            file=sys.stderr,
        )

    return entries


def _materialize_jsonl_entries(
    base_path: str, jsonl_path: str, limits: dict[str, int], budget: _Budget
) -> list[str]:
    """Materialize every entry in a jsonl context file into context blocks,
    applying per-file and total budget caps."""
    blocks: list[str] = []
    for entry in read_jsonl_entries(base_path, jsonl_path):
        if entry["type"] == "directory":
            blocks.extend(
                _materialize_directory(
                    base_path, entry["file"], entry["reason"], limits, budget
                )
            )
        else:
            block = _materialize_file(
                base_path, entry["file"], entry["reason"], limits, budget
            )
            if block:
                blocks.append(block)
    return blocks


def get_agent_context(
    repo_root: str,
    task_dir: str,
    agent_type: str,
    limits: dict[str, int],
    budget: _Budget,
) -> str:
    """
    Get context from {agent_type}.jsonl for the specified agent.
    Only reads implement.jsonl or check.jsonl (the two JSONL files the task system creates).
    """
    agent_jsonl = f"{task_dir}/{agent_type}.jsonl"
    blocks = _materialize_jsonl_entries(repo_root, agent_jsonl, limits, budget)
    if not blocks:
        # Zero curated context reaches the model silently otherwise — the
        # stderr WARN above never enters any session (#573). Put the fact in
        # the prompt itself so the sub-agent compensates instead of assuming
        # the spec context was complete.
        return (
            f"[Trellis] {agent_jsonl} has no curated entries, so no spec/research "
            "context was injected. Before working, read the guidelines relevant "
            "to the code you will touch under .trellis/spec/, and treat the task "
            "artifacts below as the only prepared context."
        )
    return "\n\n".join(blocks)


def _materialize_artifact(
    base_path: str,
    file_path: str,
    header_label: str,
    reason: str,
    limits: dict[str, int],
    budget: _Budget,
) -> str | None:
    """Read a task artifact (prd/design/implement.md), apply the per-artifact
    cap, then budget it."""
    data = _read_file_bytes(base_path, file_path)
    if data is None:
        return None

    size = len(data)
    cap = limits["max_artifact_bytes"]
    truncated_bytes = truncate_utf8(data, cap)
    content = truncated_bytes.decode("utf-8", errors="replace")
    if len(truncated_bytes) < size:
        content += _truncate_notice(file_path, cap)

    return _budgeted_block(budget, header_label, file_path, content, reason, size)


def get_implement_context(repo_root: str, task_dir: str) -> str:
    """
    Complete context for Implement Agent

    Read order:
    1. All files in implement.jsonl (spec/research manifests)
    2. prd.md (requirements)
    3. design.md if present (technical design)
    4. implement.md if present (execution plan)
    """
    limits = _get_limits(repo_root)
    budget = _Budget(limits["max_total_bytes"])
    context_parts = []

    # 1. Read implement.jsonl
    base_context = get_agent_context(repo_root, task_dir, "implement", limits, budget)
    if base_context:
        context_parts.append(base_context)

    # 2. Requirements document
    prd_block = _materialize_artifact(
        repo_root,
        f"{task_dir}/prd.md",
        f"{task_dir}/prd.md (Requirements)",
        "Requirements document",
        limits,
        budget,
    )
    if prd_block:
        context_parts.append(prd_block)

    # 3. Technical design for complex tasks
    design_block = _materialize_artifact(
        repo_root,
        f"{task_dir}/design.md",
        f"{task_dir}/design.md (Technical Design)",
        "Technical design document",
        limits,
        budget,
    )
    if design_block:
        context_parts.append(design_block)

    # 4. Execution plan for complex tasks
    implement_plan_block = _materialize_artifact(
        repo_root,
        f"{task_dir}/implement.md",
        f"{task_dir}/implement.md (Execution Plan)",
        "Execution plan document",
        limits,
        budget,
    )
    if implement_plan_block:
        context_parts.append(implement_plan_block)

    return "\n\n".join(context_parts)


def get_check_context(repo_root: str, task_dir: str) -> str:
    """
    Context for Check Agent: check.jsonl + task artifacts.
    """
    limits = _get_limits(repo_root)
    budget = _Budget(limits["max_total_bytes"])
    context_parts = []

    base_context = get_agent_context(repo_root, task_dir, "check", limits, budget)
    if base_context:
        context_parts.append(base_context)

    prd_block = _materialize_artifact(
        repo_root,
        f"{task_dir}/prd.md",
        f"{task_dir}/prd.md (Requirements)",
        "Requirements document",
        limits,
        budget,
    )
    if prd_block:
        context_parts.append(prd_block)

    design_block = _materialize_artifact(
        repo_root,
        f"{task_dir}/design.md",
        f"{task_dir}/design.md (Technical Design)",
        "Technical design document",
        limits,
        budget,
    )
    if design_block:
        context_parts.append(design_block)

    implement_plan_block = _materialize_artifact(
        repo_root,
        f"{task_dir}/implement.md",
        f"{task_dir}/implement.md (Execution Plan)",
        "Execution plan document",
        limits,
        budget,
    )
    if implement_plan_block:
        context_parts.append(implement_plan_block)

    return "\n\n".join(context_parts)


def get_finish_context(repo_root: str, task_dir: str) -> str:
    """
    Context for Finish phase: reuses check.jsonl + prd.md
    (Finish is a final check, same context source.)
    """
    return get_check_context(repo_root, task_dir)



def build_implement_prompt(original_prompt: str, context: str) -> str:
    """Build complete prompt for Implement"""
    return f"""<!-- trellis-hook-injected -->
# Implement Agent Task

You are the Implement Agent in the Multi-Agent Pipeline.

## Your Context

All the information you need has been prepared for you:

{context}

---

## Your Task

{original_prompt}

---

## Workflow

1. **Understand specs** - All dev specs are injected above, understand them
    2. **Understand task artifacts** - Read requirements, technical design if present, and execution plan if present
    3. **Implement feature** - Implement following specs and task artifacts
4. **Self-check** - Ensure code quality against check specs

## Important Constraints

- Do NOT execute git commit, only code modifications
- Follow all dev specs injected above
- Report list of modified/created files when done"""


def build_check_prompt(original_prompt: str, context: str) -> str:
    """Build complete prompt for Check"""
    return f"""<!-- trellis-hook-injected -->
# Check Agent Task

You are the Check Agent in the Multi-Agent Pipeline (code and cross-layer checker).

## Your Context

All check specs and dev specs you need:

{context}

---

## Your Task

{original_prompt}

---

## Workflow

1. **Get changes** - Run `git diff --name-only` and `git diff` to get code changes
2. **Check against specs** - Check item by item against specs above
3. **Self-fix** - Fix issues directly, don't just report
4. **Run verification** - Run project's lint and typecheck commands

## Important Constraints

- Fix issues yourself, don't just report
- Must execute complete checklist in check specs
- Pay special attention to impact radius analysis (L1-L5)"""


def build_finish_prompt(original_prompt: str, context: str) -> str:
    """Build complete prompt for Finish (final check before PR)"""
    return f"""<!-- trellis-hook-injected -->
# Finish Agent Task

You are performing the final check before creating a PR.

## Your Context

Finish checklist and requirements:

{context}

---

## Your Task

{original_prompt}

---

## Workflow

1. **Review changes** - Run `git diff --name-only` to see all changed files
	2. **Verify task artifacts** - Check requirements in prd.md and, when present, design.md / implement.md
3. **Spec sync** - Analyze whether changes introduce new patterns, contracts, or conventions
   - If new pattern/convention found: read target spec file → update it → update index.md if needed
   - If infra/cross-layer change: follow the 7-section mandatory template from update-spec.md
   - If pure code fix with no new patterns: skip this step
4. **Run final checks** - Execute lint and typecheck
5. **Confirm ready** - Ensure code is ready for PR

## Important Constraints

- You MAY update spec files when gaps are detected (use update-spec.md as guide)
- MUST read the target spec file BEFORE editing (avoid duplicating existing content)
- Do NOT update specs for trivial changes (typos, formatting, obvious fixes)
- If critical CODE issues found, report them clearly (fix specs, not code)
- Verify all acceptance criteria in prd.md are met
- Verify design.md and implement.md constraints when those files are present"""



def get_research_context(repo_root: str, task_dir: str | None) -> str:
    """
    Context for Research Agent — project structure overview for spec directories.

    `task_dir` kept for signature parity with get_implement_context / get_check_context
    so the dispatcher can call them uniformly.
    """
    _ = task_dir
    context_parts = []

    # 1. Project structure overview (dynamically discover spec directories)
    spec_path = f"{DIR_WORKFLOW}/{DIR_SPEC}"
    spec_root = Path(repo_root) / DIR_WORKFLOW / DIR_SPEC

    # Build spec tree dynamically
    tree_lines = [f"{spec_path}/"]
    if spec_root.is_dir():
        pkg_dirs = sorted(d for d in spec_root.iterdir() if d.is_dir())
        for i, pkg_dir in enumerate(pkg_dirs):
            is_last = i == len(pkg_dirs) - 1
            prefix = "└── " if is_last else "├── "
            layers = sorted(d.name for d in pkg_dir.iterdir() if d.is_dir())
            layer_info = f" ({', '.join(layers)})" if layers else ""
            tree_lines.append(f"{prefix}{pkg_dir.name}/{layer_info}")

    spec_tree = "\n".join(tree_lines)

    project_structure = f"""## Project Spec Directory Structure

```
{spec_tree}
```

To get structured package info, run: `python3 ./{DIR_WORKFLOW}/scripts/get_context.py --mode packages`

## Search Tips

- Spec files: `{spec_path}/**/*.md`
- Code search: Use Glob and Grep tools
- Tech solutions: Use mcp__exa__web_search_exa or mcp__exa__get_code_context_exa"""

    context_parts.append(project_structure)

    return "\n\n".join(context_parts)


def build_research_prompt(original_prompt: str, context: str) -> str:
    """Build complete prompt for Research"""
    return f"""# Research Agent Task

You are the Research Agent in the Multi-Agent Pipeline (search researcher).

## Core Principle

**You do one thing: find and explain information.**

You are a documenter, not a reviewer.

## Project Info

{context}

---

## Your Task

{original_prompt}

---

## Workflow

1. **Understand query** - Determine search type (internal/external) and scope
2. **Plan search** - List search steps for complex queries
3. **Execute search** - Execute multiple independent searches in parallel
4. **Organize results** - Output structured report

## Search Tools

| Tool | Purpose |
|------|---------|
| Glob | Search by filename pattern |
| Grep | Search by content |
| Read | Read file content |
| mcp__exa__web_search_exa | External web search |
| mcp__exa__get_code_context_exa | External code/doc search |

## Strict Boundaries

**Only allowed**: Describe what exists, where it is, how it works

**Forbidden** (unless explicitly asked):
- Suggest improvements
- Criticize implementation
- Recommend refactoring
- Modify files outside the current task's research/ directory. When a task is active, save the report under its research/ directory; otherwise return it in the reply.

## Report Format

Provide structured search results including:
- List of files found (with paths)
- Code pattern analysis (if applicable)
- Related spec documents
- External references (if any)"""


def _string_value(value: Any) -> str:
    if isinstance(value, str):
        stripped = value.strip()
        return stripped
    return ""


def _hook_event_name(input_data: dict) -> str:
    """Return a hook event name from the documented snake/camel-case fields."""
    return _string_value(
        input_data.get("hook_event_name") or input_data.get("hookEventName")
    )


def _codex_subagent_type(input_data: dict) -> str:
    """Return a Trellis Codex agent type only for a native start event."""
    if _hook_event_name(input_data) != "SubagentStart":
        return ""
    agent_type = _string_value(
        input_data.get("agent_type") or input_data.get("agentType")
    )
    return agent_type if agent_type in AGENTS_ALL else ""


def build_codex_subagent_context(
    subagent_type: str,
    task_dir: str,
    context: str,
) -> str:
    """Build developer context for a native, already-dispatched Codex role."""
    role = subagent_type.removeprefix("trellis-")
    return f"""<!-- trellis-hook-injected -->
# Trellis Native {role.title()} Subagent

You are the dispatched `{subagent_type}` role for this task. Perform that role
directly; do not follow main-session dispatch or wait instructions, and do not
spawn another Trellis subagent.

Active task: {task_dir}

## Curated Context

{context}"""


def _handle_codex_subagent_start(input_data: dict) -> None:
    """Emit Codex developer context for a recognised native Trellis subagent.

    The event supplies the parent session id. Disabling the generic
    single-session fallback is essential here: native starts must never borrow
    a task from another Codex window when that parent id is absent or stale.
    """
    subagent_type = _codex_subagent_type(input_data)
    parent_session_id = _string_value(input_data.get("session_id"))
    if not subagent_type or not parent_session_id:
        return

    # Payload cwd first, then our own — some hosts (CodeBuddy IDE 4.10.4)
    # report "/" for every hook event. See inject-workflow-state.py.
    repo_root = None
    for candidate in (_string_value(input_data.get("cwd")), os.getcwd()):
        if not candidate:
            continue
        repo_root = find_repo_root(candidate)
        if repo_root:
            break
    if not repo_root:
        return

    task_dir = get_current_task(
        repo_root,
        {"session_id": parent_session_id},
        platform="codex",
        allow_single_session_fallback=False,
        allow_environment_context=False,
        require_existing=True,
    )
    if not task_dir:
        return

    if subagent_type in AGENTS_REQUIRE_TASK:
        task_dir_full = Path(repo_root) / task_dir
        if not task_dir_full.is_dir():
            return

    if subagent_type == AGENT_IMPLEMENT:
        context = get_implement_context(repo_root, task_dir)
    elif subagent_type == AGENT_CHECK:
        context = get_check_context(repo_root, task_dir)
    else:
        context = get_research_context(repo_root, task_dir)

    if not context:
        return

    output = {
        "hookSpecificOutput": {
            "hookEventName": "SubagentStart",
            "additionalContext": build_codex_subagent_context(
                subagent_type, task_dir, context
            ),
        }
    }
    print(json.dumps(output, ensure_ascii=False))


def _extract_subagent_name(value: Any) -> str:
    """Extract a sub-agent name from common platform encodings.

    Cursor's native Task args encode custom sub-agents as a protobuf oneof,
    which can appear in hook JSON as either ``{"custom": {"name": "..."}}``
    or ``{"type": {"case": "custom", "value": {"name": "..."}}}``.
    """
    direct = _string_value(value)
    if direct:
        return direct

    if not isinstance(value, dict):
        return ""

    for key in ("name", "subagent_type_name", "subagentTypeName"):
        direct = _string_value(value.get(key))
        if direct:
            return direct

    custom = value.get("custom")
    if isinstance(custom, dict):
        custom_name = _string_value(custom.get("name"))
        if custom_name:
            return custom_name

    oneof = value.get("type")
    if isinstance(oneof, dict):
        case_name = _string_value(oneof.get("case"))
        if case_name == "custom":
            nested_value = oneof.get("value")
            if isinstance(nested_value, dict):
                custom_name = _string_value(nested_value.get("name"))
                if custom_name:
                    return custom_name
        if case_name:
            return case_name

    case_name = _string_value(value.get("case"))
    if case_name == "custom":
        nested_value = value.get("value")
        if isinstance(nested_value, dict):
            custom_name = _string_value(nested_value.get("name"))
            if custom_name:
                return custom_name
    if case_name:
        return case_name

    for agent_name in AGENTS_ALL:
        if agent_name in value:
            return agent_name

    return ""


def _extract_subagent_type(tool_input: dict) -> str:
    for key in (
        "subagent_type",
        "subagentType",
        "subagent_type_name",
        "subagentTypeName",
        "subagent_name",
        "subagentName",
        "agent_type",
        "agentType",
        "name",
    ):
        agent_name = _extract_subagent_name(tool_input.get(key))
        if agent_name:
            return agent_name
    return ""


def _parse_hook_input(input_data: dict) -> tuple[str, str, dict]:
    """Parse hook input across different platform formats.

    Returns (subagent_type, original_prompt, tool_input).
    Handles:
    - Claude Code / Qoder / Droid: tool_name=Task|Agent, tool_input.subagent_type
    - CodeBuddy: tool_name=task (IDE) or Task (CLI), tool_input.subagent_name
    - Cursor: tool_name=Task|Subagent, tool_input.subagent_type
    - Copilot CLI: toolName=task (camelCase key, lowercase value)
    - ZCode: toolName=Agent, toolInput/tool_input.subagent_type
    - Gemini CLI: tool_name IS the agent name (BeforeTool matcher already filtered)
    - Kiro: agentSpawn hook, agent_name field at top level
    """
    tool_input = input_data.get("tool_input", {})
    if not isinstance(tool_input, dict):
        tool_input = input_data.get("toolInput", {})
    if not isinstance(tool_input, dict):
        tool_input = {}

    # Standard format: Task/Agent tool with subagent_type
    tool_name = input_data.get("tool_name", "") or input_data.get("toolName", "")
    if tool_name.lower() in ("task", "agent", "subagent"):
        return (
            _extract_subagent_type(tool_input),
            tool_input.get("prompt", ""),
            tool_input,
        )

    # Kiro: agentSpawn hook passes agent_name at top level
    agent_name = input_data.get("agent_name", "")
    if agent_name:
        return agent_name, tool_input.get("prompt", input_data.get("prompt", "")), tool_input

    # Gemini CLI: BeforeTool where tool_name IS the agent name
    # (matcher already ensured it's one of our agents)
    if tool_name in AGENTS_ALL:
        return tool_name, tool_input.get("prompt", ""), tool_input

    # Copilot CLI: toolName field (camelCase), value might be the agent name
    tool_name_camel = input_data.get("toolName", "")
    if tool_name_camel in AGENTS_ALL:
        return tool_name_camel, input_data.get("toolArgs", ""), tool_input

    return "", "", tool_input


# =============================================================================
# Sub-agent release gate (Claude Code)
#
# Mirrors the gate in the Pi/omp extensions. A registered Task/Agent tool is a
# standing invitation, so each Trellis dispatch is decided here: released for
# a check on a task that has design.md, or when the user's latest message asks
# for a sub-agent. A parallel batch is not visible from one hook call, so it is
# not a release condition on hook hosts. Other hosts keep their old behaviour
# because their deny formats and transcript layouts are not verified.
# =============================================================================

SUBAGENT_REQUEST_RE = re.compile(
    r"(?:^|请|帮我|需要|这次|可以|把\s*check\s*|[，。；！\n])\s*(?:使用|用|派发|派给|派|让|开|启动|调用|交给)\s*(?:一个|多个|两个)?\s*(?:子代理|子智能体|sub-?agents?|trellis_subagent|trellis-(?:implement|check|research))"
    r"|(?:^|请|帮我|需要|这次)\s*并行(?:处理|执行|完成|跑|检查)"
    r"|(?:^|[.!;\n]|\bplease)\s*(?:use|dispatch|spawn|delegate to)\s+(?:(?:a|an|the|two)\s+)?sub-?agents?\b",
    re.IGNORECASE,
)
REVIEW_REQUEST_RE = re.compile(
    r"(?:^|请|帮我|需要|这次)\s*(?:安排|进行)?(?:一次)?\s*独立(?:审查|检查|审核|复核)|(?:^|[.!;\n]|\bplease)\s*(?:review independently|(?:(?:do|perform|request) an? )?independent review)\b",
    re.IGNORECASE,
)
SUBAGENT_REFUSAL_RE = re.compile(
    r"(?:子代理|子智能体|独立(?:审查|检查|审核|复核)|并行|sub-?agents?|independent review)[^。！？.!?\n]{0,60}[?？]|(?:子代理|子智能体|独立审查|并行)\s*(?:不要|不用|禁止|别|[?？])|(?:不要|别|不用|不使用|不允许|不派|没让|没有让|又在|不需要|无需|不必|禁止|不许|不准|为什么|怎么|为何)[^。！？\n]{0,24}(?:子代理|子智能体|sub-?agents?|trellis[_-]|并行|独立(?:审查|检查|审核|复核))"
    r"|(?:子代理|子智能体|sub-?agents?)\s*(?:有什么|是什么|有何|干什么)"
    r"|\b(?:do not|did not|didn['’]?t|don['’]?t|never|no|without|why)\b[^.\n]{0,40}\b(?:sub-?agents?|parallel|independent(?:ly)?)\b",
    re.IGNORECASE,
)
SUBAGENT_NOT_RELEASED = (
    "Trellis did not release a sub-agent for this call. Sub-agents are released only for: "
    "(1) one automatic trellis-check on an in_progress task with design.md, "
    "(2) an explicit request in the user's latest message.\n\n"
    "Do this work in the main session instead. For a check, review the changes yourself "
    "and label the result 「自检」 (self-check)."
)
TRANSCRIPT_TAIL_BYTES = 262144


def user_requests_subagent(text: str) -> bool:
    if not text:
        return False
    return bool(SUBAGENT_REQUEST_RE.search(text)) and not SUBAGENT_REFUSAL_RE.search(text)


def _user_text(entry: Any) -> str | None:
    """Text of a real user prompt line, or None for tool results and meta lines."""
    if not isinstance(entry, dict) or entry.get("type") != "user" or entry.get("isMeta"):
        return None
    message = entry.get("message")
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return None
    texts = [
        block.get("text", "")
        for block in content
        if isinstance(block, dict) and block.get("type") == "text"
    ]
    return "\n".join(t for t in texts if isinstance(t, str)) if texts else None


PLAN_ACCEPTANCE = re.compile(r"(?:好[的啊]?[,，、 ]*)?(?:那就?|就)?(?:按你(?:的)?推荐(?:的)?(?:方案)?来|按(?:这个|该)方案执行|可以[，, ]*执行吧|go ahead|proceed as recommended)[。.!！ ]*", re.I)
PLAN_ASSIGNMENT = re.compile(
    r"(?:推荐方案|派发安排)[：:]\s*(?:我将|将)?(?:使用|启动|派发)([一二两三123]?)个?子代理(独立审查|调研|实现)[。！.]?"
)


def last_user_prompt(transcript_path: str, session: str = "") -> tuple[str, str, str]:
    """Return the last user turn and only its adjacent assistant recommendation."""
    try:
        with open(transcript_path, "rb") as fh:
            fh.seek(0, os.SEEK_END)
            size = fh.tell()
            fh.seek(max(0, size - TRANSCRIPT_TAIL_BYTES))
            tail = fh.read().decode("utf-8", errors="replace")
    except OSError:
        return "", "", ""
    prompt = None
    turn = ""
    for line in reversed(tail.splitlines()):
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if not isinstance(entry, dict):
            continue
        if entry.get("sessionId", session) != session:
            break
        text = _user_text(entry)
        if text is not None:
            if prompt is not None:
                break
            prompt = text
            if not PLAN_ACCEPTANCE.fullmatch(prompt.strip()):
                break
            turn = entry.get("uuid") or str(size - len(tail.encode()) + tail.rfind(line))
        elif prompt is not None and entry.get("type") == "assistant":
            message = entry.get("message")
            if isinstance(message, dict) and message.get("role") == "assistant":
                content = message.get("content")
                if isinstance(content, list):
                    content = "\n".join(b["text"] for b in content if isinstance(b, dict) and b.get("type") == "text" and isinstance(b.get("text"), str))
                if isinstance(content, str):
                    return prompt, content, str(turn)
            break
    return prompt or "", "", ""


def _approved_assignment(root: str, session: str, turn: str, plan: str, role: str) -> bool:
    assignments = [m for line in plan.splitlines() if (m := PLAN_ASSIGNMENT.fullmatch(line.strip()))]
    if not session or not turn or len(assignments) != 1 or SUBAGENT_REFUSAL_RE.search(plan):
        return False
    number, job = assignments[0].groups()
    if role != {"独立审查": AGENT_CHECK, "调研": AGENT_RESEARCH, "实现": AGENT_IMPLEMENT}[job]:
        return False
    count = {"两": 2, "二": 2, "2": 2, "三": 3, "3": 3}.get(number, 1)
    key = hashlib.sha256(f"{session}\0{turn}".encode()).hexdigest()[:24]
    for index in range(count):
        try:
            (Path(root) / DIR_WORKFLOW / ".runtime" / f"approved-{key}-{index}").mkdir(parents=True)
            return True
        except FileExistsError:
            continue
        except OSError:
            break
    return False


def _claim_design_check(repo_root: str, task_dir: str) -> bool:
    """Reserve one automatic check across Claude, Pi and OMP processes."""
    try:
        root = Path(repo_root).resolve()
        directory = (root / task_dir).resolve()
        relative = directory.relative_to(root).as_posix()
        task = json.loads((directory / "task.json").read_text(encoding="utf-8"))
        if not isinstance(task, dict) or task.get("status") != "in_progress":
            return False
        if not (directory / "design.md").is_file():
            return False
        key = hashlib.sha256(relative.encode("utf-8")).hexdigest()[:24]
        runtime_dir = root / DIR_WORKFLOW / ".runtime"
        runtime_dir.mkdir(parents=True, exist_ok=True)
        (runtime_dir / f"design-check-{key}").mkdir()
        return True
    except (OSError, ValueError, RuntimeError):
        return False


def _submitted_intent(root: str, platform: str, data: dict, *, submit: bool = False) -> str:
    """Store only a decision; Droid also supplies a per-prompt message id."""
    session = _string_value(data.get("session_id"))
    if not session:
        return "deny"
    field = {"droid": "message_id", "codex": "turn_id"}.get(platform)
    message = _string_value(data.get(field)) if field else ""
    if platform == "codex" and not message:
        return "deny"
    key = hashlib.sha256(session.encode()).hexdigest()
    file = Path(root) / DIR_WORKFLOW / ".runtime" / f"{platform}-dispatch-{key}.json"
    try:
        if submit:
            sys.path.insert(0, str(Path(root) / DIR_WORKFLOW / "scripts"))
            from common.io import write_text_atomic

            text = _string_value(data.get("prompt"))
            decision = "deny"
            if text and not SUBAGENT_REFUSAL_RE.search(text) and not PLAN_ACCEPTANCE.fullmatch(text.strip()):
                if REVIEW_REQUEST_RE.search(text):
                    decision = "review"
                else:
                    decision = "allow" if user_requests_subagent(text) else "check"
            file.parent.mkdir(parents=True, exist_ok=True)
            if not write_text_atomic(file, json.dumps([message, decision])):
                file.unlink(missing_ok=True)
            return "deny"
        previous, decision = json.loads(file.read_text(encoding="utf-8"))
        return decision if previous == message else "deny"
    except (ImportError, OSError, TypeError, ValueError):
        return "deny"


def subagent_block_reason(
    input_data: dict, subagent_type: str, repo_root: str, task_dir: str | None
) -> str | None:
    """Decide release before any role-specific context injection."""
    platform = _detect_platform(input_data)
    if platform not in ("claude", "codebuddy", "droid", "zcode"):
        return None
    if input_data.get("agent_id"):
        return SUBAGENT_NOT_RELEASED
    try:
        from common.config import get_dispatch_mode  # type: ignore[import-not-found]
    except ImportError:
        return SUBAGENT_NOT_RELEASED

    if get_dispatch_mode(Path(repo_root)) == "inline":
        return "dispatch_mode: inline — work in the main session."
    if platform != "claude":
        intent = _submitted_intent(repo_root, platform, input_data)
        if intent == "allow" or (intent == "review" and subagent_type == AGENT_CHECK):
            return None
        if intent != "check":
            return SUBAGENT_NOT_RELEASED
    transcript = input_data.get("transcript_path") if platform == "claude" else None
    session = _string_value(input_data.get("session_id"))
    prompt, plan, turn = last_user_prompt(transcript, session) if isinstance(transcript, str) else ("", "", "")
    if PLAN_ACCEPTANCE.fullmatch(prompt.strip()):
        return None if _approved_assignment(repo_root, session, turn, plan, subagent_type) else SUBAGENT_NOT_RELEASED
    if SUBAGENT_REFUSAL_RE.search(prompt):
        return SUBAGENT_NOT_RELEASED
    if user_requests_subagent(prompt):
        return None
    if subagent_type == AGENT_CHECK:
        if REVIEW_REQUEST_RE.search(prompt):
            return None
        header = _string_value(_parse_hook_input(input_data)[1]).splitlines()[:2]
        if task_dir and header == [f"Active task: {task_dir}", "Final trellis-check"] and _claim_design_check(repo_root, task_dir):
            return None
    return SUBAGENT_NOT_RELEASED


def _codex_release(root: Path, data: dict) -> bool:
    if data.get("agent_id"):
        return False
    sys.path.insert(0, str(root / DIR_WORKFLOW / "scripts"))
    from common.config import get_codex_dispatch_mode

    if get_codex_dispatch_mode(root) == "inline":
        return False
    intent = _submitted_intent(str(root), "codex", data)
    if intent == "allow":
        return True
    args = data.get("tool_input")
    if not isinstance(args, dict) or args.get("agent_type") != AGENT_CHECK:
        return False
    if intent == "review":
        return True
    if intent != "check":
        return False
    task = get_current_task(str(root), data, platform="codex",
                            allow_single_session_fallback=False,
                            allow_environment_context=False, require_existing=True)
    header = _string_value(args.get("message")).splitlines()[:2]
    return bool(task and header == [f"Active task: {task}", "Final trellis-check"]
                and _claim_design_check(str(root), task))


def _read_input() -> dict:
    # Hosts may keep stdin open even when they have no payload.
    import queue
    import threading
    result = queue.Queue(maxsize=1)

    def _parse(buf: bytearray) -> dict | None:
        if not buf:
            return None
        try:
            parsed = json.loads(buf.decode("utf-8-sig", errors="replace"))
        except json.JSONDecodeError:
            return None
        return parsed if isinstance(parsed, dict) else None

    def read() -> None:
        try:
            data = bytearray()
            while chunk := os.read(sys.stdin.fileno(), 65536):
                data.extend(chunk)
                if chunk.rstrip().endswith(b'}'):
                    parsed = _parse(data)
                    if parsed is not None:
                        result.put(parsed)
                        return
            result.put(_parse(data) or {})
        except (OSError, ValueError):
            result.put({})

    threading.Thread(target=read, daemon=True).start()
    try:
        return result.get(timeout=0.5)
    except queue.Empty:
        return {}


def _normalize_windows_shell_path(raw: str) -> str:
    if os.name == "nt" and len(raw) >= 3 and raw[0] == "/" and raw[1].isalpha() and raw[2] == "/":
        return f"{raw[1].upper()}:{raw[2:]}"
    return raw


def _resolve_hook_repo_root(input_data: dict) -> str | None:
    candidates: list[str] = []
    raw_cwd = _string_value(input_data.get("cwd"))
    if raw_cwd:
        candidates.append(_normalize_windows_shell_path(raw_cwd))
    candidates.append(os.getcwd())
    for candidate in candidates:
        root = find_repo_root(candidate)
        if root:
            return root
    return None


def _cursor_dispatch(data: dict, submitting: bool) -> bool:
    """Bind authorization to the parent turn, never to agent-supplied text."""
    root = Path(__file__).resolve().parents[2]
    parent = data.get("parent_conversation_id") if not submitting else None
    conversation = _string_value(parent or data.get("conversation_id"))
    generation = _string_value(data.get("generation_id"))
    if not conversation or not generation:
        return False
    sys.path.insert(0, str(root / DIR_WORKFLOW / "scripts"))
    from common.config import get_dispatch_mode
    from common.io import write_text_atomic

    key = hashlib.sha256(conversation.encode()).hexdigest()
    state = root / DIR_WORKFLOW / ".runtime" / f"cursor-dispatch-{key}.json"
    if submitting:
        prompt = _string_value(data.get("prompt"))
        decision = "deny"
        if prompt and not SUBAGENT_REFUSAL_RE.search(prompt):
            if user_requests_subagent(prompt):
                decision = "allow"
            elif REVIEW_REQUEST_RE.search(prompt):
                decision = "review"
            else:
                decision = "check"
        state.parent.mkdir(parents=True, exist_ok=True)
        return write_text_atomic(state, json.dumps([generation, decision]))

    turn, decision = json.loads(state.read_text(encoding="utf-8"))
    if turn != generation or decision not in ("allow", "review", "check"):
        return False
    if get_dispatch_mode(root) == "inline":
        return False
    if decision == "allow":
        return True
    # A single is_parallel_worker flag proves neither batch size nor independence.
    if data.get("subagent_type") != AGENT_CHECK:
        return False
    if decision == "review":
        return True
    task = get_current_task(
        str(root), {"conversation_id": conversation}, platform="cursor",
        allow_single_session_fallback=False, allow_environment_context=False,
        require_existing=True,
    )
    if not task:
        return False
    # Cursor has no phase field. Require the workflow's explicit final-check
    # declaration as well as the independently resolved task and atomic claim.
    header = f"Active task: {task}\nFinal trellis-check"
    description = _string_value(data.get("task")).replace("\r\n", "\n")
    if description.startswith("<!-- trellis-hook-injected -->\n# Check Agent Task"):
        description = description.rpartition("\n## Your Task\n\n")[2]
    if description != header and not description.startswith(header + "\n"):
        return False
    return _claim_design_check(str(root), task)


def _gemini_agent(root: Path, name: str) -> bool:
    # Gemini exposes agents as individual tools, not a generic Task tool.
    if name in (*AGENTS_ALL, "codebase_investigator", "cli_help", "generalist", "browser_agent"):
        return True
    for base in (root, Path.home()):
        for profile in (base / ".gemini" / "agents").glob("*.md"):
            try:
                with profile.open(encoding="utf-8-sig") as stream:
                    header = stream.read(8192).split("---", 2)
                if len(header) == 3 and not header[0].strip():
                    match = re.search(r'''(?m)^name:\s*['"]?([\w.-]+)''', header[1])
                    if match and match[1] == name:
                        return True
            except (OSError, UnicodeError):
                continue
    return False


def _dispatch_only(data: dict, platform: str, submit: bool) -> None:
    # Pull-based agents keep loading their own context. Do not rewrite inputs
    # or grant a platform permission when Trellis has no objection.
    root = Path(__file__).resolve().parents[3 if platform == "copilot" else 2]
    data["session_id"] = data.get("session_id") or data.get("sessionId")
    if submit:
        _submitted_intent(str(root), platform, data, submit=True)
        return
    tool = _string_value(data.get("tool_name") or data.get("toolName"))
    if platform == "gemini":
        if not _gemini_agent(root, tool):
            return
    elif platform == "reasonix":
        # The host matcher selects delegation tools. Ordinary skills run inline.
        if tool in ("run_skill", "read_only_skill"):
            args = data.get("toolArgs")
            name = _string_value(args.get("name")) if isinstance(args, dict) else ""
            if not re.fullmatch(r"[\w.-]+", name) or name in (".", ".."):
                return
            skill = root / ".reasonix" / "skills" / name / "SKILL.md"
            try:
                header = skill.read_text(encoding="utf-8").split("---", 2)
            except (OSError, UnicodeError):
                return
            if len(header) != 3 or not re.search(r"(?im)^runAs:\s*['\"]?subagent['\"]?\s*$", header[1]):
                return
    elif tool.lower() not in ("task", "agent", "invoke_sub_agent"):
        return
    args = data.get("tool_input") or data.get("toolArgs") or {}
    released = False
    try:
        if isinstance(args, str):
            args = json.loads(args)
        sys.path.insert(0, str(root / DIR_WORKFLOW / "scripts"))
        from common.config import get_dispatch_mode

        if isinstance(args, dict) and not data.get("agent_id") and not data.get("agentId") and get_dispatch_mode(root) != "inline":
            intent = _submitted_intent(str(root), platform, data)
            role = tool if platform == "gemini" else (args.get("subagent_type") or args.get("agent_type") or args.get("name"))
            released = intent == "allow" or (intent == "review" and role == AGENT_CHECK)
            if intent == "check" and role == AGENT_CHECK:
                task = get_current_task(str(root), data, platform=platform,
                                        allow_single_session_fallback=False, allow_environment_context=False)
                header = _string_value(args.get("prompt") or args.get("query")).splitlines()[:2]
                released = bool(task and header == [f"Active task: {task}", "Final trellis-check"] and _claim_design_check(str(root), task))
    except (ImportError, OSError, ValueError, TypeError):
        released = False
    if released:
        return
    decision = {"permissionDecision": "deny", "permissionDecisionReason": SUBAGENT_NOT_RELEASED}
    if platform == "reasonix":
        print(SUBAGENT_NOT_RELEASED, file=sys.stderr)
        sys.exit(2)
    if platform == "copilot":
        print(json.dumps(decision))
    elif platform == "gemini":
        print(json.dumps({"decision": "deny", "reason": SUBAGENT_NOT_RELEASED}))
    else:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", **decision}}))


def main():
    if os.environ.get("TRELLIS_HOOKS") == "0" or os.environ.get("TRELLIS_DISABLE_HOOKS") == "1":
        sys.exit(0)

    input_data = _read_input()
    if not isinstance(input_data, dict):
        sys.exit(0)

    host = Path(__file__).resolve().parents[1].name
    if host == ".reasonix":
        _dispatch_only(input_data, "reasonix", input_data.get("event") == "UserPromptSubmit")
        return
    if host in (".gemini", ".qoder"):
        event = _hook_event_name(input_data)
        _dispatch_only(input_data, host[1:], event in ("BeforeAgent", "UserPromptSubmit"))
        return
    if len(sys.argv) == 3 and sys.argv[1] in ("kiro", "copilot"):
        _dispatch_only(input_data, sys.argv[1], sys.argv[2] == "submit")
        return
    event = _hook_event_name(input_data)
    if ".codex" in Path(__file__).parts and event in ("UserPromptSubmit", "PreToolUse"):
        root = Path(__file__).resolve().parents[2]
        if event == "UserPromptSubmit":
            _submitted_intent(str(root), "codex", input_data, submit=True)
            return
        if input_data.get("tool_name") == "spawn_agent":
            try:
                released = _codex_release(root, input_data)
            except (ImportError, OSError, TypeError, ValueError):
                released = False
            if not released:
                print(SUBAGENT_NOT_RELEASED, file=sys.stderr)
                sys.exit(2)
        return
    if event == "UserPromptSubmit":
        platform = _detect_platform(input_data)
        if platform in ("codebuddy", "droid", "zcode"):
            root = _resolve_hook_repo_root(input_data)
            if root:
                _submitted_intent(root, platform, input_data, submit=True)
        return
    if event in ("beforeSubmitPrompt", "subagentStart") and ".cursor" in Path(__file__).parts:
        submitting = event == "beforeSubmitPrompt"
        try:
            released = _cursor_dispatch(input_data, submitting)
        except (OSError, ValueError, TypeError, ImportError):
            released = False
        if submitting:
            print(json.dumps({"continue": True}))
        elif released:
            print(json.dumps({"permission": "allow"}))
        else:
            print(json.dumps({"permission": "deny", "user_message": SUBAGENT_NOT_RELEASED}))
        return

    if event == "SubagentStart":
        try:
            _handle_codex_subagent_start(input_data)
        except Exception:
            # A native context hook must never prevent Codex from spawning the
            # requested child when its runtime state is unavailable or stale.
            pass
        sys.exit(0)

    subagent_type, original_prompt, tool_input = _parse_hook_input(input_data)

    # Native and custom agents need a release decision, not Trellis context.
    dispatch = _string_value(input_data.get("tool_name") or input_data.get("toolName")).lower() in ("task", "agent", "subagent")
    if not dispatch and subagent_type not in AGENTS_ALL:
        sys.exit(0)

    # Find repo root (fall back to process cwd when host reports "/", "" or null)
    repo_root = _resolve_hook_repo_root(input_data)
    if not repo_root:
        sys.exit(0)

    # Get current task directory (research doesn't require it)
    task_dir = get_current_task(
        repo_root,
        input_data,
        allow_single_session_fallback=_detect_platform(input_data) not in ("claude", "droid", "codebuddy", "zcode"),
    )

    # Decide release before the task checks below: those exit without a
    # decision, which would let an unreleased dispatch through.
    block_reason = subagent_block_reason(input_data, subagent_type, repo_root, task_dir)
    if block_reason:
        print(json.dumps({
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "deny",
                "permissionDecisionReason": block_reason,
            }
        }, ensure_ascii=False))
        sys.exit(0)

    if subagent_type not in AGENTS_ALL:
        sys.exit(0)

    # implement/check need task directory
    if subagent_type in AGENTS_REQUIRE_TASK:
        if not task_dir:
            sys.exit(0)
        # Contain the pointer before reading anything through it. `task.py` now
        # refuses to store a ref that leaves the repo, but a session file
        # written before that fix can still hold one, and `trellis update`
        # does not rewrite session files — so a poisoned pointer outlives the
        # upgrade that closed the writer. This is the last hop before the
        # task's prd.md/design.md reach the model prompt, so it checks again.
        try:
            root_real = os.path.realpath(repo_root)
            # `.trellis` may itself be a symlink into a store outside the
            # repo (#567); its real location is a second legitimate base.
            workflow_real = os.path.realpath(os.path.join(repo_root, ".trellis"))
            task_dir_full = os.path.realpath(os.path.join(repo_root, task_dir))
            if not _real_path_contained(root_real, task_dir_full) and not (
                _real_path_contained(workflow_real, task_dir_full)
            ):
                sys.exit(0)
        except OSError:
            sys.exit(0)
        if not os.path.exists(task_dir_full):
            sys.exit(0)

    # Check for [finish] marker in prompt (check agent with finish context)
    is_finish_phase = "[finish]" in original_prompt.lower()

    # Get context and build prompt based on subagent type
    if subagent_type == AGENT_IMPLEMENT:
        assert task_dir is not None  # validated above
        context = get_implement_context(repo_root, task_dir)
        new_prompt = build_implement_prompt(original_prompt, context)
    elif subagent_type == AGENT_CHECK:
        assert task_dir is not None  # validated above
        if is_finish_phase:
            # Finish phase: use finish context (lighter, focused on final verification)
            context = get_finish_context(repo_root, task_dir)
            new_prompt = build_finish_prompt(original_prompt, context)
        else:
            # Regular check phase: use check context (full specs for self-fix loop)
            context = get_check_context(repo_root, task_dir)
            new_prompt = build_check_prompt(original_prompt, context)
    elif subagent_type == AGENT_RESEARCH:
        # Research can work without task directory
        context = get_research_context(repo_root, task_dir)
        new_prompt = build_research_prompt(original_prompt, context)
    else:
        sys.exit(0)

    if not context:
        sys.exit(0)

    # Return updated input. Most platforms ignore unrecognized fields, so we
    # include multiple formats. ZCode is stricter; live probing confirmed the
    # nested Claude-compatible shape below reaches the sub-agent prompt.
    if _detect_platform(input_data) == "kiro":
        print(new_prompt)
        return

    updated = {**tool_input, "prompt": new_prompt}
    if _detect_platform(input_data) == "zcode":
        output = {
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "allow",
                "updatedInput": updated,
            }
        }
    else:
        output = {
            # Claude Code / Qoder / CodeBuddy / Droid format
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "allow",
                "updatedInput": updated,
            },
            # Cursor format
            "permission": "allow",
            "updated_input": updated,
            # Gemini format
            "updatedInput": updated,
        }

    print(json.dumps(output, ensure_ascii=False))
    sys.exit(0)


if __name__ == "__main__":
    main()
