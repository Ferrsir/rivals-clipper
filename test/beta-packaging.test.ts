import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Data, Format, NtExecutable, NtExecutableResource, Resource } from 'resedit';

const repo = path.resolve(__dirname, '../..');
const { verifyBetaIcon } = require(path.join(repo, 'scripts/verify-beta-resources.cjs'));
const ico = fs.readFileSync(path.join(repo, 'build/icon.ico'));

function fixture(edit: (resources: NtExecutableResource) => void = () => {}) {
  const exe = NtExecutable.createEmpty(false, false);
  const resources = NtExecutableResource.from(exe);
  const icons = Data.IconFile.from(ico).icons.map(i => i.data);
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, 103, 1033, icons.reverse());
  edit(resources);
  resources.outputResource(exe);
  return exe.generate();
}

test('beta PE verification compares every referenced image independent of resource order', () => {
  verifyBetaIcon(fixture());
  const changed = fixture(({ entries }) => {
    const frame = entries.find(e => e.type === 3)!;
    new Uint8Array(frame.bin)[100] ^= 1;
  });
  assert.throws(() => verifyBetaIcon(changed), /Embedded images differ/);
  const missing = fixture(r => r.removeResourceEntry(3, 1, 1033));
  assert.throws(() => verifyBetaIcon(missing), /Missing referenced icon/);
  const decoy = fixture(r => r.removeResourceEntry(14, 103, 1033));
  assert.throws(() => verifyBetaIcon(decoy), /icon group/);
});

test('beta PE verification rejects a certificate table even with the approved icon', () => {
  const bytes = fixture();
  const headers = Format.getImageNtHeadersByDosHeader(bytes, Format.getImageDosHeader(bytes));
  headers.optionalHeaderDataDirectory.set(Format.ImageDirectoryEntry.Certificate, { virtualAddress: bytes.byteLength, size: 8 });
  assert.throws(() => verifyBetaIcon(bytes), /signed executable/);
});

test('private beta dispatch exposes only the encrypted bundle and its checksum', () => {
  const workflow = require('js-yaml').load(fs.readFileSync(path.join(repo, '.github/workflows/beta.yml'), 'utf8'));
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  assert.equal(workflow.on.workflow_dispatch.inputs.recipient.required, true);
  const steps: { uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, string>; if?: string }[] =
    workflow.jobs.beta.steps;
  const protect = steps.filter(s => s.run?.startsWith('./scripts/protect-beta.ps1'));
  assert.deepEqual(protect.map(s => s.run), ['./scripts/protect-beta.ps1 -Prepare', './scripts/protect-beta.ps1']);
  for (const step of protect) {
    assert.equal(step.env?.BETA_RECIPIENT, '${{ inputs.recipient }}');
    assert.equal(step.if, undefined);
  }
  const verify = steps.findIndex(s => s.run === './scripts/verify-windows-beta.ps1');
  assert.ok(steps.indexOf(protect[0]) < verify && verify < steps.indexOf(protect[1]));
  const uploads = steps.filter(s => s.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(uploads.length, 1);
  assert.ok(steps.indexOf(uploads[0]) > steps.indexOf(protect[1]));
  assert.equal(uploads[0].if, undefined);
  assert.deepEqual(uploads[0].with?.path.trim().split(/\r?\n/), [
    '${{ runner.temp }}/sixstack-encrypted-only/SixStack-Beta.zip.age',
    '${{ runner.temp }}/sixstack-encrypted-only/SHA256SUMS.txt',
  ]);
});
