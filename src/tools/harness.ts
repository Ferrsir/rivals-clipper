import os from 'node:os';
import { execFileSync } from 'node:child_process';
// Command line for the detection test harness.
//
//   npm run harness -- <video.mp4> [more videos] [--labels labels.json] [--player NAME] [--no-ocr]
//                      [--fps 10] [--from SEC] [--for SEC] [--json report.json]
//
// A labels file next to a video (match1.mp4 -> match1.labels.json) is picked up automatically.
// See docs/local-mode.md for the format and how to record test footage.

import fs from 'node:fs';
import path from 'node:path';
import { candidates } from '../main/studio/ffmpeg-bin';
import { formatReport, readLabels, runHarness, type HarnessReport } from '../main/vision/harness';

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main() {
  const args = process.argv.slice(2);
  const flagsWithValue = new Set(['--labels', '--player', '--fps', '--from', '--for', '--json', '--portraits']);
  const videos = args.filter((a, i) => !a.startsWith('--') && !flagsWithValue.has(args[i - 1]));
  if (args.includes('--synthetic')) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sixstack-eval-'));
    const video = path.join(dir, 'blank.mp4');
    try {
      const ffmpeg = process.env.FFMPEG_PATH ?? candidates()[0] ?? 'ffmpeg';
      execFileSync(ffmpeg, ['-hide_banner','-loglevel','error','-f','lavfi','-i','color=black:s=1280x720:r=10:d=1','-c:v',process.platform === 'win32' ? 'h264_mf' : 'libx264',video]);
      const report = await runHarness({ffmpeg,video,ocr:false,labels:readLabels(path.resolve('test/fixtures/detection/blank.labels.json'))});
      console.log(formatReport(report));
      const out = arg(args, '--json');
      if (out) fs.writeFileSync(out, JSON.stringify([report], null, 2));
    } finally { fs.rmSync(dir, {recursive:true,force:true}); }
    return;
  }
  if (!videos.length) {
    console.log('usage: npm run harness -- <video.mp4> [--labels labels.json] [--player NAME] [--no-ocr] [--fps 10] [--json out.json]');
    process.exit(1);
  }
  const ffmpeg = process.env.FFMPEG_PATH ?? candidates()[0] ?? 'ffmpeg';
  const reports: HarnessReport[] = [];
  // --portraits FILE: portraits learned from clear hero-name reads, kept between videos (and runs) like the app's memory.
  const portraitFile = arg(args, '--portraits');
  let portraits: Record<string, string[]> | undefined = portraitFile && fs.existsSync(portraitFile) ? JSON.parse(fs.readFileSync(portraitFile, 'utf8')) : undefined;
  for (const video of videos) {
    const auto = video.replace(/\.[^.]+$/, '') + '.labels.json';
    const labelsFile = arg(args, '--labels') ?? (fs.existsSync(auto) ? auto : undefined);
    const labels = labelsFile ? readLabels(labelsFile) : undefined;
    const report = await runHarness({
      ffmpeg,
      video,
      labels,
      fps: Number(arg(args, '--fps')) || 10,
      ocr: !args.includes('--no-ocr'),
      playerName: arg(args, '--player'),
      portraits,
      strictKills: !args.includes('--lenient'),
      onPortraitsLearned: (p) => { portraits = p; if (portraitFile) fs.writeFileSync(portraitFile, JSON.stringify(p)); },
      startSec: Number(arg(args, '--from')) || undefined,
      durationSec: Number(arg(args, '--for')) || undefined,
      onProgress: (s) => process.stderr.write(`\r  ${path.basename(video)}: ${s.toFixed(0)} s`),
    });
    process.stderr.write('\r');
    console.log(formatReport(report));
    reports.push(report);
  }
  const scored = reports.filter((r) => r.kills);
  if (scored.length > 1) {
    const sum = (k: 'truePositives' | 'falsePositives' | 'missed') => scored.reduce((n, r) => n + (r.kills?.[k] ?? 0), 0);
    const tp = sum('truePositives');
    const fp = sum('falsePositives');
    const fn = sum('missed');
    console.log(`\nAll videos: kill precision ${((tp / Math.max(1, tp + fp)) * 100).toFixed(0)}%, recall ${((tp / Math.max(1, tp + fn)) * 100).toFixed(0)}% (${tp} found, ${fp} false, ${fn} missed)`);
  }
  const out = arg(args, '--json');
  if (out) fs.writeFileSync(out, JSON.stringify(reports, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
