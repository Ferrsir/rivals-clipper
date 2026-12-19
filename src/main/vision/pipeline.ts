import { feedEvidence, type ScreenPlayerEvidence } from './screen-evidence';
import { PortraitBook, medianPortrait } from './portrait';
import { exactHero } from '../studio/clip-rules';
import { viewFor } from './image';
// Runs the screen detector: HUD frames from ffmpeg (live screen or a recorded video) go through the
// analyzer, text recognition and fusion, and out come GEP-style events. The live app and the test
// harness both use this, so the harness measures exactly what runs while you play.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { gameWindowSource } from '../capture/encoder';
import { HudAnalyzer, type Observation } from './detectors';
import { ScreenFusion, type EventSink, type FusionCallbacks, type FusionOptions, type OcrKind, type OcrResult } from './fusion';
import type { Crop, View } from './image';
import { hudFilterGraph, type HudLayout, type RegionId } from './layout';
import type { OcrMode, ScreenOcr } from './ocr';

export type FrameInput = { kind: 'screen'; outputIdx: number } | { kind: 'file'; path: string; startSec?: number; durationSec?: number };

export function frameSourceArgs(layout: HudLayout, fps: number, input: FrameInput): string[] {
  const common = ['-hide_banner', '-nostdin', '-loglevel', 'error'];
  const out = ['-map', '[hud]', '-an', '-f', 'rawvideo', '-pix_fmt', 'bgra', 'pipe:1'];
  if (input.kind === 'screen') {
    return [...common, '-f', 'lavfi', '-i', gameWindowSource(fps), '-filter_complex', hudFilterGraph(layout, { gpuFrames: true, fps }), ...out];
  }
  return [
    ...common,
    ...(input.startSec ? ['-ss', String(input.startSec)] : []),
    '-i', input.path,
    ...(input.durationSec ? ['-t', String(input.durationSec)] : []),
    '-filter_complex', hudFilterGraph(layout, { gpuFrames: false, fps }),
    ...out,
  ];
}

/** Reads fixed-size BGRA mosaic frames from ffmpeg. Events: 'frame' (data, index, arrivedAt), 'exit' (code, why). */
export class FrameSource extends EventEmitter {
  private proc?: ChildProcessWithoutNullStreams;
  private frameBytes: number;
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private index = 0;
  private stderr: string[] = [];

  constructor(private ffmpeg: string, private args: string[], layout: HudLayout) {
    super();
    this.frameBytes = layout.mosaicW * layout.mosaicH * 4;
  }

  start(): void {
    const proc = spawn(this.ffmpeg, this.args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = proc;
    proc.stdout.on('data', (d: Buffer) => this.onData(d));
    proc.stderr.on('data', (d: Buffer) => {
      this.stderr.push(...d.toString('utf8').split(/\r?\n/).filter((l) => l.trim()));
      if (this.stderr.length > 20) this.stderr.splice(0, this.stderr.length - 20);
    });
    proc.on('error', (err) => this.emit('exit', -1, err.message));
    proc.on('exit', (code) => {
      this.proc = undefined;
      this.emit('exit', code, this.stderr.slice(-3).join(' | '));
    });
  }

  /** Pause/resume reading, so a slow consumer (the harness waiting on OCR) holds ffmpeg back instead of buffering. */
  pause(): void {
    this.proc?.stdout.pause();
  }

  resume(): void {
    this.proc?.stdout.resume();
  }

  /** Nothing is written to disk, so ffmpeg can simply be ended. */
  stop(signal: NodeJS.Signals = 'SIGTERM'): void {
    const p = this.proc;
    if (!p) return;
    this.proc = undefined;
    p.kill(signal);
  }

  get running(): boolean {
    return !!this.proc;
  }

  private onData(d: Buffer): void {
    this.pending.push(d);
    this.pendingBytes += d.length;
    while (this.pendingBytes >= this.frameBytes) {
      const all = this.pending.length === 1 ? this.pending[0] : Buffer.concat(this.pending);
      const frame = new Uint8Array(all.buffer.slice(all.byteOffset, all.byteOffset + this.frameBytes));
      const rest = all.subarray(this.frameBytes);
      this.pending = rest.length ? [rest] : [];
      this.pendingBytes = rest.length;
      this.emit('frame', frame, this.index++, Date.now());
    }
  }
}

const OCR_MODE: Record<OcrKind, OcrMode> = {
  status: 'light-text',
  subtitle: 'big-text',
  feed: 'dark-text',
  ko: 'light-text',
  banner: 'light-text',
  map: 'light-text',
  outcome: 'big-text',
};

export interface PipelineOptions extends FusionOptions {
  layout: HudLayout;
  frameMs: number;
  /** Harness: wait for each text read before the next frame, so results don't depend on machine speed. */
  awaitOcr?: boolean;
  koColumnX?: number;
  /** Hero portraits learned in earlier sessions (PortraitBook.export()). */
  portraits?: Record<string, string[]>;
  localScreenEvidence?: boolean;
  onScreenEvidence?: (record: ScreenPlayerEvidence) => void;
  /** Called when a new hero portrait was learned, with everything to save. */
  onPortraitsLearned?: (portraits: Record<string, string[]>) => void;
}

/** True when the read names the hero cleanly ("DEADPOOL", "JA  DEADPOOL"), not a guess from a garbled read. */
function cleanRead(raw: string, hero: string): boolean {
  const letters = (s: string) => s.toUpperCase().replace(/[^A-Z]/g, '');
  return letters(raw).endsWith(letters(hero)) || letters(raw).startsWith(letters(hero));
}

/** Analyzer + OCR + fusion, fed one frame at a time. */
export class DetectionPipeline {
  readonly analyzer: HudAnalyzer;
  readonly fusion: ScreenFusion;
  private crops = new Map<string, Crop>();
  private inflight: Array<Promise<void>> = [];
  /** Every observation, for the harness report. */
  readonly trace: Observation[] = [];
  keepTrace = false;
  private clock = () => Date.now();
  private portraitVotes = 0;
  private portraitHero?: string;
  private portraitCandidate?: string;
  private portraitSink?: EventSink;
  readonly portraits: PortraitBook;
  /** The portrait on screen now, when it has held still for a few frames (so it's safe to learn from). */
  private steadyPortrait?: View;
  /** The last second or so of portrait frames: the HUD portrait's background is animated (ult glow, rank badge), so a single frame never matches twice. */
  private portraitFrames: Uint8Array[] = [];
  private portraitWindow: number;
  /** The portrait matched a known hero on the latest frame. */
  private portraitMatched = false;

  constructor(sink: EventSink, private ocr: ScreenOcr | undefined, private o: PipelineOptions, cb: FusionCallbacks = {}) {
    this.portraitSink = sink;
    this.portraitWindow = Math.max(5, Math.min(15, Math.round(900 / o.frameMs)));
    this.portraits = new PortraitBook(o.portraits);
    this.analyzer = new HudAnalyzer(o.layout, { frameMs: o.frameMs, koColumnX: o.koColumnX });
    // The hero's name read from the screen: learn the portrait from a clean read, and let a known
    // portrait outrank the text (text reads come out as "CBSBEADPOOL" or "ELSA BLOODS ZED E").
    const textSink: EventSink = {
      gameEvent: (key, value, at, finalHit, replaces) => {
        // A fresh life needs a fresh observation even when the same hero returns.
        if (key === 'death' || key === 'match_start' || (key === 'hud' && value === true)) {
          this.portraitHero = undefined;
          this.portraitVotes = 0;
        }
        sink.gameEvent(key, value, at, finalHit, replaces);
      },
      infoUpdate: (feature, key, value) => {
        if (key !== 'local_hero') return sink.infoUpdate(feature, key, value);
        const hero = exactHero(value);
        if (!hero) return;
        if (this.steadyPortrait && cleanRead(String(value), hero) && this.portraits.learn(hero, this.steadyPortrait)) {
          this.o.onPortraitsLearned?.(this.portraits.export());
        }
        if (this.portraitMatched && this.portraitHero && this.portraitHero !== hero) return;
        sink.infoUpdate(feature, key, hero);
      },
    };
    this.fusion = new ScreenFusion(textSink, { ...o, ocr: !!ocr && o.ocr }, {
      ...cb,
      requestOcr: (req) => this.runOcr(req.kind, req.id),
      wantCrop: (region: RegionId) => this.analyzer.want(region),
    });
  }

  async processFrame(frame: Uint8Array, t: number): Promise<void> {
    if (this.o.awaitOcr) this.clock = () => t;
    if (this.o.layout.regions.some(r => r.id === 'portrait')) {
      const raw = viewFor(frame, this.o.layout, 'portrait');
      this.portraitFrames.push(new Uint8Array(raw.luma));
      if (this.portraitFrames.length > this.portraitWindow) this.portraitFrames.shift();
      // The per-pixel median over that window keeps the face and drops the moving background.
      const full = this.portraitFrames.length >= this.portraitWindow;
      const view: View = full ? { ...raw, luma: medianPortrait(this.portraitFrames) } : raw;
      this.steadyPortrait = full ? view : undefined;
      const hero = full ? this.portraits.match(view) : undefined;
      this.portraitMatched = !!hero;
      this.portraitVotes = hero && hero === this.portraitCandidate ? this.portraitVotes + 1 : hero ? 1 : 0;
      this.portraitCandidate = hero;
      // A portrait we don't know (menus, death screen, a new hero) says nothing: keep the last hero.
      if (hero && this.portraitVotes >= 3 && hero !== this.portraitHero) {
        this.portraitHero = hero;
        this.portraitSink?.infoUpdate('game_info', 'local_hero', hero);
      }
    }
    const obs = this.analyzer.analyze(frame, t);
    for (const ob of obs) {
      if (ob.kind === 'feed-row' || ob.kind === 'ko-line' || ob.kind === 'banner') this.crops.set(`${kindOf(ob.kind)}:${ob.id}`, ob.crop);
      if (ob.kind === 'crop') this.crops.set(`${ob.region}:${ob.t}`, ob.crop);
      if (this.keepTrace && ob.kind !== 'hud') this.trace.push({ ...ob, crop: { w: 0, h: 0, data: new Uint8Array(0) } } as Observation);
      if (this.keepTrace && ob.kind === 'hud' && ob.matchHud) this.trace.push(ob);
      this.fusion.onObservation(ob);
    }
    // OCR requests take ownership synchronously above. Unrequested crops (notably
    // when OCR is off or failed) must not accumulate throughout a long session.
    this.crops.clear();
    if (this.o.awaitOcr && this.inflight.length) {
      const wait = this.inflight;
      this.inflight = [];
      await Promise.all(wait);
    }
    this.fusion.tick(t);
  }

  /** Flush decisions at the end of a recording. */
  finish(t: number): void {
    this.fusion.tick(t + 10_000);
  }

  private runOcr(kind: OcrKind, id: number): void {
    const key = `${kind}:${id}`;
    const crop = this.crops.get(key);
    this.crops.delete(key);
    if (!crop || !this.ocr) {
      this.fusion.onOcr(kind, id, undefined, this.clock());
      return;
    }
    const p = this.ocr
      .read(crop, OCR_MODE[kind], this.o.awaitOcr ? 60_000 : 3000)
      .then((r: OcrResult | undefined) => {
        if (kind === 'feed' && r) {
          const evidence = feedEvidence(r, this.clock(), this.o.localScreenEvidence);
          if (evidence) this.o.onScreenEvidence?.(evidence);
        }
        this.fusion.onOcr(kind, id, r, this.clock());
      });
    this.inflight.push(p);
    if (!this.o.awaitOcr) void p.finally(() => (this.inflight = this.inflight.filter((x) => x !== p)));
  }
}

function kindOf(k: 'feed-row' | 'ko-line' | 'banner'): 'feed' | 'ko' | 'banner' {
  return k === 'feed-row' ? 'feed' : k === 'ko-line' ? 'ko' : 'banner';
}
