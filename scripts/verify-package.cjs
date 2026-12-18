// Exercise OCR from the real Windows package: unpacked workers need their transitive dependencies too.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

async function main() {
  if (process.argv[2] === '--ocr-worker') {
    const resources = process.argv[3];
    const { ScreenOcr } = require(path.join(resources, 'app.asar', 'dist/main/vision/ocr.js'));
    const ocr = new ScreenOcr();
    try {
      assert.equal(await ocr.init(), true, ocr.failed);
      const data = fs.readFileSync(path.join(__dirname, '../test/fixtures/ocr-victory.gray'));
      assert.equal(data.length, 320 * 70);
      const result = await ocr.read({ w: 320, h: 70, data }, 'light-text');
      assert.ok(result, 'Packaged OCR recognition failed');
      assert.match(result.text, /\bVICTORY\b/i, 'Packaged OCR did not recognize the known fixture');
      assert.equal(ocr.reads, 1);
      console.log('PACKAGED_OCR_OK');
    } finally {
      await ocr.terminate();
    }
    return;
  }

  const unpacked = path.resolve(__dirname, '../release/win-unpacked');
  const resources = path.join(unpacked, 'resources');
  for (const file of ['native/rc-audio.exe', 'native/ffmpeg.exe', 'native/ffprobe.exe', 'native/ffmpeg-buildconf.txt', 'native/ffmpeg-sources.json', 'native/ffmpeg-runtime-sources.json', 'native/ffmpeg-LICENSE.txt',
    'native/ffmpeg-licenses/FreeType.txt', 'native/ffmpeg-licenses/HarfBuzz.txt', 'native/ffmpeg-licenses/AMF.txt',
    'native/ffmpeg-licenses/oneVPL.txt', 'native/ffmpeg-licenses/zlib.txt', 'native/ffmpeg-licenses/nvEncodeAPI.h.txt',
    'native/ffmpeg-licenses/runtime-libgcc/COPYING.RUNTIME', 'native/ffmpeg-licenses/runtime-libstdc++/COPYING.RUNTIME',
    'native/ffmpeg-build-README.txt', 'THIRD_PARTY_NOTICES.md', 'LICENSE.txt',
    'app.asar.unpacked/node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz']) {
    assert.ok(fs.existsSync(path.join(resources, file)), `Missing packaged dependency: ${file}`);
  }
  assert.ok(fs.existsSync(path.join(unpacked, 'LICENSES.chromium.html')), 'Missing Chromium notices (LICENSES.chromium.html)');
  assert.ok(['LICENSE.electron.txt', 'LICENSE'].some(f => fs.existsSync(path.join(unpacked, f))), 'Missing Electron license');
  for (const name of ['sources', 'runtime-sources']) {
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(resources, `native/ffmpeg-${name}.json`), 'utf8')),
      JSON.parse(fs.readFileSync(path.join(__dirname, `ffmpeg/${name}.json`), 'utf8')), 'Packaged source manifest differs from the reviewed pins');
  }
  const sums = fs.readFileSync(path.join(resources, 'native/ffmpeg-SHA256SUMS.txt'), 'utf8');
  for (const tool of ['ffmpeg.exe', 'ffprobe.exe']) {
    const digest = createHash('sha256').update(fs.readFileSync(path.join(resources, 'native', tool))).digest('hex');
    assert.ok(sums.split(/\r?\n/).some(line => line.startsWith(digest + ' ') && line.endsWith('/' + tool)),
      `Packaged ${tool} differs from the source build`);
  }
  const notices = fs.readFileSync(path.join(resources, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  assert.ok(notices.includes('https://github.com/Ferrsir/sixstack-third-party-source/releases/tag/ffmpeg-9.0.2-sixstack-lgpl-1'), 'Missing FFmpeg source download URL');
  const help = spawnSync(path.join(resources, 'native/ffmpeg.exe'), ['-hide_banner', '-h', 'filter=gfxcapture'], { encoding: 'utf8', windowsHide: true });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /window_exe/);
  const conf = spawnSync(path.join(resources, 'native/ffmpeg.exe'), ['-buildconf'], { encoding: 'utf8', windowsHide: true });
  assert.equal(conf.status, 0);
  const flags = conf.stdout + conf.stderr;
  assert.match(flags, /--disable-gpl/);
  assert.match(flags, /--disable-nonfree/);
  assert.doesNotMatch(flags, /--enable-(gpl|nonfree|libx264|libx265|libsvtav1|libfdk-aac)/);
  const files = require('@electron/asar').listPackage(path.join(resources, 'app.asar'));
  assert.ok(!files.some(file => /ffmpeg-static/i.test(file)), 'ffmpeg-static must not ship');
  assert.ok(!files.some(file => /overwolf/i.test(file)), 'Standalone package must not contain Overwolf');
  const result = spawnSync(path.join(unpacked, process.env.BETA_PACKAGE === '1' ? 'Rivals Clipper Beta.exe' : 'Rivals Clipper.exe'), [__filename, '--ocr-worker', resources], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 60_000, windowsHide: true,
  });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  assert.match(result.stdout, /PACKAGED_OCR_OK/, result.stderr);
  console.log('Standalone package verified: no Overwolf, capture/audio assets present, packaged OCR works.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
