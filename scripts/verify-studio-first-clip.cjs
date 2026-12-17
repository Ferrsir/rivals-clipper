// Offline regression for the Studio edit coordinator used by Add/Remove/Fill.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict');
const source = fs.readFileSync(path.join(__dirname, '../renderer/studio/index.js'), 'utf8');
const extract = name => source.match(new RegExp('^function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?^\\}', 'm'))?.[0];
const previewBtn = { disabled: true }, exportBtn = { disabled: true };
const E = { previewBtn, exportBtn };
const S = { project: { name: 'Untitled', clips: [] }, init: { ffmpeg: { ok: true } } };
let renders = 0;
const change = vm.runInNewContext([extract('syncRenderActions'), extract('change'), 'change'].filter(Boolean).join('\n'), {
  E, S, recordUndo(){}, saveSoon(){}, planSoon(){},
});
const left = () => { renders++; };
const disabled = expected => {
  assert.equal(E.previewBtn, previewBtn, 'must not replace the preview button');
  assert.equal(E.exportBtn, exportBtn, 'must not replace the export button');
  assert.equal(previewBtn.disabled, expected);
  assert.equal(exportBtn.disabled, expected);
};
change(p => p.clips.push('A'), [left]); disabled(false);
change(p => p.clips.push('B'), [left]); disabled(false);
change(p => p.clips.pop(), [left]); disabled(false);
change(p => p.clips.pop(), [left]); disabled(true);
S.job = { stage: 'rendering' };
change(p => p.clips.push('C'), [left]); disabled(true);
S.job.stage = 'done';
S.init.ffmpeg.ok = false;
change(p => { p.name = 'Local title'; }); disabled(true);
S.init.ffmpeg.ok = true;
change(p => { p.name = 'Local title 2'; }); disabled(false);
assert.equal(renders, 5);
console.log('PASS first/last clip, stable action nodes, active render, unavailable FFmpeg');
