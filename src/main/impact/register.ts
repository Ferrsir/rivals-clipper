// IPC for the Impact Overview ("impact:" channels, see preload). Analysis runs on demand, one clip at
// a time, never during a match or while a clip is being saved, and can be cancelled. Results are
// cached in the clip's sidecar under `impact` (unknown sidecar fields are kept by editSidecar).

import fs from 'node:fs';
import type { AiClient, AiRequestControl } from '../ai-auth';
import { isClipFile, listClips, sidecarPath } from '../clip-store';
import { editSidecar } from '../sidecar-edit';
import type { ClipSidecar } from '../../shared/types';
import { IMPACT_ANALYZER, IMPACT_SCHEMA, isCurrentImpact, type ImpactRecord } from '../../shared/impact';
import { collectEvidence } from './evidence';
import { buildReport } from './model';
import { buildOverviewPrompt, parseOverviewReply } from './ai-overview';

type Handler = (event: unknown, ...args: any[]) => unknown;

export interface ImpactDeps {
  ipc: { handle(channel: string, fn: Handler): void };
  clipsFolder: () => string;
  ffmpeg: () => Promise<string | undefined>;
  /** False during a match or while a clip is saving. */
  canRun: () => boolean;
  /** Your in-game name from settings (helps reading the feed); never stored by the analysis. */
  settings: () => { playerName: string; readScreenText: boolean; hudScale: number; hudAspect: number };
  progress: (payload: { videoFile: string; fraction: number }) => void;
  ai: AiClient;
  /** Shows the consent dialog; resolves to request access or undefined when declined. */
  confirmAi: () => Promise<Pick<AiRequestControl, 'provider' | 'signal'> | undefined>;
}

export function registerImpact(d: ImpactDeps): { cancel: () => void } {
  let job: { videoFile: string; abort: AbortController } | undefined;

  const clipOnly = (videoFile: unknown): string => {
    const folder = d.clipsFolder();
    if (!isClipFile(videoFile, folder) ||
        !isClipFile(fs.realpathSync(videoFile), fs.realpathSync(folder)) ||
        fs.lstatSync(sidecarPath(videoFile)).isSymbolicLink()) throw new Error('That file is not a clip in your library.');
    return videoFile;
  };
  const read = (videoFile: string): ClipSidecar => {
    const clip = JSON.parse(fs.readFileSync(sidecarPath(videoFile), 'utf8')) as ClipSidecar;
    if (clip?.version !== 1 || clip.videoFile !== videoFile || typeof clip.id !== 'string') throw new Error('Invalid clip metadata.');
    return clip;
  };
  /** Average Impact of your other analysed clips on the same hero, for the bar under the headline number. Not stored. */
  const withBaseline = (record: ImpactRecord, clip: ClipSidecar): ImpactRecord => {
    const hero = clip.hero ?? clip.heroGuess;
    if (!hero) return record;
    let scores: number[] = [];
    try {
      scores = listClips(d.clipsFolder(), 500)
        .filter((c) => c.id !== clip.id && (c.hero ?? c.heroGuess) === hero && isCurrentImpact(c.impact) && c.impact.report.v2.score > 0)
        .map((c) => c.impact!.report.v2.score);
    } catch { /* no baseline */ }
    if (scores.length < 2) return record;
    const average = Math.round(scores.reduce((n, x) => n + x, 0) / scores.length);
    return { ...record, report: { ...record.report, v2: { ...record.report.v2, baseline: { hero, average, clips: scores.length } } } };
  };
  // Do not use the clip-saved notification here. It also schedules community auto-share.
  const save = (videoFile: string, record: ImpactRecord) =>
    editSidecar(videoFile, d.clipsFolder(), (next) => { next.impact = record; });

  d.ipc.handle('impact:get', (_e, videoFile: unknown) => {
    const clip = read(clipOnly(videoFile));
    return isCurrentImpact(clip.impact) ? withBaseline(clip.impact, clip) : null;
  });

  d.ipc.handle('impact:analyze', async (_e, videoFile: unknown, readNames: unknown) => {
    const file = clipOnly(videoFile);
    if (job) throw new Error(job.videoFile === file ? 'This clip is already being analysed.' : 'Another clip is being analysed. Wait for it or cancel it first.');
    if (!d.canRun()) throw new Error('A match or recording is in progress. Analyse this clip after the match.');
    const abort = new AbortController();
    job = { videoFile: file, abort };
    try {
      const ffmpeg = await d.ffmpeg();
      abort.signal.throwIfAborted();
      if (!ffmpeg) throw new Error('No FFmpeg found to read the clip.');
      const sidecar = read(file);
      const { readScreenText, playerName, hudScale, hudAspect } = d.settings();
      const ocr = readNames === true && readScreenText && !!playerName.trim();
      if (readNames === true && !ocr) throw new Error('Set your player name and enable screen text reading in Settings first.');
      const evidence = await collectEvidence({
        ffmpeg, video: file, sidecar, hudScale, hudAspect, ocr, playerName: ocr ? playerName : undefined, signal: abort.signal,
        onProgress: (fraction) => {
          // Step aside the moment a match or clip save starts, so analysis never competes with the game.
          if (!d.canRun()) abort.abort(new Error('Paused for a match'));
          d.progress({ videoFile: file, fraction });
        },
      });
      if (!d.canRun()) abort.abort();
      abort.signal.throwIfAborted();
      if (read(clipOnly(file)).id !== sidecar.id) throw new Error('The clip changed during analysis.');
      const report = buildReport(evidence);
      const record: ImpactRecord = { schema: IMPACT_SCHEMA, analyzer: IMPACT_ANALYZER, analyzedAt: Date.now(), evidence, report };
      save(file, record);
      d.progress({ videoFile: file, fraction: 1 });
      return withBaseline(record, sidecar);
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

  d.ipc.handle('impact:cancel', (_e, file: unknown) => {
    if (job && job.videoFile === file) job.abort.abort(new Error('Cancelled'));
    return true;
  });

  d.ipc.handle('impact:ai', async (_e, videoFile: unknown) => {
    const file = clipOnly(videoFile);
    const record = read(file).impact;
    if (!isCurrentImpact(record)) throw new Error('Analyse the clip first.');
    if (job || !d.canRun()) throw new Error('Wait for the current match or analysis to finish.');
    const access = await d.confirmAi();
    if (!access || access.signal.aborted || !d.canRun()) return null;
    let ai;
    try {
      const result = await d.ai.ask({ prompt: buildOverviewPrompt(record.evidence), expectJson: true, timeoutMs: 90_000 }, access);
      ai = parseOverviewReply(result.json, result.provider);
    } catch {
      if (access.signal.aborted) return null;
      throw new Error('Could not get AI commentary. The local report is unchanged.');
    }
    if (access.signal.aborted || !d.canRun()) return null;
    const latest = read(clipOnly(file)).impact;
    if (!isCurrentImpact(latest) || latest.analyzedAt !== record.analyzedAt) return null;
    const next = { ...latest, ai };
    save(file, next);
    return withBaseline(next, read(file));
  });

  return { cancel: () => job?.abort.abort(new Error('Cancelled')) };
}
