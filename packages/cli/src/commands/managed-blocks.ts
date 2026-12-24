import fs from "node:fs";
import path from "node:path";
import { FILE_NAMES } from "../constants/paths.js";
import { agentsMdContent } from "../templates/markdown/index.js";
import {
  COPILOT_INSTRUCTIONS_BLOCK_END,
  COPILOT_INSTRUCTIONS_BLOCK_START,
  COPILOT_INSTRUCTIONS_PATH,
  getCopilotInstructions,
} from "../templates/copilot/index.js";
import {
  TRELLIS_BLOCK_END,
  TRELLIS_BLOCK_START,
} from "../utils/managed-paths.js";

export function getManagedBlock(
  content: string,
  startMarker: string,
  endMarker: string,
): string | null {
  const start = content.indexOf(startMarker);
  if (start === -1) {
    return null;
  }

  const end = content.indexOf(endMarker, start);
  if (end === -1) {
    return null;
  }

  return content.slice(start, end + endMarker.length);
}

export function getTrellisManagedBlock(content: string): string | null {
  return getManagedBlock(content, TRELLIS_BLOCK_START, TRELLIS_BLOCK_END);
}

function replaceManagedBlock(
  existingContent: string,
  templateContent: string,
  startMarker: string,
  endMarker: string,
): string | null {
  const existingStart = existingContent.indexOf(startMarker);
  if (existingStart === -1) {
    return null;
  }

  const existingEnd = existingContent.indexOf(endMarker, existingStart);
  if (existingEnd === -1) {
    return null;
  }

  const templateBlock = getManagedBlock(
    templateContent,
    startMarker,
    endMarker,
  );
  if (!templateBlock) {
    return null;
  }

  return (
    existingContent.slice(0, existingStart) +
    templateBlock +
    existingContent.slice(existingEnd + endMarker.length)
  );
}

export function mergeManagedBlockContent(
  existingContent: string,
  templateContent: string,
  startMarker: string,
  endMarker: string,
): string {
  const replaced = replaceManagedBlock(
    existingContent,
    templateContent,
    startMarker,
    endMarker,
  );
  if (replaced !== null) {
    return replaced;
  }

  const templateBlock = getManagedBlock(
    templateContent,
    startMarker,
    endMarker,
  );
  if (!templateBlock) {
    return templateContent;
  }

  const trimmed = existingContent.replace(/\s+$/, "");
  return `${trimmed}\n\n${templateBlock}\n`;
}

function buildManagedBlockTemplate(
  cwd: string,
  relativePath: string,
  templateContent: string,
  startMarker: string,
  endMarker: string,
): string {
  const fullPath = path.join(cwd, ...relativePath.split("/"));
  if (!fs.existsSync(fullPath)) {
    return templateContent;
  }

  const existingContent = fs.readFileSync(fullPath, "utf-8");
  return mergeManagedBlockContent(
    existingContent,
    templateContent,
    startMarker,
    endMarker,
  );
}

export function buildAgentsMdTemplate(cwd: string): string {
  return buildManagedBlockTemplate(
    cwd,
    FILE_NAMES.AGENTS,
    agentsMdContent,
    TRELLIS_BLOCK_START,
    TRELLIS_BLOCK_END,
  );
}

export function buildCopilotInstructionsTemplate(cwd: string): string {
  return buildManagedBlockTemplate(
    cwd,
    COPILOT_INSTRUCTIONS_PATH,
    getCopilotInstructions(),
    COPILOT_INSTRUCTIONS_BLOCK_START,
    COPILOT_INSTRUCTIONS_BLOCK_END,
  );
}
