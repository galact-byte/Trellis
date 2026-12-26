import { readFileSync } from "node:fs";
import { it, expect } from "vitest";

const references = (skill: string, file: string) =>
  readFileSync(
    `src/templates/common/bundled-skills/trellis-${skill}/references/${file}.md`,
    "utf8",
  );
it.each(["progress-debugging", "workers", "workflows"])(
  "uses supported channel commands in %s",
  (file) => {
    const text = references("channel", file);
    expect(
      text.match(
        /--tag\b|--kind interrupt\b|channel forum list |channel thread show |channel context <channel> --as|worker\.session-id/g,
      ),
    ).toBeNull();
  },
);
it("does not imply task filtering on mem list", () =>
  expect(references("session-insight", "triggering-patterns")).not.toContain(
    "mem list --task",
  ));
it("uses deployed workflow entry points", () =>
  expect(
    readFileSync("src/templates/trellis/workflow.md", "utf8").match(
      /task\.py create-pr|scripts\/inject-workflow-state\.py|spec\/cli\/backend\/workflow-state-contract/g,
    ),
  ).toBeNull());
