import { describe, expect, it } from "vitest";
import {
  getCommandTemplates,
  getSkillTemplates,
} from "../../src/templates/common/index.js";
import { getAllPrompts } from "../../src/templates/copilot/index.js";
import { workflowMdTemplate } from "../../src/templates/trellis/index.js";

function commonCommand(name: string): string {
  const found = getCommandTemplates().find((t) => t.name === name);
  if (!found) throw new Error(`missing common command ${name}`);
  return found.content;
}

function commonSkill(name: string): string {
  const found = getSkillTemplates().find((t) => t.name === name);
  if (!found) throw new Error(`missing common skill ${name}`);
  return found.content;
}

function copilotPrompt(name: string): string {
  const found = getAllPrompts().find((t) => t.name === name);
  if (!found) throw new Error(`missing copilot prompt ${name}`);
  return found.content;
}

describe("wrap-up: journal is recorded only for archived tasks", () => {
  const cases: [string, string, string][] = [
    ["common finish-work", commonCommand("finish-work"), "Step 3"],
    ["copilot finish-work", copilotPrompt("finish-work"), "Step 3"],
    ["copilot record-session", copilotPrompt("record-session"), "Step 1"],
  ];

  for (const [label, content, archiveStep] of cases) {
    it(`${label} gates the journal on an archive`, () => {
      expect(content).toContain(
        `Record a journal entry only when ${archiveStep} archived at least one task.`,
      );
      expect(content).toContain("If nothing was archived, stop here");
    });
  }

  it("workflow 3.5 describes the journal as part of archiving", () => {
    expect(workflowMdTemplate).toContain(
      "archive the task and record its journal entry",
    );
    expect(workflowMdTemplate).not.toContain(
      "(archive the task, record the session)",
    );
  });
});

describe("wrap-up: rule changes update the spec in place", () => {
  const cases: [string, string][] = [
    ["common update-spec", commonSkill("update-spec")],
    ["copilot update-spec", copilotPrompt("update-spec")],
  ];

  for (const [label, content] of cases) {
    it(`${label} documents in-place edits and superseded_by`, () => {
      expect(content).toContain("### When a Rule Changes");
      expect(content).toContain("Edit the affected section in place");
      expect(content).toContain("status: superseded");
      expect(content).toContain("superseded_by: .trellis/spec/");
    });
  }
});

describe("wrap-up: check compares delivery against acceptance criteria", () => {
  const cases: [string, string][] = [
    ["common check", commonSkill("check")],
    ["copilot check", copilotPrompt("check")],
  ];

  for (const [label, content] of cases) {
    it(`${label} walks every acceptance criterion with evidence`, () => {
      expect(content).toContain("### Acceptance Criteria");
      expect(content).toContain("every acceptance criterion in `prd.md`");
      expect(content).toContain(
        "List each acceptance criterion as met or unmet with its evidence.",
      );
    });
  }
});
