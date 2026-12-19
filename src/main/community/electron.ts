/** Electron wiring for the community client. Kept out of main.ts so the rest of the app stays untouched. */
import { app, ipcMain, safeStorage, shell } from 'electron';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { ClipSidecar } from '../../shared/types';
import { communityEnabled } from '../../shared/community';
import { sidecarPath } from '../clip-store';
import { exportClip } from '../ffmpeg';
import fs from 'node:fs';
import { CommunityClient } from './client';
import { registerCommunityIpc } from './ipc';
import { CommunityStore, resolveServerUrl } from './settings';
import { TokenStore } from './token-store';

export function setupCommunity(o: {
  beta: boolean;
  isClipFile(file: unknown): boolean;
  allClips(): ClipSidecar[];
  ffmpeg(): Promise<string | undefined>;
  log?(msg: string): void;
}) {
  const dir = path.join(app.getPath('userData'), 'community');
  const store = new CommunityStore(path.join(dir, 'community.json'));
  // A server override must never inherit the bearer credential for another origin.
  const origin = resolveServerUrl(store.get(), process.env, o.beta, app.isPackaged);
  const key = createHash('sha256').update(origin ?? '').digest('hex').slice(0, 24);
  const tokens = new TokenStore(path.join(dir, `session-${key}.bin`), {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (t) => safeStorage.encryptString(t),
    decrypt: (b) => safeStorage.decryptString(b),
  });
  const client = new CommunityClient({
    store, tokens, beta: o.beta, packaged: app.isPackaged,
    openExternal: (url) => shell.openExternal(url),
    stagingDir: path.join(dir, 'staging'),
    readClip: (videoFile) => {
      if (!o.isClipFile(videoFile)) throw new Error('That file is not a clip in your library.');
      return { videoFile, sidecar: JSON.parse(fs.readFileSync(sidecarPath(videoFile), 'utf8')) as ClipSidecar };
    },
    // A rendered/shared copy: game audio only (no microphone), faststart MP4, written to the staging folder.
    makeShareCopy: async (videoFile, stagingDir) => {
      const ff = await o.ffmpeg();
      if (!ff) throw new Error('No ffmpeg found to prepare a share copy.');
      return exportClip(ff, videoFile, stagingDir, { withMic: false, hasMicTrack: false });
    },
  });
  const enabled = () => communityEnabled({ beta: o.beta, serverUrl: client.serverUrl(), env: process.env });
  // Leftover staging copies from a crash are removed at start-up.
  fs.rmSync(path.join(dir, 'staging'), { recursive: true, force: true });
  return { ...registerCommunityIpc({ ipc: ipcMain, client, store, enabled, beta: o.beta, allClips: o.allClips, log: o.log }), betaUpdateSession: () => (enabled() ? client.betaUpdateSession() : undefined) };
}
