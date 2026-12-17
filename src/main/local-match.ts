import fs from 'node:fs';
import { isClipFile, sidecarPath } from './clip-store';
import { writeFileAtomic } from './settings';
import { normalizeMatchReference } from '../shared/local-match';
import type { ClipSidecar } from '../shared/types';

/** Metadata-only write: keep raw match evidence, scoring, AI data and media untouched. */
export function setLocalMatchReference(videoFile: unknown, clipsFolder: string, value: unknown): ClipSidecar {
  if (!isClipFile(videoFile, clipsFolder)) throw new Error('That file is not a clip in your library.');
  const reference = normalizeMatchReference(value);
  const file = sidecarPath(videoFile);
  const current = JSON.parse(fs.readFileSync(file, 'utf8')) as ClipSidecar;
  if (!current || current.version !== 1 || current.videoFile !== videoFile || typeof current.id !== 'string') {
    throw new Error('This clip’s metadata could not be updated.');
  }
  const next = { ...current };
  if (reference) next.localMatch = { reference, source: 'user', assignedAt: Date.now() };
  else delete next.localMatch;
  writeFileAtomic(file, JSON.stringify(next, null, 2));
  return next;
}
