/** IPC surface for the community client. Pure registration against a minimal ipcMain-like object, so it is unit-testable. */
import { CONSENT_COPY, DEFAULT_AUTO_SHARE, clipCounts, countsText, defaultShareTitle, FEED_SORTS, LEADERBOARD_SCOPES, MAX_AUTO_SHARE, MAX_COMMENT_LENGTH, MIN_AGE, OWNER_LIMITS, REACTION_KINDS, REACTION_LABELS, TERMS_VERSION, validatePublishRequest, type PublishConsent, type ReportReason } from '../../shared/community';
import { entitlementsFor } from '../../shared/entitlements';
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
  /** Beta build: every feature unlocked (shared/entitlements.ts). */
  beta?: boolean;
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

  // Show the tab immediately. Fetch providers and account data only when the person opens Community.
  d.ipc.handle('community:enabled', () => d.enabled());
  // State is always answerable so the renderer can ask whether to show anything at all.
  d.ipc.handle('community:state', async () => {
    const enabled = d.enabled();
    const s = d.store.get();
    if (!enabled) return { enabled: false };
    let account: unknown, providers: string[] = [], online = true, info: unknown;
    const wasSignedIn = d.client.signedIn();
    if (wasSignedIn) account = await d.client.me().catch(() => { online = !d.client.signedIn(); return undefined; });
    const p = await d.client.providers().catch(() => { if (!account) online = false; return undefined; });
    if (p) { online = true; info = p.info; if (!account) providers = p.providers; }
    return {
      enabled, online, serverUrl: d.client.serverUrl(), signedIn: d.client.signedIn(), account, providers, info,
      entitlements: entitlementsFor({ beta: d.beta === true }),
      limits: { ...OWNER_LIMITS, minAge: MIN_AGE, termsVersion: TERMS_VERSION, maxComment: MAX_COMMENT_LENGTH },
      reactions: REACTION_KINDS.map((k) => ({ kind: k, label: REACTION_LABELS[k] })),
      autoShare: { enabled: s.autoShare.enabled, topX: s.autoShare.topX, visibility: s.autoShare.visibility, hasConsent: !!s.autoShare.consent },
      shared: s.shared, copy: CONSENT_COPY, maxAutoShare: MAX_AUTO_SHARE,
    };
  });

  guarded('community:signIn', (provider: unknown) => d.client.signIn(String(provider)));
  guarded('community:signOut', () => d.client.signOut());
  guarded('community:deleteAccount', () => d.client.deleteAccount());
  guarded('community:mine', () => d.client.mine());
  guarded('community:setup', (input: unknown) => {
    const i = obj(input);
    return d.client.setupAccount({ displayName: String(i.displayName ?? ''), gameUsername: typeof i.gameUsername === 'string' ? i.gameUsername : undefined, ageConfirmed: i.ageConfirmed === true, acceptTerms: i.acceptTerms === true, acceptPrivacy: i.acceptPrivacy === true });
  });
  guarded('community:nameAvailable', (name: unknown) => d.client.nameAvailable(String(name ?? '').slice(0, 60)));
  guarded('community:updateProfile', (input: unknown) => {
    const i = obj(input);
    return d.client.updateProfile({ ...(typeof i.displayName === 'string' ? { displayName: i.displayName } : {}), ...(typeof i.gameUsername === 'string' ? { gameUsername: i.gameUsername } : {}), ...(typeof i.bio === 'string' ? { bio: i.bio } : {}) });
  });
  const id = (v: unknown) => String(v ?? '').slice(0, 100);
  guarded('community:feed', (input: unknown) => {
    const i = obj(input);
    const sort = FEED_SORTS.includes(i.sort as never) ? (i.sort as string) : 'new';
    return d.client.feed({ sort, hero: typeof i.hero === 'string' && i.hero ? i.hero.slice(0, 40) : undefined, cursor: typeof i.cursor === 'string' ? i.cursor.slice(0, 100) : undefined });
  });
  guarded('community:heroes', () => d.client.heroes());
  guarded('community:clipLinkId', (input: unknown) => {
    // Match the canonical page URL literally, before URL parsing can normalize traversal or escapes.
    const origin = d.client.serverUrl();
    const link = typeof input === 'string' ? input.trim() : '';
    const prefix = origin + '/c/';
    const clipId = link.slice(prefix.length);
    // The server generates clip IDs from 10 random bytes encoded as unpadded base64url.
    if (!origin || !link.startsWith(prefix) || !/^[A-Za-z0-9_-]{14}$/.test(clipId)) {
      throw new CommunityError('Paste a clip link from this Community server.', 'bad_url');
    }
    return clipId;
  });
  guarded('community:clip', (clipId: unknown) => d.client.clip(id(clipId)));
  guarded('community:view', (clipId: unknown, seconds: unknown) => d.client.view(id(clipId), Math.max(0, Math.min(3600, Number(seconds) || 0))));
  guarded('community:react', (clipId: unknown, kind: unknown) => d.client.react(id(clipId), REACTION_KINDS.includes(kind as never) ? (kind as string) : null));
  guarded('community:like', (clipId: unknown, on: unknown) => d.client.like(id(clipId), on !== false));
  guarded('community:renameClip', (cloudId: unknown, title: unknown) => d.client.renameClip(id(cloudId), String(title ?? '').slice(0, 200)));
  // What the share dialog pre-fills for a library clip. Counts come from the clip file; the person can edit the title only.
  guarded('community:shareDraft', (videoFile: unknown) => {
    const c = d.allClips().find((x) => x.videoFile === String(videoFile));
    if (!c) throw new CommunityError('That clip is not in your library.', 'not_found');
    const n = clipCounts(c);
    return { title: defaultShareTitle(c), hero: c.hero ?? '', finals: n.finals, assists: n.assists, counts: countsText(n.finals, n.assists) };
  });
  guarded('community:vote', (clipId: unknown) => d.client.vote(id(clipId)));
  guarded('community:comments', (clipId: unknown, cursor: unknown) => d.client.comments(id(clipId), typeof cursor === 'string' ? cursor.slice(0, 100) : undefined));
  guarded('community:postComment', (clipId: unknown, body: unknown) => d.client.postComment(id(clipId), String(body ?? '').slice(0, MAX_COMMENT_LENGTH + 50)));
  guarded('community:editComment', (commentId: unknown, body: unknown) => d.client.editComment(id(commentId), String(body ?? '').slice(0, MAX_COMMENT_LENGTH + 50)));
  guarded('community:deleteComment', (commentId: unknown) => d.client.deleteComment(id(commentId)));
  guarded('community:setCommentsEnabled', (cloudId: unknown, enabled: unknown) => d.client.setCommentsEnabled(id(cloudId), enabled === true));
  guarded('community:cotd', (day: unknown) => d.client.cotd(typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : undefined));
  guarded('community:cotdArchive', (cursor: unknown) => d.client.cotdArchive(typeof cursor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(cursor) ? cursor : undefined));
  guarded('community:leaderboard', (input: unknown) => {
    const i = obj(input);
    return d.client.leaderboard({ scope: LEADERBOARD_SCOPES.includes(i.scope as never) ? (i.scope as string) : 'week', by: i.by === 'views' ? 'views' : 'votes', hero: typeof i.hero === 'string' && i.hero ? i.hero.slice(0, 40) : undefined });
  });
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
    return d.client.report(i.targetType === 'account' ? 'account' : i.targetType === 'comment' ? 'comment' : 'clip', String(i.targetId ?? ''), String(i.reason ?? 'other') as ReportReason, typeof i.note === 'string' ? i.note : undefined);
  });
  guarded('community:block', (accountId: unknown) => d.client.block(String(accountId)));

  guarded('community:setAutoShare', (input: unknown) => {
    const i = obj(input);
    const topX = Math.min(MAX_AUTO_SHARE, Math.max(1, Math.round(Number(i.topX) || DEFAULT_AUTO_SHARE.topX)));
    const visibility = i.visibility === 'public' ? 'public' : 'unlisted';
    if (i.enabled === true) {
      if (!d.client.signedIn()) throw new CommunityError('Sign in before enabling auto-share.', 'signed_out');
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
