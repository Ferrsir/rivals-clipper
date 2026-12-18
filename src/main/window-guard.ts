/**
 * Keeps the app window on the app's own page. The preload bridge (clips, settings, Studio, community)
 * must never be handed to another document: a dropped file, a stray link or a window.open would
 * otherwise load in the privileged window. Pure helpers here; main.ts wires them to Electron.
 */
import { pathToFileURL } from 'node:url';

/** True only for the app's own renderer page (ignoring hash and query). */
export function isAppPage(url: string, indexFile: string): boolean {
  try {
    const want = pathToFileURL(indexFile);
    const got = new URL(url);
    return got.protocol === 'file:' && decodeURIComponent(got.pathname).toLowerCase() === decodeURIComponent(want.pathname).toLowerCase();
  } catch {
    return false;
  }
}

/** Links that may be handed to the system browser instead of opening inside the app. */
export function isExternalLink(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/** Renderer permissions the app actually uses: writing to the clipboard and video fullscreen. */
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen']);
export function allowPermission(permission: string): boolean {
  return ALLOWED_PERMISSIONS.has(permission);
}
