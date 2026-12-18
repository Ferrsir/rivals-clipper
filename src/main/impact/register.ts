// IPC for the Impact Overview ("impact:" channels, see preload). Analysis runs on demand, one clip at
// a time, never during a match or while a clip is being saved, and can be cancelled. Results are
// cached in the clip's sidecar under `impact` (unknown sidecar fields are kept by editSidecar).

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AiClient, AiRequestControl } from '../ai-auth';
import { frameArgs } from '../ai-tagger';
import { isClipFile, sidecarPath } from '../clip-store';
import { editSidecar } from '../sidecar-edit';
import type { ClipSidecar } from '../../shared/types';
import { IMPACT_ANALYZER, IMPACT_SCHEMA, isCurrentImpact, type ImpactRecord } from '../../shared/impact';
import { collectEvidence } from './evidence';
import { buildReport } from './model';
import { buildOverviewPrompt, overviewFrameTimes, parseOverviewReply } from './ai-overview';

type Handler = (event: unknown, ...args: any[]) => unknown;

export interface ImpactDeps {
  ipc: { handle(channel: string, fn: Handler): void };
  clipsFolder: () => string;
  ffmpeg: () => Promise<string | undefined>;
  /** False during a match or while a clip is saving. */
  canRun: () => boolean;
  /** Your in-game name from settings (helps reading the feed); never stored by the analysis. */
  playerName: () => string | undefined;
  progress: (payload: { videoFile: string; fraction: number }) => void;
  onSaved: (clip: ClipSidecar) => void;
  ai: AiClient;
  /** Shows the consent dialog; resolves to request access or undefined when declined. */
  confirmAi: () => Promise<Pick<AiRequestControl, 'provider' | 'signal'> | undefined>;
}

export function registerImpact(d: ImpactDeps): { cancel: () => void } {
  let job: { videoFile: string; abort: AbortController } | undefined;

  const clipOnly = (videoFile: unknown): string => {
    if (!isClipFile(videoFile, d.clipsFolder())) throw new Error('That file is not a clip in your library.');
    return videoFile;
  };
  const read = (videoFile: string): ClipSidecar => JSON.parse(fs.readFileSync(sidecarPath(videoFile), 'utf8'));
  const save = (videoFile: string, record: ImpactRecord): ClipSidecar => {
    const clip = editSidecar(videoFile, d.clipsFolder(), (next) => { next.impact = record; });
    d.onSaved(clip);
    return clip;
  };

  d.ipc.handle('impact:get', (_e, videoFile: unknown) => {
    const impact = read(clipOnly(videoFile)).impact;
    return isCurrentImpact(impact) ? impact : null;
  });

  d.ipc.handle('impact:analyze', async (_e, videoFile: unknown) => {
    const file = clipOnly(videoFile);
    if (job) throw new Error(job.videoFile === file ? 'This clip is already being analysed.' : 'Another clip is being analysed. Wait for it or cancel it first.');
    if (!d.canRun()) throw new Error('A match or recording is in progress. Analyse this clip after the match.');
    const ffmpeg = await d.ffmpeg();
    if (!ffmpeg) throw new Error('No ffmpeg found to read the clip.');
    const abort = new AbortController();
    job = { videoFile: file, abort };
    try {
      const sidecar = read(file);
      const evidence = await collectEvidence({
        ffmpeg, video: file, sidecar, playerName: d.playerName(), signal: abort.signal,
        onProgress: (fraction) => {
          // Step aside the moment a match or clip save starts, so analysis never competes with the game.
          if (!d.canRun()) abort.abort(new Error('Paused for a match'));
          d.progress({ videoFile: file, fraction });
        },
      });
      const report = buildReport(evidence);
      const record: ImpactRecord = { schema: IMPACT_SCHEMA, analyzer: IMPACT_ANALYZER, analyzedAt: Date.now(), evidence, report };
      save(file, record);
      d.progress({ videoFile: file, fraction: 1 });
      return record;
    } catch (err) {
      if (abort.signal.aborted) {
        if (!d.canRun()) throw new Error('Stopped because a match or recording started. Analyse this clip after the match.');
        return null;
      }
      throw err;
    } finally {
      job = undefined;
    }
  });

  d.ipc.handle('impact:cancel', () => {
    job?.abort.abort(new Error('Cancelled'));
    return true;
  });

  d.ipc.handle('impact:ai', async (_e, videoFile: unknown) => {
    const file = clipOnly(videoFile);
    const record = read(file).impact;
    if (!isCurrentImpact(record)) throw new Error('Analyse the clip first.');
    const access = await d.confirmAi();
    if (!access || access.signal.aborted) return null;
    const ffmpeg = await d.ffmpeg();
    if (!ffmpeg) throw new Error('No ffmpeg found to read frames from the clip.');
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sixstack-impact-'));
    try {
      const frames: string[] = [];
      for (const [i, t] of overviewFrameTimes(record.evidence, record.report).entries()) {
        const out = path.join(work, `frame-${i}.jpg`);
        await new Promise<void>((resolve) => execFile(ffmpeg, frameArgs(file, t * 1000, out), { timeout: 30_000, windowsHide: true }, () => resolve()));
        if (fs.existsSync(out)) frames.push(out);
      }
      let ai;
      try {
        const r = await d.ai.ask({ prompt: buildOverviewPrompt(record.evidence, record.report), imagePaths: frames, expectJson: true, timeoutMs: 180_000 }, access);
        ai = parseOverviewReply(r.json, r.provider);
      } catch (err) {
        if (access.signal.aborted) return null;
        ai = { provider: access.provider, at: Date.now(), overview: '', tips: [], error: String((err as Error).message ?? err).slice(0, 300) };
      }
      // Re-read so an analysis that finished meanwhile is not overwritten with the older record.
      const latest = read(file).impact;
      const base = isCurrentImpact(latest) ? latest : record;
      const next = { ...base, ai };
      save(file, next);
      return next;
    } finally {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
    }
  });

  return { cancel: () => job?.abort.abort(new Error('Cancelled')) };
}
