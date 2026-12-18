'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Data, NtExecutable, NtExecutableResource, Resource } = require('resedit');

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const ico = fs.readFileSync(path.join(__dirname, '../build/icon.ico'));
assert.equal(sha256(ico), 'b858723c889169dc255d47488b1889d388c1762239356b17d55e230c558c13d9',
  'Expected the approved 6S icon from #70');
const approved = Data.IconFile.from(ico).icons.map(({ data }) =>
  [data.width, data.height, data.bitCount, data.bin.byteLength, sha256(Buffer.from(data.bin))]);

function verifyBetaIcon(bytes) {
  // resedit rejects PE certificate tables by default. Never opt into ignoreCert.
  const { entries } = NtExecutableResource.from(NtExecutable.from(bytes));
  const groups = Resource.IconGroupEntry.fromEntries(entries);
  assert.equal(groups.length, 1, 'Expected one unambiguous application icon group');
  const [group] = groups;
  // NSIS reassigns resource IDs. Follow RT_GROUP_ICON to each actual RT_ICON.
  const images = group.icons.map(icon => {
    const entry = entries.find(e => e.type === 3 && e.lang === group.lang && e.id === icon.iconID);
    assert.ok(entry, 'Missing referenced icon image');
    assert.equal(entry.bin.byteLength, icon.dataSize, 'Wrong icon resource size');
    return [icon.width || 256, icon.height || 256, icon.bitCount, icon.dataSize, sha256(Buffer.from(entry.bin))];
  });
  assert.deepEqual(images.sort((a, b) => a[0] - b[0]), approved, 'Embedded images differ from the approved 6S icon');
}

if (require.main === module) {
  const [installer, exe, version] = process.argv.slice(2);
  for (const file of [installer, exe]) {
    verifyBetaIcon(fs.readFileSync(file));
    console.log(`Verified unsigned ${path.basename(file)} with all ${approved.length} approved 6S images.`);
  }
  const asar = path.join(path.dirname(exe), 'resources/app.asar');
  const metadata = JSON.parse(require('@electron/asar').extractFile(asar, 'package.json').toString());
  assert.equal(metadata.version, version, 'Installed app must activate the exact beta channel');
}

module.exports = { verifyBetaIcon };
