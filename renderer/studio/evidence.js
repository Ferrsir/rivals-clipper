// Old sidecars and editor markers are not proof of who scored a final hit.
export const loggedHits = count => `${count} hit${count === 1 ? '' : 's'} (unverified)`;
export function markerTag(tag) {
  if (tag === 'team-wipe') return 'Wipe tag (unverified)';
  if (/^\d+k$/.test(tag)) return loggedHits(Number(tag.slice(0, -1)));
  return ['double', 'triple', 'quad', 'penta', 'hexa', 'multikill'].includes(tag) ? `${tag} (unverified)` : tag;
}
