// Run on Windows against the packaged binary, never the FFmpeg found on PATH.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const binary = path.join(root, 'release/win-unpacked/resources/native/ffmpeg.exe');
const expected = createHash('sha256').update(fs.readFileSync(binary)).digest('hex');
const out = path.join(root, 'docs/release/third-party');
for (const flag of ['version', 'buildconf']) {
  const result = spawnSync(binary, [`-${flag}`], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  const output = result.stdout + result.stderr;
  assert.match(output, /sixstack-lgpl-1/);
  assert.match(output, /--disable-gpl/);
  assert.match(output, /--disable-nonfree/);
  assert.ok(!output.includes('--enable-gpl'));
  assert.ok(!output.includes('--enable-nonfree'), 'Nonredistributable FFmpeg configuration');
  fs.writeFileSync(path.join(out, `ffmpeg-minimal-${flag}.txt`), output);
}
fs.writeFileSync(path.join(out, 'ffmpeg-minimal-build-info.json'), JSON.stringify({
  exeSha256: expected,
  commit: process.env.GITHUB_SHA || null,
  runUrl: process.env.GITHUB_SERVER_URL && `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`,
  platform: process.platform,
  architecture: process.arch,
}, null, 2) + '\n');
console.log('Recorded pinned packaged FFmpeg version and build configuration.');
