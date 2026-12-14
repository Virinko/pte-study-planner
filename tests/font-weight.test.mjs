import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/check-font-weight.mjs', import.meta.url));

test('font check ignores comments and icons and reports static violations with line numbers', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'pte-font-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'src/nested'), { recursive: true });
  const write = (path, text) => writeFileSync(join(cwd, path), text);
  const check = () => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
  write('index.html', '<!-- font-weight: bold -->');
  write('src/App.vue', `<script setup>
    import { Bold } from '@lucide/vue'; // fontWeight: 700
    const chart = { fontWeight: 600, width: 800 };
  </script><template><Bold /></template>`);
  write('src/style.css', '/* font-weight: 900 */ b { font-weight: 500 }');
  const valid = check();
  assert.equal(valid.status, 0, valid.stderr);

  write('index.html', '<b style="font-weight: bold">Title</b>');
  write('src/App.vue', '<template>\n<p :style="{ fontWeight: 700 }" /></template>');
  write('src/style.css', 'b { font-weight: /* comment */ BOLDER !important }');
  write('src/nested/chart.ts', "const chart = { textStyle: { 'fontWeight': '800' } };");
  write('src/canvas.js', "ctx.font = '900 12px sans-serif';");
  const invalid = check();
  assert.equal(invalid.status, 1);
  for (const location of ['index.html:1', 'App.vue:2', 'style.css:1', 'chart.ts:1', 'canvas.js:1']) {
    assert.ok(invalid.stderr.includes(location), invalid.stderr);
  }
});
