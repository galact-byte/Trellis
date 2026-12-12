import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  PLATFORM_IDS,
  collectPlatformTemplates,
} from "../../src/configurators/index.js";

it("includes the required description in native task creation examples", () => {
  const workflow = readFileSync(
    new URL("../../src/templates/trellis/workflow.md", import.meta.url),
    "utf8",
  );
  const examples = workflow
    .split(/\r?\n/)
    .filter((line) => line.includes('task.py create "'));
  expect(examples.length).toBeGreaterThan(0);
  for (const example of examples)
    expect.soft(example).toContain("--description");
});

it.each(PLATFORM_IDS)(
  "%s starts tasks and dispatches consistently with native",
  (id) => {
    const files = collectPlatformTemplates(id);
    expect(files.size).toBeGreaterThan(0);
    for (const [name, text] of files) {
      if (!name.endsWith(".md")) continue;
      expect
        .soft(text.includes("ask only whether this turn should create"), name)
        .toBe(false);
      expect
        .soft(text.includes("dispatch `trellis-implement` by default"), name)
        .toBe(false);
    }
  },
);
