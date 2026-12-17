import fs from 'node:fs';
import { isClipFile, sidecarPath } from './clip-store';
import { writeFileAtomic } from './settings';
import type { ClipSidecar } from '../shared/types';

/**
 * Metadata-only edit. The sidecar is re-read inside this synchronous section on every call, so
 * edits to different fields (and writes by rating/mic updates) cannot overwrite each other with
 * stale data. Unknown fields are kept; the media file and scores are never touched.
 */
export function editSidecar(videoFile: unknown, clipsFolder: string, mutate: (next: ClipSidecar) => void): ClipSidecar {
  if (!isClipFile(videoFile, clipsFolder)) throw new Error('That file is not a clip in your library.');
  const file = sidecarPath(videoFile);
  const current = JSON.parse(fs.readFileSync(file, 'utf8')) as ClipSidecar;
  if (!current || current.version !== 1 || current.videoFile !== videoFile || typeof current.id !== 'string') {
    throw new Error('This clip’s metadata could not be updated.');
  }
  const next = { ...current };
  mutate(next);
  writeFileAtomic(file, JSON.stringify(next, null, 2));
  return next;
}
