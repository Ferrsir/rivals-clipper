import { editSidecar } from './sidecar-edit';
import { normalizeDescription, normalizeTitle } from '../shared/clip-details';
import type { ClipSidecar } from '../shared/types';

/** Set or clear the user's title/description. Empty strings for both remove the whole record. */
export function setClipDetails(videoFile: unknown, clipsFolder: string, title: unknown, description: unknown): ClipSidecar {
  const t = normalizeTitle(title);
  const d = normalizeDescription(description);
  return editSidecar(videoFile, clipsFolder, (next) => {
    if (t || d) next.userDetails = { ...(t ? { title: t } : {}), ...(d ? { description: d } : {}), updatedAt: Date.now() };
    else delete next.userDetails;
  });
}

export function setClipFavorite(videoFile: unknown, clipsFolder: string, favorite: unknown): ClipSidecar {
  if (typeof favorite !== 'boolean') throw new Error('Favorite must be true or false.');
  return editSidecar(videoFile, clipsFolder, (next) => {
    if (!favorite) delete next.favoritedAt;
    else if (typeof next.favoritedAt !== 'number') next.favoritedAt = Date.now();
  });
}
