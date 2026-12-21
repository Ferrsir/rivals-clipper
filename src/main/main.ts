import os from 'node:os';
import { BetaDiagnostics, isBetaVersion, feedbackFiles, readStableSettings, zip } from './beta';
import { allowPermission, isAppPage, isExternalLink } from './window-guard';
// SixStack main process (internal ids such as the appId and profile folder keep the old name so upgrades keep their data).
// Listens to Overwolf GEP for Marvel Rivals (or, in local mode, watches the screen for kills),
// keeps a replay buffer running while you play, and saves one clip per kill streak with a JSON
// sidecar describing what happened.

import { app, BrowserWindow, dialog, globalShortcut, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { AssistSignal } from './vision/fusion';
import type { ClipEvent, ClipSidecar, FinalHitEvidence, HeroRole } from '../shared/types';
import { AiProvider, checkStatus, createAiClient, login, logout, openInstaller } from './ai-auth';
import { clipFileName, isClipFile, sidecarPath, updateSidecar, writeSidecar } from './clip-store';
import { Library, type ClipQuery } from './library';
import { setLocalMatchReference } from './local-match';
import { setClipDetails, setClipFavorite } from './clip-details';
import { EventLog } from './event-log';
import { exportClip } from './ffmpeg';
import { MatchState, isPracticeMode, parseMaybeJson } from './match-state';
import { GameProcess, Recorder } from './recorder';
import type { BufferInfo, ClipRecorder, SavedVideo } from './capture/types';
import { LocalRecorder, StartCancelled } from './capture/local-recorder';
import { GameWatcher } from './capture/game-watcher';
import { CaptureRecovery } from './capture/recovery';
import { chooseEngine, lateBy, type Engine } from './engine';
import { ScreenDetector } from './vision/screen-detector';
import { DEFAULT_SETTINGS, Settings, assertUsableRoot, ensureFolders, loadSettings, localOptions, paths, sanitizeSettings, saveSettings, validateHotkey } from './settings';
import { StreakTracker } from './streak';
import { FinalHitGate, isVerifiedFinalHit, requiredReplaySeconds, DETECTION_SLACK_MS } from './highlight-rule';
import { registerStudio } from './studio/register';
import { findFfmpeg } from './studio/ffmpeg-bin';
import { AiTagger, untagged } from './ai-tagger';
import { AiTagConsent, TAG_DATA_NOTICE } from './ai-tag-consent';
import type { TagConsentScope } from './ai-tag-consent';
import { installGracefulShutdown, sendIfOpen } from './shutdown';
import { deadSpans } from './vision/death-screen';
import { judgeClip, killWhileDead, scanDeathScreen, trimClipFile } from './clip-check';
import { registerImpact } from './impact/register';
import { IMPACT_AI_NOTICE } from './impact/ai-overview';
import { Updater } from './updater';
import { BetaUpdater, type UpdaterLike } from './beta-updater';
import { setupCommunity } from './community/electron';
import { betaDefaultSettings } from '../shared/entitlements';

const MARVEL_RIVALS = 24890; // Overwolf game id
const GEP_FEATURES = ['gep_internal', 'game_info', 'match_info'];

interface PendingClip {
  fileName: string;
  trigger: 'auto' | 'manual';
  events: ClipEvent[];
  hero?: string;
  heroLife: number;
  ultUsedBeforeKills: boolean;
  waitingForRecorder?: boolean;
  hitRule?: { minimum: number; lastAt: number; chainMs: number; clipsRoot: string; engine: Engine | undefined };
  /** The match bar went away for a while during the clip (a round change or the match ending): it ends there. */
  hudBreakAt?: number;
  match: ClipSidecar['match'];
  matchSource: ClipSidecar['match'];
  bufferInfo: BufferInfo;
}

const beta = isBetaVersion(app.getVersion());
if (beta) app.setPath('userData', path.join(app.getPath('appData'), 'RivalsClipperBeta'));
const diagnostics = new BetaDiagnostics(path.join(app.getPath('userData'), 'beta-diagnostics'), os.homedir());
process.on('uncaughtExceptionMonitor', (error) => diagnostics.capture(error));
app.on('render-process-gone', (_event, _contents, details) => diagnostics.capture(`Renderer exited: ${details.reason} (${details.exitCode})`));
let win: BrowserWindow | undefined;
// Remembers where the library lives if you move it off F:.
const rootPointer = path.join(app.getPath('userData'), 'library-root.txt');
let settings: Settings = loadSettings(readRootPointer());
let importedFromStable: string[] = [];
if (beta && !fs.existsSync(paths(settings.rootFolder).settings)) {
  // A fresh beta profile starts from the stable install's player name, picture aspect, HUD scale and detection rate (read-only).
  const stable = readStableSettings(path.join(app.getPath('appData'), 'Rivals Clipper'), DEFAULT_SETTINGS.rootFolder);
  importedFromStable = Object.keys(stable ?? {});
  settings = { ...settings, ...betaDefaultSettings(), ...stable, recordMic: false, useMicInReelsByDefault: false };
}
const tagConsent = new AiTagConsent(path.join(app.getPath('userData'), 'clip-tagging-consent.json'));
let tagLifetime = new AbortController();

function readRootPointer(): string {
  try {
    return fs.readFileSync(rootPointer, 'utf8').trim() || (beta ? path.join(app.getPath('videos'), 'RivalsClipperBeta') : DEFAULT_SETTINGS.rootFolder);
  } catch {
    return beta ? path.join(app.getPath('videos'), 'RivalsClipperBeta') : DEFAULT_SETTINGS.rootFolder;
  }
}
let log: EventLog;
const state = new MatchState(loadHeroRoles());
/** Present only when running inside ow-electron. Plain Electron has no app.overwolf. */
const overwolf = (app as { overwolf?: Electron.App['overwolf'] }).overwolf;
const owRecorder = new Recorder((msg, extra) => status(msg, extra));
// Local mode (no Overwolf): the built-in recorder, a process-list watcher and the screen detector.
const captureRecovery = new CaptureRecovery();
const localRecorder = new LocalRecorder((msg, extra) => status(msg, extra), {
  ffmpeg: localFfmpeg,
  onInterrupted: () => {
    if (engine !== 'local' || !gameRunning) return;
    finishCapture();
    void detector.stop();
    retryBuffer('Screen recording interrupted');
  },
  // A new resolution or aspect ratio mid-game (e.g. stretched 4:3): save the clip in progress, then record
  // and detect at the new size straight away. startBuffer restarts the detector with a new HUD layout.
  onResized: ({ width, height }) => {
    if (engine !== 'local' || !gameRunning) return;
    status(`Game resolution is now ${width}x${height}. Restarting recording and kill detection at the new size.`);
    void detector.stop();
    void startBuffer();
  },
});
const gameWatcher = new GameWatcher();
const detector = new ScreenDetector({
  ffmpeg: localFfmpeg,
  log: (msg, extra) => status(msg, extra),
  dataDir: () => app.getPath('userData'),
  sink: {
    gameEvent: (key, value, at, finalHit, replaces) => engine === 'local' && onGameEvent('screen', key, value, at, finalHit, replaces),
    infoUpdate: (feature, key, value) => engine === 'local' && onInfoUpdate(feature, key, value),
  },
});
/** Which engine is in use. Undefined while 'auto' waits to see if Overwolf's packages load. */
let engine: Engine | undefined;
/** The recorder of the engine in use. */
let recorder: ClipRecorder = owRecorder;
/** Kept after the buffer stops, for a clip that finishes saving afterwards. */
let lastBufferInfo: BufferInfo | undefined;
let streak = makeStreak();
let pending: PendingClip | undefined;
let stopTimer: NodeJS.Timeout | undefined;
let gameProcess: GameProcess | undefined;
let gameRunning = false;
let quitting = false;
let shutdownStudio: (() => Promise<void>) | undefined;
/** Between match_start and match_end. AI tagging waits until this is false. */
let inMatch = false;
/** Your last death (screen or Overwolf), so a clip started by a KO right after it still ends there. */
let lastDeathAt = -Infinity;
/** Since when the match bar has been gone (a round change or the end of the match), or undefined while it shows. */
let hudGoneAt: number | undefined;
let lastStatus = 'Waiting for Marvel Rivals';
/** Set when Overwolf's game events or recorder never loaded, so the window can say why instead of "waiting". */
let packagesProblem: string | undefined;
const readyPackages = new Set<string>();
/** Shared AI client: the Studio and AI tagging call this. */
export const ai = createAiClient(() => settings.aiProvider);
/** Clip Library index. The Studio can call library.query({...}) for ranked, filtered clips. */
export const library = new Library(() => paths(settings.rootFolder).clips);
/** Check for updates / Update: pulls the latest GitHub release and installs it once nothing is recording. */
/** Windows is logging off or shutting down: a queued update must not start an installer now. */
let sessionEnding = false;
const updateDeps = {
  currentVersion: app.getVersion(),
  installDir: path.dirname(app.getPath('exe')),
  libraryFolder: () => settings.rootFolder,
  // In built-in mode the process watcher is the truth: gameRunning alone can be left set when a recorder
  // retry or a start races the game closing, and an update then waits forever.
  busy: () => ({ gameRunning: gameRunning && (engine !== 'local' || !!gameWatcher.game), clipping: !!pending || clipChecks.size > 0 }),
  quit: () => app.quit(),
  sessionEnding: () => sessionEnding,
  // Into the app's event log (in the library's logs folder), with everything else worth diagnosing.
  log: (line: string) => log?.write('update', { line }),
  packaged: app.isPackaged,
};
// Stable builds update from the public GitHub release, exactly as before. Beta builds never do: their installers are
// private, so they ask the community server instead (beta-updater.ts) and only install after the person confirms.
const updater: UpdaterLike = beta
  ? new BetaUpdater({ ...updateDeps, downloadDir: path.join(app.getPath('temp'), 'rivals-clipper-beta-update'), onChange: (s) => sendIfOpen(win, 'update-status', s), session: () => community?.betaUpdateSession() })
  : new Updater({ ...updateDeps, downloadDir: path.join(app.getPath('temp'), 'rivals-clipper-update'), onChange: (s) => sendIfOpen(win, 'update-status', s) });
/** Any ffmpeg that works: the running recorder's copy, else Overwolf's or the bundled one (see localFfmpeg). */
async function anyFfmpeg(): Promise<string | undefined> {
  if (recorder.ffmpegPath) return recorder.ffmpegPath;
  return localFfmpeg().catch(() => undefined);
}

const tagger = new AiTagger({
  ai,
  ffmpeg: anyFfmpeg,
  read: (videoFile) => {
    try {
      return JSON.parse(fs.readFileSync(sidecarPath(videoFile), 'utf8')) as ClipSidecar;
    } catch {
      return undefined;
    }
  },
  save: (videoFile, info) => updateSidecar(videoFile, { ai: info }),
  canRun: () => !quitting && !inMatch && !pending,
  onTagged: (clip) => {
    pushClip(clip);
    if (clip.ai?.error) status(`AI tagging failed: ${clip.ai.error}`);
    else status(`AI tagged a clip: ${clip.ai?.summary || clip.ai?.tags.join(', ')}`);
  },
  onStatus: (msg) => status(msg),
});

function tagAccess(): (TagConsentScope & { signal: AbortSignal }) | undefined {
  const { aiProvider: provider, rootFolder } = settings;
  if (provider !== 'claude' && provider !== 'codex') return undefined;
  return { provider, rootFolder, signal: tagLifetime.signal };
}

function automaticTagging(): boolean {
  const access = tagAccess();
  return !!access && tagConsent.allows(access);
}

function stopTagJobs() {
  tagLifetime.abort();
  tagLifetime = new AbortController();
  tagger.clearPending();
}

function revokeTagConsent() {
  stopTagJobs();
  tagConsent.revoke();
}

/** Impact Overview's optional AI write-up: same account and lifetime as tagging, its own notice. */
let impact: ReturnType<typeof registerImpact> | undefined;
async function confirmAiUse(title: string, scope: string, action: string, notice: string) {
  const access = tagAccess();
  if (!access) throw new Error('Choose an AI account in Settings first.');
  if (!win || win.isDestroyed()) return undefined;
  const recipient = access.provider === 'claude' ? 'Claude' : 'ChatGPT (Codex)';
  const result = await dialog.showMessageBox(win, {
    type: 'question', title, message: scope + ' using your signed-in ' + recipient + ' account?', detail: notice,
    buttons: ['Cancel', action], defaultId: 0, cancelId: 0,
  });
  return result.response === 1 && !access.signal.aborted && !quitting ? access : undefined;
}

function confirmTagging(scope: string, action: string) {
  return confirmAiUse('Clip AI tagging', scope, action, TAG_DATA_NOTICE);
}

/** Clips saved during the current match, so the match outcome can be added when it ends. */
let matchClips: string[] = [];

function makeStreak() {
  return new StreakTracker({
    preRollMs: settings.preRollSeconds * 1000,
    postRollMs: settings.postRollSeconds * 1000,
    maxClipMs: settings.maxClipSeconds * 1000,
    chainMs: settings.chainSeconds * 1000,
    // Screen detection reports kills up to ~2 s late (1.6 s on 2026-11-09); keep listening that much longer.
    // Overwolf's events come as they happen.
    get lateMs() {
      return engine === 'overwolf' ? 0 : 2500;
    },
  });
}

function loadHeroRoles(): Record<string, HeroRole> {
  try {
    return JSON.parse(fs.readFileSync(paths(settings.rootFolder).heroRoles, 'utf8'));
  } catch {
    return {};
  }
}

async function localFfmpeg(): Promise<string> {
  const f = await findFfmpeg(owRecorder.ffmpegPath);
  if (!f.ok || !f.path) throw new Error(f.problem ?? 'No ffmpeg found');
  return f.path;
}

function statusPayload(extra?: unknown) {
  return {
    msg: lastStatus,
    extra,
    gameRunning,
    buffer: recorder.info,
    clipping: !!pending && !pending.waitingForRecorder,
    engine,
    // In local mode Overwolf not loading is expected, not an error.
    packagesProblem: engine === 'local' ? undefined : packagesProblem,
    detection: engine === 'local' ? detector.status() : undefined,
  };
}

function status(msg: string, extra?: unknown) {
  if (/error|failed|failure|crash/i.test(msg)) diagnostics.capture(msg);
  lastStatus = msg;
  log?.write('status', { msg, extra });
  sendIfOpen(win, 'status', statusPayload(extra));
}

/** Community client (off unless enabled); auto-share only does anything if the user opted in. */
let community: ReturnType<typeof setupCommunity> | undefined;
let autoShareTimer: NodeJS.Timeout | undefined;

function pushClip(clip: ClipSidecar) {
  sendIfOpen(win, 'clip-saved', clip);
  clearTimeout(autoShareTimer);
  autoShareTimer = setTimeout(() => void community?.onClipsChanged(), 30_000);
  autoShareTimer.unref?.();
}

// ---------- storage root (F: drive by default) ----------

function prepareRoot() {
  try {
    ensureFolders(settings.rootFolder);
  } catch (err) {
    const fallback = path.join(app.getPath('videos'), beta ? 'RivalsClipperBeta-Recovery' : 'RivalsClips');
    status(`Could not use ${settings.rootFolder} (${(err as Error).message}). Saving to ${fallback} instead.`);
    settings = { ...settings, rootFolder: fallback };
    ensureFolders(fallback);
  }
  log?.flushSync();
  log = new EventLog(paths(settings.rootFolder).logs);
}

// ---------- clipping ----------

async function beginClip(trigger: 'auto' | 'manual', now: number, pastMs: number, stopAt: number) {
  if (quitting || pending) return;
  if (!recorder.info) {
    status('Kill detected but the replay buffer is not running yet');
    streak.finish();
    return;
  }
  const fileName = clipFileName(new Date(now), 0, state.myHero);
  const clip: PendingClip = pending = {
    fileName,
    trigger,
    events: [],
    hero: state.myHero,
    heroLife: state.heroLife,
    ultUsedBeforeKills: state.ultUsedBefore(now),
    match: { ...state.context },
    matchSource: state.context,
    bufferInfo: { ...recorder.info },
  };
  scheduleStop(stopAt);
  try {
    const startRequest = Date.now();
    const owner = recorder;
    let past = pastMs + lateBy(now, startRequest);
    if (trigger === 'auto' && settings.limitAutoClips && engine === 'overwolf' && owner.clipInProgress) {
      // A previous stop is not complete until its SDK callback arrives. Never claim a second
      // capture, steal its recorder, or wait indefinitely. Backfill the elapsed wait from the ring.
      clip.waitingForRecorder = true;
      status('Waiting briefly for Overwolf to finish the previous clip.');
      for (let i = 0; i < 30 && owner.clipInProgress && Date.now() - startRequest < 1500; i++) {
        await new Promise<void>(resolve => setTimeout(resolve, 50));
        if (pending !== clip || quitting || owner !== recorder) return;
      }
      const lag = Math.max(0, Date.now() - startRequest);
      past += lag;
      if (owner.clipInProgress || lag > 1500 || !owner.info || past > requiredReplaySeconds(settings, true) * 1000)
        throw new Error('This multikill could not be saved: the previous replay did not free up in time with its buildup intact.');
      clip.waitingForRecorder = false;
    }
    await owner.startClip(fileName, past, (video) => onClipSaved(video, clip));
    if (pending === clip) status(clip.trigger === 'manual' ? 'Saving manual clip' : 'Got one! Clipping');
  } catch (err) {
    status(`Could not start clip: ${(err as Error).message}`);
    if (pending === clip) finishCapture();
  }
}

/** Footage kept after your death, and the most a KO right after it can stretch that. */
const DEATH_TAIL_MS = 1000;
const DEATH_GRACE_MS = 2000;

/** You died at `at`: an auto clip ends just after (Ferris: no death screens in clips). Manual clips are left alone. */
function cutAtDeath(at: number) {
  if (!pending || pending.trigger !== 'auto' || !streak.isActive) return;
  const stopAt = streak.cut(at, DEATH_TAIL_MS, DEATH_GRACE_MS);
  if (stopAt !== undefined) scheduleStop(stopAt);
}

/**
 * Where an auto clip should end: the streak's end, but not into a round change or the match ending
 * (the match bar gone, as in the 2026-11-09 18:42 clip that ran on into "CONTROL KRAKOA"). A kill
 * keeps at least a second after it.
 */
function clipEnd(endAt: number | undefined): number | undefined {
  if (!pending || pending.trigger !== 'auto') return endAt;
  const times = pending.events.filter((e) => e.type === 'kill' || e.type === 'assist').map((e) => e.at);
  const firstKill = Math.min(...times, Infinity);
  const lastKill = Math.max(...times, -Infinity);
  // The bar gone right now, after the last kill or for longer than a flicker (heavy effects hide it for a moment);
  // or a break that is already over.
  const goneNow = hudGoneAt !== undefined && (hudGoneAt > lastKill || Date.now() - hudGoneAt >= HUD_FLICKER_MS) ? hudGoneAt : undefined;
  // Gone long before the first kill is not a round change at the end of this clip (more likely the bar isn't being found).
  const near = (t: number | undefined) => (t !== undefined && t >= firstKill - 3000 ? t : Infinity);
  const gone = Math.min(near(pending.hudBreakAt), near(goneNow));
  if (gone === Infinity) return endAt;
  // Kills in the last moment of a round can come after the bar went: they keep a second after them.
  const cut = Math.max(gone + 300, lastKill + 1000);
  return endAt === undefined ? cut : Math.min(endAt, cut);
}

function clipFirstKill(clip: PendingClip): number {
  return Math.min(...clip.events.filter((e) => e.type === 'kill' || e.type === 'assist').map((e) => e.at), Infinity);
}

/** The match bar missing this long is a flicker; this long or more, while a clip records, is a break (a round change). */
const HUD_FLICKER_MS = 1500;
const HUD_BREAK_MS = 4000;

function scheduleStop(stopAt: number) {
  if (stopTimer) clearTimeout(stopTimer);
  stopTimer = setTimeout(endStreak, Math.max(0, stopAt - Date.now()));
}

function finishCapture() {
  pending = undefined;
  streak.finish();
  if (stopTimer) clearTimeout(stopTimer);
  stopTimer = undefined;
}

/** `until`: where the footage should end, when that is earlier than now (the streak's last kill + post-roll). */
function stopCapture(until?: number) {
  const waiting = pending?.waitingForRecorder;
  finishCapture();
  // A deferred threshold request has not acquired the recorder; the previous replay still owns it.
  if (!waiting) recorder.stopClip(until);
}

/** The streak's wait is over: save the clip, trimmed to just after its last kill. */
function endStreak() {
  stopCapture(clipEnd(streak.isActive ? streak.currentEndAt : undefined));
}

function onClipSaved(video: SavedVideo, clip: PendingClip) {
  if (pending === clip) finishCapture();
  if (!clip || !video.filePath || video.error) {
    status(video.recoveryFolder ? `Clip failed to save. Recovery files are in ${video.recoveryFolder}` : 'Clip failed to save', video.error);
    return;
  }
  const rule = clip.hitRule;
  if (rule && (!isClipFile(video.filePath, rule.clipsRoot) || path.basename(video.filePath) !== clip.fileName + '.mp4')) {
    status('Unexpected recorder path for this multikill; left the file untouched.');
    return;
  }
  const info = clip.bufferInfo;
  // The local recorder says which tracks it wrote; Overwolf clips follow the buffer settings.
  const tracks = video.audioTracks ?? (info.micRecorded ? ['game', 'mic'] : ['game']);
  const data: Omit<ClipSidecar, 'tags' | 'score' | 'scoreBreakdown'> = {
    version: 1,
    id: path.basename(video.filePath).replace(/\.[^.]+$/, ''),
    videoFile: video.filePath,
    createdAt: Date.now(),
    startTimeEpoch: video.startTimeEpoch,
    durationMs: video.duration,
    trigger: clip.trigger,
    hero: clip.hero ?? liveHeroFor(clip),
    match: { ...clip.match, outcome: clip.matchSource.outcome },
    events: clip.events,
    ultUsedBeforeKills: clip.ultUsedBeforeKills,
    video: { width: info.width, height: info.height, fps: info.fps },
    audioTracks: tracks.map((label, index) => ({ index, label })),
    useMic: tracks.includes('mic') && settings.useMicInReelsByDefault,
  };
  // The threshold is an admission rule. Do not write a discoverable sidecar until the exact
  // footage passes (even if Windows cannot recycle a rejected recovery file).
  const saved = rule ? { ...data, tags: [], score: 0, scoreBreakdown: {} } : writeSidecar(data);
  // Listed now, so the match result (which comes a moment after the match ends) reaches it while it is checked.
  if (!rule && clip.matchSource === state.context) matchClips.push(saved.videoFile);
  const access = tagAccess();
  const approvedAtSave = access && tagConsent.allows(access) ? access : undefined;
  if (!rule) rememberMissingHero(saved, clip);
  const check = checkSavedClip(saved, clip).then((final) => {
    if (!final) return;
    if (rule) {
      // Read the captured match object, not a different match that started during the scan.
      final.match = { ...final.match, outcome: clip.matchSource.outcome };
      if (clip.matchSource.outcome && final.startTimeEpoch + final.durationMs >= Date.now() - 20_000)
        final.endedMatch = clip.matchSource.outcome;
      final.hero ??= liveHeroFor(clip);
      const written = writeSidecar(final, rule.minimum);
      if (!written) return dropBelowMinimum(final, rule, 'too few distinct final hits after cleanup.');
      final = written;
      rememberMissingHero(final, clip);
      if (clip.matchSource === state.context) matchClips.push(final.videoFile);
    }
    const k = final.events.filter((e) => e.type === 'kill').length;
    const a = final.events.filter((e) => e.type === 'assist').length;
    status(`Saved clip: ${[k ? `${k} Final${k === 1 ? '' : 's'}` : '', a ? `${a} Assist${a === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ') || 'no Finals'} (score ${final.score})`);
    pushClip(final);
    if (approvedAtSave && !approvedAtSave.signal.aborted && isClipFile(final.videoFile, paths(approvedAtSave.rootFolder).clips)) {
      tagger.enqueue(final.videoFile, approvedAtSave);
    }
  }).catch((err) => {
    status('Clip metadata could not be finalized. The local video was not submitted for tagging.', String(err));
  }).finally(() => {
    clipChecks.delete(check);
    updater.idle();
  });
  clipChecks.add(check);
}

function liveHeroFor(clip: PendingClip): string | undefined {
  if (clip.matchSource !== state.context || clip.heroLife !== state.heroLife || hudGoneAt !== undefined) return undefined;
  return state.myHero;
}

const heroLessClips: Array<{ file: string; at: number; life: number }> = [];
const HERO_BACKFILL_MS = 15 * 60_000;

function rememberMissingHero(saved: ClipSidecar, clip: PendingClip) {
  if (saved.hero || clip.heroLife !== state.heroLife || clip.matchSource !== state.context) return;
  const now = Date.now();
  while (heroLessClips.length && (heroLessClips[0].life !== state.heroLife || now - heroLessClips[0].at > HERO_BACKFILL_MS))
    heroLessClips.shift();
  heroLessClips.push({ file: saved.videoFile, at: now, life: clip.heroLife });
}

function backfillHero(hero: string) {
  const now = Date.now();
  while (heroLessClips.length) {
    const c = heroLessClips.shift()!;
    if (c.life !== state.heroLife || now - c.at > HERO_BACKFILL_MS) continue;
    try {
      const updated = updateSidecar(c.file, { hero });
      if (updated) pushClip(updated);
    } catch {
      /* the clip may have been moved or deleted */
    }
  }
}

/** Saved clips still being checked, so closing the app waits for them. */
const clipChecks = new Set<Promise<void>>();

async function dropBelowMinimum(clip: ClipSidecar, rule: NonNullable<PendingClip['hitRule']>, detail: string): Promise<undefined> {
  try {
    await shell.trashItem(clip.videoFile);
    // The local recorder may have produced this exact sibling before calling onDone.
    if (rule.engine === 'local') {
      const cover = clip.videoFile.replace(/\.mp4$/i, '.cover.jpg');
      if (fs.existsSync(cover)) await shell.trashItem(cover).catch(() => undefined);
    }
    status('Skipped a multikill clip: ' + detail);
  } catch {
    status('Below-minimum video could not be recycled. It was left on disk, outside the Library.');
  }
  return undefined;
}

/**
 * Looks at the saved footage for the death screen: cuts the clip just after your death, or drops it when
 * every kill in it happened while you were dead. Returns the clip as it ends up, or undefined if dropped.
 * Any problem leaves the clip as it was.
 */
async function checkSavedClip(clip: ClipSidecar, capture: PendingClip): Promise<ClipSidecar | undefined> {
  const rule = capture.hitRule;
  // The exact callback path was checked before entering. Filtered candidates have no sidecar yet.
  if (rule) {
    // Startup, a shortened capture or a recorder interruption can leave an event outside the actual file.
    const end = clip.startTimeEpoch + clip.durationMs;
    clip = { ...clip, events: clip.events.filter(e => e.at >= clip.startTimeEpoch && e.at <= end) };
    if (clip.events.filter(e => e.type === 'kill' && isVerifiedFinalHit(e.finalHit)).length < rule.minimum)
      return dropBelowMinimum(clip, rule, 'too few detected final hits in the saved footage.');
  }
  if (clip.trigger !== 'auto' || (rule ? rule.engine : engine) !== 'local') return clip;
  try {
    const ff = await localFfmpeg();
    const samples = await scanDeathScreen(ff, clip.videoFile, settings.hudScale);
    // Assists only count when they make clips of their own.
    const counted = clip.events.filter((e) => e.type === 'kill' || (e.type === 'assist' && settings.clipAssists));
    const times = counted.map((e) => (e.at - clip.startTimeEpoch) / 1000);
    const verdict = judgeClip(samples, times, clip.durationMs / 1000);
    if (rule && verdict.action !== 'reject') {
      const spans = deadSpans(samples, 0.25);
      const end = verdict.action === 'trim' ? verdict.untilSec : clip.durationMs / 1000;
      const supported = clip.events.filter(e => {
        const t = (e.at - clip.startTimeEpoch) / 1000;
        return t <= end && (e.type !== 'kill' || !killWhileDead(t, spans));
      });
      if (supported.filter(e => e.type === 'kill' && isVerifiedFinalHit(e.finalHit)).length < rule.minimum)
        return dropBelowMinimum(clip, rule, 'too few final hits survive the death-screen check.');
      clip = { ...clip, events: supported };
    }
    if (verdict.action === 'keep') return clip;
    log.write('skip', { reason: 'death screen', action: verdict.action, why: verdict.reason, clip: clip.id });
    if (verdict.action === 'reject') {
      if (rule) return dropBelowMinimum(clip, rule, 'the detected hits were in a death replay.');
      // The Recycle Bin, so a wrong call can be undone. If that fails, the clip stays.
      await shell.trashItem(clip.videoFile);
      for (const f of [sidecarPath(clip.videoFile), clip.videoFile.replace(/\.mp4$/i, '.cover.jpg')]) {
        if (fs.existsSync(f)) await shell.trashItem(f).catch(() => undefined);
      }
      matchClips = matchClips.filter((f) => f !== clip.videoFile);
      // A Library view may have listed it while it was checked (or when the match result came): both re-read on this.
      sendIfOpen(win, 'clip-saved', { removed: clip.videoFile });
      status('Dropped a clip whose kills were in your death replay (moved to the Recycle Bin)');
      return undefined;
    }
    await trimClipFile(ff, clip.videoFile, verdict.untilSec);
    const end = clip.startTimeEpoch + verdict.untilSec * 1000;
    const changes = { durationMs: Math.round(verdict.untilSec * 1000), events: clip.events.filter((e) => e.at <= end) };
    return rule ? { ...clip, ...changes } : updateSidecar(clip.videoFile, changes) ?? clip;
  } catch (err) {
    log.write('skip', { reason: 'clip check failed', error: (err as Error).message, clip: clip.id });
    return clip;
  }
}

const hitGate = new FinalHitGate();
let practiceNoticeShown = false;

/** Wait for the minimum before requesting a file; keep the buildup to the first qualifying hit. */
function handleFilteredKill(at: number, total: number, finalHit: FinalHitEvidence) {
  const event = { ...state.describeKill(total, at), victim: finalHit.victim, finalHit };
  const rule = pending?.hitRule;
  if (rule) {
    if (at - rule.lastAt <= rule.chainMs && pending?.hudBreakAt === undefined) {
      const action = streak.onKill(at);
      if (action.type !== 'restart') {
        rule.lastAt = at;
        pending!.events.push(event);
        if (action.type === 'extend') scheduleStop(action.stopAt);
        return;
      }
    }
    endStreak();
  }
  const hits = hitGate.offer(event, settings);
  if (!hits) return;
  const first = hits[0];
  const last = hits[hits.length - 1];
  const start = streak.onKill(first.at);
  if (start.type !== 'start') return;
  for (const hit of hits.slice(1)) streak.onKill(hit.at);
  // beginClip installs pending synchronously. Anchor the recorder request to the last event and add
  // the earlier span explicitly (lateBy deliberately caps a single detector report at 30 seconds).
  void beginClip('auto', last.at, start.pastDurationMs + last.at - first.at, streak.currentStopAt);
  if (pending) {
    pending.hitRule = { minimum: settings.minimumFinalHits, lastAt: last.at, chainMs: settings.chainSeconds * 1000, clipsRoot: paths(settings.rootFolder).clips, engine };
    pending.ultUsedBeforeKills = state.ultUsedBefore(first.at);
    pending.events.push(...hits);
  }
}

function handleKill(now: number, total?: number, finalHit?: FinalHitEvidence, replaces?: AssistSignal) {
  handleMoment('kill', now, total, replaces, finalHit);
}

// The detector passes the very same object back when OCR confirms a provisional assist.
const provisional = new WeakMap<AssistSignal, ClipEvent>();

function recordAssist(clip: PendingClip, at: number, signal?: AssistSignal) {
  const event: ClipEvent = { type: 'assist', at, myHero: state.myHero,
    victim: typeof signal?.victim === 'string' ? signal.victim : undefined };
  if (signal?.unconfirmed === true) {
    event.unconfirmed = true;
    provisional.set(signal, event);
  }
  clip.events.push(event);
}

/** One of your final hits or (when clipAssists is on) assists: starts or extends a clip. */
function handleMoment(type: 'kill' | 'assist', now: number, total?: number, signal?: AssistSignal, finalHit?: FinalHitEvidence) {
  const notPlaying = state.notPlaying(now);
  if (notPlaying) {
    // Dead and watching a teammate, spectating or a replay: that KO isn't yours.
    log.write('skip', { reason: notPlaying, type, at: now });
    return;
  }
  // A final observed during a manual clip is already spent. Remember its source counter without
  // offering it to an automatic candidate or changing manual event collection.
  if (settings.limitAutoClips && pending?.trigger === 'manual' && type === 'kill') hitGate.accept(now, total, finalHit);
  if (settings.limitAutoClips && pending?.trigger !== 'manual') {
    if (!settings.clipPractice && isPracticeMode(state.context)) return;
    if (type !== 'kill' || !recorder.info || Date.now() - now > DETECTION_SLACK_MS ||
      !isVerifiedFinalHit(finalHit) || !hitGate.accept(now, total, finalHit)) return;
    handleFilteredKill(now, total!, finalHit);
    return;
  }
  const autoClip = type === 'kill' || settings.clipAssists;
  if (!autoClip) {
    if (pending) recordAssist(pending, now, signal);
    return;
  }
  if (!settings.clipPractice && isPracticeMode(state.context)) {
    log.write('skip', { reason: 'practice', context: state.context });
    if (!practiceNoticeShown) status('Practice Range: auto-clips are off here (manual hotkey still works)');
    practiceNoticeShown = true;
  } else {
    let action = streak.onKill(now);
    if (action.type === 'restart') {
      endStreak();
      action = streak.onKill(now);
    }
    if (action.type === 'start') {
      void beginClip('auto', now, action.pastDurationMs, action.stopAt);
      // A KO in the moment after your death (a projectile landing): its clip still ends at the death.
      if (now - lastDeathAt <= DEATH_GRACE_MS) cutAtDeath(lastDeathAt);
    } else if (action.type === 'extend') scheduleStop(action.stopAt);
    // A kill after a round change (the clip runs into the next round): keep it all rather than lose the kill.
    if (pending?.hudBreakAt !== undefined && now > pending.hudBreakAt + HUD_BREAK_MS) pending.hudBreakAt = undefined;
  }
  // Still record the kill into a clip that is already recording (e.g. a manual one in practice).
  // Wait briefly so the matching kill_feed line (with the victim) has arrived.
  const clip = pending;
  if (clip && type === 'assist') recordAssist(clip, now, signal);
  else if (clip) {
    // The kill-feed row was read late: the KO already saved as an unconfirmed assist was this Final.
    const original = signal && provisional.get(signal);
    const i = original ? clip.events.indexOf(original) : -1;
    if (i >= 0) clip.events.splice(i, 1);
    const event = state.describeKill(total, now);
    clip.events.push(event);
    setTimeout(() => {
      if (clip.heroLife === state.heroLife) Object.assign(event, state.describeKill(total, now));
    }, 400);
  }
}

function handleManualClip() {
  const now = Date.now();
  hitGate.split(now);
  // A manual save of an active, qualified sequence bypasses the automatic rule too.
  if (pending?.hitRule) { pending.trigger = 'manual'; pending.hitRule = undefined; }
  if (pending) {
    const action = streak.onKill(now);
    if (action.type === 'extend') scheduleStop(action.stopAt);
    else if (action.type === 'restart') stopCapture();
    if (action.type !== 'restart') return;
  }
  const past = Math.min(30_000, settings.bufferSeconds * 1000 - 2000, Math.max(0, (settings.maxClipSeconds - settings.postRollSeconds) * 1000));
  streak.begin(now, past, now + 2000);
  void beginClip('manual', now, past, now + 2000);
}

// ---------- GEP ----------

/** `at` is when it happened: screen detection reports events a moment after they showed on screen. */
function onGameEvent(feature: string, key: string, value: unknown, at = Date.now(), finalHit?: FinalHitEvidence, replaces?: AssistSignal) {
  if (quitting) return;
  const now = at;
  log.write('event', { feature, key, value, ...(feature === 'screen' ? { at, lateMs: Date.now() - at } : {}) });
  switch (key) {
    case 'kill':
      // The fifth argument is internal to our real screen detector; SDK and legacy counters have no proof.
      handleKill(now, Number(parseMaybeJson(value)) || undefined, engine === 'local' && feature === 'screen' ? finalHit : undefined, replaces);
      break;
    case 'assist': {
      const v = parseMaybeJson<AssistSignal>(value);
      handleMoment('assist', now, undefined, v && typeof v === 'object' ? v : undefined);
      break;
    }
    case 'death':
      hitGate.split(now);
      if (pending?.hitRule) pending.hitRule.lastAt = -Infinity;
      pending?.events.push({ type: 'death', at: now, myHero: state.myHero });
      state.onDeath(now);
      lastDeathAt = now;
      cutAtDeath(now);
      break;
    case 'hud':
      // The match bar went away (round change, match end) or came back.
      if (value === false) hudGoneAt ??= now;
      else {
        if (hudGoneAt !== undefined && now - hudGoneAt >= HUD_BREAK_MS) {
          hitGate.split(now);
          state.resetHeroLife();
        }
        if (pending && hudGoneAt !== undefined && now - hudGoneAt >= HUD_BREAK_MS && hudGoneAt >= clipFirstKill(pending) - 3000) pending.hudBreakAt ??= hudGoneAt;
        hudGoneAt = undefined;
      }
      break;
    case 'kill_feed':
      state.onKillFeed(value, now);
      break;
    case 'streak': {
      // The game's double/triple/quad/penta callout: the streak isn't over, so keep the clip open.
      const stopAt = pending ? streak.hold(now) : undefined;
      if (stopAt) scheduleStop(stopAt);
      break;
    }
    case 'match_start':
      if (pending?.hitRule) endStreak();
      hitGate.reset(now);
      inMatch = true;
      hudGoneAt = undefined;
      lastDeathAt = -Infinity;
      state.onMatchStart();
      matchClips = [];
      practiceNoticeShown = false;
      status('Match started');
      break;
    case 'round_start':
      if (pending?.hitRule) endStreak();
      hitGate.split(now);
      state.onRoundStart();
      break;
    case 'match_end':
      hitGate.split(now);
      inMatch = false;
      state.resetHeroLife();
      tagger.kick();
      if (pending) stopCapture(clipEnd(streak.isActive ? streak.currentEndAt : undefined));
      status('Match ended');
      break;
  }
}

function onInfoUpdate(feature: string, key: string, value: unknown) {
  log.write('info', { feature, key, value });
  const learned = state.onInfoUpdate(feature, key, value, Date.now());
  if ((key === 'local_hero' || key.startsWith('roster_')) && state.myHero && hudGoneAt === undefined) {
    if (pending && liveHeroFor(pending)) pending.hero = state.myHero;
    backfillHero(state.myHero);
  }
  if (learned) {
    try {
      fs.writeFileSync(paths(settings.rootFolder).heroRoles, JSON.stringify(state.heroRoles, null, 2));
    } catch {
      /* not critical */
    }
  }
  if (key === 'match_outcome' && state.context.outcome) {
    // Tag the clips from the last 20 seconds of the match with the result.
    const cutoff = Date.now() - 20_000;
    for (const f of matchClips) {
      try {
        const c = JSON.parse(fs.readFileSync(sidecarPath(f), 'utf8')) as ClipSidecar;
        if (c.startTimeEpoch + c.durationMs >= cutoff) {
          const updated = updateSidecar(f, { endedMatch: state.context.outcome });
          if (updated) pushClip(updated);
        }
      } catch {
        /* ignore */
      }
    }
  }
}

function setupGep() {
  const gep = app.overwolf.packages.gep;
  gep.on('game-detected', async (e, gameId, name) => {
    if (gameId !== MARVEL_RIVALS || engine === 'local') return;
    e.enable();
    await gep.setRequiredFeatures(MARVEL_RIVALS, GEP_FEATURES).catch((err) => status('GEP feature setup failed', String(err)));
    status(`${name} detected, game events on`);
    if (!recorder.info) void startBuffer();
  });
  gep.on('elevated-privileges-required', () =>
    status('Marvel Rivals is running as administrator. Run SixStack as administrator too, or Finals will not be detected.'),
  );
  gep.on('new-game-event', (_e, _gameId, data) => engine === 'overwolf' && onGameEvent(data.feature, data.key, data.value));
  gep.on('new-info-update', (_e, _gameId, data) => engine === 'overwolf' && onInfoUpdate(data.feature, data.key, data.value));
  gep.on('game-exit', () => {
    if (engine !== 'overwolf') return;
    gameRunning = false;
    inMatch = false;
    state.resetHeroLife();
    tagger.kick();
    stopCapture();
    void recorder.stop().then(() => {
      status('Marvel Rivals closed');
      updater.idle();
    });
  });
  gep.on('error', (_e, _gameId, err) => status('GEP error', err));
}

// ---------- recorder ----------

let bufferStarts = 0;

function retryBuffer(reason: string) {
  if (engine !== 'local' || !gameRunning) return;
  const rec = recorder;
  const run = bufferStarts;
  const delay = captureRecovery.schedule(() => {
    if (engine === 'local' && gameRunning && recorder === rec && bufferStarts === run) void startBuffer();
  });
  status(`${reason}. Retrying recording in ${delay / 1000} seconds.`);
}

async function startBuffer() {
  if (quitting || (beta && !diagnostics.accepted)) return;
  stopCapture();
  hitGate.reset(Date.now());
  captureRecovery.clearPending();
  gameRunning = true;
  const rec = recorder;
  const run = ++bufferStarts;
  // The game can close, the engine can change or a newer start can begin while this one waits.
  const overtaken = () => run !== bufferStarts || !gameRunning || recorder !== rec;
  try {
    const info = await rec.start({ ...settings, bufferSeconds: requiredReplaySeconds(settings, rec.kind === 'overwolf') }, gameProcess ?? {}, paths(settings.rootFolder).clips);
    if (overtaken()) return;
    captureRecovery.reset();
    lastBufferInfo = info;
    const how = rec.kind === 'local' && info.encoder ? ` (${info.encoder}${info.gpu ? ` on ${info.gpu}` : ''})` : '';
    status(`Replay buffer running${how}. Go get some kills.`);
  } catch (err) {
    if (err instanceof StartCancelled || overtaken()) return;
    status(`Replay buffer failed to start: ${(err as Error).message}`);
    if (rec.kind === 'local') retryBuffer(`Screen recording unavailable: ${(err as Error).message}`);
    return;
  }
  // Local mode: kills come from the screen. Started after the recorder so it knows the capture works.
  if (rec.kind === 'local' && engine === 'local') await detector.start(beta && !diagnostics.evidenceConsent ? { ...settings, localScreenEvidence: false } : settings).catch((err) => status(`Kill detection failed to start: ${(err as Error).message}`));
}

function setupRecorder() {
  const rec = owRecorder.api;
  void rec.registerGames({ gamesIds: [MARVEL_RIVALS] });
  rec.on('game-launched', (game) => {
    if (game.id !== MARVEL_RIVALS || game.type !== 'Game' || engine !== 'overwolf') return;
    gameProcess = { pid: game.processInfo?.pid, fullPath: game.processInfo?.fullPath };
    void startBuffer();
  });
  rec.on('game-exit', () => {
    if (engine !== 'overwolf') return;
    gameRunning = false;
    inMatch = false;
    state.resetHeroLife();
    tagger.kick();
    gameProcess = undefined;
  });
  rec.on('performance-warning', (w) => status('Recording is struggling to keep up', w));
}

// ---------- engine: Overwolf or local ----------

/**
 * Picks Overwolf or local mode from the setting and whether Overwolf's packages loaded.
 * Once picked it stays for the session unless the setting changes (`reconsider`).
 */
function applyEngine(reconsider = false): void {
  if (beta && !diagnostics.accepted) return;
  if (engine && !reconsider) return;
  const next = chooseEngine(localOptions(settings).engine, {
    present: !!overwolf,
    ready: readyPackages.has('gep') && readyPackages.has('recorder'),
    failed: !!packagesProblem,
  });
  if (!next || next === engine) return;
  const prev = engine;
  engine = next;
  log?.write('engine', { engine: next, setting: settings.engine, packagesProblem });
  if (prev) {
    captureRecovery.reset();
    // Switching while running: stop the old engine. Its clip in progress still saves.
    stopCapture();
    const old = recorder;
    gameRunning = false;
    inMatch = false;
    state.resetHeroLife();
    void old.stop().catch(() => undefined);
    if (prev === 'local') {
      gameWatcher.stop();
      void detector.shutdown();
    }
  }
  if (next === 'local') {
    recorder = localRecorder;
    gameWatcher.start();
    status(
      settings.engine === 'local'
        ? 'Local mode: waiting for Marvel Rivals'
        : 'Overwolf is not available, so local mode is on (screen detection + built-in recorder). Waiting for Marvel Rivals.',
    );
  } else {
    recorder = owRecorder;
    status(prev ? 'Switched to Overwolf. Restart Marvel Rivals to start recording with it.' : lastStatus);
  }
}

function setupLocalMode() {
  if (beta && !diagnostics.accepted) return;
  gameWatcher.on('launched', (game: { pid: number; name: string }) => {
    if (engine !== 'local') return;
    gameProcess = { pid: game.pid };
    status('Marvel Rivals detected');
    void startBuffer();
  });
  gameWatcher.on('exit', () => {
    if (engine !== 'local') return;
    captureRecovery.reset();
    gameRunning = false;
    inMatch = false;
    state.resetHeroLife();
    gameProcess = undefined;
    stopCapture();
    void Promise.all([detector.shutdown(), localRecorder.stop()]).then(() => {
      status('Marvel Rivals closed');
      tagger.kick();
      updater.idle();
    });
  });
}

// ---------- UI + IPC ----------

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 760,
    title: 'SixStack',
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0f1115',
    icon: path.join(__dirname, '../../build/icon.png'),
    webPreferences: { preload: path.join(__dirname, '../preload/preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false },
  });
  const indexFile = path.join(__dirname, '../../renderer/index.html');
  // The preload bridge stays with the app's own page: no navigation (a dropped file, a stray link) and no new windows.
  win.webContents.on('will-navigate', (event, url) => { if (!isAppPage(url, indexFile)) event.preventDefault(); });
  win.webContents.on('will-redirect', (event, url) => { if (!isAppPage(url, indexFile)) event.preventDefault(); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalLink(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.session.setPermissionRequestHandler((_wc, permission, callback) => callback(allowPermission(permission)));
  win.webContents.session.setPermissionCheckHandler((_wc, permission) => allowPermission(permission));
  void win.loadFile(indexFile);
  win.once('closed', () => { win = undefined; });
  // Windows only: logoff or shutdown is closing the app.
  win.on('session-end', () => { sessionEnding = true; });
}

function setupIpc() {
  ipcMain.on('diagnostics:error', (_e, message: unknown) => { if (typeof message === 'string') diagnostics.capture(message.slice(0, 16000)); });
  ipcMain.handle('beta:state', () => ({
    beta, accepted: diagnostics.accepted, enabled: diagnostics.enabled,
    evidence: beta && settings.localScreenEvidence === true && diagnostics.evidenceConsent,
  }));
  ipcMain.handle('beta:consent', async (_e, enabled: unknown, evidence: unknown) => {
    const first = !diagnostics.accepted;
    const changeEvidence = beta && typeof evidence === 'boolean' && (evidence !== diagnostics.evidenceConsent || evidence !== settings.localScreenEvidence);
    if (changeEvidence) {
      settings = { ...settings, localScreenEvidence: evidence };
      saveSettings(settings);
    }
    diagnostics.consent(enabled === true, beta && evidence === true);
    if (beta && first) { registerHotkey(); setupLocalMode(); applyEngine(); }
    else if (changeEvidence && gameRunning && engine === 'local') await startBuffer();
    return true;
  });
  ipcMain.handle('feedback:save', async (_e, input: unknown) => {
    const files = feedbackFiles(input, { app: app.getName(), version: app.getVersion(), platform: process.platform, arch: process.arch, os: os.release(), electron: process.versions.electron }, diagnostics);
    const result = await dialog.showSaveDialog({ title: 'Save feedback locally', defaultPath: 'SixStack-feedback.zip', filters: [{ name: 'ZIP archive', extensions: ['zip'] }] });
    if (result.canceled || !result.filePath) return false;
    fs.writeFileSync(result.filePath, zip(files)); return true;
  });
  ipcMain.handle('status', () => statusPayload());
  ipcMain.handle('clips:list', () => library.query({ limit: 200 }).items);
  ipcMain.handle('clips:query', (_e, q: ClipQuery) => library.query(q ?? {}));
  ipcMain.handle('clips:facets', () => library.facets());
  ipcMain.handle('settings:get', () => settings);
  ipcMain.handle('settings:set', async (_e, patch: Partial<Settings>) => {
    const next = sanitizeSettings({ ...settings, ...patch, aiProvider: settings.aiProvider, onboarded: settings.onboarded }, settings);
    const rootChanged = next.rootFolder !== settings.rootFolder;
    // Validate before anything changes, so a rejected save leaves the old folder and hotkey in place.
    if (rootChanged) assertUsableRoot(next.rootFolder);
    if (next.manualClipHotkey !== settings.manualClipHotkey) {
      const bad = validateHotkey(next.manualClipHotkey);
      if (bad) throw new Error(bad);
      if (next.manualClipHotkey && !(beta && !diagnostics.accepted)) {
        const free = globalShortcut.register(next.manualClipHotkey, () => {});
        if (free) globalShortcut.unregister(next.manualClipHotkey);
        else throw new Error(`${next.manualClipHotkey} is taken by another app. Choose a different hotkey.`);
      }
    }
    const engineChanged = next.engine !== settings.engine;
    if (rootChanged) revokeTagConsent();
    if (next.limitAutoClips !== settings.limitAutoClips || next.minimumFinalHits !== settings.minimumFinalHits) hitGate.reset(Date.now());
    settings = next;
    if (rootChanged) prepareRoot();
    saveSettings(settings);
    fs.mkdirSync(path.dirname(rootPointer), { recursive: true });
    fs.writeFileSync(rootPointer, settings.rootFolder);
    streak = makeStreak();
    registerHotkey();
    const engineBefore = engine;
    applyEngine(engineChanged);
    if (gameRunning && engine === engineBefore) await startBuffer(); // apply capture changes
    return { ...settings, tagAuto: automaticTagging() };
  });
  ipcMain.handle('mics:list', () => recorder.listMics().catch(() => []));
  // Clip actions only ever touch .mp4 files inside the clips folder, whatever the window sends.
  const clipOnly = (videoFile: unknown): string => {
    if (!isClipFile(videoFile, paths(settings.rootFolder).clips)) throw new Error('That file is not a clip in your library.');
    return videoFile;
  };
  ipcMain.handle('clip:setMic', (_e, videoFile: string, useMic: boolean) => updateSidecar(clipOnly(videoFile), { useMic: !!useMic }));
  ipcMain.handle('clip:setLocalMatch', (_e, videoFile: unknown, reference: unknown) =>
    setLocalMatchReference(videoFile, paths(settings.rootFolder).clips, reference));
  ipcMain.handle('clip:setDetails', (_e, videoFile: unknown, title: unknown, description: unknown) =>
    setClipDetails(videoFile, paths(settings.rootFolder).clips, title, description));
  ipcMain.handle('clip:setFavorite', (_e, videoFile: unknown, favorite: unknown) =>
    setClipFavorite(videoFile, paths(settings.rootFolder).clips, favorite));
  ipcMain.handle('clip:rate', (_e, videoFile: string, rating: number) => {
    const r = Math.round(Number(rating));
    if (!(r >= 1 && r <= 5)) throw new Error('Rating must be 1 to 5 stars.');
    return updateSidecar(clipOnly(videoFile), { rating: r });
  });
  ipcMain.handle('clip:aiTag', async (_e, videoFile: string) => {
    const file = clipOnly(videoFile);
    const access = await confirmTagging('Tag this clip', 'Send frames');
    return access && !access.signal.aborted ? tagger.tagNow(file, access) : undefined;
  });
  ipcMain.handle('clips:aiTagUntagged', async () => {
    const clipsFolder = paths(settings.rootFolder).clips;
    const list = untagged(library.query({ limit: 100_000 }).items).filter((clip) => isClipFile(clip.videoFile, clipsFolder));
    if (!list.length) return 0;
    const access = await confirmTagging('Tag ' + list.length + ' existing clips', 'Send frames');
    if (!access || access.signal.aborted) return null;
    for (const c of list) tagger.enqueue(c.videoFile, access);
    return list.length;
  });
  ipcMain.handle('ai:tagAuto', async (_e, enabled: unknown) => {
    if (enabled === false) revokeTagConsent();
    else if (enabled === true && !automaticTagging()) {
      const access = await confirmTagging('Automatically tag new clips after each match', 'Allow automatic tagging');
      if (access && !access.signal.aborted) tagConsent.enable({ provider: access.provider, rootFolder: access.rootFolder });
    }
    return automaticTagging();
  });
  ipcMain.handle('clip:show', (_e, videoFile: string) => shell.showItemInFolder(clipOnly(videoFile)));
  /** Moves the clip and its sidecar to the Recycle Bin, so a mistake can be undone there. */
  ipcMain.handle('clip:delete', async (_e, videoFile: string) => {
    const file = clipOnly(videoFile);
    for (const f of [file, sidecarPath(file)]) if (fs.existsSync(f)) await shell.trashItem(f);
    status('Clip moved to the Recycle Bin');
    return true;
  });
  ipcMain.handle('clip:export', async (_e, rawFile: string, withMic: boolean) => {
    const videoFile = clipOnly(rawFile);
    const ff = await anyFfmpeg();
    if (!ff) throw new Error('No ffmpeg found to export with. Reinstall the app or set FFMPEG_PATH.');
    const c = JSON.parse(fs.readFileSync(sidecarPath(videoFile), 'utf8')) as ClipSidecar;
    const out = await exportClip(ff, videoFile, paths(settings.rootFolder).exports, { withMic, hasMicTrack: c.audioTracks.length > 1 });
    shell.showItemInFolder(out);
    return out;
  });
  ipcMain.handle('folder:pick', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'], defaultPath: settings.rootFolder });
    return r.canceled ? undefined : r.filePaths[0];
  });
  ipcMain.handle('folder:open', () => shell.openPath(settings.rootFolder));

  // ---- AI sign-in (Claude Code or Codex, on the user's own account) ----
  ipcMain.handle('ai:status', async () => ({
    provider: settings.aiProvider,
    onboarded: settings.onboarded,
    tagAuto: automaticTagging(),
    claude: await checkStatus('claude'),
    codex: await checkStatus('codex'),
  }));
  ipcMain.handle('ai:install', (_e, provider: AiProvider) => openInstaller(provider));
  ipcMain.handle('ai:login', async (_e, provider: AiProvider) => {
    if (settings.aiProvider === provider) revokeTagConsent();
    const result = await login(provider, s => sendIfOpen(win, 'ai-status', s));
    if (result.loggedIn) {
      revokeTagConsent();
      settings = { ...settings, aiProvider: provider, onboarded: true };
      saveSettings(settings);
    }
    return result;
  });
  ipcMain.handle('ai:use', (_e, provider: AiProvider | 'none') => {
    if (provider !== 'claude' && provider !== 'codex' && provider !== 'none') throw new Error('Unknown AI provider.');
    if (provider !== settings.aiProvider) revokeTagConsent();
    settings = { ...settings, aiProvider: provider, onboarded: true };
    saveSettings(settings);
    return settings;
  });
  ipcMain.handle('ai:logout', async (_e, provider: AiProvider) => {
    if (settings.aiProvider === provider) {
      revokeTagConsent();
      settings = { ...settings, aiProvider: 'none' };
      saveSettings(settings);
    }
    await logout(provider);
    return checkStatus(provider);
  });
  // No generic 'ai:ask' channel: every AI request goes through a feature that checks consent and picks the files itself.
  ipcMain.handle('app:paths', () => paths(settings.rootFolder));
  ipcMain.handle('update:status', () => updater.status);
  ipcMain.handle('update:check', () => updater.check());
  ipcMain.handle('update:install', (_e, force?: unknown) => updater.install(force === true));
  ipcMain.handle('update:cancel', () => updater.cancel());
  community = setupCommunity({
    beta,
    isClipFile: (f) => isClipFile(f, paths(settings.rootFolder).clips),
    allClips: () => library.query({ limit: 100_000 }).items,
    ffmpeg: anyFfmpeg,
    log: (line) => log?.write('community', { line }),
  });
}

function registerHotkey() {
  if (beta && !diagnostics.accepted) return;
  globalShortcut.unregisterAll();
  if (!settings.manualClipHotkey) return;
  const ok = globalShortcut.register(settings.manualClipHotkey, handleManualClip);
  if (!ok) status(`Hotkey ${settings.manualClipHotkey} is taken by another app`);
}

// ---------- boot ----------

overwolf?.disableAnonymousAnalytics();

const PACKAGES_HELP =
  'Overwolf blocked its game-event and recording packages, so kills cannot be detected or recorded. ' +
  'This happens when the app is not signed by Overwolf. Run it from source with your Overwolf dev key ' +
  '(see docs/run-with-overwolf.md), or install a build signed with Overwolf keys.';

function reportPackagesProblem(reason: string) {
  packagesProblem = `${PACKAGES_HELP} (${reason})`;
  if (engine !== 'local') status('Overwolf packages did not load');
  applyEngine();
}

if (overwolf) {
  overwolf.packages.on('ready', (_e, packageName, version) => {
    log?.write('package-ready', { packageName, version });
    readyPackages.add(packageName);
    if (readyPackages.has('gep') && readyPackages.has('recorder') && packagesProblem) {
      packagesProblem = undefined;
      if (importedFromStable.length) status(`First run: copied your ${importedFromStable.map((k) => ({ playerName: 'player name', hudAspect: 'picture aspect', hudScale: 'HUD scale', detectionFps: 'detection rate' } as Record<string, string>)[k] ?? k).join(', ')} from the stable app (read-only)`);
  else status(lastStatus);
    }
    if (packageName === 'gep') setupGep();
    if (packageName === 'recorder') setupRecorder();
    applyEngine();
  });
  overwolf.packages.on('failed-to-initialize', (_e, packageName) => reportPackagesProblem(`"${packageName}" failed to initialize`));
  // When Overwolf rejects the app signature it skips package loading without any event, so watch for silence too.
  setTimeout(() => {
    const missing = ['gep', 'recorder'].filter((p) => !readyPackages.has(p));
    if (missing.length) reportPackagesProblem(`${missing.join(' and ')} not loaded after 60 seconds`);
  }, 60_000);
}

app.whenReady().then(() => {
  // Standalone builds also migrate settings saved by the old Overwolf installer.
  if (!overwolf) settings = { ...settings, engine: 'local' };
  prepareRoot();
  if (!fs.existsSync(paths(settings.rootFolder).settings)) saveSettings({ ...DEFAULT_SETTINGS, ...settings });
  setupIpc();
  shutdownStudio = registerStudio({ getSettings: () => settings, ffmpegPath: () => recorder.ffmpegPath, ai });
  impact = registerImpact({
    ipc: ipcMain,
    clipsFolder: () => paths(settings.rootFolder).clips,
    ffmpeg: anyFfmpeg,
    canRun: () => !quitting && !inMatch && !pending && !clipChecks.size,
    settings: () => settings,
    progress: (p) => sendIfOpen(win, 'impact:progress', p),
    ai,
    confirmAi: () => confirmAiUse('Clip Impact Overview', 'Write an AI overview of this clip', 'Send event times', IMPACT_AI_NOTICE),
  });
  createWindow();
  if (!beta || diagnostics.accepted) { registerHotkey(); setupLocalMode(); applyEngine(); }
  status(lastStatus);
  // Look for a new version shortly after start and every 6 hours. Only checks: installing is your call.
  setTimeout(() => void updater.check(), 15_000);
  setInterval(() => void updater.check(), 6 * 60 * 60_000).unref();
  // A queued update also re-checks now and then, in case the moment the game closed was missed.
  setInterval(() => updater.idle(), 30_000).unref();
});

installGracefulShutdown(app, async () => {
  // The updater must remember whether Marvel Rivals was open before cleanup clears its flags.
  updater.beginShutdown();
  quitting = true;
  stopTagJobs();
  gameRunning = false;
  bufferStarts++;
  captureRecovery.reset();
  globalShortcut.unregisterAll();
  gameWatcher.stop();
  if (stopTimer) clearTimeout(stopTimer);
  status('Closing: finishing saved clips…');
  stopCapture();
  impact?.cancel();
  const results = await Promise.allSettled([detector.shutdown(), recorder.stop(), shutdownStudio?.()]);
  // A clip saved just now may still be under its death-screen check (a trim or a move to the Recycle Bin).
  await Promise.race([Promise.allSettled([...clipChecks]), new Promise((r) => setTimeout(r, 15_000))]);
  for (const result of results) if (result.status === 'rejected') log?.write('shutdown-error', String(result.reason));
  // An update that was waiting for the game or a clip installs now that everything has stopped.
  await updater.onQuit({ sessionEnding });
  log?.flushSync();
}, error => {
  log?.write('shutdown-error', String(error));
  log?.flushSync();
});
app.on('window-all-closed', () => app.quit());
