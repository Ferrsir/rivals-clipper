/** Community client settings: a small JSON file kept apart from the main settings (nothing here is a library setting). */
import fs from 'node:fs';
import path from 'node:path';
import { COMMUNITY_PUBLIC_URL, CONSENT_TEXT_VERSION, DEFAULT_AUTO_SHARE, MAX_AUTO_SHARE, isAllowedServerUrl, type AutoShareSettings, type ClipVisibility } from '../../shared/community';

export interface SharedRecord { cloudId: string; pageUrl: string; visibility: ClipVisibility; auto?: boolean }
export interface CommunitySettings {
  serverUrl?: string;
  autoShare: AutoShareSettings;
  /** Local sidecar clip id -> the cloud copy. Only ids, never file paths. */
  shared: Record<string, SharedRecord>;
  /** Local clip ids the user deleted from the community: auto-share never sends these again (a manual share still can). */
  withdrawn: string[];
}

export function sanitizeCommunity(raw: unknown): CommunitySettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const a = (r.autoShare && typeof r.autoShare === 'object' ? r.autoShare : {}) as Record<string, any>;
  const topX = Number.isFinite(Number(a.topX)) ? Math.min(MAX_AUTO_SHARE, Math.max(1, Math.round(Number(a.topX)))) : DEFAULT_AUTO_SHARE.topX;
  const consent = a.consent && typeof a.consent === 'object' ? a.consent : undefined;
  const shared: Record<string, SharedRecord> = {};
  for (const [k, v] of Object.entries((r.shared && typeof r.shared === 'object' ? r.shared : {}) as Record<string, any>)) {
    if (v && typeof v.cloudId === 'string' && typeof v.pageUrl === 'string' && ['private', 'unlisted', 'public'].includes(v.visibility)) shared[k] = { cloudId: v.cloudId, pageUrl: v.pageUrl, visibility: v.visibility, auto: v.auto === true };
  }
  return {
    serverUrl: isAllowedServerUrl(r.serverUrl) ? r.serverUrl.replace(/\/+$/, '') : undefined,
    autoShare: {
      enabled: a.enabled === true && consent?.textVersion === CONSENT_TEXT_VERSION && consent.ownsContent === true && consent.understandsNamesVisible === true && consent.acceptedAt > 0,
      topX,
      visibility: a.visibility === 'public' ? 'public' : 'unlisted',
      consent,
    },
    shared,
    withdrawn: [...new Set((Array.isArray(r.withdrawn) ? r.withdrawn : []).filter((v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200))].slice(-5000),
  };
}

export class CommunityStore {
  private data: CommunitySettings;
  constructor(private file: string) {
    try { this.data = sanitizeCommunity(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { this.data = sanitizeCommunity({}); }
  }
  get(): CommunitySettings { return this.data; }
  update(patch: (s: CommunitySettings) => void): CommunitySettings {
    patch(this.data);
    this.data = sanitizeCommunity(this.data);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
    return this.data;
  }
}

/** Server URL: the SIXSTACK_COMMUNITY_URL env var wins over the saved setting. */
export function resolveServerUrl(s: CommunitySettings, env: Record<string, string | undefined> = process.env, beta = false, packaged = false): string | undefined {
  const v = env.SIXSTACK_COMMUNITY_URL || s.serverUrl || (beta ? COMMUNITY_PUBLIC_URL : undefined);
  if (!isAllowedServerUrl(v)) return undefined;
  const url = new URL(v);
  if (packaged && url.protocol !== 'https:') return undefined;
  return url.origin;
}
