import fs from 'node:fs';
import path from 'node:path';

export const isBetaVersion = (version: string) => /^0\.5\.2-beta\.\d+$/.test(version);
export function redact(text: string, home: string): string {
  // Windows profile paths appear with either slash (stack traces use file:///C:/Users/<name>/...).
  return text.split(home).join('[HOME]').replace(/[A-Z]:[\\/]+Users[\\/]+[^\\/\s]+|\/home\/[^/\s]+|\/Users\/[^/\s]+/gi, '[HOME]')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[EMAIL]')
    .replace(/\b(?:Bearer\s+\S+|(?:sk-|gh[pousr]_|github_pat_)[\w-]+)\b/gi, '[REDACTED]')
    .replace(/\b(token|password|secret|authorization|api[_-]?key)\b["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1=[REDACTED]');
}
// Store-only ZIP: no external archiver, executable, or network access.
export function zip(files: Record<string, Buffer>): Buffer {
  const chunks: Buffer[] = [], directory: Buffer[] = []; let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const filename = Buffer.from(name); let crc = 0xffffffff;
    for (const byte of data) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
    crc = (crc ^ 0xffffffff) >>> 0;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(filename.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(filename.length, 28); c.writeUInt32LE(offset, 42);
    chunks.push(h, filename, data); directory.push(c, filename); offset += h.length + filename.length + data.length;
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, central, end]);
}
export class BetaDiagnostics {
  accepted = false; enabled = false; evidenceConsent = false;
  constructor(readonly folder: string, readonly home: string) {
    try { const state = JSON.parse(fs.readFileSync(path.join(folder, 'consent.json'), 'utf8')); this.accepted = state.accepted === true; this.enabled = state.enabled === true; this.evidenceConsent = state.evidenceConsent === true; } catch {}
  }
  consent(enabled: boolean, evidenceConsent = this.evidenceConsent) {
    fs.mkdirSync(this.folder, { recursive: true });
    fs.writeFileSync(path.join(this.folder, 'consent.json'), JSON.stringify({ accepted: true, enabled, evidenceConsent }));
    this.accepted = true; this.enabled = enabled; this.evidenceConsent = evidenceConsent;
    if (!enabled) fs.rmSync(path.join(this.folder, 'errors.txt'), { force: true });
  }
  capture(error: unknown) {
    if (!this.enabled) return;
    try {
      const file = path.join(this.folder, 'errors.txt');
      const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      const message = error instanceof Error ? error.stack || error.message : String(error);
      fs.writeFileSync(file, (old + new Date().toISOString() + ' ' + redact(message, this.home) + '\n').slice(-16000));
    } catch {}
  }
  logs(): string {
    if (!this.enabled) return '';
    try { return redact(fs.readFileSync(path.join(this.folder, 'errors.txt'), 'utf8'), this.home); } catch { return ''; }
  }
}

export function feedbackFiles(input: unknown, system: Record<string, string | undefined>, diagnostics: BetaDiagnostics): Record<string, Buffer> {
    const data = input as { text?: unknown; screenshot?: unknown; logs?: unknown };
    if (!data || typeof data.text !== 'string' || !data.text.trim() || data.text.length > 10000) throw new Error('Enter feedback (up to 10,000 characters).');
    const files: Record<string, Buffer> = { 'feedback.txt': Buffer.from(redact(data.text, diagnostics.home)), 'system.json': Buffer.from(JSON.stringify(system, null, 2)) };
    if (data.logs === true) files['recent-errors.txt'] = Buffer.from(diagnostics.logs());
    if (typeof data.screenshot === 'string' && data.screenshot) {
      if (data.screenshot.length > 14000000 || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(data.screenshot)) throw new Error('Choose a PNG under 10 MB.');
      const png = Buffer.from(data.screenshot.split(',')[1], 'base64');
      if (!png.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error('Invalid PNG.');
      files['screenshot.png'] = png;
    }
  return files;
}

/** The few settings worth carrying from a stable install into a fresh beta profile. */
export interface StableSettingsImport {
  playerName?: string;
  hudAspect?: number;
  hudScale?: number;
  detectionFps?: number;
}

/**
 * First-run convenience: read the player name, picture aspect, HUD scale and detection rate from the stable
 * (v0.5.1) install's settings. Strictly read-only; nothing else (tokens, folders, consent) is looked at or copied.
 * `stableUserData` is the stable profile folder; `defaultRoot` is where stable keeps its library unless moved.
 */
export function readStableSettings(stableUserData: string, defaultRoot: string): StableSettingsImport | undefined {
  try {
    let root = defaultRoot;
    try { root = fs.readFileSync(path.join(stableUserData, 'library-root.txt'), 'utf8').trim() || defaultRoot; } catch { /* default location */ }
    const raw = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object') return undefined;
    const out: StableSettingsImport = {};
    const finite = (v: unknown, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined);
    if (typeof raw.playerName === 'string' && raw.playerName.trim()) out.playerName = raw.playerName.trim().slice(0, 40);
    const aspect = finite(raw.hudAspect, 0, 5), scale = finite(raw.hudScale, 0.5, 1.5), fps = finite(raw.detectionFps, 4, 20);
    if (aspect !== undefined) out.hudAspect = aspect;
    if (scale !== undefined) out.hudScale = scale;
    if (fps !== undefined) out.detectionFps = Math.round(fps);
    return Object.keys(out).length ? out : undefined;
  } catch {
    return undefined;
  }
}
