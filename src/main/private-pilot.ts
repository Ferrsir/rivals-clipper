// Private, parallel pilot only. No stable library pointer, updater, or OS registrations.
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS, paths, sanitizeSettings, type Settings } from './settings';

export const PILOT_NAME = 'SixStack Pilot';
export function pilotParent(env: NodeJS.ProcessEnv): string {
  const dir=env.LOCALAPPDATA;
  if(!dir || !path.isAbsolute(dir)) throw new Error('The Windows Local AppData directory was not available.');
  return dir;
}
const OWNER = 'SixStack isolated desktop pilot v1\n';
function directory(file: string): void {
  try { fs.mkdirSync(file, {mode: 0o700}); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  const s = fs.lstatSync(file);
  if (!s.isDirectory() || s.isSymbolicLink()) throw new Error('Private pilot folder is not a real directory: ' + file);
}
/** AppData itself is the trusted OS-identified known folder. Do not reuse or migrate a different app's data. */
export function preparePilot(appData: string) {
  if (!path.isAbsolute(appData)) throw new Error('An absolute application-data directory is required.');
  const base = path.join(appData, 'SixStack-Private-Pilot-v1');
  directory(base);
  const marker = path.join(base, 'pilot-identity');
  if (!fs.existsSync(marker)) {
    if (fs.readdirSync(base).length) throw new Error('Pilot folder already contains unrelated files. Nothing was imported.');
    fs.writeFileSync(marker, OWNER, {flag: 'wx', mode: 0o600});
  }
  const markerStat = fs.lstatSync(marker);
  if (!markerStat.isFile() || markerStat.isSymbolicLink() || markerStat.size !== Buffer.byteLength(OWNER) || fs.readFileSync(marker, 'utf8') !== OWNER) throw new Error('Unrecognized pilot folder.');
  const dirs = { profile:path.join(base,'Profile'), session:path.join(base,'Session'), logs:path.join(base,'ApplicationLogs'), crash:path.join(base,'CrashDumps'), library:path.join(base,'Library') };
  for (const d of Object.values(dirs)) directory(d);
  const p=paths(dirs.library);
  for(const d of [p.clips,p.logs,p.exports,p.reels,p.studio,p.music]) directory(d);
  for (const file of [p.settings,p.heroRoles]) if (fs.existsSync(file) && !fs.lstatSync(file).isFile()) throw new Error('Unexpected pilot metadata.');
  return dirs;
}
export function pilotSettings(root: string): Settings {
  let raw;
  try { raw=JSON.parse(fs.readFileSync(paths(root).settings,'utf8')); } catch(e) { if((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const base: Settings={ ...DEFAULT_SETTINGS, rootFolder:root, manualClipHotkey:'', recordMic:false, aiProvider:'none', engine:'local', onboarded:true };
  return pinPilotSettings(root, sanitizeSettings(raw,base));
}
export function pinPilotSettings(root:string, s:Settings): Settings {
  return {...s, rootFolder:root, limitAutoClips:false, engine:'local', recordMic:false, useMicInReelsByDefault:false, gameAudio:'game-only', aiProvider:'none', aiTagging:false, onboarded:true};
}
export function inertUpdater(current:string) {
  const status = Object.freeze({ phase:'up-to-date' as const, current, message:'Private pilot. Automatic updates are off.' });
  return {status, check:async()=>status, install:async(_force?:boolean)=>status, cancel:()=>status, idle:async()=>{}, beginShutdown:()=>{}, onQuit:async(_opts?:unknown)=>false };
}

export const OFFLINE_PILOT = 'This private pilot is offline. AI accounts, online media and publishing are unavailable.';
export function unavailable(): never { throw new Error(OFFLINE_PILOT); }
export function localStudioPath(value: unknown): value is string {
  // Skip URLs, UNC/device paths, command inputs and playlists that can fetch remote files.
  return typeof value === 'string' && path.isAbsolute(value) && !/^[\\/]{2}/.test(value) &&
    !value.slice(path.parse(value).root.length).includes(':') &&
    /\.(?:mp4|mov|mkv|webm|avi|mp3|wav|flac|m4a|aac|ogg|png|jpe?g|webp|bmp)$/i.test(value);
}
