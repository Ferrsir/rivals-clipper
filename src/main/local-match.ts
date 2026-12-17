import { editSidecar } from './sidecar-edit';
import { normalizeMatchReference } from '../shared/local-match';
import type { ClipSidecar } from '../shared/types';

/** Metadata-only write: keep raw match evidence, scoring, AI data and media untouched. */
export function setLocalMatchReference(videoFile: unknown, clipsFolder: string, value: unknown): ClipSidecar {
  const reference = normalizeMatchReference(value);
  return editSidecar(videoFile, clipsFolder, (next) => {
    if (reference) next.localMatch = { reference, source: 'user', assignedAt: Date.now() };
    else delete next.localMatch;
  });
}
