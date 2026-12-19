// In-app updates: checks the latest GitHub release, downloads its Setup .exe and installs it silently.
// Clips, settings and the Library live in the library folder (F:\RivalsClips by default), which the
// installer never touches. The install only starts when nothing is being recorded or saved, and after
// this app has fully closed, so a clip that is still being written always finishes first.

import { spawn as nodeSpawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const RELEASES_API = 'https://api.github.com/repos/Ferrsir/rivals-clipper/releases/latest';
export const INSTALLER_NAME = /^RivalsClipper-Setup-(\d+\.\d+\.\d+)\.exe$/i;

export interface ReleaseAsset {
  name: string;
  size: number;
  browser_download_url: string;
  /** GitHub's own checksum of the upload, "sha256:<hex>". An installer without a valid digest must not be downloaded. */
  digest?: string | null;
}
export interface Release {
  tag_name: string;
  name?: string | null;
  html_url?: string;
  body?: string | null;
  draft?: boolean;
  prerelease?: boolean;
  assets: ReleaseAsset[];
}

export type UpdatePhase = 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready' | 'waiting' | 'installing' | 'error';

export interface UpdateState {
  phase: UpdatePhase;
  current: string;
  latest?: string;
  notes?: string;
  releaseUrl?: string;
  /** 0..1 while downloading. */
  progress?: number;
  /** Why the install is waiting (recording) or why something failed. */
  message?: string;
  checkedAt?: number;
}

/** Numeric compare of "x.y.z" (a leading "v" is fine). Positive when a is newer. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.trim().replace(/^v/i, '').split(/[.-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
  const pa = parts(a), pb = parts(b);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** The Windows installer attached to a release, if it has one. */
export function pickInstaller(release: Release): ReleaseAsset | undefined {
  return release.assets.find((a) => INSTALLER_NAME.test(a.name));
}

/** Lexical Windows containment: equal is inside; a different drive/share is outside.
 * This does not resolve junctions, aliases, or other references to the same storage. */
export function isInside(child: string, parent: string): boolean {
  if (!child || !parent) return false;
  const rel = path.win32.relative(parent.toLowerCase(), child.toLowerCase());
  // Only a whole parent segment escapes. A literal folder such as "..Store" does not.
  return rel !== '..' && !rel.startsWith(`..${path.win32.sep}`) && !path.win32.isAbsolute(rel);
}

export interface BusyState {
  /** Marvel Rivals is open, so the replay buffer is (or is about to be) recording. */
  gameRunning: boolean;
  /** A clip is being captured, saved or checked. */
  clipping: boolean;
}

/** Why installing now would interrupt something, or undefined when it is safe. */
export function busyReason(s: BusyState): string | undefined {
  if (s.clipping) return 'A clip is still being saved.';
  if (s.gameRunning) return 'Marvel Rivals is open, so the replay buffer is recording.';
  return undefined;
}

/** Issued in memory only, after bytes from the selected release pass its SHA-256 check. */
interface InstallerReceipt {
  tag: string;
  name: string;
  url: string;
  advertisedSize: number;
  size: number;
  sha256: string;
}

function digestOf(asset: ReleaseAsset): string | undefined {
  const d = asset.digest;
  return typeof d === 'string' && d.length === 71 && /^sha256:[0-9a-f]{64}$/i.test(d)
    ? d.slice(7).toLowerCase() : undefined;
}

function matchesRelease(r: InstallerReceipt, release?: Release, asset?: ReleaseAsset): boolean {
  return !!release && !!asset && r.tag === release.tag_name && r.name === asset.name &&
    r.url === asset.browser_download_url && r.advertisedSize === asset.size && r.sha256 === digestOf(asset);
}

/**
 * The parent checks the cache before quitting. The helper repeats the check AFTER exit and keeps
 * a read handle denying writes/deletes through Start-Process on Windows. A checksum binds the file
 * to the release metadata; this is not Authenticode or proof of the publisher's identity.
 */
export function installerCommand(pid: number, setupPath: string, sha256: string, size: number, installerName: RegExp = INSTALLER_NAME): string {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(size) || size <= 0 ||
      sha256.length !== 64 || !/^[0-9a-f]{64}$/.test(sha256) ||
      !installerName.test(path.win32.basename(setupPath))) throw new Error('Invalid installer receipt');
  // Data, not shell source: quoted/special characters in a Windows user profile are preserved.
  const encodedPath = Buffer.from(setupPath, 'utf8').toString('base64');
  return [
    "$ErrorActionPreference = 'Stop';",
    `$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedPath}'));`,
    `$app = Get-Process -Id ${pid} -ErrorAction SilentlyContinue;`,
    'if ($app -and !$app.WaitForExit(180000)) { exit 1 };',
    'if (([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) -or',
    '([IO.File]::GetAttributes([IO.Path]::GetDirectoryName($p)) -band [IO.FileAttributes]::ReparsePoint)) { exit 1 };',
    '$f = [IO.File]::Open($p, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read);',
    'try {',
    `if ($f.Length -ne ${size}) { exit 1 };`,
    '$h = [Security.Cryptography.SHA256]::Create();',
    "try { $actual = [BitConverter]::ToString($h.ComputeHash($f)).Replace('-', '') } finally { $h.Dispose() };",
    `if ($actual -ine '${sha256}') { exit 1 };`,
    "Start-Process -FilePath $p -ArgumentList '/S','--updated','--force-run' -ErrorAction Stop",
    '} finally { $f.Dispose() }',
  ].join(' ');
}

type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  body: ReadableStream<Uint8Array> | null;
  headers: { get(name: string): string | null };
}>;

export interface UpdaterDeps {
  currentVersion: string;
  /** Where downloads go (a temp folder). */
  downloadDir: string;
  /** The folder the app runs from. The library must not be inside it. */
  installDir: string;
  libraryFolder: () => string;
  busy: () => BusyState;
  /** Closes the app the normal way (clips finish saving first). */
  quit: () => void;
  /** True when Windows logoff or shutdown has begun, sampled again before helper dispatch. */
  sessionEnding?: () => boolean;
  onChange: (state: UpdateState) => void;
  pid?: number;
  platform?: NodeJS.Platform;
  fetch?: FetchLike;
  /** Starts a detached process. May return a promise that rejects when it couldn't start. */
  spawn?: (cmd: string, args: string[]) => void | Promise<void>;
  /** Packaged build? Running from source can't update itself. */
  packaged?: boolean;
  /** One line per step (check, download, wait, launch), so a stuck update can be explained. */
  log?: (line: string) => void;
}

export class Updater {
  private state: UpdateState;
  private release?: Release;
  private asset?: ReleaseAsset;
  private receipt?: InstallerReceipt;
  private pendingStart?: Promise<boolean>;
  private closingGameRunning?: boolean;
  private requestGeneration = 0;
  private installRequested = false;
  private checkSequence = 0;
  private download?: Promise<void>;
  /** Install was asked for while recording: do it once the game closes. */
  private queued = false;

  constructor(private deps: UpdaterDeps) {
    this.state = { phase: 'idle', current: deps.currentVersion };
  }

  get status(): UpdateState {
    return { ...this.state };
  }

  private set(patch: Partial<UpdateState>) {
    const before = this.state.phase;
    this.state = { ...this.state, ...patch };
    const withVersion = ['available', 'downloading', 'ready', 'waiting', 'installing'].includes(this.state.phase);
    if (patch.phase && patch.phase !== before) this.note(`${patch.phase}${withVersion && this.state.latest ? ` ${this.state.latest}` : ''}${patch.message ? `: ${patch.message}` : ''}`);
    this.deps.onChange(this.status);
  }

  private note(line: string) {
    try {
      this.deps.log?.(line);
    } catch {
      /* logging never breaks an update */
    }
  }

  private get fetch(): FetchLike {
    return this.deps.fetch ?? (globalThis.fetch as unknown as FetchLike);
  }

  async check(): Promise<UpdateState> {
    if (this.pendingStart || ['downloading', 'installing'].includes(this.state.phase)) return this.status;
    const seq = ++this.checkSequence;
    const outdated = () => seq !== this.checkSequence || this.pendingStart || !!this.download || this.state.phase === 'installing';
    const keep = this.state.phase === 'ready' || this.state.phase === 'waiting' ? this.state.phase : undefined;
    if (!keep) this.set({ phase: 'checking', message: undefined });
    try {
      const res = await this.fetch(RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'rivals-clipper-updater' },
        signal: AbortSignal.timeout(20_000),
      });
      if (outdated()) return this.status;
      if (res.status === 404) {
        this.clearSelection();
        this.set({ phase: 'up-to-date', checkedAt: Date.now(), message: 'No releases have been published yet.' });
        return this.status;
      }
      if (!res.ok) throw new Error(`GitHub answered ${res.status}${res.status === 403 ? ' (too many checks, try again in an hour)' : ''}`);
      const release = (await res.json()) as Release;
      // A download started while this check was out: leave it alone, the next check picks up anything newer.
      if (outdated()) return this.status;
      const asset = pickInstaller(release);
      const latest = release.tag_name.replace(/^v/i, '');
      const newer = compareVersions(latest, this.deps.currentVersion) > 0;
      if (!newer || release.draft || release.prerelease) {
        this.clearSelection();
        this.set({ phase: 'up-to-date', latest, checkedAt: Date.now(), message: undefined });
        return this.status;
      }
      if (!asset || INSTALLER_NAME.exec(asset.name)?.[1] !== latest || !digestOf(asset)) {
        this.clearSelection();
        this.set({ phase: 'error', checkedAt: Date.now(), message: `Version ${latest} has no matching Windows installer with a valid SHA-256 checksum.` });
        return this.status;
      }
      if (this.receipt && !matchesRelease(this.receipt, release, asset)) {
        // A newer version replaced the one that was downloaded (and maybe queued): start over with it.
        this.receipt = undefined;
        this.queued = false;
      }
      this.release = release;
      this.asset = asset;
      this.set({
        phase: keep && this.receipt ? keep : 'available',
        latest,
        notes: (release.body ?? '').slice(0, 2000),
        releaseUrl: release.html_url,
        checkedAt: Date.now(),
        message: undefined,
      });
    } catch (err) {
      if (keep || outdated()) return this.status;
      this.set({ phase: 'error', checkedAt: Date.now(), message: `Could not check for updates: ${(err as Error).message}` });
    }
    return this.status;
  }

  private clearSelection(): void {
    this.receipt = undefined;
    this.release = undefined;
    this.asset = undefined;
    this.queued = false;
  }

  /**
   * Download (if needed) and install. Waits for the game to close when it is recording, unless `force`
   * ("Install now anyway": the app thinks the game is open but you know it isn't).
   */
  async install(force = false): Promise<UpdateState> {
    if ((this.deps.platform ?? process.platform) !== 'win32') return this.fail('Updates install on Windows only.');
    if (this.deps.packaged === false) return this.fail('This copy runs from source. Use git pull instead.');
    if (this.closingGameRunning !== undefined || this.deps.sessionEnding?.() ||
        this.pendingStart || this.installRequested || this.state.phase === 'installing') return this.status;
    this.installRequested = true;
    try { return await this.installOnce(force, this.requestGeneration); } finally { this.installRequested = false; }
  }

  private async installOnce(force: boolean, generation: number): Promise<UpdateState> {
    const library = this.deps.libraryFolder();
    if (isInside(library, this.deps.installDir)) {
      return this.fail(`Your clips folder (${library}) is inside the app folder, so the installer could replace it. Move it in Settings first.`);
    }
    if (!this.asset) {
      await this.check();
      if (!this.asset) return this.status;
    }
    if (generation !== this.requestGeneration || this.closingGameRunning !== undefined || this.deps.sessionEnding?.()) return this.status;
    const cached = !!this.receipt;
    try {
      await this.fetchInstaller();
    } catch (err) {
      if (generation !== this.requestGeneration || this.closingGameRunning !== undefined || this.deps.sessionEnding?.()) return this.status;
      return this.fail(`Download failed: ${(err as Error).message}`);
    }
    if (generation !== this.requestGeneration || this.closingGameRunning !== undefined || this.deps.sessionEnding?.()) return this.status;
    // "Install now anyway" overrides only the game check (it can be wrong); a clip still saving always waits.
    const busy = this.deps.busy();
    const why = busyReason(force ? { ...busy, gameRunning: false } : busy);
    if (why) {
      this.queued = true;
      this.set({ phase: 'waiting', message: `${why} The update installs by itself when you close the game or this app.` });
      return this.status;
    }
    if (force && busy.gameRunning) this.note('installing now (asked to install anyway while the game looked open)');
    return this.launch(force, cached);
  }

  /** Call before shutdown clears game state or stops the process watcher. */
  beginShutdown(): void {
    this.closingGameRunning ??= this.deps.busy().gameRunning;
  }

  /**
   * A queued install may run after graceful cleanup, provided the game was already closed.
   * Returns true when the verifying helper was scheduled; it doesn't close the app again.
   */
  async onQuit(opts: { sessionEnding?: boolean } = {}): Promise<boolean> {
    this.beginShutdown();
    if (this.pendingStart) await this.pendingStart;
    if (!this.queued) return false;
    // Read the live Windows signal too: logoff may start while another check is in flight.
    if (opts.sessionEnding || this.deps.sessionEnding?.() || this.closingGameRunning) {
      this.note('app closing with an install queued; not installing during Windows shutdown or while the game was open');
      return false;
    }
    return this.attemptStart(false, true, true);
  }

  /** Called when the game closes or a clip finishes saving: runs a queued install if it is now safe. */
  async idle(): Promise<void> {
    if (this.closingGameRunning !== undefined || this.deps.sessionEnding?.() ||
        !this.queued || busyReason(this.deps.busy())) return;
    await this.launch(false, true);
  }

  /** Forget a queued install, including an attempt that's still checking metadata or the cached bytes. */
  cancel(): UpdateState {
    if (this.state.phase === 'installing') return this.status; // helper dispatch has already committed.
    this.requestGeneration++;
    this.queued = false;
    if (this.state.phase === 'waiting') this.set({ phase: 'ready', message: undefined });
    return this.status;
  }

  private fail(message: string): UpdateState {
    this.set({ phase: 'error', message });
    return this.status;
  }

  private async fetchInstaller(): Promise<void> {
    if (this.receipt) return; // start() checks the actual file; existence alone never authorizes a launch.
    this.download ??= this.downloadNow().finally(() => { this.download = undefined; });
    return this.download;
  }

  private async downloadNow(): Promise<void> {
    const asset = this.asset!;
    const tag = this.release!.tag_name;
    // The API may omit digest on older releases. A size match is not an integrity check.
    const want = digestOf(asset);
    if (!want || INSTALLER_NAME.exec(asset.name)?.[1] !== tag.replace(/^v/i, '')) {
      throw new Error('this release has no valid SHA-256 checksum; update not downloaded');
    }
    fs.mkdirSync(this.deps.downloadDir, { recursive: true });
    const final = path.join(this.deps.downloadDir, asset.name);
    const part = `${final}.part`;
    this.set({ phase: 'downloading', progress: 0, message: undefined });
    const res = await this.fetch(asset.browser_download_url, {
      headers: { 'User-Agent': 'rivals-clipper-updater', Accept: 'application/octet-stream' },
      signal: AbortSignal.timeout(15 * 60_000),
    });
    if (!res.ok || !res.body) throw new Error(`GitHub answered ${res.status}`);
    const total = asset.size || Number(res.headers.get('content-length')) || 0;
    const hash = createHash('sha256');
    const out = fs.createWriteStream(part);
    let got = 0;
    let lastPct = -1;
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        hash.update(value);
        got += value.length;
        if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()));
        const pct = total ? Math.floor((got / total) * 100) : 0;
        if (pct !== lastPct) {
          lastPct = pct;
          this.set({ progress: total ? got / total : undefined });
        }
      }
      await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
    } catch (err) {
      out.destroy();
      fs.rmSync(part, { force: true });
      throw err;
    }
    if (asset.size && got !== asset.size) {
      fs.rmSync(part, { force: true });
      throw new Error(`got ${got} bytes, expected ${asset.size}`);
    }
    if (hash.digest('hex') !== want) {
      fs.rmSync(part, { force: true });
      throw new Error('the file does not match GitHub\'s checksum');
    }
    fs.rmSync(final, { force: true });
    fs.renameSync(part, final);
    this.receipt = { tag, name: asset.name, url: asset.browser_download_url, advertisedSize: asset.size, size: got, sha256: want };
    this.set({ phase: 'ready', progress: 1 });
  }

  /**
   * Starts the PowerShell that waits for this app to exit and then runs the installer. Resolves once it has
   * really started: a spawn failure arrives as a later 'error' event, and the app must not quit on one.
   */
  private attemptStart(force: boolean, cached: boolean, fromQuit: boolean): Promise<boolean> {
    if (this.pendingStart || this.state.phase === 'installing') return Promise.resolve(false);
    const generation = this.requestGeneration;
    this.pendingStart = this.start(force, cached, fromQuit, generation).finally(() => { this.pendingStart = undefined; });
    return this.pendingStart;
  }

  private async start(force: boolean, cached: boolean, fromQuit: boolean, generation: number): Promise<boolean> {
    const stale = () => generation !== this.requestGeneration || !!this.deps.sessionEnding?.() ||
      (fromQuit ? this.closingGameRunning !== false : this.closingGameRunning !== undefined);
    const run = this.deps.spawn ?? ((cmd: string, args: string[]) => new Promise<void>((resolve, reject) => {
      const child = nodeSpawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
      child.once('error', reject);
    }));
    try {
      if (stale()) return false;
      const r = this.receipt;
      if (!r || !matchesRelease(r, this.release, this.asset)) throw new Error('Missing or outdated installer receipt. Check for updates again.');
      if (cached) {
        // Queues can outlive six-hour release checks. A removed/replaced release, unavailable
        // metadata, or expired request must not silently install the last cached choice.
        const res = await this.fetch(RELEASES_API, {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'rivals-clipper-updater', 'Cache-Control': 'no-cache' },
          signal: AbortSignal.timeout(8_000),
        });
        if (!res.ok) throw new Error(`Could not confirm the current release (GitHub ${res.status}). Check for updates again.`);
        const current = await res.json() as Release;
        if (stale()) return false;
        if (current.draft || current.prerelease || !matchesRelease(r, current, pickInstaller(current))) {
          throw new Error('The cached release changed. Check for updates again.');
        }
      }
      const dir = path.resolve(this.deps.downloadDir);
      const setup = path.resolve(dir, r.name);
      if (path.dirname(setup) !== dir || !INSTALLER_NAME.test(r.name) ||
          (await fs.promises.lstat(dir)).isSymbolicLink() || !(await fs.promises.lstat(setup)).isFile()) {
        throw new Error('Unexpected cached installer location or type.');
      }
      const file = await fs.promises.open(setup, 'r');
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size !== r.size) throw new Error('Cached installer size changed.');
        const hash = createHash('sha256');
        for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
        if (hash.digest('hex') !== r.sha256) throw new Error('Cached installer checksum changed.');
      } finally { await file.close(); }
      if (stale()) return false;
      const library = this.deps.libraryFolder();
      if (isInside(library, this.deps.installDir)) {
        this.queued = false;
        this.fail(`Your clips folder (${library}) is inside the app folder, so the installer could replace it. Move it in Settings first.`);
        return false;
      }
      // Recording may have resumed while hashing. Never interrupt a clip that is being saved.
      const busy = this.deps.busy();
      const why = busyReason(force ? { ...busy, gameRunning: false } : busy);
      if (why) {
        this.queued = true;
        this.set({ phase: 'waiting', message: why });
        return false;
      }
      if (!matchesRelease(r, this.release, this.asset)) throw new Error('Installer receipt changed.');
      const script = installerCommand(this.deps.pid ?? process.pid, setup, r.sha256, r.size);
      // Do not resolve a helper executable using the current directory or PATH.
      const root = process.env.SystemRoot || 'C:\\Windows';
      if (!/^[A-Za-z]:[\\/]/.test(root)) throw new Error('Windows system folder is unavailable.');
      const powershell = path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      if (stale()) return false;
      this.queued = false;
      this.set({ phase: 'installing', message: 'Preparing the verified installer…' });
      await run(powershell, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]);
      this.note(`started installer verifier for ${r.name}`);
      return true;
    } catch (err) {
      if (this.state.phase !== 'installing' && stale()) return false;
      this.clearSelection();
      this.fail(`Could not start the installer: ${(err as Error).message}`);
      return false;
    }
  }

  private async launch(force: boolean, cached: boolean): Promise<UpdateState> {
    if (!(await this.attemptStart(force, cached, false))) return this.status;
    if (this.closingGameRunning !== undefined) return this.status;
    this.set({ phase: 'installing', message: 'Closing to install. The app reopens by itself in about a minute.' });
    this.deps.quit();
    return this.status;
  }
}
