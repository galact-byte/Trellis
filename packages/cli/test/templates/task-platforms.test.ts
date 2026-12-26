import { execFileSync } from "node:child_process";
import path from "node:path";
import { it } from "vitest";

it("recognizes agent platforms, worktree preferences and installed CLI shims", () => {
  execFileSync(
    process.platform === "win32" ? "python" : "python3",
    [
      "-B",
      "-c",
      String.raw`
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from common import paths, task_store, session_context
with TemporaryDirectory() as tmp:
    root = Path(tmp)
    for platform in ('.snow', '.reasonix'):
        (root / platform).mkdir()
        assert task_store._has_subagent_platform(root), platform
        (root / platform).rmdir()
    (root / '.trellis').mkdir()
    (root / '.trellis/.developer').write_text('name=test\nworkflow=tdd\n')
    with patch.object(paths, 'main_worktree_root', return_value=root):
        assert paths.get_developer_workflow(root / 'linked') == 'tdd'
    with patch('shutil.which', return_value='trellis.cmd'), patch('subprocess.run') as run:
        session_context._fetch_trellis_version_output()
        assert run.call_args.args[0] == ['trellis.cmd', '--version']
`,
    ],
    { cwd: path.resolve("src/templates/trellis/scripts") },
  );
});
