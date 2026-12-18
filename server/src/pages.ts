/** Public web pages: newest feed, clip page, Clip of the Day archive. Read-only; engagement happens in the app. */
import { type AppCtx } from './kit';
import { renderClipPage, renderCotdPage, renderFeedPage, renderMessagePage } from './page';
import type { Social } from './social';

export function registerPages({ add, q, viewable, clipView, htmlOut, config, clientIp }: AppCtx, social: Social) {
  const privatePage = () => renderMessagePage('SixStack private beta', 'Open Community in the SixStack app and sign in with an invited account. If someone shared a clip with you, open its full link.');
  add('GET', '/', 'none', (c) => {
    if (!config.publicDiscovery) return htmlOut(c.res, 200, privatePage());
    const f = social.feed({ sort: 'new', cursor: c.url.searchParams.get('cursor') ?? undefined, limit: 24 });
    htmlOut(c.res, 200, renderFeedPage(f.clips, f.nextCursor ? `/?cursor=${encodeURIComponent(f.nextCursor)}` : undefined));
  });

  add('GET', '/c/:id', 'none', (c) => {
    const clip = viewable(q.get('SELECT * FROM clips WHERE id=?', c.params[0]));
    if (!clip || clip.upload_state !== 'ready') return htmlOut(c.res, 404, renderMessagePage('Clip not found', 'This clip does not exist or is no longer shared.', { kind: 'error' }));
    social.recordAnonView(clip, clientIp(c.req), String(c.req.headers['user-agent'] ?? ''));
    htmlOut(c.res, 200, renderClipPage({ clip: clipView(clip), restricted: !config.publicDiscovery, comments: !config.publicDiscovery || clip.comments_off ? [] : social.comments(clip.id, undefined, undefined, 30).comments, baseUrl: config.publicBaseUrl }));
  });

  add('GET', '/cotd', 'none', (c) => {
    if (!config.publicDiscovery) return htmlOut(c.res, 200, privatePage());
    const cur = social.cotdCurrent();
    const arch = social.cotdArchive();
    const days = [cur, ...arch.days].filter((d, i, a) => d.featured && a.findIndex((x) => x.day === d.day) === i);
    htmlOut(c.res, 200, renderCotdPage(days));
  });

}
