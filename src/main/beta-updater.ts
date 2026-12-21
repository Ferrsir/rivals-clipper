// Private-beta in-app updates. Beta installers are age-encrypted workflow artifacts and must never be public
// releases, so a beta build asks the private community server (same signed-in session and allow-list as the
// Community tab) for a manifest {version, sha256, size, notes}, downloads the installer from an authenticated
// endpoint, checks its SHA-256, and only runs it after the person says so. Stable builds keep updater.ts.
//
// Installing reuses the stable updater's verified-launch helper (installerCommand): the installer is hashed again
// after this app has exited and only then started, so a file swapped in the meantime never runs.

import { spawn as nodeSpawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BETA_INSTALLER_NAME, betaInstallerName, compareBetaVersions, isBetaVersion, parseBetaManifest, type BetaManifest } from '../shared/beta-update';
import { busyReason, installerCommand, isInside, type BusyState, type UpdateState } from './updater';

/** What main.ts needs from either updater, so the stable one and this one are interchangeable there. */
export interface UpdaterLike {
  readonly status: UpdateState;
  check(): Promise<UpdateState>;
  install(force?: boolean): Promise<UpdateState>;
  cancel(): UpdateState;
  idle(): Promise<void>;
  beginShutdown(): void;
  onQuit(opts?: { sessionEnding?: boolean }): Promise<boolean>;
}

export interface BetaUpdateState extends UpdateState {
  channel: 'beta';
}

type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal; redirect?: 'error' | 'follow' | 'manual' }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  body: ReadableStream<Uint8Array> | null;
  headers: { get(name: string): string | null };
}>;

export interface BetaUpdaterDeps {
  currentVersion: string;
  downloadDir: string;
  installDir: string;
  libraryFolder: () => string;
  busy: () => BusyState;
  quit: () => void;
  sessionEnding?: () => boolean;
  onChange: (state: BetaUpdateState) => void;
  /** The community server and the signed-in session, or undefined when signed out / no server. */
  session: () => { origin: string; token: string } | undefined;
  pid?: number;
  platform?: NodeJS.Platform;
  fetch?: FetchLike;
  spawn?: (cmd: string, args: string[]) => void | Promise<void>;
  packaged?: boolean;
  log?: (line: string) => void;
}

interface Receipt { version: string; name: string; size: number; sha256: string }

export class BetaUpdater implements UpdaterLike {
  private state: BetaUpdateState;
  private manifest?: BetaManifest;
  private receipt?: Receipt;
  private download?: Promise<void>;
  private pendingStart?: Promise<boolean>;
  private installRequested = false;
  private closingGameRunning?: boolean;
  private requestGeneration = 0;
  private checkSequence = 0;
  /** The person confirmed the install and it is waiting for the game or a clip to finish. */
  private queued = false;

  constructor(private deps: BetaUpdaterDeps) {
    this.state = { channel: 'beta', phase: 'idle', current: deps.currentVersion };
  }

  get status(): BetaUpdateState {
    return { ...this.state };
  }

  private set(patch: Partial<BetaUpdateState>) {
    const before = this.state.phase;
    this.state = { ...this.state, ...patch };
    if (patch.phase && patch.phase !== before) this.note(`beta ${patch.phase}${this.state.latest ? ` ${this.state.latest}` : ''}${patch.message ? `: ${patch.message}` : ''}`);
    this.deps.onChange(this.status);
  }

  private note(line: string) {
    try { this.deps.log?.(line); } catch { /* logging never breaks an update */ }
  }

  private get fetch(): FetchLike {
    return this.deps.fetch ?? (globalThis.fetch as unknown as FetchLike);
  }

  private clearSelection() {
    this.manifest = undefined;
    this.receipt = undefined;
    this.queued = false;
  }

  private fail(message: string): BetaUpdateState {
    this.set({ phase: 'error', message });
    return this.status;
  }

  /** Looks for a newer beta. Never downloads and never installs. */
  async check(): Promise<BetaUpdateState> {
    if (this.pendingStart || ['downloading', 'installing'].includes(this.state.phase)) return this.status;
    const seq = ++this.checkSequence;
    const outdated = () => seq !== this.checkSequence || !!this.pendingStart || !!this.download || this.state.phase === 'installing';
    const keep = this.state.phase === 'ready' || this.state.phase === 'waiting' ? this.state.phase : undefined;
    const session = this.deps.session();
    if (!session) {
      if (!keep) { this.clearSelection(); this.set({ phase: 'up-to-date', checkedAt: Date.now(), latest: undefined, message: 'Sign in to the community to get beta updates.' }); }
      return this.status;
    }
    if (!keep) this.set({ phase: 'checking', message: undefined });
    try {
      const res = await this.fetch(`${session.origin}/v1/beta/manifest`, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${session.token}`, 'User-Agent': 'sixstack-beta-updater' },
        redirect: 'error', signal: AbortSignal.timeout(20_000),
      });
      if (outdated()) return this.status;
      if (res.status === 401 || res.status === 403) {
        if (!keep) { this.clearSelection(); this.set({ phase: 'up-to-date', checkedAt: Date.now(), message: 'Sign in to the community again to get beta updates.' }); }
        return this.status;
      }
      if (!res.ok) throw new Error(`the server answered ${res.status}`);
      const body = (await res.json()) as { manifest?: unknown };
      if (outdated()) return this.status;
      if (body.manifest === null || body.manifest === undefined) {
        this.clearSelection();
        this.set({ phase: 'up-to-date', checkedAt: Date.now(), latest: undefined, message: undefined });
        return this.status;
      }
      const m = parseBetaManifest(body.manifest);
      if (!m) throw new Error('the server sent a beta update description that could not be read');
      if (compareBetaVersions(m.version, this.deps.currentVersion) <= 0) {
        this.clearSelection();
        this.set({ phase: 'up-to-date', latest: m.version, checkedAt: Date.now(), message: undefined });
        return this.status;
      }
      // Installing any other version would leave this app running as a stable build on the stable profile.
      if (!isBetaVersion(m.version)) throw new Error(`the server offered ${m.version}, which is not a SixStack Beta build`);
      // A different installer than the one already downloaded (or queued): start over with the new one.
      if (this.receipt && this.receipt.sha256 !== m.sha256) { this.receipt = undefined; this.queued = false; }
      this.manifest = m;
      this.set({ phase: keep && this.receipt ? keep : 'available', latest: m.version, notes: m.notes, checkedAt: Date.now(), message: undefined, progress: undefined });
    } catch (err) {
      if (keep || outdated()) return this.status;
      this.set({ phase: 'error', checkedAt: Date.now(), message: `Could not check for beta updates: ${(err as Error).message}` });
    }
    return this.status;
  }

  /**
   * The person asked to install. Downloads and verifies the installer, then runs it, waiting for the game or a clip
   * that is being saved unless `force` ("Install now anyway" skips only the game check).
   */
  async install(force = false): Promise<BetaUpdateState> {
    if ((this.deps.platform ?? process.platform) !== 'win32') return this.fail('Updates install on Windows only.');
    if (this.deps.packaged === false) return this.fail('This copy runs from source. Use git pull instead.');
    if (this.closingGameRunning !== undefined || this.deps.sessionEnding?.() || this.pendingStart || this.installRequested || this.state.phase === 'installing') return this.status;
    this.installRequested = true;
    try { return await this.installOnce(force, this.requestGeneration); } finally { this.installRequested = false; }
  }

  private stopped(generation: number) {
    return generation !== this.requestGeneration || this.closingGameRunning !== undefined || !!this.deps.sessionEnding?.();
  }

  private async installOnce(force: boolean, generation: number): Promise<BetaUpdateState> {
    const library = this.deps.libraryFolder();
    if (isInside(library, this.deps.installDir)) return this.fail(`Your clips folder (${library}) is inside the app folder, so the installer could replace it. Move it in Settings first.`);
    if (!this.manifest) {
      await this.check();
      if (!this.manifest) return this.status;
    }
    if (this.stopped(generation)) return this.status;
    const cached = !!this.receipt;
    try { await this.fetchInstaller(); } catch (err) {
      if (this.stopped(generation)) return this.status;
      return this.fail(`Download failed: ${(err as Error).message}`);
    }
    if (this.stopped(generation)) return this.status;
    const busy = this.deps.busy();
    const why = busyReason(force ? { ...busy, gameRunning: false } : busy);
    if (why) {
      this.queued = true;
      this.set({ phase: 'waiting', message: `${why} The update installs by itself when you close the game or this app.` });
      return this.status;
    }
    return this.launch(force, cached);
  }

  private fetchInstaller(): Promise<void> {
    if (this.receipt) return Promise.resolve();
    this.download ??= this.downloadNow().finally(() => { this.download = undefined; });
    return this.download;
  }

  private async downloadNow(): Promise<void> {
    const m = this.manifest!;
    const session = this.deps.session();
    if (!session) throw new Error('you are signed out of the community');
    const name = betaInstallerName(m.version);
    fs.mkdirSync(this.deps.downloadDir, { recursive: true });
    const final = path.join(this.deps.downloadDir, name);
    const part = `${final}.part`;
    this.set({ phase: 'downloading', progress: 0, message: undefined });
    const res = await this.fetch(`${session.origin}/v1/beta/installer?sha256=${m.sha256}`, {
      headers: { Accept: 'application/octet-stream', Authorization: `Bearer ${session.token}`, 'User-Agent': 'sixstack-beta-updater' },
      redirect: 'error', signal: AbortSignal.timeout(30 * 60_000),
    });
    if (res.status === 409) { this.clearSelection(); throw new Error('a different beta was published while you were updating. Check for updates again'); }
    if (res.status === 401 || res.status === 403) throw new Error('sign in to the community again');
    if (!res.ok || !res.body) throw new Error(`the server answered ${res.status}`);
    const advertised = Number(res.headers.get('content-length'));
    if (Number.isFinite(advertised) && advertised > 0 && advertised !== m.size) throw new Error('the server is sending a different file than it described');
    const hash = createHash('sha256');
    const out = fs.createWriteStream(part);
    // A write error (disk full, file locked) arrives as an event, not a throw: turn it into a rejection, also while waiting on backpressure.
    const failed = new Promise<never>((_, reject) => out.once('error', reject));
    failed.catch(() => undefined);
    let got = 0;
    let lastPct = -1;
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
        if (got > m.size) throw new Error('the file is larger than the server said');
        hash.update(value);
        if (!out.write(value)) await Promise.race([new Promise<void>((r) => out.once('drain', () => r())), failed]);
        const pct = Math.floor((got / m.size) * 100);
        if (pct !== lastPct) { lastPct = pct; this.set({ progress: got / m.size }); }
      }
      await Promise.race([new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve()))), failed]);
    } catch (err) {
      out.destroy();
      fs.rmSync(part, { force: true });
      throw err;
    }
    if (got !== m.size) { fs.rmSync(part, { force: true }); throw new Error(`got ${got} bytes, expected ${m.size}`); }
    if (hash.digest('hex') !== m.sha256) { fs.rmSync(part, { force: true }); throw new Error('the file does not match its SHA-256 checksum, so it was not kept'); }
    fs.rmSync(final, { force: true });
    fs.renameSync(part, final);
    this.receipt = { version: m.version, name, size: got, sha256: m.sha256 };
    this.set({ phase: 'ready', progress: 1 });
  }

  /** Call before shutdown clears game state. */
  beginShutdown(): void {
    this.closingGameRunning ??= this.deps.busy().gameRunning;
  }

  /** A confirmed install that was waiting may run once the app has fully stopped, provided the game was already closed. */
  async onQuit(opts: { sessionEnding?: boolean } = {}): Promise<boolean> {
    this.beginShutdown();
    if (this.pendingStart) await this.pendingStart;
    if (!this.queued) return false;
    if (opts.sessionEnding || this.deps.sessionEnding?.() || this.closingGameRunning) {
      this.note('app closing with a beta install queued; not installing during Windows shutdown or while the game was open');
      return false;
    }
    return this.attemptStart(false, true);
  }

  /** Called when the game closes or a clip finishes saving: runs a confirmed, queued install if it is now safe. */
  async idle(): Promise<void> {
    if (this.closingGameRunning !== undefined || this.deps.sessionEnding?.() || !this.queued || busyReason(this.deps.busy())) return;
    await this.launch(false, true);
  }

  cancel(): BetaUpdateState {
    if (this.state.phase === 'installing') return this.status;
    this.requestGeneration++;
    this.queued = false;
    if (this.state.phase === 'waiting') this.set({ phase: 'ready', message: undefined });
    return this.status;
  }

  private attemptStart(force: boolean, fromQuit: boolean): Promise<boolean> {
    if (this.pendingStart || this.state.phase === 'installing') return Promise.resolve(false);
    const generation = this.requestGeneration;
    this.pendingStart = this.start(force, fromQuit, generation).finally(() => { this.pendingStart = undefined; });
    return this.pendingStart;
  }

  private async start(force: boolean, fromQuit: boolean, generation: number): Promise<boolean> {
    const stale = () => generation !== this.requestGeneration || !!this.deps.sessionEnding?.() ||
      (fromQuit ? this.closingGameRunning !== false : this.closingGameRunning !== undefined);
    const run = this.deps.spawn ?? ((cmd: string, args: string[]) => new Promise<void>((resolve, reject) => {
      const child = nodeSpawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.once('spawn', () => { child.unref(); resolve(); });
      child.once('error', reject);
    }));
    try {
      if (stale()) return false;
      const r = this.receipt;
      if (!r || !BETA_INSTALLER_NAME.test(r.name) || r.name !== betaInstallerName(r.version)) throw new Error('Missing installer receipt. Check for updates again.');
      const dir = path.resolve(this.deps.downloadDir);
      const setup = path.resolve(dir, r.name);
      if (path.dirname(setup) !== dir || (await fs.promises.lstat(dir)).isSymbolicLink() || !(await fs.promises.lstat(setup)).isFile()) throw new Error('Unexpected cached installer location or type.');
      const file = await fs.promises.open(setup, 'r');
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size !== r.size) throw new Error('Cached installer size changed.');
        const hash = createHash('sha256');
        for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
        if (hash.digest('hex') !== r.sha256) throw new Error('Cached installer checksum changed.');
      } finally { await file.close(); }
      if (stale()) return false;
      if (isInside(this.deps.libraryFolder(), this.deps.installDir)) {
        this.queued = false;
        this.fail(`Your clips folder (${this.deps.libraryFolder()}) is inside the app folder, so the installer could replace it. Move it in Settings first.`);
        return false;
      }
      const busy = this.deps.busy();
      const why = busyReason(force ? { ...busy, gameRunning: false } : busy);
      if (why) {
        this.queued = true;
        this.set({ phase: 'waiting', message: why });
        return false;
      }
      const script = installerCommand(this.deps.pid ?? process.pid, setup, r.sha256, r.size, BETA_INSTALLER_NAME);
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

  private async launch(force: boolean, _cached: boolean): Promise<BetaUpdateState> {
    if (!(await this.attemptStart(force, false))) return this.status;
    if (this.closingGameRunning !== undefined) return this.status;
    this.set({ phase: 'installing', message: 'Closing to install. The app reopens by itself in about a minute.' });
    this.deps.quit();
    return this.status;
  }
}
