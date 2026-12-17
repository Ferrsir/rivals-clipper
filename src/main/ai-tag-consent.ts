// Automatic tagging consent is local to this app profile, provider and library.
import fs from 'node:fs';
import path from 'node:path';
import type { AiProvider } from './ai-auth';
import { writeFileAtomic } from './settings';

export interface TagConsentScope {
  provider: AiProvider;
  rootFolder: string;
}

const NOTICE_VERSION = 1;

export class AiTagConsent {
  private grant?: TagConsentScope;

  constructor(private file: string) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data?.version === NOTICE_VERSION && (data.provider === 'claude' || data.provider === 'codex') &&
          typeof data.rootFolder === 'string' && data.rootFolder.trim()) {
        this.grant = { provider: data.provider, rootFolder: data.rootFolder };
      }
    } catch { /* Unknown, missing or unreadable consent means off. */ }
  }

  allows(scope: TagConsentScope): boolean {
    return this.grant?.provider === scope.provider && this.grant.rootFolder === scope.rootFolder;
  }

  enable(scope: TagConsentScope): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileAtomic(this.file, JSON.stringify({ version: NOTICE_VERSION, ...scope }));
    this.grant = { ...scope };
  }

  revoke(): void {
    this.grant = undefined; // Fail closed in memory even if writing the durable opt-out fails.
    try { fs.unlinkSync(this.file); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
  }
}

export const TAG_DATA_NOTICE = 'AI tagging sends up to four still images from each clip, plus the detected hero, kill count, victim heroes, map, mode, ultimate use and existing tags. The images can show player names or chat visible on screen. It does not send the full video or its audio.';
