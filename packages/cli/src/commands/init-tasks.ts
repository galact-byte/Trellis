import fs from "node:fs";
import path from "node:path";
import { FILE_NAMES, PATHS } from "../constants/paths.js";
import { writeFileAtomic } from "../utils/atomic-write.js";
import { emptyTaskJson, type TaskJson } from "../utils/task-json.js";
import {
  sanitizePkgName,
  type ProjectType,
  type DetectedPackage,
} from "../utils/project-detector.js";

// =============================================================================
// Bootstrap Task Creation
// =============================================================================

const BOOTSTRAP_TASK_NAME = "00-bootstrap-guidelines";

/**
 * Slugify a developer name for safe use in task directory names.
 *
 * Unlike `sanitizePkgName` (which only strips npm @scope/ prefixes), this
 * handles arbitrary developer input: spaces, Unicode letters, punctuation,
 * path separators. Returns "user" fallback when input slugifies to empty.
 *
 * Exported for unit testing; not part of the public API.
 */
export function slugifyDeveloperName(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "user";
}

/**
 * Write a task skeleton (task.json + prd.md).
 *
 * Idempotent: if the task dir already exists, returns true without touching
 * anything. Shared by both creator bootstrap and joiner onboarding flows.
 */
function writeTaskSkeleton(
  cwd: string,
  taskName: string,
  taskJson: TaskJson,
  prdContent: string,
): boolean {
  const taskDir = path.join(cwd, PATHS.TASKS, taskName);
  if (fs.existsSync(taskDir)) return true; // idempotent

  try {
    fs.mkdirSync(taskDir, { recursive: true });
    writeFileAtomic(
      path.join(taskDir, FILE_NAMES.TASK_JSON),
      JSON.stringify(taskJson, null, 2),
    );
    writeFileAtomic(path.join(taskDir, FILE_NAMES.PRD), prdContent);
    return true;
  } catch {
    return false;
  }
}

/**
 * Bootstrap checklist items, rendered as markdown `- [ ]` items in prd.md
 * (task.json keeps the canonical `subtasks: string[]` of child task dirs).
 */
function getBootstrapChecklistItems(packages?: DetectedPackage[]): string[] {
  const items = ["Import rules from existing convention docs"];
  if (packages && packages.length > 0) {
    for (const pkg of packages) {
      items.push(
        `Write spec for ${pkg.name} (\`.trellis/spec/${sanitizePkgName(pkg.name)}/\`)`,
      );
    }
  } else {
    items.push("Write spec files for the real modules and layers");
  }
  items.push(
    "Declare `paths:` frontmatter on every spec file",
    "List the final spec files in each `index.md`",
  );
  return items;
}

function getBootstrapRelatedFiles(packages?: DetectedPackage[]): string[] {
  if (packages && packages.length > 0) {
    return packages.map((pkg) => `.trellis/spec/${sanitizePkgName(pkg.name)}/`);
  }
  return [".trellis/spec/"];
}

function getBootstrapLayoutSection(packages?: DetectedPackage[]): string {
  if (!packages || packages.length === 0) {
    return `Group spec files by the project's real modules or layers, one
directory per group:

\`\`\`
.trellis/spec/<group>/index.md      # lists the group's spec files
.trellis/spec/<group>/<topic>.md    # one convention topic per file
\`\`\`

Name groups after what the code actually has (for example \`cli\`, \`api\`,
\`web\`, \`worker\`, \`scripts\`). Do not create a group the code has no
evidence for.
`;
  }

  const rows = packages
    .map((pkg) => {
      const specName = sanitizePkgName(pkg.name);
      return `| ${pkg.name} | \`${pkg.path}/\` | \`.trellis/spec/${specName}/<group>/\` | \`${pkg.path}/**\` |`;
    })
    .join("\n");

  return `This is a monorepo. Each package gets its own spec directory, split
into groups only where the package really has distinct layers:

| Package | Source | Spec directory | \`paths:\` stays under |
|---------|--------|----------------|------------------------|
${rows}

Each group directory has an \`index.md\` listing its spec files plus one file
per convention topic.
`;
}

function getBootstrapPrdContent(
  pythonCmd: string,
  packages?: DetectedPackage[],
): string {
  const checklistMarkdown = getBootstrapChecklistItems(packages)
    .map((item) => `- [ ] ${item}`)
    .join("\n");

  return `# Bootstrap Task: Write Project Spec From Real Code

**You (the AI) are running this task. The developer does not read this file.**

The developer just ran \`trellis init\` on a project that already has code.
\`.trellis/spec/\` holds only the thinking guides; no project spec exists yet.
Your job is to write spec files that describe how this codebase actually
works, so future sessions follow the team's patterns instead of generic ones.

Load the \`trellis-spec-bootstrap\` skill and follow its workflow. Open with a
short greeting, ask whether the repo has convention docs you should import,
and drive the rest conversationally.

---

## Status (update the checkboxes as you complete each item)

${checklistMarkdown}

---

## Where specs go

${getBootstrapLayoutSection(packages)}
\`.trellis/spec/guides/\` already contains general thinking guides. Leave them
unless something clearly does not fit this project.

## Declare \`paths:\` on every spec file

Each spec file starts with frontmatter naming the source files it governs:

\`\`\`markdown
---
description: one line on what this spec covers
paths:
  - src/api/**
  - src/db/migrations/*.sql
---
\`\`\`

Globs are repo-relative POSIX paths: \`*\` stays within one segment, \`**\`
spans any depth, and a trailing \`/\` means everything below. Point each glob
at code the spec really describes; a spec without \`paths:\` is reachable only
through its \`index.md\`, so it will not be loaded when a matching file is
edited.

## How to fill the spec

1. **Import existing conventions first.** Read \`AGENTS.md\`, \`CLAUDE.md\`,
   \`.cursorrules\`, \`.cursor/rules/\`, \`.github/copilot-instructions.md\`,
   \`CONTRIBUTING.md\`, \`.editorconfig\` and similar files, and move their
   rules into the matching spec files.
2. **Analyze the code for the rest.** Find 2-3 real examples of each pattern,
   cite real file paths, and note anti-patterns the team avoids.
3. **Document reality, not ideals.** Write what the code does today. Known
   tech debt is recorded as current state, not rewritten as aspiration.
4. **Leave no placeholders.** Delete topics that do not apply instead of
   leaving empty headings.

---

## Completion

When the developer confirms the checklist is done with real examples, guide
them to run:

\`\`\`bash
${pythonCmd} ./.trellis/scripts/task.py finish
${pythonCmd} ./.trellis/scripts/task.py archive 00-bootstrap-guidelines
\`\`\`

After archive, every new developer who joins this project gets a
\`00-join-<slug>\` onboarding task instead of this bootstrap task.
`;
}

function getBootstrapTaskJson(
  developer: string,
  projectType: ProjectType,
  packages?: DetectedPackage[],
): TaskJson {
  const today = new Date().toISOString().split("T")[0];
  const relatedFiles = getBootstrapRelatedFiles(packages);

  // Canonical 24-field shape via emptyTaskJson factory.
  // Checklist items (previously stored as structured `subtasks`) are now
  // rendered as `- [ ]` items in prd.md; task.json.subtasks is always
  // string[] (child task dir names) per the canonical schema.
  return emptyTaskJson({
    id: BOOTSTRAP_TASK_NAME,
    name: BOOTSTRAP_TASK_NAME,
    title: "Bootstrap Guidelines",
    description: "Fill in project development guidelines for AI agents",
    status: "in_progress",
    dev_type: "docs",
    priority: "P1",
    creator: developer,
    assignee: developer,
    createdAt: today,
    relatedFiles,
    notes: `First-time setup task created by trellis init (${projectType} project)`,
  });
}

/**
 * Create bootstrap task for first-time setup
 */
export function createBootstrapTask(
  cwd: string,
  developer: string,
  pythonCmd: string,
  projectType: ProjectType,
  packages?: DetectedPackage[],
): boolean {
  const taskJson = getBootstrapTaskJson(developer, projectType, packages);
  const prdContent = getBootstrapPrdContent(pythonCmd, packages);
  return writeTaskSkeleton(cwd, BOOTSTRAP_TASK_NAME, taskJson, prdContent);
}

// =============================================================================
// Joiner Onboarding Task Creation
// =============================================================================

/**
 * task.json factory for joiner onboarding. Mirrors the bootstrap factory but
 * uses dev_type "docs", higher priority "P1", and the developer-specific task
 * name (so multiple joiners in the same checkout don't collide).
 */
function getJoinerTaskJson(developer: string, taskName: string): TaskJson {
  const today = new Date().toISOString().split("T")[0];
  return emptyTaskJson({
    id: taskName,
    name: taskName,
    title: `Joining: Onboard to this Trellis project (${developer})`,
    description:
      "Onboard a new developer to an existing Trellis project: learn the workflow, conventions, and find assigned work",
    status: "in_progress",
    dev_type: "docs",
    priority: "P1",
    creator: developer,
    assignee: developer,
    createdAt: today,
    notes:
      "Generated by trellis init for a new developer joining an existing Trellis project",
  });
}

/**
 * PRD content for joiner onboarding. Kept concise (~80 lines) — deeper
 * guidance lives in skills and docs.
 */
function getJoinerPrdContent(developer: string, pythonCmd: string): string {
  const slug = slugifyDeveloperName(developer);
  return `# Joiner Onboarding Task

**You (the AI) are running this task. The developer does not read this file.**

\`${developer}\` just ran \`trellis init\` on a fresh clone, saw "Developer
initialized", and will now start asking you questions in chat. This joiner task
exists under \`.trellis/tasks/\`; when they want to work on it, they should
start it from a session that provides Trellis session identity.

Your job is to orient them to Trellis. Don't dump all of this at them — open
with a short greeting, ask where they want to start, and fill in the rest as
they engage.

---

## Topics to cover (adapt order to their questions)

### 1. What Trellis is + the workflow

Trellis is a workflow layer over Claude Code / Cursor / etc. that keeps AI
agents consistent with project-specific conventions instead of writing generic
code every session.

- **Three phases**: Plan (brainstorm → \`prd.md\`) → Execute (code + check) →
  Finish (capture + wrap). Full reference: \`.trellis/workflow.md\`.
- **Task lifecycle**: planning → in_progress → done → archive, under
  \`.trellis/tasks/\`.
- **Core slash commands**:
  - \`/trellis:continue\` — resume the current session's active task
  - \`/trellis:finish-work\` — wrap up a finished task
  - \`/trellis:start\` — session boot from scratch (not needed here; the
    SessionStart hook does its job automatically)

### 2. Runtime mechanics (explain when they ask "how does it know what to do")

- **SessionStart hook** runs \`get_context.py\` and injects identity, git
  status, session active task, active tasks, and workflow phase into the AI
  conversation at every session start.
- **\`<workflow-state>\` tag** is auto-injected with every user message,
  carrying the current task + phase hint.
- **\`/trellis:continue\`** loads the Phase Index, reads \`prd.md\` + recent
  activity, and routes to the right skill (\`trellis-brainstorm\` for planning,
  \`trellis-implement\` for coding, \`trellis-check\` for verification).
- **\`trellis-implement\` sub-agent** is spawned when code needs to be written.
  The platform hook reads \`{TASK_DIR}/implement.jsonl\` and auto-injects those
  spec files + \`prd.md\` into the sub-agent's prompt so it codes per project
  conventions.
- **\`trellis-check\` sub-agent** follows the same pattern with \`check.jsonl\`
  — reviews changes against specs, auto-fixes issues, runs lint/typecheck.

File layout (mention when they ask "where does what live"):
- \`.trellis/.runtime/sessions/<session>.json\` — session active-task state, gitignored
- \`.trellis/tasks/<task>/{implement,check}.jsonl\` — per-task context manifests
- \`.trellis/spec/\` — project-wide conventions (source of truth)
- \`.trellis/workspace/${developer}/journal-*.md\` — their session log,
  rotated at ~2000 lines

### 3. This project's actual conventions

- Summarize \`.trellis/spec/\` for them — what coding conventions this
  specific team enforces.
- Point at the last 5 entries in \`.trellis/tasks/archive/\` as a rhythm
  example of how people actually work here. **If archive is empty** (the
  project just started), skip this — don't invent examples.
- Not your job in this onboarding to teach them the business code itself —
  the README and their teammates handle that.

### 4. Their assigned work

- Check if \`.trellis/workspace/${developer}/\` already exists — if yes, it's
  their journal from another machine and worth mentioning.
- Run \`${pythonCmd} ./.trellis/scripts/task.py list --assignee ${developer}\` to
  show tasks assigned to them. (Quote the name if it contains spaces.)
- Remind them that the "My Tasks" section appears in the SessionStart context
  on every new session.

---

## Optional: walk through a small task end-to-end

If they want to practice before touching real work, offer to pick a tiny
P3 task or a typo fix and run the full cycle together: \`/trellis:continue\`
→ you implement via sub-agents → \`/trellis:finish-work\`.

---

## Completion

When they feel oriented (or after you've covered the four topics with
reasonable back-and-forth), guide them to run:

\`\`\`bash
${pythonCmd} ./.trellis/scripts/task.py finish
${pythonCmd} ./.trellis/scripts/task.py archive 00-join-${slug}
\`\`\`

---

## Suggested opening line

"Welcome! Your \`trellis init\` set me up to onboard you to this project. I
can walk you through the workflow, show you the runtime mechanics under the
hood, summarize the team's spec, or jump to what you're already curious about
— which would you prefer?"
`;
}

/**
 * Create joiner onboarding task for a new developer on an existing Trellis
 * project. Task name is slugified to be filesystem-safe for arbitrary
 * developer names (spaces, Unicode, punctuation).
 */
export function createJoinerOnboardingTask(
  cwd: string,
  developer: string,
  pythonCmd: string,
): boolean {
  const slug = slugifyDeveloperName(developer);
  const taskName = `00-join-${slug}`;
  const taskJson = getJoinerTaskJson(developer, taskName);
  const prdContent = getJoinerPrdContent(developer, pythonCmd);
  return writeTaskSkeleton(cwd, taskName, taskJson, prdContent);
}
