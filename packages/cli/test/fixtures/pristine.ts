import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

/** Only for identical, relocatable inputs in serial suites. Never reuse a live test directory. */
export function pristineProject(build: (cwd: string) => Promise<void> | void) {
  let seed: string | undefined;
  afterAll(() => {
    if (seed) fs.rmSync(seed, { recursive: true, force: true });
  });

  return async (cwd: string): Promise<void> => {
    if (fs.readdirSync(cwd).length)
      throw new Error("Expected an empty fixture directory");
    if (seed) {
      fs.cpSync(seed, cwd, { recursive: true });
      return;
    }

    await build(cwd);
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-seed-"));
    try {
      fs.cpSync(cwd, copy, {
        recursive: true,
        filter: (source) => {
          if (fs.lstatSync(source).isSymbolicLink())
            throw new Error(`Linked fixture: ${source}`);
          return true;
        },
      });
      seed = copy;
    } catch (error) {
      fs.rmSync(copy, { recursive: true, force: true });
      throw error;
    }
  };
}
