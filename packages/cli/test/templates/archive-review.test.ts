import { execFileSync } from "node:child_process";
import path from "node:path";
import { it, expect } from "vitest";
import {
  collectPlatformTemplates,
  PLATFORM_IDS,
} from "../../src/configurators/index.js";

it.each(PLATFORM_IDS)(
  "%s preserves closeout evidence and authorization",
  (platform) => {
    const commands = [...(collectPlatformTemplates(platform) ?? [])].filter(
      ([file]) => file.includes("finish-work"),
    );
    expect(commands.length).toBeGreaterThan(0);
    for (const [, content] of commands) {
      expect(content).toContain("work diff");
      expect(content).toContain("authorized");
      expect(content).toContain("Spec review:");
    }
  },
);

it("surfaces only owned closeout evidence without a pointer or a state change", () => {
  execFileSync(
    process.platform === "win32" ? "python" : "python3",
    [
      "-B",
      "-c",
      String.raw`
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import json
from common import session_context as ctx
with TemporaryDirectory() as tmp, patch.object(ctx, 'get_current_task', return_value=None):
    root = Path(tmp)
    base = root / '.trellis'
    base.mkdir()
    (base / '.developer').write_text('name=test\n')
    def task(name, owner, status, review):
        d = base / 'tasks' / name
        d.mkdir(parents=True)
        (d / 'task.json').write_text(json.dumps(dict(name=name,title=name,status=status,assignee=owner)))
        (d / 'prd.md').write_text(review)
        return d
    task('foreign','other','in_progress','Spec review: x')
    task('future','test','planning','Spec review: x')
    d = task('mine','test','in_progress','')
    assert 'Closeout review:' not in ctx.get_context_text(root)
    assert 'missing Spec review:' in ctx.get_context_text_record(root)
    (d / 'implement.md').write_text('Spec review: .trellis/spec/a.md — section A', encoding='utf-8')
    text = ctx.get_context_text(root)
    assert text.count('Closeout review:') == 1 and 'Closeout review: mine' in text, text
    assert 'missing spec file' in ctx.get_context_text_record(root)
    (base / 'spec').mkdir()
    (base / 'spec/a.md').write_text('# A')
    assert 'missing spec file' not in ctx.get_context_text_record(root)
    (d / 'implement.md').write_text('Spec review: N/A')
    assert 'explain why' in ctx.get_context_text_record(root)
    assert json.loads((d / 'task.json').read_text())['status'] == 'in_progress'
    import runpy
    for hook in ('shared-hooks', 'codex/hooks', 'copilot/hooks'):
        startup = runpy.run_path(str(Path.cwd().parents[1] / hook / 'session-start.py'))
        compact = startup['_build_compact_current_state'](base, {}, [])
        assert 'Closeout review: mine' in compact and 'foreign' not in compact, compact
    (base / '.developer').unlink()
    assert 'Closeout review:' not in ctx.get_context_text(root)
`,
    ],
    { cwd: path.resolve("src/templates/trellis/scripts") },
  );
});
