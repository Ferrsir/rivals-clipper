/** Public clip page. Every interpolated value is escaped; the page has no scripts. */
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const STYLE = `body{margin:0;background:#101114;color:#eceef2;font:16px/1.5 system-ui,sans-serif}main{max-width:960px;margin:0 auto;padding:24px 16px}video{width:100%;background:#000;border-radius:8px}h1{font-size:1.4rem;margin:16px 0 4px}p{color:#aab0bd;margin:4px 0}small{color:#7d8492}`;

export function renderClipPage(c: { title: string; hero?: string; owner: string; mediaUrl: string; baseUrl: string }): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(c.title)} · SixStack</title><style>${STYLE}</style></head><body><main><video controls playsinline preload="metadata" src="${esc(c.mediaUrl)}"></video><h1>${esc(c.title)}</h1><p>by ${esc(c.owner)}${c.hero ? ' · ' + esc(c.hero) : ''}</p><small>Shared with SixStack. Not affiliated with or endorsed by NetEase or Marvel. To report this clip, use Report in the SixStack app.</small></main></body></html>`;
}

export function renderMessagePage(title: string, message: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · SixStack</title><style>${STYLE}</style></head><body><main><h1>${esc(title)}</h1><p>${esc(message)}</p></main></body></html>`;
}
