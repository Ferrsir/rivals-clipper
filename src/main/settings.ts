// User settings, stored as JSON in the clips root so they travel with the library.
// Default root is F:\RivalsClips as Ferris asked.

import fs from 'node:fs';
import path from 'node:path';

export interface Settings {
  /** Everything lives under here: clips, logs, settings. */
  rootFolder: string;
  /** Seconds the replay buffer keeps in memory. Must be >= preRoll + a bit. */
  bufferSeconds: number;
  preRollSeconds: number;
  postRollSeconds: number;
  maxClipSeconds: number;
  /** Kills at most this many seconds apart land in one clip (a double/triple), even with a short post-roll. */
  chainSeconds: number;
  /** 'native' = your monitor's resolution, which is what Marvel Rivals renders at. */
  resolution: 'native' | '1080p' | '1440p' | '2160p';
  fps: 60 | 120;
  /** Video bitrate in kbps. 0 = pick from resolution. */
  bitrateKbps: number;
  /** Record your mic onto its own track (track 2). Off until you turn it on; the game track never contains the mic. */
  recordMic: boolean;
  /** Bumped when the mic became opt-in; a settings file from before it has its mic switched off once (see loadSettings). */
  micOptInVersion: number;
  /** Mic device id from the recorder's device list, or 'default'. */
  micDeviceId: string;
  /** 'game-only' records only Marvel Rivals' sound (no Discord/Spotify). 'desktop' records everything you hear. */
  gameAudio: 'game-only' | 'desktop';
  /** New clips start with their mic track switched on for reels. You can flip it per clip. */
  useMicInReelsByDefault: boolean;
  manualClipHotkey: string;
  /** Your assists start (and keep alive) a clip too, not just your final hits. */
  clipAssists: boolean;
  /** Only auto-save after a single sequence reaches the inclusive minimum; manual clips bypass this. */
  limitAutoClips: boolean;
  minimumFinalHits: number;
  /** Auto-clip kills in the Practice Range too. Off by default; the manual hotkey always works. */
  clipPractice: boolean;
  /** Legacy setting. Always false: a signed-in account or an old default is not consent. */
  aiTagging: boolean;
  /** Which AI you signed in with. 'none' = skipped the sign-in screen. */
  aiProvider: 'claude' | 'codex' | 'none';
  /** Set once the first-launch sign-in screen has been completed or skipped. */
  onboarded: boolean;
  /**
   * How kills are detected and clips recorded.
   * 'local': screen detection + the built-in recorder (no Overwolf). 'overwolf': Overwolf's game events and recorder.
   * 'auto': Overwolf when its packages load, otherwise local.
   */
  engine: 'auto' | 'overwolf' | 'local';
  /** Local recorder: which monitor to record, counted on the graphics card that drives the main monitor (0 = main). */
  captureMonitor: number;
  /** Local recorder: video encoder. 'auto' picks the one on the card your monitor is plugged into. */
  localEncoder: 'auto' | 'nvenc' | 'amf' | 'qsv' | 'mf';
  /** Your in-game name, so the kill feed can tell your kills from your deaths. Empty = learn it from the feed. */
  playerName: string;
  /** In-game HUD scale (1 = default). */
  hudScale: number;
  hudAspect: number;
  /** Screen detection checks this many frames per second. */
  detectionFps: number;
  /** Read names, streak counts, map and match result from the screen (text recognition). */
  readScreenText: boolean;
  /** Beta: local screen evidence only. No upload or account identity lookup. */
  localScreenEvidence?: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  rootFolder: 'F:\\RivalsClips',
  bufferSeconds: 60,
  preRollSeconds: 3,
  postRollSeconds: 4,
  // A penta can span 40 s (2026-11-09: 5 kills with gaps up to 13.7 s), so a streak needs room.
  maxClipSeconds: 60,
  // The game kept counting that penta across 13.7 s gaps, so kills that far apart are one streak.
  chainSeconds: 15,
  resolution: 'native',
  fps: 60,
  bitrateKbps: 0,
  recordMic: false,
  micOptInVersion: 1,
  micDeviceId: 'default',
  gameAudio: 'game-only',
  useMicInReelsByDefault: false,
  manualClipHotkey: 'F9',
  clipAssists: true,
  limitAutoClips: false,
  minimumFinalHits: 3,
  clipPractice: false,
  aiTagging: false,
  aiProvider: 'none',
  onboarded: false,
  engine: 'local',
  captureMonitor: 0,
  localEncoder: 'auto',
  playerName: '',
  hudScale: 1,
  hudAspect: 0,
  detectionFps: 10,
  readScreenText: true,
  localScreenEvidence: false,
};

export const paths = (root: string) => ({
  root,
  clips: path.join(root, 'clips'),
  logs: path.join(root, 'logs'),
  exports: path.join(root, 'exports'),
  reels: path.join(root, 'exports', 'reels'),
  studio: path.join(root, 'studio'),
  music: path.join(root, 'music'),
  settings: path.join(root, 'settings.json'),
  heroRoles: path.join(root, 'hero-roles.json'),
});

const clampInt = (v: unknown, min: number, max: number, fallback: number) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};
const oneOf = <T extends string | number>(v: unknown, options: readonly T[], fallback: T): T =>
  options.includes(v as T) ? (v as T) : options.includes(Number(v) as T) ? (Number(v) as T) : fallback;
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
const str = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.trim() : fallback);

/**
 * Turn anything (a settings file someone edited, a form with an empty box) into valid settings.
 * Keys not in DEFAULT_SETTINGS are dropped, wrong types fall back to `base`, numbers are kept in sane ranges.
 */
export function sanitizeSettings(raw: unknown, base: Settings = DEFAULT_SETTINGS): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  // Any setting without a rule below still survives if it has the same type as its default,
  // so settings added elsewhere are never silently dropped.
  const passthrough: Record<string, unknown> = {};
  for (const [k, def] of Object.entries(DEFAULT_SETTINGS)) {
    const v = k in r ? r[k] : (base as unknown as Record<string, unknown>)[k];
    passthrough[k] = v !== null && typeof v === typeof def && Array.isArray(v) === Array.isArray(def) ? v : def;
  }
  const postRollSeconds = clampInt(r.postRollSeconds, 3, 4, base.postRollSeconds);
  // Never below 60: the old 20 s cap cut multi-kills in half (and older settings files still say 20).
  const maxClipSeconds = clampInt(r.maxClipSeconds, 60, 300, base.maxClipSeconds);
  const preRollSeconds = Math.min(clampInt(r.preRollSeconds, 3, 4, base.preRollSeconds), Math.max(0, maxClipSeconds - postRollSeconds));
  const s: Settings = {
    ...(passthrough as unknown as Settings),
    rootFolder: str(r.rootFolder, base.rootFolder),
    preRollSeconds,
    postRollSeconds,
    maxClipSeconds,
    chainSeconds: clampInt(r.chainSeconds, 4, 20, base.chainSeconds),
    // The buffer has to hold the whole pre-roll plus a margin, or clips come out short.
    bufferSeconds: Math.max(clampInt(r.bufferSeconds, 20, 300, base.bufferSeconds), preRollSeconds + 10),
    resolution: oneOf(r.resolution, ['native', '1080p', '1440p', '2160p'] as const, base.resolution),
    fps: oneOf(r.fps, [60, 120] as const, base.fps),
    bitrateKbps: clampInt(r.bitrateKbps, 0, 200_000, base.bitrateKbps),
    recordMic: bool(r.recordMic, base.recordMic),
    micDeviceId: str(r.micDeviceId, base.micDeviceId),
    gameAudio: oneOf(r.gameAudio, ['game-only', 'desktop'] as const, base.gameAudio),
    useMicInReelsByDefault: bool(r.useMicInReelsByDefault, base.useMicInReelsByDefault),
    manualClipHotkey: typeof r.manualClipHotkey === 'string' ? r.manualClipHotkey.trim().slice(0, 40) : base.manualClipHotkey,
    clipAssists: bool(r.clipAssists, base.clipAssists),
    // Keep unavailable until the HUD adapter is validated on labeled Windows footage.
    limitAutoClips: false,
    minimumFinalHits: clampInt(r.minimumFinalHits, 2, 6, base.minimumFinalHits),
    clipPractice: bool(r.clipPractice, base.clipPractice),
    aiTagging: false,
    aiProvider: oneOf(r.aiProvider, ['claude', 'codex', 'none'] as const, base.aiProvider),
    onboarded: bool(r.onboarded, base.onboarded),
  };
  return s;
}

export function loadSettings(root = DEFAULT_SETTINGS.rootFolder): Settings {
  const p = paths(root);
  try {
    const raw = JSON.parse(fs.readFileSync(p.settings, 'utf8'));
    // The mic used to be on by default, so an old file's "on" says nothing about a choice. Switch it off once; it is theirs to turn on.
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.micOptInVersion !== DEFAULT_SETTINGS.micOptInVersion) raw.recordMic = false;
    return sanitizeSettings(raw, { ...DEFAULT_SETTINGS, rootFolder: root });
  } catch {
    return { ...DEFAULT_SETTINGS, rootFolder: root };
  }
}

/** Write a file so a crash or power cut mid-write never leaves it half-written. */
export function writeFileAtomic(file: string, data: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

export function saveSettings(s: Settings): void {
  const p = paths(s.rootFolder);
  fs.mkdirSync(p.root, { recursive: true });
  writeFileAtomic(p.settings, JSON.stringify(s, null, 2));
}

export function ensureFolders(root: string): void {
  const p = paths(root);
  for (const dir of [p.root, p.clips, p.logs, p.exports, p.reels, p.studio, p.music]) fs.mkdirSync(dir, { recursive: true });
}

/** Bitrate that keeps enough detail for a 9:16 crop and re-encode later. */
export function defaultBitrate(height: number, fps: number): number {
  const base = height >= 2160 ? 60000 : height >= 1440 ? 35000 : 20000;
  return fps > 60 ? Math.round(base * 1.5) : base;
}

export function resolveResolution(setting: Settings['resolution'], native: { width: number; height: number }) {
  if (setting === 'native') return native;
  const h = setting === '1080p' ? 1080 : setting === '1440p' ? 1440 : 2160;
  const aspect = native.width / native.height || 16 / 9;
  return { width: Math.round((h * aspect) / 2) * 2, height: h };
}

/** Local-mode settings with bad values (an empty box, a hand-edited file) replaced by safe ones. */
export function localOptions(s: Partial<Settings>) {
  const num = (v: unknown, min: number, max: number, fallback: number) => {
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const encoders = ['auto', 'nvenc', 'amf', 'qsv', 'mf'] as const;
  return {
    engine: (['auto', 'overwolf', 'local'] as const).includes(s.engine as never) ? (s.engine as Settings['engine']) : 'local',
    captureMonitor: Math.round(num(s.captureMonitor, 0, 7, 0)),
    localEncoder: (s.localEncoder as string) === 'x264' ? 'mf' : encoders.includes(s.localEncoder as never) ? (s.localEncoder as Settings['localEncoder']) : 'auto',
    playerName: typeof s.playerName === 'string' ? s.playerName.trim().slice(0, 40) : '',
    hudAspect: num(s.hudAspect, 0, 5, 0),
    hudScale: Math.round(num(s.hudScale, 0.5, 1.5, 1) * 100) / 100,
    detectionFps: Math.round(num(s.detectionFps, 4, 20, 10)),
    localScreenEvidence: s.localScreenEvidence === true,
    readScreenText: typeof s.readScreenText === 'boolean' ? s.readScreenText : true,
  };
}

const HOTKEY_MODIFIER = /^(ctrl|control|commandorcontrol|cmdorctrl|command|cmd|alt|option|altgr|shift|super|meta)$/i;
const HOTKEY_KEY = /^([a-z0-9]|f([1-9]|1[0-9]|2[0-4])|space|tab|backspace|delete|insert|enter|return|escape|esc|up|down|left|right|home|end|pageup|pagedown|plus|num[0-9]|numadd|numsub|nummult|numdiv|numdec|[`~!@#$%^&*()\-_=\[\]{};:'",.<>/?\\|])$/i;

/** Error sentence for a manual-clip hotkey Electron cannot register, or '' when it is usable (or empty = no hotkey). */
export function validateHotkey(value: unknown): string {
  const text = String(value ?? '').trim();
  if (!text) return '';
  let parts = text.split('+').map((p) => p.trim());
  if (text.endsWith('++')) parts = [...text.slice(0, -2).split('+').map((p) => p.trim()), 'Plus'];
  if (parts.some((p) => !p)) return 'Use a key such as F9, or a combination such as Ctrl+Shift+K.';
  const mods = parts.filter((p) => HOTKEY_MODIFIER.test(p));
  const keys = parts.filter((p) => !HOTKEY_MODIFIER.test(p));
  if (keys.length !== 1) return keys.length ? 'Use one key plus optional Ctrl, Alt or Shift.' : 'Add a key after the modifier, for example Ctrl+K.';
  if (!HOTKEY_KEY.test(keys[0])) return `"${keys[0]}" is not a key the hotkey can use. Try F9 or Ctrl+Shift+K.`;
  if (!mods.length && !/^f([1-9]|1[0-9]|2[0-4])$/i.test(keys[0])) return 'A single letter or number would trigger while you type. Use an F-key, or add Ctrl, Alt or Shift.';
  return '';
}

/**
 * Check a library folder before the app switches to it: absolute, creatable and writable.
 * Throws an error whose sentence is shown in Settings; nothing is switched or deleted.
 */
export function assertUsableRoot(root: string): void {
  if (!root || !path.isAbsolute(root)) throw new Error('Choose a full folder path.');
  const probe = path.join(root, `.sixstack-write-test-${process.pid}`);
  try {
    ensureFolders(root);
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
  } catch (err) {
    throw new Error(`That folder can't be used (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}). Your library stays where it was.`);
  }
}
