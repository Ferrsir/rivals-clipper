/**
 * Private-beta installer distribution. The GitHub repo is public, so a beta installer must never become a public
 * release: the owner publishes it here and signed-in, allow-listed testers download it with their community session.
 *
 *   GET /v1/beta/manifest   (signed in)  -> { manifest: { version, sha256, size, notes, publishedAt } | null }
 *   GET /v1/beta/installer?sha256=<hex>  (signed in) -> the installer bytes, only while that hash is the current one
 *
 * There is deliberately no HTTP upload: publishing is the owner running `publish-beta.js` on the server host (see
 * docs/community/beta-updates.md), so only someone with access to the data directory can change what testers get.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { betaInstallerName, BETA_VERSION, MAX_BETA_INSTALLER_BYTES, MAX_BETA_NOTES, compareBetaVersions, isBetaVersion, parseBetaManifest, type BetaManifest } from '../../src/shared/beta-update';
import { ApiError, type AppCtx } from './kit';

export class BetaUpdateStore {
  readonly dir: string;
  constructor(dataDir: string, private now: () => number = Date.now) { this.dir = path.join(dataDir, 'beta-updates'); }

  private get manifestFile() { return path.join(this.dir, 'manifest.json'); }
  installerFile(sha256: string): string {
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('bad hash');
    return path.join(this.dir, `installer-${sha256}.exe`);
  }

  /** The published manifest, only if its installer is really on disk at the advertised size. */
  current(): BetaManifest | undefined {
    try {
      const m = parseBetaManifest(JSON.parse(fs.readFileSync(this.manifestFile, 'utf8')));
      if (!m) return undefined;
      return fs.statSync(this.installerFile(m.sha256)).size === m.size ? m : undefined;
    } catch { return undefined; }
  }

  /** Publish a local installer file. Computes the hash and size itself; nothing about the file is taken on trust. */
  async publishFile(file: string, o: { version: string; notes?: string; allowOlder?: boolean }): Promise<BetaManifest> {
    if (!BETA_VERSION.test(o.version)) throw new Error(`"${o.version}" is not a version like 0.5.2-beta.6.`);
    if (!isBetaVersion(o.version)) throw new Error(`${o.version} is not a SixStack Beta version (0.5.2-beta.N), so the installed app would not run as the beta.`);
    const notes = (o.notes ?? '').trim();
    if (notes.length > MAX_BETA_NOTES) throw new Error(`Notes are limited to ${MAX_BETA_NOTES} characters.`);
    const st = fs.statSync(file);
    if (!st.isFile()) throw new Error(`${file} is not a file.`);
    if (st.size < 1024 * 1024) throw new Error('That file is too small to be the installer (under 1 MB).');
    if (st.size > MAX_BETA_INSTALLER_BYTES) throw new Error('That file is larger than 1 GB.');
    const head = Buffer.alloc(2);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, head, 0, 2, 0); } finally { fs.closeSync(fd); }
    if (head.toString('latin1') !== 'MZ') throw new Error('That is not a Windows executable (no MZ header). Decrypt the beta artifact first.');
    const prior = this.current();
    if (prior && !o.allowOlder && compareBetaVersions(o.version, prior.version) <= 0) {
      throw new Error(`Version ${o.version} is not newer than the published ${prior.version}. Pass --allow-older to roll back on purpose.`);
    }
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = path.join(this.dir, `incoming-${process.pid}-${crypto.randomBytes(4).toString('hex')}.part`);
    const hash = crypto.createHash('sha256');
    let size = 0;
    try {
      await new Promise<void>((resolve, reject) => {
        const input = fs.createReadStream(file);
        const out = fs.createWriteStream(tmp, { mode: 0o640 });
        input.on('data', (c) => { hash.update(c); size += (c as Buffer).length; });
        input.on('error', reject); out.on('error', reject); out.on('finish', resolve);
        input.pipe(out);
      });
      if (size !== st.size) throw new Error('The file changed while it was being copied. Try again.');
      const sha256 = hash.digest('hex');
      fs.renameSync(tmp, this.installerFile(sha256));
      const manifest: BetaManifest = { version: o.version, sha256, size, notes, publishedAt: this.now() };
      const next = `${this.manifestFile}.${process.pid}.tmp`;
      fs.writeFileSync(next, JSON.stringify(manifest, null, 2), { mode: 0o640 });
      fs.renameSync(next, this.manifestFile); // testers see the new version only once its installer is in place
      for (const f of fs.readdirSync(this.dir)) if (/^installer-[0-9a-f]{64}\.exe$/.test(f) && f !== `installer-${sha256}.exe`) fs.rmSync(path.join(this.dir, f), { force: true });
      return manifest;
    } finally { fs.rmSync(tmp, { force: true }); }
  }

  /** Stop offering any beta update. */
  unpublish(): void {
    fs.rmSync(this.manifestFile, { force: true });
    if (fs.existsSync(this.dir)) for (const f of fs.readdirSync(this.dir)) if (/^installer-[0-9a-f]{64}\.exe$/.test(f)) fs.rmSync(path.join(this.dir, f), { force: true });
  }
}

export function registerBetaUpdates(c: AppCtx, store = new BetaUpdateStore(c.config.dataDir, c.now)) {
  c.add('GET', '/v1/beta/manifest', 'user', () => {
    const m = store.current();
    return { manifest: m ? { version: m.version, sha256: m.sha256, size: m.size, notes: m.notes, publishedAt: m.publishedAt } : null };
  });

  c.add('GET', '/v1/beta/installer', 'user', (ctx) => {
    c.limit(`beta-installer:${ctx.account!.id}`, 10, 60 * 60_000);
    const want = ctx.url.searchParams.get('sha256') ?? '';
    const m = store.current();
    if (!m) throw new ApiError(404, 'no_beta_update', 'No beta update is published.');
    // The client asks for the exact bytes it was told about; a newer publish in between is a clean "check again", not a surprise file.
    if (want !== m.sha256) throw new ApiError(409, 'beta_update_changed', 'A different beta was published. Check for updates again.');
    const stream = fs.createReadStream(store.installerFile(m.sha256));
    ctx.res.writeHead(200, {
      'content-type': 'application/octet-stream', 'content-length': String(m.size), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      'content-disposition': `attachment; filename="${betaInstallerName(m.version)}"`,
    });
    stream.on('error', () => ctx.res.destroy());
    ctx.res.on('close', () => stream.destroy());
    stream.pipe(ctx.res);
  });
}
