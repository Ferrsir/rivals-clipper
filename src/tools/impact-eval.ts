// Local-only sanity check. No OCR, names, file paths, media or sidecar writes.
// node dist/tools/impact-eval.js <clips folder> [sample size] [seed]
import fs from 'node:fs';
import path from 'node:path';
import { candidates } from '../main/studio/ffmpeg-bin';
import { collectEvidence } from '../main/impact/evidence';
import { buildReport } from '../main/impact/model';
import type { ClipSidecar } from '../shared/types';

async function main() {
  const [, , dir, n = '20', seed = '11'] = process.argv;
  if (!dir) throw new Error('Pass a clips folder.');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.mp4')).sort();
  let s = Number(seed) >>> 0 || 1;
  for (let i = files.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    [files[i], files[j]] = [files[j], files[i]];
  }
  const ffmpeg = process.env.FFMPEG_PATH ?? candidates()[0] ?? 'ffmpeg';
  const totals: Record<string, number> = {};
  const add = (key: string, value = 1) => { totals[key] = (totals[key] ?? 0) + value; };
  for (const name of files.slice(0, Number(n))) {
    const video = path.join(dir, name);
    let sidecar: ClipSidecar | undefined;
    try { sidecar = JSON.parse(fs.readFileSync(video.replace(/\.mp4$/, '.json'), 'utf8')); } catch { /* optional */ }
    const e = await collectEvidence({ ffmpeg, video, sidecar, ocr: false });
    const r = buildReport(e);
    add('clips');
    add('feedRows', e.feed.filter((f) => !f.beforeClip).length);
    add('iconChanges', e.ult.uses.length);
    add('withTips', Number(r.suggestions.length > 0));
    add('openingAtZero', r.fights.filter((f) => f.start === 0 && f.opening).length);
    for (const k of ['finals', 'assists', 'deaths', 'unconfirmedKOs'] as const) add(k, e[k].length);
    add(r.band);
    add(r.confidence);
  }
  console.log(JSON.stringify(totals));
}

main().catch(() => { console.error('Could not evaluate the sample. Check the folder and FFmpeg.'); process.exitCode = 1; });
