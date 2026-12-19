// Collects Impact Overview evidence from one saved clip: runs the production screen detector over
// the video (your KOs, assists and deaths) and, on the same frames, reads the
// ultimate icon and every kill-feed row's team colours (hud-signals.ts). Local only; no names kept.

import { execFile } from 'node:child_process';
import { parseVideoSize } from '../capture/encoder';
import { isVerifiedFinalHit } from '../highlight-rule';
import type { EventSink } from '../vision/fusion';
import { DEFAULT_REGIONS, layoutFor, region } from '../vision/layout';
import { ScreenOcr } from '../vision/ocr';
import { DetectionPipeline, FrameSource, frameSourceArgs } from '../vision/pipeline';
import type { ClipSidecar } from '../../shared/types';
import type { ImpactEvidence, Opponent } from '../../shared/impact';
import { cleanVictimName } from '../clip-clean';
import { nameSimilarity } from '../vision/fusion';
import { FeedTracker, ULT_REGION, feedRows, regionRgb, ultSample, ultTimeline, type UltSample } from './hud-signals';

export interface EvidenceOptions {
  ffmpeg: string;
  video: string;
  /** The clip's sidecar: its live-detected events are merged in (they are what made the clip). */
  sidecar?: Pick<ClipSidecar, 'events' | 'startTimeEpoch' | 'finalsRule'>;
  fps?: number;
  ocr?: boolean;
  /** Your in-game name from settings, if set. Used for reading the feed only; never stored. */
  playerName?: string;
  hudScale?: number;
  hudAspect?: number;
  signal?: AbortSignal;
  /** 0..1 */
  onProgress?: (fraction: number) => void;
}

function probe(ffmpeg: string, file: string, signal?: AbortSignal): Promise<{ width: number; height: number; seconds: number }> {
  return new Promise((resolve, reject) => {
    execFile(ffmpeg, ['-hide_banner', '-protocol_whitelist', 'file,pipe', '-i', file], { windowsHide: true, signal, timeout: 15000 }, (_err, _out, stderr) => {
      const text = String(stderr);
      const size = parseVideoSize(text);
      const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
      if (!size) return reject(new Error('Could not read the clip’s video size.'));
      resolve({ ...size, seconds: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0 });
    });
  });
}

/**
 * `trusted` kill events are Finals even without strict proof: they come from a fusion that only emits a kill
 * when a `you -> victim` feed row was read (Beta 5 and later). Older sidecars have no such rule, so their
 * kill events stay "unconfirmed KOs".
 */
function eventList(trusted = false) {
  const rows = new Set<number>();
  const finals: number[] = [], unconfirmedKOs: number[] = [], assists: number[] = [], deaths: number[] = [];
  const add: EventSink['gameEvent'] = (key, _value, t, proof) => {
    if (key === 'kill') {
      if (isVerifiedFinalHit(proof)) {
        if (!rows.has(proof.rowId)) {
          rows.add(proof.rowId);
          finals.push(t);
        }
      } else if (trusted) finals.push(t);
      else unconfirmedKOs.push(t);
    } else if (key === 'assist') assists.push(t);
    else if (key === 'death') deaths.push(t);
  };
  return { add, finals, unconfirmedKOs, assists, deaths };
}

/** Prefer strict proof from either source. Match each replay event at most once. */
export function mergedEvents(sidecar: EvidenceOptions['sidecar'], durationSec: number, vision = eventList(true)) {
  const live = eventList(sidecar?.finalsRule === 'feed-row');
  for (const event of sidecar?.events ?? []) {
    const t = (event.at - sidecar!.startTimeEpoch) / 1000;
    if (Number.isFinite(t) && t >= 0 && t < durationSec) live.add(event.type, undefined, t, event.finalHit);
  }
  const merge = (saved: number[], replay: number[]) => {
    const unmatched = [...saved];
    const result = [...saved];
    for (const t of replay) {
      if (t < 0 || t >= durationSec) continue;
      const i = unmatched.findIndex((x) => Math.abs(x - t) <= 1.5);
      if (i >= 0) unmatched.splice(i, 1);
      else result.push(t);
    }
    return [...new Set(result)].sort((a, b) => a - b);
  };
  const finals = merge(live.finals, vision.finals);
  const deaths = merge(live.deaths, vision.deaths);
  // The KO list also shows your Finals: a replayed pop-up next to a Final is that Final, not an assist.
  const replayAssists = vision.assists.filter((t) => !finals.some((x) => Math.abs(x - t) <= 1.5));
  const assists = merge(live.assists, replayAssists).filter((t) => !finals.some((x) => Math.abs(x - t) < 0.25));
  const unconfirmedKOs = merge(live.unconfirmedKOs, vision.unconfirmedKOs)
    .filter((t) => ![...finals, ...assists].some((x) => Math.abs(x - t) <= 1.5));
  return { finals, deaths, assists, unconfirmedKOs };
}

export async function collectEvidence(o: EvidenceOptions): Promise<ImpactEvidence> {
  const fps = o.fps ?? 10;
  const frameMs = 1000 / fps;
  o.signal?.throwIfAborted();
  const info = await probe(o.ffmpeg, o.video, o.signal);
  const layout = layoutFor(info.width, info.height, o.hudScale ?? 1, [...DEFAULT_REGIONS, ULT_REGION], o.hudAspect);
  const base = 1_000_000_000_000;
  const vision = eventList(true);
  const fought = new FoughtTally();
  const sink: EventSink = {
    gameEvent: (key, value, at, proof) => {
      vision.add(key, value, (at - base) / 1000, proof);
      fought.see(key, value, pipeline?.fusion.me);
    },
    infoUpdate: () => {},
  };
  let textReading: ImpactEvidence['textReading'] = 'disabled';
  let ocr: ScreenOcr | undefined;
  if (o.ocr) {
    ocr = new ScreenOcr();
    if (await ocr.init()) textReading = 'on';
    else { textReading = 'failed'; ocr = undefined; }
  }
  let pipeline: DetectionPipeline | undefined;
  pipeline = new DetectionPipeline(sink, ocr, {
    layout, frameMs, ocr: !!ocr, awaitOcr: true,
    playerName: o.playerName, strictPlayerName: o.playerName, hudVerified: true,
  });
  // Count match-bar observations without retaining crops or OCR output.
  pipeline.keepTrace = true;
  const ultGeom = region(layout, 'ult');
  const feedGeom = region(layout, 'feed');
  const feed = new FeedTracker(feedGeom.pxPerUnit);
  const ult: Array<{ t: number; s: UltSample }> = [];
  let hudFrames = 0;
  const args = frameSourceArgs(layout, fps, { kind: 'file', path: o.video });
  args.splice(args.indexOf('-i'), 0, '-protocol_whitelist', 'file,pipe');
  const src = new FrameSource(o.ffmpeg, args, layout);
  let frames = 0;
  let chain = Promise.resolve();
  // A paused reader can leave FFmpeg blocked writing a large raw frame even after SIGTERM.
  // This process only decodes to a pipe, so there is no output file to finalise.
  const abort = () => src.stop('SIGKILL');
  o.signal?.addEventListener('abort', abort, { once: true });
  try {
    o.signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      src.on('frame', (frame: Uint8Array, index: number) => {
        src.pause();
        chain = chain.then(async () => {
          if (o.signal?.aborted) return;
          const t = index / fps;
          await pipeline.processFrame(frame, base + index * frameMs);
          const s = ultSample(regionRgb(frame, layout, ultGeom));
          ult.push({ t, s });
          if (pipeline.trace.some((ob) => ob.kind === 'hud' && ob.matchHud)) hudFrames++;
          pipeline.trace.length = 0;
          feed.update(feedRows(regionRgb(frame, layout, feedGeom)), t);
          frames = index + 1;
          if (index % fps === 0) o.onProgress?.(info.seconds ? Math.min(0.99, t / info.seconds) : 0);
          src.resume();
        }).catch(reject);
      });
      src.on('exit', (code: number) => {
        void chain.then(() => {
          if (o.signal?.aborted) reject(o.signal.reason ?? new Error('Cancelled'));
          else if (code === 0 && frames > 0) resolve();
          else reject(new Error('Could not decode the clip.'));
        });
      });
      src.start();
    });
    pipeline.finish(base + frames * frameMs);
  } finally {
    o.signal?.removeEventListener('abort', abort);
    abort();
    await ocr?.terminate().catch(() => undefined);
  }

  const durationSec = frames / fps || info.seconds;
  const evidence: ImpactEvidence = {
    durationSec, fps,
    ...mergedEvents(o.sidecar, durationSec, vision),
    ...(textReading === 'on' ? { fought: fought.result() } : {}),
    feed: feed.entries,
    hudFraction: hudFrames / frames,
    ult: ultTimeline(ult, 1 / fps),
    textReading,
    notes: [],
  };
  if (evidence.hudFraction < 0.5) evidence.notes.push('The match bar was missing for most samples. Check the HUD scale or select a longer clip.');
  if (textReading === 'failed') evidence.notes.push('Local text reading failed to start.');
  return evidence;
}

/** Counts your Finals, assists and deaths per opponent from the feed events of one pass. Names stay local. */
export class FoughtTally {
  private list: Opponent[] = [];
  private entry(raw: string | undefined): Opponent | undefined {
    const name = raw ? (cleanVictimName(raw) ?? raw).trim() : '';
    if (name.replace(/[^A-Za-z0-9]/g, '').length < 3) return undefined;
    let e = this.list.find((x) => nameSimilarity(x.name, name) >= 0.8);
    if (!e) this.list.push((e = { name, finals: 0, deaths: 0, assists: 0 }));
    return e;
  }
  see(key: string, value: unknown, me: string | undefined): void {
    const v = (value && typeof value === 'object' ? value : {}) as { attacker?: string; victim?: string };
    if (key === 'kill_feed') {
      if (v.attacker === me && v.victim !== me) { const e = this.entry(v.victim); if (e) e.finals++; }
      else if (v.victim === me && v.attacker !== me) { const e = this.entry(v.attacker); if (e) e.deaths++; }
    } else if (key === 'assist') { const e = this.entry(v.victim); if (e) e.assists++; }
  }
  result(): Opponent[] {
    return this.list.filter((e) => e.finals || e.deaths || e.assists).sort((a, b) => b.finals + b.deaths + b.assists - (a.finals + a.deaths + a.assists));
  }
}
