/** Server-rendered pages. Every interpolated value is escaped; pages carry no inline script (CSP script-src 'self'). */
import type { ServerConfig } from './config';
import type { Row } from './kit';

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const STYLE = `
:root{--bg:#0e0f1a;--panel:#171a2b;--line:#2a2d3d;--text:#eceef2;--muted:#9aa0b4;--accent:#6c7bff;--ok:#4ade80;--bad:#f87171}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
a{color:#a9b3ff}main{max-width:980px;margin:0 auto;padding:20px 16px 48px}
header.top{display:flex;align-items:center;gap:16px;flex-wrap:wrap;padding:14px 16px;border-bottom:1px solid var(--line)}
header.top b.brand{font-size:1.15rem;letter-spacing:.02em}header.top b.brand i{color:var(--accent);font-style:normal}
header.top nav{display:flex;gap:14px;flex-wrap:wrap}
video{width:100%;max-height:70vh;background:#000;border-radius:10px}h1{font-size:1.5rem;margin:16px 0 4px}h2{font-size:1.1rem;margin:24px 0 8px}
p{color:var(--muted);margin:4px 0}small{color:var(--muted)}
.meta{display:flex;gap:10px;flex-wrap:wrap;color:var(--muted);align-items:center}.pill{background:var(--panel);border:1px solid var(--line);border-radius:99px;padding:2px 10px;font-size:.85rem;color:var(--text)}
.grid{display:grid;gap:14px;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));padding:0;list-style:none;margin:12px 0}
.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;overflow:hidden}.card a{color:inherit;text-decoration:none;display:block}
.card img{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;background:#000}.card .b{padding:10px 12px}.card .t{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.comments{list-style:none;padding:0;margin:8px 0}.comments li{border-top:1px solid var(--line);padding:10px 0}.comments .who{font-weight:600;font-size:.95rem}.comments p{color:var(--text);white-space:pre-wrap;overflow-wrap:anywhere}
.box{max-width:560px;margin:48px auto;background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:28px}.box h1{margin-top:0}.box .mark{font-size:2rem}
.box.error h1{color:var(--bad)}.box.ok h1{color:var(--ok)}.box .next{margin-top:14px;color:var(--text)}
.note{border-left:3px solid var(--accent);padding:6px 12px;background:var(--panel);margin:14px 0;color:var(--muted)}
@media (max-width:480px){main{padding:14px 16px 40px}.box{margin:20px 12px;padding:20px}}`;

const NAV = `<header class="top"><b class="brand">Six<i>Stack</i></b><nav aria-label="Community"><a href="/">Newest</a><a href="/cotd">Clip of the Day</a></nav></header>`;
const FOOT = `<p class="note">Shared with SixStack. Not affiliated with or endorsed by NetEase or Marvel. To report a clip, use Report in the SixStack app.</p>`;

function shell(title: string, body: string, head = '') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="color-scheme" content="dark"><title>${esc(title)} · SixStack</title>${head}<style>${STYLE}</style></head><body>${body}</body></html>`;
}

export function renderMessagePage(title: string, message: string, o: { kind?: 'error' | 'ok'; next?: string } = {}): string {
  const mark = o.kind === 'error' ? '⚠' : o.kind === 'ok' ? '✓' : '';
  return shell(title, `<main><div class="box ${o.kind ?? ''}" role="${o.kind === 'error' ? 'alert' : 'status'}"><div class="mark" aria-hidden="true">${mark}</div><h1>${esc(title)}</h1><p>${esc(message)}</p>${o.next ? `<p class="next">${esc(o.next)}</p>` : ''}</div></main>`);
}

const dur = (ms?: number) => (ms ? `${Math.floor(ms / 60000)}:${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')}` : '');
const ago = (t: number) => new Date(t).toISOString().slice(0, 10);
const pageCounts = (c: Row) => [c.finals ? `${c.finals} ${c.finals === 1 ? 'final' : 'finals'}` : '', c.assists ? `${c.assists} ${c.assists === 1 ? 'assist' : 'assists'}` : ''].filter(Boolean).join(' · ');

function card(c: Row): string {
  const counts = pageCounts(c);
  return `<li class="card"><a href="/c/${esc(c.id)}"><img src="${esc(c.thumbUrl)}" alt="" loading="lazy"><div class="b"><div class="t">${esc(c.title)}</div><small>${esc(c.owner.displayName)}${c.hero ? ' · ' + esc(c.hero) : ''}${counts ? ' · ' + esc(counts) : ''}</small><br><small>${esc(c.stats?.views ?? 0)} views · ${esc(c.stats?.votes ?? 0)} votes</small></div></a></li>`;
}

export function renderFeedPage(clips: Row[], nextHref?: string): string {
  return shell('Newest clips', `${NAV}<main><h1>Newest clips</h1>${clips.length ? `<ul class="grid">${clips.map(card).join('')}</ul>` : '<p>No clips yet. Be the first to share one from the SixStack app.</p>'}${nextHref ? `<p><a href="${esc(nextHref)}">Older clips</a></p>` : ''}${FOOT}</main>`);
}

export function renderCotdPage(days: Row[]): string {
  const rows = days.map((d) => `<li class="card"><a href="/c/${esc(d.featured.id)}"><img src="${esc(d.featured.thumbUrl)}" alt="" loading="lazy"><div class="b"><div class="t">${esc(d.featured.title)}</div><small>${esc(d.day)} · ${esc(d.source === 'staff' ? 'Staff pick' : 'Community vote')} · ${esc(d.featured.owner.displayName)}</small></div></a></li>`);
  return shell('Clip of the Day', `${NAV}<main><h1>Clip of the Day</h1><p>One community-voted clip each UTC day (accounts must be a few days old, one vote per clip, no self-votes) and a staff pick. Past winners:</p>${rows.length ? `<ul class="grid">${rows.join('')}</ul>` : '<p>No winners yet.</p>'}${FOOT}</main>`);
}

export function renderClipPage(c: { clip: Row; comments: Row[]; baseUrl: string; restricted: boolean }): string {
  const k = c.clip;
  const s = k.stats ?? { views: 0, votes: 0, comments: 0, reactions: {} };
  const rx = Object.entries(s.reactions as Record<string, number>).filter(([, n]) => n > 0).map(([kind, n]) => `<span class="pill">${esc(kind)} ${esc(n)}</span>`).join('');
  const desc = `${k.owner.displayName}${k.hero ? ' · ' + k.hero : ''} on SixStack`;
  const head = `<meta property="og:type" content="video.other"><meta property="og:title" content="${esc(k.title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:image" content="${esc(k.thumbUrl)}"><meta property="og:video" content="${esc(k.mediaUrl)}"><meta property="og:video:type" content="video/mp4"><meta name="twitter:card" content="summary_large_image">`;
  const cm = c.comments.length
    ? `<ul class="comments">${c.comments.map((m) => `<li><span class="who">${esc(m.author.displayName)}</span> <small>${esc(ago(m.createdAt))}${m.editedAt ? ' · edited' : ''}</small><p>${esc(m.body)}</p></li>`).join('')}</ul>`
    : '<p>No comments yet.</p>';
  const counts = pageCounts(k);
  return shell(k.title, `${c.restricted ? '<header class="top"><b>SixStack</b> · Shared clip</header>' : NAV}<main><video controls playsinline preload="metadata" poster="${esc(k.thumbUrl)}" src="${esc(k.mediaUrl)}"></video><h1>${esc(k.title)}</h1>
<div class="meta"><span>by <b>${esc(k.owner.displayName)}</b></span>${k.hero ? `<span class="pill">${esc(k.hero)}</span>` : ''}${counts ? `<span class="pill">${esc(counts)}</span>` : ''}${k.durationMs ? `<span>${esc(dur(k.durationMs))}</span>` : ''}${k.publishedAt ? `<span>${esc(ago(k.publishedAt))}</span>` : ''}</div>
<div class="meta" style="margin-top:8px"><span>${esc(s.views)} views</span><span>${esc(s.votes)} votes</span><span>${esc(s.comments)} comments</span>${rx}</div>
${c.restricted ? '<p>Anyone with this link can watch. Comments are only available to invited members in SixStack.</p>' : '<h2>Comments</h2>' + cm}${FOOT}</main>`, head);
}

export function renderPolicyPage(kind: 'terms' | 'privacy', config: ServerConfig): string {
  const draft = `<p class="note">Private-beta draft for friends. Plain-language summary written by the product team; it has not been reviewed by counsel and will be replaced before any wider launch.</p>`;
  const body = kind === 'terms'
    ? `<h1>SixStack community terms (beta draft)</h1>${draft}
<h2>Your account</h2><p>You sign in with Discord or Google. SixStack never sees or stores your password. You must be 13 or older. Pick a display name that is not hateful or impersonating anyone.</p>
<h2>What you share</h2><p>You only share a clip when you press Publish (or turn on auto-share, which is off by default). You confirm you own the footage and any music or voice in it. Clips are limited to ${config.maxClipSeconds} seconds. Videos can show other players' names (for example in the kill feed); do not post clips that harass or reveal personal information.</p>
<h2>Moderation</h2><p>Reports from several people limit a clip until the owner reviews it. Staff can remove clips and suspend accounts. You can delete any clip at any time.</p>
<h2>Leaving</h2><p>Delete your account in the app. Your profile, clips, comments and votes disappear at once and are permanently erased after ${config.deletionGraceDays} days; signing in again within that time cancels the deletion.</p>
<h2>Not affiliated</h2><p>SixStack is not affiliated with or endorsed by NetEase or Marvel. Beta software: expect changes and downtime.</p>`
    : `<h1>SixStack privacy summary (beta draft)</h1>${draft}
<h2>What we keep</h2><p>Your sign-in provider id and email (private, never shown), your display name, optional bio, an optional Marvel Rivals username you type (private, not shown to anyone), the clips you choose to publish with title, hero and finals count, and your reactions, comments, views, consent choices and votes.</p>
<h2>What we do not keep</h2><p>No passwords, no game account ids, no roster or other players’ IDs (names may appear inside videos), no microphone audio (shared copies carry game audio only), no contents of your local library, no device or IP profile. Page views are counted with a daily-rotating anonymous hash.</p>
<h2>Where it lives</h2><p>On the owner's own server. Anyone with a link can see the clip, title and your display name without an account. Unlisted clips stay out of the feed. ${config.publicDiscovery ? 'Public clips and comments are discoverable on the web.' : 'Only invited members can browse the feed and see comments in the app.'}</p>
<h2>Deleting</h2><p>Deleting a clip removes its video, thumbnail, comments, votes and reactions. Deleting your account removes everything after a ${config.deletionGraceDays}-day undo window. A short moderation record (account id only) is kept to prevent abuse.</p>`;
  return shell(kind === 'terms' ? 'Terms' : 'Privacy', `${NAV}<main>${body}</main>`);
}

export function renderAdminShell(): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="color-scheme" content="dark"><title>Staff console · SixStack</title><style>${STYLE}
table{width:100%;border-collapse:collapse;font-size:.92rem}th,td{text-align:left;padding:6px 8px;border-top:1px solid var(--line);vertical-align:top}th{color:var(--muted);font-weight:600}
.tabs{display:flex;gap:6px;flex-wrap:wrap;margin:12px 0}.tabs button,.act button,button.btn{background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:6px 12px;cursor:pointer;font:inherit}
.tabs button[aria-pressed="true"]{border-color:var(--accent);background:#20243d}.act{display:flex;gap:6px;flex-wrap:wrap}.tw{overflow-x:auto}
input,select{background:#0b0c15;color:var(--text);border:1px solid var(--line);border-radius:8px;padding:6px 8px;font:inherit}#msg{min-height:1.5em}.danger{border-color:#7f1d1d!important}
.stat{display:inline-block;margin:0 16px 8px 0}.stat b{display:block;font-size:1.3rem}</style></head><body><header class="top"><b class="brand">Six<i>Stack</i> staff</b><nav aria-label="Console" id="who"></nav></header><main id="app"><p>Loading…</p></main><script src="/admin/app.js"></script></body></html>`;
}
