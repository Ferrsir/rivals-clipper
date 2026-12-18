/** "Auto-share my top X clips": off by default; picks by the library's own ordering (rating, then score). */
import type { ClipSidecar } from '../../shared/types';
import { queryClips } from '../library';
import type { AutoShareSettings } from '../../shared/community';
import type { CommunityClient } from './client';
import type { CommunityStore } from './settings';

/** Top-X clips (library 'rating' sort: rated clips first, ties broken by score then recency) that are not shared yet. */
export function pickAutoShare(clips: ClipSidecar[], topX: number, shared: Record<string, unknown>): ClipSidecar[] {
  if (!(topX >= 1)) return [];
  return queryClips(clips, { sort: 'rating', limit: Math.floor(topX) }).items.filter((c) => !shared[c.id]);
}

export interface AutoShareResult { shared: number; skipped: Array<{ id: string; reason: string }> }

export async function runAutoShare(deps: {
  client: CommunityClient; store: CommunityStore; allClips(): ClipSidecar[];
  titleFor?(c: ClipSidecar): string; settings?: AutoShareSettings;
  /** Clips that already failed this session; not retried until restart. */
  failed?: Set<string>;
}): Promise<AutoShareResult> {
  const out: AutoShareResult = { shared: 0, skipped: [] };
  const a = deps.settings ?? deps.store.get().autoShare;
  if (!a.enabled || !a.consent || !deps.client.signedIn()) return out; // no consent record = nothing leaves the PC
  const { shared, withdrawn } = deps.store.get();
  // A clip the user deleted from the community counts as handled: it keeps its top-X slot and is never re-sent.
  const handled: Record<string, unknown> = { ...shared, ...Object.fromEntries(withdrawn.map((id) => [id, true])) };
  const picks = pickAutoShare(deps.allClips(), a.topX, handled).filter((c) => !deps.failed?.has(c.id));
  for (const c of picks) {
    if (!deps.settings && deps.store.get().autoShare.consent !== a.consent) break;
    try {
      const title = deps.titleFor?.(c) ?? c.userDetails?.title ?? `${c.hero ?? 'Clip'} highlight`;
      await deps.client.publish({ videoFile: c.videoFile, title: title.slice(0, 100), hero: c.hero, visibility: a.visibility, consent: a.consent }, { auto: true });
      out.shared++;
    } catch (e) {
      out.skipped.push({ id: c.id, reason: (e as Error).message });
      deps.failed?.add(c.id);
      if ((e as { code?: string }).code === 'signed_out' || (e as { code?: string }).code === 'quota_exceeded' || (e as { code?: string }).code === 'offline') break;
    }
  }
  return out;
}
