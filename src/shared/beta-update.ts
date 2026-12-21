/**
 * Private-beta in-app updates. The repository is public, so beta installers are never public releases: the
 * owner publishes the installer to the private community server, and signed-in testers fetch it from there.
 * This file is the contract both sides share: what a manifest is and how beta versions compare.
 */

export interface BetaManifest {
  /** Version of the installer, e.g. 0.5.2-beta.6. */
  version: string;
  /** Lowercase hex SHA-256 of the installer file. */
  sha256: string;
  /** Size of the installer file in bytes. */
  size: number;
  /** Release notes shown beside the Update button (plain text). */
  notes: string;
  /** Epoch ms the owner published it (set by the server). */
  publishedAt: number;
}

export const BETA_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+){0,3})?$/;
export const MAX_BETA_INSTALLER_BYTES = 1024 * 1024 * 1024;
export const MAX_BETA_NOTES = 4000;
/** The only file name the client saves a beta installer under (the version is validated, so no path can sneak in). */
export const betaInstallerName = (version: string) => `SixStack-Beta-Setup-${version}.exe`;
export const BETA_INSTALLER_NAME = /^SixStack-Beta-Setup-(\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+){0,3})?)\.exe$/;
/**
 * The versions a SixStack Beta build treats as beta (beta.yml sets 0.5.2-beta.<run_number>). main.ts picks the beta
 * profile and this updater by it, so an installer with any other version would start on the stable profile with the
 * stable updater. Neither the publish tool nor the client lets such a version through this channel.
 */
export const isBetaVersion = (version: string) => /^0\.5\.2-beta\.\d+$/.test(version);

/** A manifest from the server, or undefined when it is missing or malformed. */
export function parseBetaManifest(raw: unknown): BetaManifest | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.version !== 'string' || !BETA_VERSION.test(r.version)) return undefined;
  if (typeof r.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(r.sha256)) return undefined;
  if (typeof r.size !== 'number' || !Number.isSafeInteger(r.size) || r.size < 1 || r.size > MAX_BETA_INSTALLER_BYTES) return undefined;
  const notes = typeof r.notes === 'string' ? r.notes.slice(0, MAX_BETA_NOTES) : '';
  const publishedAt = typeof r.publishedAt === 'number' && Number.isFinite(r.publishedAt) ? r.publishedAt : 0;
  return { version: r.version, sha256: r.sha256, size: r.size, notes, publishedAt };
}

/** Positive when a is newer than b. 0.5.2-beta.10 > 0.5.2-beta.9 > 0.5.2-alpha.1; a release beats its own betas. */
export function compareBetaVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [core, ...pre] = v.trim().replace(/^v/i, '').split('-');
    return { core: core.split('.').map((n) => parseInt(n, 10) || 0), pre: pre.join('-') };
  };
  const x = split(a), y = split(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (d) return d;
  }
  if (!x.pre || !y.pre) return x.pre === y.pre ? 0 : x.pre ? -1 : 1;
  const px = x.pre.split('.'), py = y.pre.split('.');
  for (let i = 0; i < Math.max(px.length, py.length); i++) {
    const p = px[i], q = py[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) { const d = Number(p) - Number(q); if (d) return d; }
    else if (pn !== qn) return pn ? -1 : 1;
    else if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}
