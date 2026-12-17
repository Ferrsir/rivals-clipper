import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAiClient } from '../src/main/ai-auth';
import { AiTagConsent, TAG_DATA_NOTICE } from '../src/main/ai-tag-consent';
import { DEFAULT_SETTINGS, loadSettings, sanitizeSettings } from '../src/main/settings';

const claude = { provider: 'claude' as const, rootFolder: 'Z:/Synthetic Library' };
const codex = { ...claude, provider: 'codex' as const };

test('fresh and legacy settings do not imply consent even with a logged-in or active provider', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rivals-consent-'));
  try {
    assert.equal(DEFAULT_SETTINGS.aiTagging, false);
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ aiTagging: true, aiProvider: 'claude', onboarded: true }));
    const s = loadSettings(dir);
    assert.equal(s.aiTagging, false);
    assert.equal(s.aiProvider, 'claude');
    assert.equal(s.onboarded, true);
    assert.equal(sanitizeSettings({ aiTagging: true }, s).aiTagging, false);
    assert.equal(new AiTagConsent(path.join(dir, 'consent.json')).allows(claude), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an explicit grant survives re-open, only for the same provider and library, and revocation survives restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rivals-consent-'));
  try {
    const file = path.join(dir, 'profile', 'consent.json');
    const grant = new AiTagConsent(file);
    grant.enable(claude);
    assert.equal(grant.allows(claude), true);
    assert.equal(grant.allows(codex), false);
    assert.equal(grant.allows({ ...claude, rootFolder: 'Z:/Other Library' }), false);
    assert.equal(new AiTagConsent(file).allows(claude), true);
    assert.equal(new AiTagConsent(path.join(dir, 'different-profile', 'consent.json')).allows(claude), false);
    grant.revoke();
    assert.equal(grant.allows(claude), false);
    assert.equal(new AiTagConsent(file).allows(claude), false);
    assert.equal(fs.existsSync(file), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('unrecognized, incomplete and corrupt grant records are not consent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rivals-consent-'));
  try {
    const file = path.join(dir, 'consent.json');
    for (const body of ['{', '{}', '{"version":0}', JSON.stringify({ ...claude, version: 2 }),
      JSON.stringify({ ...claude, provider: 'other', version: 1 }),
      JSON.stringify({ ...claude, rootFolder: '', version: 1 })]) {
      fs.writeFileSync(file, body);
      assert.equal(new AiTagConsent(file).allows(claude), false);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the consent disclosure covers stills, metadata, names, no video and no audio', () => {
  for (const part of ['four still images', 'victim heroes', 'names or chat', 'audio', 'full video']) {
    assert.match(TAG_DATA_NOTICE, new RegExp(part));
  }
});

test('actual AI client spawn is guarded and pinned using only a fixture CLI', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rivals-stub-cli-'));
  const originalPath = process.env.PATH;
  const calls = path.join(dir, 'stub.log');
  process.env.PATH = dir;
  try {
    const stub = path.join(dir, 'claude');
    fs.writeFileSync(stub, '#!/bin/sh\nwhile IFS= read -r line || [ -n "$line" ]; do :; done\nprintf "%s\\n" called >> "$RIVALS_CLIPPER_TEST_LOG"\nprintf "%s" \'{"result":"ok","is_error":false}\'\n', { mode: 0o755 });
    const previousLog = process.env.RIVALS_CLIPPER_TEST_LOG;
    process.env.RIVALS_CLIPPER_TEST_LOG = calls;
    try {
      const ai = createAiClient(() => 'claude');
      const c = new AbortController();
      const access = { provider: 'claude' as const, signal: c.signal };
      await assert.rejects(ai.ask({ prompt: 'synthetic' }, { ...access, provider: 'codex' }), /provider changed/i);
      let checks = 0;
      await assert.rejects(ai.ask({ prompt: 'synthetic' }, {
        ...access,
        beforeStart: () => { if (++checks === 3) throw new Error('disabled just before spawn'); },
      }), /just before spawn/);
      assert.equal(checks, 3);
      assert.equal(fs.existsSync(calls), false);
      assert.equal((await ai.ask({ prompt: 'synthetic' }, access)).text, 'ok');
      assert.equal(fs.readFileSync(calls, 'utf8'), 'called\n');
      c.abort();
      await assert.rejects(ai.ask({ prompt: 'synthetic' }, access));
      assert.equal(fs.readFileSync(calls, 'utf8'), 'called\n');
    } finally {
      if (previousLog === undefined) delete process.env.RIVALS_CLIPPER_TEST_LOG;
      else process.env.RIVALS_CLIPPER_TEST_LOG = previousLog;
    }
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('withdrawal stops an in-flight fixture CLI and cleans its private working directory', { skip: process.platform === 'win32', timeout: 6_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rivals-stub-cli-stop-'));
  const originalPath = process.env.PATH;
  const originalLog = process.env.RIVALS_CLIPPER_TEST_LOG;
  const marker = path.join(dir, 'started');
  process.env.PATH = dir;
  process.env.RIVALS_CLIPPER_TEST_LOG = marker;
  const controller = new AbortController();
  try {
    fs.writeFileSync(path.join(dir, 'claude'), '#!/bin/sh\nwhile IFS= read -r line || [ -n "$line" ]; do :; done\npwd > "$RIVALS_CLIPPER_TEST_LOG"\nexec /bin/sleep 5\n', { mode: 0o755 });
    const ai = createAiClient(() => 'claude');
    const task = ai.ask({ prompt: 'synthetic' }, { provider: 'claude', signal: controller.signal });
    const rejected = assert.rejects(task, { name: 'AbortError' });
    for (let tries = 0; !fs.existsSync(marker) && tries < 200; tries++) await new Promise((r) => setTimeout(r, 5));
    const work = fs.readFileSync(marker, 'utf8').trim();
    assert.ok(work.startsWith(os.tmpdir()) && fs.existsSync(work));
    controller.abort();
    await rejected;
    assert.equal(fs.existsSync(work), false);
  } finally {
    controller.abort();
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    if (originalLog === undefined) delete process.env.RIVALS_CLIPPER_TEST_LOG;
    else process.env.RIVALS_CLIPPER_TEST_LOG = originalLog;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
