/** Server-side thumbnails: one JPEG frame via ffmpeg, with a generated placeholder when ffmpeg is missing or fails. */
import { execFile } from 'node:child_process';

/** Writes a JPEG of the clip to `out`; resolves true on success. Never throws. */
export type Thumbnailer = (video: string, out: string, durationMs: number) => Promise<boolean>;

export function ffmpegThumbnailer(bin = 'ffmpeg'): Thumbnailer {
  return (video, out, durationMs) => new Promise((resolve) => {
    const at = Math.max(0, Math.min(1.5, durationMs / 2000)).toFixed(2);
    execFile(bin, ['-v', 'error', '-y', '-ss', at, '-i', video, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '5', out],
      { timeout: 20_000, windowsHide: true }, (err) => resolve(!err));
  });
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Placeholder card used until/unless a real frame exists. Pure SVG, escaped text, no scripts. */
export function placeholderSvg(title: string, hero?: string): string {
  const t = title.length > 34 ? title.slice(0, 33) + '…' : title;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 270" width="480" height="270"><rect width="480" height="270" fill="#171a2b"/><path d="M200 105v60l52-30z" fill="#6c7bff"/><text x="24" y="226" font-family="system-ui,sans-serif" font-size="22" fill="#eceef2">${esc(t)}</text>${hero ? `<text x="24" y="250" font-family="system-ui,sans-serif" font-size="15" fill="#9aa0b4">${esc(hero)}</text>` : ''}</svg>`;
}
