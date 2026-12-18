// Local sanity runner for the Impact Overview over a private clip library. Never commit its output:
// it stays in the folder you pass with --out (default: next to the clips, outside the repo).
// It prints only counts and anonymous clip numbers, no names, so the summary is safe to paste.
//
//   npm run build && node dist/tools/impact-eval.js ~/sixstack-eval/pc-clips [--n 20] [--seed 1] [--out DIR] [--no-ocr]

import fs from 'node:fs';
import path from 'node:path';
import { candidates } from '../main/studio/ffmpeg-bin';
import { collectEvidence } from '../main/impact/evidence';
import { buildReport } from '../main/impact/model';
import type { ClipSidecar } from '../shared/types';

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

/** Deterministic shuffle so reruns pick the same clips. */
function pick<T>(items: T[], n: number, seed: number): T[] {
  const a = [...items];
  let s = seed >>> 0 || 1;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}

async function main() {
  const args = process.argv.slice(2);
  const dir = args.find((a, i) => !a.startsWith('--') && !['--n', '--seed', '--out', '--only'].includes(args[i - 1]));
  if (!dir) {
    console.log('usage: node dist/tools/impact-eval.js <clips folder> [--n 20] [--seed 1] [--out DIR] [--no-ocr] [--only substring]');
    process.exit(1);
  }
  const n = Number(arg(args, '--n') ?? 20);
  const seed = Number(arg(args, '--seed') ?? 1);
  const out = path.resolve(arg(args, '--out') ?? path.join(dir, '..', 'impact-eval-out'));
  const only = arg(args, '--only');
  const ffmpeg = process.env.FFMPEG_PATH ?? candidates()[0] ?? 'ffmpeg';
  let videos = fs.readdirSync(dir).filter((f) => f.endsWith('.mp4')).sort();
  if (only) videos = videos.filter((v) => v.includes(only));
  // Prefer clips with something happening, but keep some quiet ones.
  const chosen = only ? videos.slice(0, n) : pick(videos, n, seed);
  fs.mkdirSync(out, { recursive: true });
  const rows: unknown[] = [];
  for (const [i, v] of chosen.entries()) {
    const file = path.join(dir, v);
    let sidecar: ClipSidecar | undefined;
    try { sidecar = JSON.parse(fs.readFileSync(file.replace(/\.mp4$/, '.json'), 'utf8')); } catch { /* none */ }
    const started = Date.now();
    try {
      const evidence = await collectEvidence({ ffmpeg, video: file, sidecar, ocr: !args.includes('--no-ocr') });
      const report = buildReport(evidence);
      const ms = Date.now() - started;
      rows.push({ clip: v, ms, evidence, report });
      const e = evidence;
      const ally = e.feed.filter((f) => f.scorer === 'ally' && !f.beforeClip).length;
      const enemy = e.feed.filter((f) => f.scorer === 'enemy' && !f.beforeClip).length;
      console.log(`#${i + 1} ${e.durationSec.toFixed(0)}s ${(ms / 1000).toFixed(1)}s-run | finals ${e.finals.length} assists ${e.assists.length} deaths ${e.deaths.length} | feed ally ${ally} enemy ${enemy} | ult seen ${(e.ult.seenFraction * 100).toFixed(0)}% uses ${e.ult.uses.length} | fights ${report.fights.map((f) => f.result).join(',') || '-'} | ${report.band}/${report.confidence} | tips ${report.suggestions.length}`);
    } catch (err) {
      console.log(`#${i + 1} failed: ${(err as Error).message}`);
    }
  }
  const file = path.join(out, `impact-eval-${seed}.json`);
  fs.writeFileSync(file, JSON.stringify(rows, null, 2));
  console.log(`Wrote ${file} (local only; contains file names, keep it out of git).`);
}

void main();
