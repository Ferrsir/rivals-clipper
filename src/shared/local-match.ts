import type { LocalMatchReference } from './types';

/** Exact, case-sensitive references prevent accidental merging of different match IDs. */
export function normalizeMatchReference(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Enter a match reference as text.');
  const reference = value.trim();
  if (reference.length > 120 || /[\u0000-\u001f\u007f]/.test(reference)) {
    throw new Error('Use at most 120 characters without line breaks or control characters.');
  }
  return reference;
}

/** Hand-edited/legacy sidecars must never claim a stronger association source. */
export function readLocalMatch(value: unknown): LocalMatchReference | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Partial<LocalMatchReference>;
  try {
    const reference = normalizeMatchReference(v.reference);
    if (!reference || reference !== v.reference || v.source !== 'user' ||
        typeof v.assignedAt !== 'number' || !Number.isFinite(v.assignedAt) || v.assignedAt < 0) return undefined;
    return { reference, source: 'user', assignedAt: v.assignedAt };
  } catch { return undefined; }
}
