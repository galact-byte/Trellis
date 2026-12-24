import { spawnSync } from "node:child_process";
import { it, expect } from "vitest";
import { testPython } from "../test-python.js";

it("reads worktree paths and ordered convergence refs without per-branch subprocesses", () => {
  const result = spawnSync(
    testPython,
    [
      "-c",
      String.raw`
import sys
from pathlib import Path
sys.path.insert(0,'src/templates/trellis/scripts')
import add_session as s
calls=[]
def probe(args, **kwargs):
    calls.append(args)
    if args[0]=='rev-parse' and '--git-dir' in args: return 0,'.git/worktrees/test\n.git\n',''
    if args[0]=='rev-parse': return 0,'oid',''
    if args[0]=='symbolic-ref': return 0,'refs/remotes/origin/main\n',''
    if args[0]=='for-each-ref': return 0,'refs/heads/a\nrefs/heads/main\nrefs/remotes/origin/HEAD\nrefs/remotes/origin/main\n',''
    return 0,'',''
s.run_git=probe
root=Path.cwd()
assert s._convergence_refs(root)==['HEAD','refs/heads/main','refs/remotes/origin/main','refs/heads/a']
assert s.is_git_worktree(root)
assert len(calls)<=4,calls
`,
    ],
    { encoding: "utf8" },
  );
  expect(result.status, result.stderr).toBe(0);
});
