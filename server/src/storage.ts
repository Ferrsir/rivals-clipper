/** Local-disk object storage with HMAC-signed, expiring URLs. Deleting an object really unlinks the file. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';

export class TooLarge extends Error {}

export class Storage {
  constructor(private root: string, private secret: string) {
    fs.mkdirSync(path.join(root, 'objects'), { recursive: true });
  }

  /** Keys are server-generated ids only; this still refuses anything that is not a plain token. */
  private file(key: string): string {
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(key)) throw new Error('bad storage key');
    return path.join(this.root, 'objects', `${key}.mp4`);
  }

  /** Stream a body to disk, aborting (and removing the partial file) past maxBytes. Returns bytes written. */
  async put(key: string, body: Readable, maxBytes: number): Promise<number> {
    const dest = this.file(key);
    const tmp = `${dest}.${process.pid}.part`;
    const out = fs.createWriteStream(tmp);
    let size = 0;
    try {
      await new Promise<void>((resolve, reject) => {
        body.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) { reject(new TooLarge()); body.destroy(); out.destroy(); return; }
          if (!out.write(chunk)) { body.pause(); out.once('drain', () => body.resume()); }
        });
        body.on('end', () => out.end(() => resolve()));
        body.on('error', reject);
        body.on('aborted', () => reject(new Error('aborted')));
        out.on('error', reject);
      });
      fs.renameSync(tmp, dest);
      return size;
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
  }

  private thumbFile(key: string): string {
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(key)) throw new Error('bad storage key');
    return path.join(this.root, 'objects', `${key}.jpg`);
  }
  thumbPath(key: string): string { return this.thumbFile(key); }
  putThumb(key: string, data: Buffer): void { fs.writeFileSync(this.thumbFile(key), data); }
  hasThumb(key: string): boolean { return fs.existsSync(this.thumbFile(key)); }
  readThumb(key: string): Buffer { return fs.readFileSync(this.thumbFile(key)); }
  deleteThumb(key: string): void { fs.rmSync(this.thumbFile(key), { force: true }); }
  /** Total bytes of all stored clip videos (thumbnails are small and not counted). */
  totalBytes(): number {
    let n = 0;
    const dir = path.join(this.root, 'objects');
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.mp4')) n += fs.statSync(path.join(dir, f)).size;
    return n;
  }

  size(key: string): number | undefined {
    try { return fs.statSync(this.file(key)).size; } catch { return undefined; }
  }
  exists(key: string): boolean { return this.size(key) !== undefined; }
  path(key: string): string { return this.file(key); }
  read(key: string): Buffer { return fs.readFileSync(this.file(key)); }
  open(key: string, range?: { start: number; end: number }) { return fs.createReadStream(this.file(key), range); }
  /** Purge the stored copy. Idempotent. */
  delete(key: string): void { fs.rmSync(this.file(key), { force: true }); }
  /** Remove leftover partial files older than maxAgeMs (crashed uploads). */
  sweepPartials(now: number, maxAgeMs: number): number {
    let n = 0;
    const dir = path.join(this.root, 'objects');
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.part')) continue;
      const p = path.join(dir, f);
      if (now - fs.statSync(p).mtimeMs > maxAgeMs) { fs.rmSync(p, { force: true }); n++; }
    }
    return n;
  }

  sign(method: 'GET' | 'PUT', scope: string, id: string, exp: number): string {
    return crypto.createHmac('sha256', this.secret).update(`${method}\n${scope}\n${id}\n${exp}`).digest('base64url');
  }
  verify(method: 'GET' | 'PUT', scope: string, id: string, exp: number, sig: string, now: number): boolean {
    if (!(exp > now) || typeof sig !== 'string') return false;
    const want = Buffer.from(this.sign(method, scope, id, exp));
    const got = Buffer.from(sig);
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }
}
