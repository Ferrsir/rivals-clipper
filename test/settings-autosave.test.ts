import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { assertUsableRoot, validateHotkey } from '../src/main/settings';

const repo = path.resolve(__dirname, '..', '..');
const CASES = ['', 'F9', 'f24', 'F25', 'k', 'K', 'Ctrl+K', 'Ctrl+Shift+K', 'Ctrl+', 'Ctrl+Alt', '+', 'Ctrl++', 'Ctrl+K+L', 'Alt+Space', 'CommandOrControl+Shift+F8', 'Num5', 'Ctrl+Banana', ' F9 ', 'Shift+;', 'Ctrl+Plus'];

test('hotkey rules: F-keys or modifiers, one key, known key names', () => {
  assert.equal(validateHotkey(''), '');
  assert.equal(validateHotkey('F9'), '');
  assert.equal(validateHotkey('Ctrl+Shift+K'), '');
  assert.match(validateHotkey('k'), /F-key/);
  assert.match(validateHotkey('F25'), /not a key/);
  assert.match(validateHotkey('Ctrl+'), /Use a key/);
  assert.match(validateHotkey('Ctrl+Alt'), /Add a key/);
  assert.match(validateHotkey('Ctrl+K+L'), /one key/);
});

test('the Settings form validates hotkeys exactly like the main process', () => {
  const sandbox: { sixHotkey?: { validateHotkey(v: string): string } } = {};
  vm.runInNewContext(fs.readFileSync(path.join(repo, 'renderer/hotkey.js'), 'utf8'), { window: sandbox, globalThis: sandbox });
  for (const c of CASES) assert.equal(sandbox.sixHotkey!.validateHotkey(c), validateHotkey(c), JSON.stringify(c));
});

test('a library folder is only switched to when it is absolute and writable', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sixstack-root-'));
  assert.throws(() => assertUsableRoot('relative/folder'), /full folder path/);
  assert.throws(() => assertUsableRoot(''), /full folder path/);
  const file = path.join(tmp, 'a-file');
  fs.writeFileSync(file, 'x');
  assert.throws(() => assertUsableRoot(path.join(file, 'nested')), /can't be used.*stays where it was/);
  const good = path.join(tmp, 'library');
  assertUsableRoot(good);
  assert.ok(fs.existsSync(path.join(good, 'clips')));
  assert.deepEqual(fs.readdirSync(good).filter((n) => n.startsWith('.sixstack-write-test')), []);
});

test('SixStack is the visible name while upgrade identifiers stay', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '0.5.1');
  assert.equal(pkg.build.nsis.shortcutName, 'SixStack');
  assert.equal(pkg.build.nsis.uninstallDisplayName, 'SixStack');
  // Kept so v0.5.1 users upgrade in place: install id, profile folder, installer asset name, executable.
  assert.equal(pkg.build.appId, 'com.ferris.rivalsclipper');
  assert.equal(pkg.productName, 'Rivals Clipper');
  assert.equal(pkg.build.productName, 'Rivals Clipper');
  assert.equal(pkg.build.win.artifactName, 'RivalsClipper-Setup-${version}.${ext}');
  const html = fs.readFileSync(path.join(repo, 'renderer/index.html'), 'utf8');
  assert.match(html, /<title>SixStack<\/title>/);
  assert.doesNotMatch(html, /Rivals ?Clipper/);
  const main = fs.readFileSync(path.join(repo, 'src/main/main.ts'), 'utf8');
  assert.match(main, /title: 'SixStack',\s+minWidth: 960,\s+minHeight: 640/);
});
