// Collects Impact Overview evidence from one saved clip: runs the production screen detector over
// the video (your finals, assists, deaths, hero, outcome) and, on the same frames, reads the
// ultimate icon and every kill-feed row's team colours (hud-signals.ts). Local only; no names kept.

import { execFile } from 'node:child_process';
import { parseVideoSize } from '../capture/encoder';
import type { EventSink } from '../vision/fusion';
import { DEFAULT_REGIONS, layoutFor, region } from '../vision/layout';
import { ScreenOcr } from '../vision/ocr';
import { DetectionPipeline, FrameSource, frameSourceArgs } from '../vision/pipeline';
import type { ClipSidecar } from '../../shared/types';
import type { ImpactEvidence } from '../../shared/impact';
import { FeedTracker, ULT_REGION, feedRows, regionRgb, ultSample, ultTimeline, type UltSample } from './hud-signals';

export interface EvidenceOptions {
  ffmpeg: string;
  video: string;
  /** The clip's sidecar: its live-detected events are merged in (they are what made the clip). */
  sidecar?: Pick<ClipSidecar, 'events' | 'startTimeEpoch' | 'hero' | 'match' | 'endedMatch'>;
  fps?: number;
  ocr?: boolean;
  /** Your in-game name from settings, if set. Used for reading the feed only; never stored. */
  playerName?: string;
  hudScale?: number;
  signal?: AbortSignal;
  /** 0..1 */
  onProgress?: (fraction: number) => void;
}

function probe(ffmpeg: string, file: string, signal?: AbortSignal): Promise<{ width: number; height: number; seconds: number }> {
  return new Promise((resolve, reject) => {
    execFile(ffmpeg, ['-hide_banner', '-i', file], { windowsHide: true, signal }, (_err, _out, stderr) => {
      const text = String(stderr);
      const size = parseVideoSize(text);
      const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
      if (!size) return reject(new Error('Could not read the clip’s video size.'));
      resolve({ ...size, seconds: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0 });
    });
  });
}

/** Adds `t` to `list` unless something within `tol` seconds is already there. */
function mergeTimes(list: number[], add: number[], tol = 1.5): number[] {
  const out = [...list];
  for (const t of add) if (!out.some((x) => Math.abs(x - t) <= tol)) out.push(t);
  return out.sort((a, b) => a - b);
}

export async function collectEvidence(o: EvidenceOptions): Promise<ImpactEvidence> {
  const fps = o.fps ?? 10;
  const frameMs = 1000 / fps;
  o.signal?.throwIfAborted();
  const info = await probe(o.ffmpeg, o.video, o.signal);
  const layout = layoutFor(info.width, info.height, o.hudScale ?? 1, [...DEFAULT_REGIONS, ULT_REGION]);
  const base = 1_000_000_000_000;
  const vision = { finals: [] as number[], assists: [] as number[], deaths: [] as number[] };
  let hero: string | undefined;
  let outcome: ImpactEvidence['outcome'];
  const sink: EventSink = {
    gameEvent: (key, _value, at) => {
      const t = (at - base) / 1000;
      if (key === 'kill') vision.finals.push(t);
      else if (key === 'assist') vision.assists.push(t);
      else if (key === 'death') vision.deaths.push(t);
    },
    infoUpdate: (_f, key, value) => {
      if (key === 'local_hero' && typeof value === 'string') hero = value;
      if (key === 'match_outcome' && (value === 'Victory' || value === 'Defeat' || value === 'Draw')) outcome = value;
    },
  };
  let textReading: ImpactEvidence['textReading'] = 'disabled';
  let ocr: ScreenOcr | undefined;
  if (o.ocr !== false) {
    ocr = new ScreenOcr();
    if (await ocr.init()) textReading = 'on';
    else { textReading = 'failed'; ocr = undefined; }
  }
  const pipeline = new DetectionPipeline(sink, ocr, {
    layout, frameMs, ocr: !!ocr, awaitOcr: true,
    playerName: o.playerName, hudVerified: true,
  });
  // The production detector's feed tracker follows rows with a light plate: rows that involve you.
  pipeline.keepTrace = true;
  const ultGeom = region(layout, 'ult');
  const feedGeom = region(layout, 'feed');
  const feed = new FeedTracker(feedGeom.pxPerUnit);
  const ult: Array<{ t: number; s: UltSample }> = [];
  let hudFrames = 0;
  const src = new FrameSource(o.ffmpeg, frameSourceArgs(layout, fps, { kind: 'file', path: o.video }), layout);
  let frames = 0;
  let chain = Promise.resolve();
  const abort = () => src.stop();
  o.signal?.addEventListener('abort', abort, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      src.on('frame', (frame: Uint8Array, index: number) => {
        src.pause();
        chain = chain.then(async () => {
          if (o.signal?.aborted) return;
          const t = index / fps;
          await pipeline.processFrame(frame, base + index * frameMs);
          const s = ultSample(regionRgb(frame, layout, ultGeom));
          ult.push({ t, s });
          if (s.dark < 0.85) hudFrames++;
          feed.update(feedRows(regionRgb(frame, layout, feedGeom)), t);
          frames = index + 1;
          if (info.seconds && index % fps === 0) o.onProgress?.(Math.min(0.99, t / info.seconds));
          src.resume();
        }).catch(reject);
      });
      src.on('exit', (code: number, why: string) => {
        void chain.then(() => {
          if (o.signal?.aborted) reject(o.signal.reason ?? new Error('Cancelled'));
          else if (code === 0 || frames > 0) resolve();
          else reject(new Error(`Could not read the clip: ${why}`));
        });
      });
      src.start();
    });
    pipeline.finish(base + frames * frameMs);
  } finally {
    o.signal?.removeEventListener('abort', abort);
    src.stop();
    await ocr?.terminate().catch(() => undefined);
  }

  const durationSec = frames / fps || info.seconds;
  const yourRows = [...new Map(pipeline.trace.filter((ob) => ob.kind === 'feed-row').map((ob) => [(ob as { id: number }).id, (ob.t - base) / 1000])).values()].sort((a, b) => a - b);
  // Live events that made the clip (epoch ms) → clip seconds.
  const live = { finals: [] as number[], assists: [] as number[], deaths: [] as number[] };
  if (o.sidecar) {
    for (const e of o.sidecar.events) {
      const t = (e.at - o.sidecar.startTimeEpoch) / 1000;
      if (t < -0.5 || t > durationSec + 0.5) continue;
      (e.type === 'kill' ? live.finals : e.type === 'assist' ? live.assists : live.deaths).push(Math.max(0, t));
    }
  }
  const evidence: ImpactEvidence = {
    durationSec,
    fps,
    finals: mergeTimes(live.finals, vision.finals),
    assists: mergeTimes(live.assists, vision.assists),
    deaths: mergeTimes(live.deaths, vision.deaths),
    feed: feed.entries,
    yourRows,
    ult: ultTimeline(ult, 1 / fps),
    hero: hero ?? o.sidecar?.hero,
    outcome: outcome ?? o.sidecar?.endedMatch ?? o.sidecar?.match.outcome,
    textReading,
    notes: [],
  };
  if (frames && hudFrames / frames < 0.5) evidence.notes.push('The game HUD was not visible for most of this clip (menus, death replay, or a non-standard HUD layout).');
  if (textReading === 'failed') evidence.notes.push('Text reading failed to start; eliminations come from the clip’s saved events and HUD shapes only.');
  return evidence;
}
