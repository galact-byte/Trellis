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

interface MarkerPositions {
  starts: number[];
  ends: number[];
}

function findMarkerPositions(
  content: string,
  startMarker: string,
  endMarker: string,
): MarkerPositions {
  const starts: number[] = [];
  const ends: number[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let offset = 0;

  while (offset <= content.length) {
    const nl = content.indexOf("\n", offset);
    const lineEnd = nl === -1 ? content.length : nl;
    const rawLine = content.slice(offset, lineEnd);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.trimStart();

    if (fenceChar === null) {
      const open = /^(`{3,}|~{3,})/.exec(trimmed);
      const marker = open?.[1];
      const info = marker ? trimmed.slice(marker.length) : "";
      if (marker && (marker[0] === "~" || !info.includes("`"))) {
        fenceChar = marker[0] as "`" | "~";
        fenceLen = marker.length;
      } else {
        let searchFrom = 0;
        while (searchFrom <= line.length) {
          const idx = line.indexOf(startMarker, searchFrom);
          if (idx === -1) break;
          starts.push(offset + idx);
          searchFrom = idx + startMarker.length;
        }
        searchFrom = 0;
        while (searchFrom <= line.length) {
          const idx = line.indexOf(endMarker, searchFrom);
          if (idx === -1) break;
          ends.push(offset + idx);
          searchFrom = idx + endMarker.length;
        }
      }
    } else {
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(trimmed)) {
        fenceChar = null;
        fenceLen = 0;
      }
    }

    if (nl === -1) break;
    offset = nl + 1;
  }

  return { starts, ends };
}

export function findManagedBlockBounds(
  content: string,
  startMarker: string,
  endMarker: string,
): { start: number; end: number } | null {
  const { starts, ends } = findMarkerPositions(content, startMarker, endMarker);
  if (starts.length !== 1 || ends.length !== 1) {
    return null;
  }
  const start = starts[0];
  const end = ends[0];
  if (start === undefined || end === undefined || end < start) {
    return null;
  }
  return { start, end: end + endMarker.length };
}

export function getManagedBlock(
  content: string,
  startMarker: string,
  endMarker: string,
): string | null {
  const bounds = findManagedBlockBounds(content, startMarker, endMarker);
  if (!bounds) {
    return null;
  }

  return content.slice(bounds.start, bounds.end);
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
  const { starts, ends } = findMarkerPositions(
    existingContent,
    startMarker,
    endMarker,
  );
  if (starts.length === 0 && ends.length === 0) {
    return null;
  }
  const existingStart = starts[0];
  const existingEnd = ends[0];
  if (
    starts.length !== 1 ||
    ends.length !== 1 ||
    existingStart === undefined ||
    existingEnd === undefined ||
    existingEnd < existingStart
  ) {
    throw new Error(
      `Malformed or duplicate managed block markers (${startMarker} / ${endMarker}); refusing to auto-merge to avoid overwriting user content.`,
    );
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
