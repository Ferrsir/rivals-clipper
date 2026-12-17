import type { ClipUserDetails } from './types';

export const MAX_TITLE = 100;
export const MAX_DESCRIPTION = 1000;

/** Titles are one line; descriptions may contain line breaks (normalized to \n) but no other control characters. */
export function normalizeTitle(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Enter a title as text.');
  const title = value.trim();
  if (title.length > MAX_TITLE || /[\u0000-\u001f\u007f]/.test(title)) {
    throw new Error(`Use a title of at most ${MAX_TITLE} characters without line breaks or control characters.`);
  }
  return title;
}

export function normalizeDescription(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Enter a description as text.');
  const description = value.replace(/\r\n?/g, '\n').trim();
  if (description.length > MAX_DESCRIPTION || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(description)) {
    throw new Error(`Use a description of at most ${MAX_DESCRIPTION} characters without control characters.`);
  }
  return description;
}

/** Hand-edited/legacy sidecars: drop anything invalid rather than hiding the clip. */
export function readUserDetails(value: unknown): ClipUserDetails | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Partial<ClipUserDetails>;
  if (typeof v.updatedAt !== 'number' || !Number.isFinite(v.updatedAt) || v.updatedAt < 0) return undefined;
  const out: ClipUserDetails = { updatedAt: v.updatedAt };
  try {
    if (v.title !== undefined) { const t = normalizeTitle(v.title); if (t && t === v.title) out.title = t; }
    if (v.description !== undefined) { const d = normalizeDescription(v.description); if (d && d === v.description) out.description = d; }
  } catch { /* ignore invalid optional fields */ }
  return out.title || out.description ? out : undefined;
}

export function readFavoritedAt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}
