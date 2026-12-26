import {
  getManagedBlock,
  getTrellisManagedBlock,
  mergeManagedBlockContent,
} from "./managed-blocks.js";
import fs from "node:fs";
import path from "node:path";
import { DIR_NAMES, FILE_NAMES } from "../constants/paths.js";
import type { TemplateHashes } from "../types/migration.js";
import { computeHash, shouldExcludeFromHash } from "../utils/template-hash.js";
import { toPosix } from "../utils/posix.js";
import { agentsMdContent } from "../templates/markdown/index.js";
import { configYamlTemplate } from "../templates/trellis/index.js";
import {
  COPILOT_INSTRUCTIONS_BLOCK_END,
  COPILOT_INSTRUCTIONS_BLOCK_START,
  COPILOT_INSTRUCTIONS_PATH,
  getCopilotInstructions,
} from "../templates/copilot/index.js";

export interface FileChange {
  path: string;
  relativePath: string;
  newContent: string;
  status: "new" | "unchanged" | "changed";
}

export interface ChangeAnalysis {
  newFiles: FileChange[];
  unchangedFiles: FileChange[];
  autoUpdateFiles: FileChange[]; // Template updated, user didn't modify
  changedFiles: FileChange[]; // User modified, needs confirmation
  userDeletedFiles: FileChange[]; // User deleted (hash exists but file missing)
  protectedPaths: string[];
}

const LEGACY_UNTRACKED_AGENTS_MD_BLOCK_HASHES = new Set<string>([
  // v0.5.0-beta.17 and earlier wrote AGENTS.md but did not hash-track it.
  // This hash is the pristine Trellis-managed block before the Subagents
  // section was added, so old untouched projects can be updated without a
  // false "modified by you" conflict.
  "c1f511b1cfc1902f2147da159f09cc51f380b0c9e341cdb3ac5dea5233f3e307",
]);

// Paths that should never be touched (true user data)
// spec/ is user-customized content created during init; update should never modify it
const PROTECTED_PATHS = [
  `${DIR_NAMES.WORKFLOW}/${DIR_NAMES.WORKSPACE}`, // workspace/
  `${DIR_NAMES.WORKFLOW}/${DIR_NAMES.TASKS}`, // tasks/
  `${DIR_NAMES.WORKFLOW}/${DIR_NAMES.SPEC}`, // spec/
  `${DIR_NAMES.WORKFLOW}/.developer`,
  `${DIR_NAMES.WORKFLOW}/.current-task`,
];

function isKnownUntrackedTemplate(
  relativePath: string,
  existingContent: string,
): boolean {
  if (relativePath !== FILE_NAMES.AGENTS) {
    return false;
  }

  const managedBlock = getTrellisManagedBlock(existingContent);
  if (!managedBlock) {
    return false;
  }

  return LEGACY_UNTRACKED_AGENTS_MD_BLOCK_HASHES.has(computeHash(managedBlock));
}

function isSafeUntrackedCopilotInstructionsMerge(
  relativePath: string,
  existingContent: string,
  newContent: string,
): boolean {
  if (relativePath !== COPILOT_INSTRUCTIONS_PATH) {
    return false;
  }

  if (
    getManagedBlock(
      existingContent,
      COPILOT_INSTRUCTIONS_BLOCK_START,
      COPILOT_INSTRUCTIONS_BLOCK_END,
    )
  ) {
    return false;
  }

  try {
    return (
      mergeManagedBlockContent(
        existingContent,
        getCopilotInstructions(),
        COPILOT_INSTRUCTIONS_BLOCK_START,
        COPILOT_INSTRUCTIONS_BLOCK_END,
      ) === newContent
    );
  } catch {
    return false;
  }
}

/**
 * Check if a path is blocked by PROTECTED_PATHS
 */
export function isProtectedPath(filePath: string): boolean {
  return PROTECTED_PATHS.some(
    (pp) =>
      filePath === pp || filePath.startsWith(pp.endsWith("/") ? pp : pp + "/"),
  );
}

/**
 * Analyze changes between current files and templates
 *
 * Uses hash tracking to distinguish between:
 * - User didn't modify + template same = skip (unchangedFiles)
 * - User didn't modify + template updated = auto-update (autoUpdateFiles)
 * - User modified = needs confirmation (changedFiles)
 */
export function analyzeChanges(
  cwd: string,
  hashes: TemplateHashes,
  templates: Map<string, string>,
): ChangeAnalysis {
  const result: ChangeAnalysis = {
    newFiles: [],
    unchangedFiles: [],
    autoUpdateFiles: [],
    changedFiles: [],
    userDeletedFiles: [],
    protectedPaths: PROTECTED_PATHS,
  };

  for (const [relativePath, newContent] of templates) {
    const fullPath = path.join(cwd, relativePath);
    const exists = fs.existsSync(fullPath);

    const change: FileChange = {
      path: fullPath,
      relativePath,
      newContent,
      status: "new",
    };

    if (!exists) {
      const storedHash = hashes[relativePath];
      if (storedHash) {
        // Previously installed but user deleted — respect deletion
        result.userDeletedFiles.push(change);
      } else {
        change.status = "new";
        result.newFiles.push(change);
      }
    } else {
      const existingContent = fs.readFileSync(fullPath, "utf-8");
      if (existingContent === newContent) {
        // Content same as template - already up to date
        change.status = "unchanged";
        result.unchangedFiles.push(change);
      } else {
        // Content differs - check if user modified or template updated
        const storedHash = hashes[relativePath];
        const currentHash = computeHash(existingContent);

        if (
          (storedHash && storedHash === currentHash) ||
          (!storedHash &&
            isKnownUntrackedTemplate(relativePath, existingContent)) ||
          (!storedHash &&
            isSafeUntrackedCopilotInstructionsMerge(
              relativePath,
              existingContent,
              newContent,
            ))
        ) {
          // Either the tracked hash matches, or this is a known pristine template
          // from before the path was hash-tracked. Safe to auto-update.
          change.status = "changed";
          result.autoUpdateFiles.push(change);
        } else {
          // Hash differs (or no stored hash) - user modified the file
          // Needs confirmation
          change.status = "changed";
          result.changedFiles.push(change);
        }
      }
    }
  }

  return result;
}

/**
 * Receipt entries that are wrong or missing for a file that is already
 * byte-identical to its template.
 *
 * Nothing else repairs these. `analyzeChanges` classifies such a file
 * `unchanged`, and the write-back draws only from `newFiles`,
 * `autoUpdateFiles` and overwritten `changedFiles` — so a poisoned or absent
 * entry beside a pristine file survives every subsequent `trellis update`,
 * however many times it is run. Identical template content across versions is
 * not what saves such an entry from going stale; it is precisely what freezes
 * it, because the file never leaves the `unchanged` bucket.
 *
 * For mixed-ownership paths the update target can already include repository
 * content. Equality with that merged target does not prove a pristine file.
 * Only repair these entries when the bundled template itself matches.
 */
export function collectUnchangedFileHashRepairs(
  changes: ChangeAnalysis,
  hashes: TemplateHashes,
): Map<string, string> {
  const files = new Map<string, string>();

  for (const file of changes.unchangedFiles) {
    const key = toPosix(file.relativePath);
    if (
      (key === FILE_NAMES.AGENTS && file.newContent !== agentsMdContent) ||
      (key === COPILOT_INSTRUCTIONS_PATH &&
        file.newContent !== getCopilotInstructions()) ||
      (key === `${DIR_NAMES.WORKFLOW}/config.yaml` &&
        file.newContent !== configYamlTemplate)
    ) {
      continue;
    }
    const recorded = hashes[key];

    if (recorded === undefined) {
      // A missing entry is only an omission for a path the receipt is meant
      // to carry. `EXCLUDE_FROM_HASH` holds paths deliberately left out —
      // `.trellis/.gitignore` among them — and adding those here would put
      // this path in disagreement with `initializeHashes` about what the
      // receipt tracks at all.
      if (!shouldExcludeFromHash(key)) {
        files.set(key, file.newContent);
      }
      continue;
    }

    // An entry that already exists and disagrees with the file is repaired
    // whatever the path: a wrong value is strictly worse than an absent one,
    // because it reads as a real local modification.
    if (recorded !== computeHash(file.newContent)) {
      files.set(key, file.newContent);
    }
  }

  return files;
}
