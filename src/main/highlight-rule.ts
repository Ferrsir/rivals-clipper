// A candidate contains metadata only. Video/audio stay in the existing replay buffer until a
// connected sequence qualifies. No partial files, cleanup, or per-frame detector work here.
import type { ClipEvent } from '../shared/types';
import type { Settings } from './settings';

export type HitRules = Pick<Settings, 'limitAutoClips' | 'minimumFinalHits' | 'chainSeconds' | 'preRollSeconds' | 'maxClipSeconds' | 'postRollSeconds' | 'bufferSeconds'>;
export const DETECTION_SLACK_MS = 5000;

export function requiredReplaySeconds(s: HitRules, overwolf = false): number {
  if (!s.limitAutoClips) return s.bufferSeconds;
  const span = Math.min((s.minimumFinalHits - 1) * s.chainSeconds,
    s.maxClipSeconds - s.preRollSeconds - s.postRollSeconds);
  return Math.max(s.bufferSeconds, span + s.preRollSeconds + DETECTION_SLACK_MS / 1000 + (overwolf ? 2 : 0));
}

export class FinalHitGate {
  private hits: ClipEvent[] = [];
  private maxTotal = 0;
  private lastAt = -Infinity;
  private boundary = -Infinity;

  /** A round, death, game exit, manual override or confirmed HUD break divides two fights. */
  split(at = -Infinity): void {
    this.hits = [];
    this.boundary = Math.max(this.boundary, at);
  }

  /** A new match/detector session may restart its source counter. */
  reset(at = -Infinity): void {
    this.hits = [];
    this.maxTotal = 0;
    this.lastAt = -Infinity;
    this.boundary = at;
  }

  /** Never infer multiple kills from a jump in the match counter or count the same update twice. */
  accept(at: number, total?: number): boolean {
    if (!Number.isFinite(at) || at < this.boundary || at < this.lastAt ||
      !Number.isSafeInteger(total) || total! <= this.maxTotal) return false;
    this.maxTotal = total!;
    this.lastAt = at;
    return true;
  }

  offer(hit: ClipEvent, s: HitRules): ClipEvent[] | undefined {
    if (this.hits.length && hit.at - this.hits[this.hits.length - 1].at > s.chainSeconds * 1000) this.hits = [];
    this.hits.push(hit);
    const maxSpan = (s.maxClipSeconds - s.preRollSeconds - s.postRollSeconds) * 1000;
    while (this.hits.length > 1 && hit.at - this.hits[0].at > maxSpan) this.hits.shift();
    if (this.hits.length < s.minimumFinalHits) return undefined;
    const accepted = this.hits;
    this.hits = [];
    return accepted;
  }
}
