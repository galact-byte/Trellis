import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
export function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-check-"));
  t.after(() =>
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 4 }),
  );
  const file = (name) => path.join(cwd, name);
  const write = (name, data) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    const executable =
      name.startsWith(".git/hooks/") || name.startsWith(".git/tools/");
    fs.writeFileSync(file(name), data, { mode: executable ? 0o755 : 0o644 });
  };
  const env = {
    ...process.env,
    PATH: file(".git/tools") + path.delimiter + process.env.PATH,
  };
  const run = (cmd, ...args) =>
    execFileSync(cmd, args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  const git = (...args) => run("git", ...args);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgSign", "false");
  git("config", "core.hooksPath", ".git/hooks");
  for (const pkg of ["core", "cli"]) {
    write(
      `packages/${pkg}/package.json`,
      JSON.stringify({
        name: `@galact-byte/trellis${pkg === "cli" ? "" : "-core"}`,
        version: "1.0.0",
        dependencies:
          pkg === "cli" ? { "@galact-byte/trellis-core": "workspace:*" } : {},
      }) + "\n",
    );
  }
  write("README.md", "abc\n");
  write("CHANGELOG.md", "## 1.0.0\n\n说明\n");
  write("pnpm-lock.yaml", "fixture\n");
  write(
    ".gitmodules",
    '[submodule "marketplace"]\n\tpath = marketplace\n\turl = ../marketplace\n',
  );
  git("init", "-q", "marketplace");
  git(
    "-C",
    "marketplace",
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "base",
  );
  fs.cpSync(path.join(root, "scripts"), file("scripts"), { recursive: true });
  for (const hook of ["pre-commit", "post-commit"]) {
    const src = path.join(root, ".husky", hook);
    if (fs.existsSync(src)) write(`.husky/${hook}`, fs.readFileSync(src));
  }
  git("add", ".");
  git("commit", "-qm", "base");
  write(
    ".git/tools/pnpm",
    '#!/bin/sh\necho "$*" >> "$TRACE"\nif [ "$1" = test ]; then sleep 1; exit 9; fi\n',
  );
  env.TRACE = file(".git/trace");
  const enable = (hook) =>
    write(`.git/hooks/${hook}`, `#!/bin/sh\nexec sh -e .husky/${hook}\n`);
  enable("pre-commit");
  const commit = () => {
    git("add", ".");
    return git("commit", "-qm", "check");
  };
  return { cwd, write, file, run, git, commit, enable, env };
}
