import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BetaDiagnostics, isBetaVersion, redact, zip } from '../src/main/beta';
import { pickInstaller } from '../src/main/updater';
test('beta artifact identity cannot enter stable installer channel', () => {
  assert.ok(isBetaVersion('0.5.2-beta.12')); assert.ok(!isBetaVersion('0.5.1'));
  assert.equal(pickInstaller({ tag_name: 'beta', assets: [{ name: 'SixStack-Beta-Setup-0.5.2-beta.12.exe', size: 1, browser_download_url: '' }] }), undefined);
});
test('diagnostics require explicit opt in, persist, redact and delete on opt out', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beta-'));
  try {
    const d = new BetaDiagnostics(dir, '/home/tester'); d.capture('secret'); assert.equal(d.logs(), '');
    d.consent(true); d.capture(new Error('token=abcdef /home/tester/private Bearer abcdef sk-abcdef C:\\Users\\Alice\\file'));
    assert.ok(!d.logs().includes('abcdef')); assert.ok(!d.logs().includes('Alice')); assert.ok(!d.logs().includes('/home/tester'));
    assert.ok(new BetaDiagnostics(dir, '/home/tester').enabled);
    d.capture('a'.repeat(100000)); assert.ok(Buffer.byteLength(d.logs()) <= 65536);
    d.consent(false); assert.equal(d.logs(), ''); assert.ok(!fs.existsSync(path.join(dir, 'errors.txt')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('feedback zip central directory references stored files', () => {
  const archive = zip({ 'feedback.txt': Buffer.from('hello'), 'system.json': Buffer.from('{}') });
  assert.equal(archive.readUInt32LE(0), 0x04034b50);
  const end = archive.subarray(-22); assert.equal(end.readUInt32LE(0), 0x06054b50); assert.equal(end.readUInt16LE(10), 2);
  assert.equal(archive.readUInt32LE(end.readUInt32LE(16)), 0x02014b50);
  assert.equal(redact('password="hello world"', '/home/x'), 'password=[REDACTED]');
});
import { feedbackFiles } from '../src/main/beta';
test('feedback requires bounded text and includes optional files only by consent', () => {
  const d = new BetaDiagnostics('/nonexistent-beta-test-folder', '/home/tester');
  const files = feedbackFiles({ text: 'Bug at /home/tester/clips token=abc', logs: false }, { version: '0.5.2-beta.1' }, d);
  assert.deepEqual(Object.keys(files), ['feedback.txt', 'system.json']);
  assert.ok(!files['feedback.txt'].toString().includes('abc'));
  assert.throws(() => feedbackFiles({ text: '' }, {}, d));
  assert.throws(() => feedbackFiles({ text: 'x'.repeat(10001) }, {}, d));
  assert.throws(() => feedbackFiles({ text: 'bug', screenshot: 'data:image/png;base64,YmFk' }, {}, d));
  assert.equal(feedbackFiles({ text: 'bug', logs: true }, {}, d)['recent-errors.txt'].length, 0);
  const signature = Buffer.from([137,80,78,71,13,10,26,10]);
  assert.deepEqual(feedbackFiles({ text: 'bug', screenshot: 'data:image/png;base64,' + signature.toString('base64') }, {}, d)['screenshot.png'], signature);
});

test('legacy beta acceptance does not authorize saving names, explicit choice persists independently of diagnostics', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beta-name-consent-'));
  try {
    fs.writeFileSync(path.join(dir, 'consent.json'), JSON.stringify({ accepted: true, enabled: true }));
    const read = () => new BetaDiagnostics(dir, '/home/tester');
    assert.equal(read().evidenceConsent, false);
    read().consent(false, true);
    assert.equal(read().evidenceConsent, true);
    assert.equal(read().enabled, false);
    read().consent(true, false);
    assert.equal(read().evidenceConsent, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
import { readStableSettings } from '../src/main/beta';
test('first-run import reads only name, aspect, HUD scale and detection rate from the stable settings, read-only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beta-import-'));
  try {
    const userData = path.join(dir, 'Rivals Clipper'), root = path.join(dir, 'clips-root'), moved = path.join(dir, 'moved');
    fs.mkdirSync(userData, { recursive: true }); fs.mkdirSync(root, { recursive: true }); fs.mkdirSync(moved, { recursive: true });
    const stable = { playerName: ' Leithl ', hudAspect: 2.39, hudScale: 0.9, detectionFps: 15, aiToken: 'secret', rootFolder: 'X:\\clips', recordMic: true };
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(stable));
    const before = fs.readFileSync(path.join(root, 'settings.json'));
    assert.deepEqual(readStableSettings(userData, root), { playerName: 'Leithl', hudAspect: 2.39, hudScale: 0.9, detectionFps: 15 });
    assert.ok(fs.readFileSync(path.join(root, 'settings.json')).equals(before), 'stable settings untouched');
    // A library moved off the default location is found through the stable profile's pointer file.
    fs.writeFileSync(path.join(moved, 'settings.json'), JSON.stringify({ playerName: 'Moved', hudAspect: 99, hudScale: 1 }));
    fs.writeFileSync(path.join(userData, 'library-root.txt'), moved);
    assert.deepEqual(readStableSettings(userData, root), { playerName: 'Moved', hudScale: 1 });
    // Nothing to import, or an unreadable file, is simply no import.
    assert.equal(readStableSettings(path.join(dir, 'none'), path.join(dir, 'none')), undefined);
    fs.writeFileSync(path.join(moved, 'settings.json'), '{not json');
    assert.equal(readStableSettings(userData, root), undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
