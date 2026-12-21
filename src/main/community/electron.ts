/** Electron wiring for the community client. Kept out of main.ts so the rest of the app stays untouched. */
import { app, ipcMain, safeStorage, shell } from 'electron';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { ClipSidecar } from '../../shared/types';
import { communityEnabled } from '../../shared/community';
import { migrateSidecar } from '../clip-clean';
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
      return { videoFile, sidecar: migrateSidecar(JSON.parse(fs.readFileSync(sidecarPath(videoFile), 'utf8')) as ClipSidecar) };
    },
    findClipFile: (id) => o.allClips().find((c) => c.id === id)?.videoFile,
    makeCover: async (videoFile, outFile) => {
      const ff = await o.ffmpeg();
      if (!ff) return false;
      const run = (ss: string) => new Promise<boolean>((resolve) => {
        execFile(ff, ['-y', '-v', 'error', '-ss', ss, '-i', videoFile, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '5', outFile],
          { timeout: 20_000, windowsHide: true }, (err) => resolve(!err && fs.existsSync(outFile) && fs.statSync(outFile).size > 0));
      });
      return (await run('1')) || (await run('0'));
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
