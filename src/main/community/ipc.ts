/** IPC surface for the community client. Pure registration against a minimal ipcMain-like object, so it is unit-testable. */
import { CONSENT_COPY, DEFAULT_AUTO_SHARE, MAX_AUTO_SHARE, validatePublishRequest, type PublishConsent, type ReportReason } from '../../shared/community';
import type { ClipSidecar } from '../../shared/types';
import { runAutoShare } from './auto-share';
import { CommunityClient, CommunityError } from './client';
import type { CommunityStore } from './settings';

export interface IpcLike { handle(channel: string, fn: (event: unknown, ...args: any[]) => unknown): void }

export interface CommunityIpcDeps {
  ipc: IpcLike;
  client: CommunityClient;
  store: CommunityStore;
  enabled(): boolean;
  allClips(): ClipSidecar[];
  log?(msg: string): void;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function registerCommunityIpc(d: CommunityIpcDeps) {
  const failed = new Set<string>();
  const guarded = (channel: string, fn: (...args: any[]) => unknown) =>
    d.ipc.handle(channel, async (_e, ...args) => {
      if (!d.enabled()) throw new CommunityError('Community is not enabled in this build.', 'disabled');
      return fn(...args);
    });

  const consentOf = (v: unknown): PublishConsent => {
    const c = obj(v);
    return { textVersion: String(c.textVersion ?? ''), acceptedAt: Number(c.acceptedAt) || 0, ownsContent: c.ownsContent === true, understandsNamesVisible: c.understandsNamesVisible === true };
  };

  // State is always answerable so the renderer can ask whether to show anything at all.
  d.ipc.handle('community:state', async () => {
    const enabled = d.enabled();
    const s = d.store.get();
    if (!enabled) return { enabled: false };
    let account: unknown, providers: string[] = [], online = true;
    if (d.client.signedIn()) account = await d.client.me().catch(() => { online = d.client.signedIn(); return undefined; });
    if (!account) providers = (await d.client.providers().catch(() => { online = false; return { providers: [] }; })).providers;
    return {
      enabled, online, serverUrl: d.client.serverUrl(), signedIn: d.client.signedIn(), account, providers,
      autoShare: { enabled: s.autoShare.enabled, topX: s.autoShare.topX, visibility: s.autoShare.visibility, hasConsent: !!s.autoShare.consent },
      shared: s.shared, copy: CONSENT_COPY, maxAutoShare: MAX_AUTO_SHARE,
    };
  });

  guarded('community:signIn', (provider: unknown) => d.client.signIn(String(provider)));
  guarded('community:signOut', () => d.client.signOut());
  guarded('community:deleteAccount', () => d.client.deleteAccount());
  guarded('community:mine', () => d.client.mine());
  guarded('community:publish', (input: unknown) => {
    const i = obj(input);
    return d.client.publish({
      videoFile: String(i.videoFile ?? ''), title: String(i.title ?? ''), hero: typeof i.hero === 'string' && i.hero ? i.hero : undefined,
      visibility: i.visibility as 'public' | 'unlisted', consent: consentOf(i.consent),
    });
  });
  guarded('community:unpublish', (localId: unknown) => d.client.unpublish(String(localId)));
  guarded('community:delete', (localId: unknown) => d.client.deleteShared(String(localId)));
  guarded('community:report', (input: unknown) => {
    const i = obj(input);
    return d.client.report(i.targetType === 'account' ? 'account' : 'clip', String(i.targetId ?? ''), String(i.reason ?? 'other') as ReportReason, typeof i.note === 'string' ? i.note : undefined);
  });
  guarded('community:block', (accountId: unknown) => d.client.block(String(accountId)));

  guarded('community:setAutoShare', (input: unknown) => {
    const i = obj(input);
    const topX = Math.min(MAX_AUTO_SHARE, Math.max(1, Math.round(Number(i.topX) || DEFAULT_AUTO_SHARE.topX)));
    const visibility = i.visibility === 'public' ? 'public' : 'unlisted';
    if (i.enabled === true) {
      const consent = consentOf(i.consent);
      const problem = validatePublishRequest({ clipId: 'auto', title: 'auto-share', visibility, consent });
      if (problem) throw new CommunityError(problem, 'consent_required'); // both checkboxes, current wording
      d.store.update((s) => { s.autoShare = { enabled: true, topX, visibility, consent }; });
    } else {
      d.store.update((s) => { s.autoShare = { enabled: false, topX, visibility, consent: undefined }; });
    }
    return { enabled: d.store.get().autoShare.enabled, topX, visibility };
  });
  guarded('community:autoShareNow', () => runAutoShare({ client: d.client, store: d.store, allClips: d.allClips, failed }));

  /** Called when a clip is saved or re-ranked; a no-op unless the user turned auto-share on. */
  return {
    async onClipsChanged() {
      if (!d.enabled() || !d.store.get().autoShare.enabled) return undefined;
      return runAutoShare({ client: d.client, store: d.store, allClips: d.allClips, failed }).catch((e) => { d.log?.(`auto-share failed: ${(e as Error).message}`); return undefined; });
    },
  };
}
