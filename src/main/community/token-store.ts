/** Holds the community session token. Encrypted with the OS (Electron safeStorage) when available, else memory only. */
import fs from 'node:fs';
import path from 'node:path';

export interface TokenCrypto { available(): boolean; encrypt(s: string): Buffer; decrypt(b: Buffer): string }

export class TokenStore {
  private token: string | undefined;
  constructor(private file: string, private crypto: TokenCrypto) {
    try { if (crypto.available() && fs.existsSync(file)) this.token = crypto.decrypt(fs.readFileSync(file)) || undefined; } catch { this.token = undefined; }
  }
  get(): string | undefined { return this.token; }
  set(token: string): void {
    this.token = token;
    try {
      if (!this.crypto.available()) return; // never write a token in plain text
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, this.crypto.encrypt(token));
    } catch { /* memory-only */ }
  }
  clear(): void { this.token = undefined; fs.rmSync(this.file, { force: true }); }
}
