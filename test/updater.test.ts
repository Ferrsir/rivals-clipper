import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Updater, busyReason, compareVersions, installerCommand, isInside, pickInstaller, type Release, type UpdateState } from '../src/main/updater';

const bytes = Buffer.from('fake installer bytes');
const sha = createHash('sha256').update(bytes).digest('hex');

function release(version: string, digest: string | null = `sha256:${sha}`): Release {
  return {
    tag_name: `v${version}`,
    body: 'notes',
    assets: [
      { name: 'latest.yml', size: 10, browser_download_url: 'https://x/latest.yml' },
      { name: `RivalsClipper-Setup-${version}.exe`, size: bytes.length, browser_download_url: 'https://x/setup.exe', digest },
    ],
  };
}

function fakeFetch(rel: Release | 404, file = bytes) {
  return async (url: string) => {
    if (url.includes('api.github.com')) {
      if (rel === 404) return { ok: false, status: 404, json: async () => ({}), body: null, headers: { get: () => null } };
      return { ok: true, status: 200, json: async () => rel, body: null, headers: { get: () => null } };
    }
    return { ok: true, status: 200, json: async () => ({}), body: new Blob([file]).stream(), headers: { get: () => String(file.length) } };
  };
}

function setup(opts: { rel: Release | 404; file?: Buffer; busy?: { gameRunning: boolean; clipping: boolean }; library?: string; installDir?: string }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-update-'));
  const spawned: string[][] = [];
  const states: UpdateState[] = [];
  let quits = 0;
  const source = { release: opts.rel };
  const lifecycle = { sessionEnding: false };
  let response: Promise<Release | 404> | undefined;
  function holdNextMetadata() {
    let complete!: (value: Release | 404) => void;
    response = new Promise(resolve => { complete = resolve; });
    return complete;
  }
  const busy = opts.busy ?? { gameRunning: false, clipping: false };
  const u = new Updater({
    currentVersion: '0.2.9',
    downloadDir: dir,
    installDir: opts.installDir ?? 'F:\\New folder\\Rivals Clipper',
    libraryFolder: () => opts.library ?? 'F:\\RivalsClips',
    busy: () => busy,
    quit: () => { quits++; },
    sessionEnding: () => lifecycle.sessionEnding,
    onChange: (s) => states.push(s),
    pid: 4242,
    platform: 'win32',
    packaged: true,
    fetch: (async (url: string) => {
      if (!url.includes('api.github.com') || !response) return fakeFetch(source.release, opts.file)(url);
      const waiting = response;
      response = undefined;
      return fakeFetch(await waiting, opts.file)(url);
    }) as never,
    spawn: (cmd, args) => { spawned.push([cmd, ...args]); },
  });
  return { u, dir, spawned, states, busy, source, lifecycle, holdNextMetadata, quits: () => quits };
}

test('versions compare by number, not text', () => {
  assert.ok(compareVersions('0.2.10', '0.2.9') > 0);
  assert.ok(compareVersions('v0.3.0', '0.2.9') > 0);
  assert.equal(compareVersions('0.2.9', 'v0.2.9'), 0);
  assert.ok(compareVersions('0.2.8', '0.2.9') < 0);
});

test('picks the Setup exe, not latest.yml or blockmaps', () => {
  assert.equal(pickInstaller(release('0.3.0'))?.name, 'RivalsClipper-Setup-0.3.0.exe');
  assert.equal(pickInstaller({ tag_name: 'v1', assets: [{ name: 'RivalsClipper-Setup-0.3.0.exe.blockmap', size: 1, browser_download_url: '' }] }), undefined);
});

test('a library inside the app folder is caught, a sibling folder is not', () => {
  assert.ok(isInside('F:\\New folder\\Rivals Clipper\\clips', 'F:\\New folder\\Rivals Clipper'));
  assert.ok(isInside('f:\\new folder\\rivals clipper', 'F:\\New folder\\Rivals Clipper'));
  assert.ok(!isInside('F:\\RivalsClips', 'F:\\New folder\\Rivals Clipper'));
  assert.ok(!isInside('F:\\New folder\\Rivals Clipper 2', 'F:\\New folder\\Rivals Clipper'));
});

test('Windows containment handles a literal two-dot folder, real parent segments, drives and UNC', () => {
  const p = 'F:/Apps/Rivals Clipper';
  assert.ok(isInside('f:\\Apps\\Rivals Clipper\\..Store\\Clips', p));
  assert.ok(isInside('F:/Apps/Rivals Clipper/./Clips/..', p), 'normalized equality still blocks');
  assert.ok(!isInside('F:/Apps/Rivals Clipper/..', p), 'actual parent is outside');
  assert.ok(!isInside('F:/Apps/Rivals Clipper/../..Store/Clips', p), 'actual sibling is outside');
  assert.ok(!isInside('C:/Apps/Rivals Clipper/..Store/Clips', p), 'different drive');
  const unc = '\\\\server\\share\\Rivals Clipper';
  assert.ok(isInside(`${unc}\\..Store\\Clips`, unc));
  assert.ok(!isInside('\\\\server\\other\\Rivals Clipper\\..Store\\Clips', unc), 'different UNC share');
});

test('busy while the game is open or a clip is saving', () => {
  assert.equal(busyReason({ gameRunning: false, clipping: false }), undefined);
  assert.match(busyReason({ gameRunning: true, clipping: false })!, /recording/);
  assert.match(busyReason({ gameRunning: false, clipping: true })!, /saved/);
});

test('installer command waits for this app to exit, then runs silently and reopens', () => {
  const f = "C:\\Users\\o'neil\\AppData\\Local\\Temp\\rivals-clipper-update\\RivalsClipper-Setup-0.3.0.exe";
  const cmd = installerCommand(4242, f, sha, bytes.length);
  assert.match(cmd, /Get-Process -Id 4242 /);
  assert.ok(cmd.includes(Buffer.from(f).toString('base64')));
  assert.ok(cmd.includes("'/S','--updated','--force-run'"));
});

test('check reports up to date, a newer release, or no releases', async () => {
  assert.equal((await setup({ rel: release('0.2.9') }).u.check()).phase, 'up-to-date');
  const s = await setup({ rel: release('0.3.0') }).u.check();
  assert.equal(s.phase, 'available');
  assert.equal(s.latest, '0.3.0');
  const none = await setup({ rel: 404 }).u.check();
  assert.equal(none.phase, 'up-to-date');
  assert.match(none.message!, /No releases/);
});

test('install downloads, checks the checksum, starts the installer and quits', async () => {
  const t = setup({ rel: release('0.3.0') });
  await t.u.check();
  const s = await t.u.install();
  assert.equal(s.phase, 'installing');
  assert.equal(t.quits(), 1);
  assert.equal(t.spawned.length, 1);
  assert.equal(t.spawned[0][0], path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  const file = path.join(t.dir, 'RivalsClipper-Setup-0.3.0.exe');
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.equal(t.spawned[0].at(-2), '-EncodedCommand');
  assert.ok(Buffer.from(t.spawned[0].at(-1)!, 'base64').toString('utf16le').includes(Buffer.from(file).toString('base64')));
  assert.ok(t.states.some((x) => x.phase === 'downloading'));
});

test('a download that does not match the checksum is thrown away', async () => {
  const t = setup({ rel: release('0.3.0', `sha256:${'0'.repeat(64)}`) });
  const s = await t.u.install();
  assert.equal(s.phase, 'error');
  assert.match(s.message!, /checksum/);
  assert.equal(t.spawned.length, 0);
  assert.equal(t.quits(), 0);
  assert.deepEqual(fs.readdirSync(t.dir), []);
});

for (const [label, digest] of Object.entries({
  absent: undefined, null: null, blank: '', unsupported: 'sha512:' + '0'.repeat(128),
  truncated: 'sha256:abcd', nonhex: 'sha256:' + 'X'.repeat(64), trailing: 'sha256:' + sha + '\n',
})) {
  test(`does not download or schedule an update with ${label} checksum metadata`, async () => {
    const rel = release('0.3.0');
    if (digest === undefined) delete rel.assets[1].digest;
    else rel.assets[1].digest = digest;
    const t = setup({ rel });
    assert.equal((await t.u.install()).phase, 'error');
    assert.match(t.u.status.message!, /valid SHA-256 checksum/);
    assert.equal(t.states.some((s) => s.phase === 'downloading'), false);
    assert.deepEqual(fs.readdirSync(t.dir), []);
    assert.equal(await t.u.onQuit(), false);
    assert.equal(t.spawned.length, 0);
    assert.equal(t.quits(), 0);
  });
}

test('accepts valid uppercase SHA-256 metadata with matching inert bytes', async () => {
  const t = setup({ rel: release('0.3.0', ('sha256:' + sha).toUpperCase()) });
  assert.equal((await t.u.install()).phase, 'installing');
  assert.equal(t.spawned.length, 1); // injected recorder, never a process
});

test('while recording, the install waits and runs once the game closes', async () => {
  const t = setup({ rel: release('0.3.0'), busy: { gameRunning: true, clipping: false } });
  const s = await t.u.install();
  assert.equal(s.phase, 'waiting');
  assert.equal(t.spawned.length, 0);
  await t.u.idle(); // still recording
  assert.equal(t.spawned.length, 0);
  t.busy.gameRunning = false;
  await t.u.idle();
  assert.equal(t.spawned.length, 1);
  await new Promise((r) => setImmediate(r));
  assert.equal(t.quits(), 1);
});

test('a waiting install can be called off', async () => {
  const t = setup({ rel: release('0.3.0'), busy: { gameRunning: true, clipping: false } });
  await t.u.install();
  assert.equal(t.u.cancel().phase, 'ready');
  t.busy.gameRunning = false;
  await t.u.idle();
  assert.equal(t.spawned.length, 0);
});

test('refuses when the clips folder is inside the app folder', async () => {
  const t = setup({ rel: release('0.3.0'), library: 'F:\\New folder\\Rivals Clipper\\RivalsClips' });
  const s = await t.u.install();
  assert.equal(s.phase, 'error');
  assert.match(s.message!, /inside the app folder/);
  assert.equal(t.spawned.length, 0);
});

test('an install waiting on the game runs when the app closes instead of being lost', async () => {
  const t = setup({ rel: release('0.3.0'), busy: { gameRunning: true, clipping: false } });
  assert.equal((await t.u.install()).phase, 'waiting');
  assert.equal(t.spawned.length, 0);
  // The flag that held it was stale (or the game closed first): the app closing installs it.
  t.busy.gameRunning = false;
  assert.equal(await t.u.onQuit(), true);
  assert.equal(t.spawned.length, 1);
  assert.equal(t.quits(), 0, 'already quitting: does not ask to quit again');
  assert.equal(await t.u.onQuit(), false, 'only once');
  // Nothing queued: closing the app installs nothing.
  const idle = setup({ rel: release('0.3.0') });
  assert.equal(await idle.u.onQuit(), false);
});

test('"Install now anyway" skips the wait when the app wrongly thinks the game is open', async () => {
  const t = setup({ rel: release('0.3.0'), busy: { gameRunning: true, clipping: false } });
  assert.equal((await t.u.install()).phase, 'waiting');
  assert.equal((await t.u.install(true)).phase, 'installing');
  assert.equal(t.spawned.length, 1);
  assert.equal(t.quits(), 1);
  // The app then closes: the install that was queued must not start a second time.
  assert.equal(await t.u.onQuit(), false);
  t.busy.gameRunning = false;
  await t.u.idle();
  assert.equal(t.spawned.length, 1);
});

test('"Install now anyway" still waits for a clip that is being saved', async () => {
  const t = setup({ rel: release('0.3.0'), busy: { gameRunning: true, clipping: true } });
  assert.equal((await t.u.install(true)).phase, 'waiting');
  assert.equal(t.spawned.length, 0);
});

test('shutdown suppresses queued updates when Windows is ending the session', async t => {
  const app = setup({ rel: release('0.3.0'), busy: { gameRunning: false, clipping: true } });
  t.after(() => fs.rmSync(app.dir, { recursive: true, force: true }));
  assert.equal((await app.u.install()).phase, 'waiting');
  app.busy.clipping = false;
  assert.equal(await app.u.onQuit({ sessionEnding: true }), false);
  await app.u.idle();
  assert.equal(app.spawned.length, 0);
});

test('shutdown uses the pre-cleanup game snapshot and suppresses late idle callbacks', async t => {
  const app = setup({ rel: release('0.3.0'), busy: { gameRunning: true, clipping: true } });
  t.after(() => fs.rmSync(app.dir, { recursive: true, force: true }));
  assert.equal((await app.u.install()).phase, 'waiting');
  app.u.beginShutdown(); // main.ts does this before recorder/watch cleanup resets flags.
  app.busy.gameRunning = false;
  app.busy.clipping = false;
  await app.u.idle(); // a clip-check finally callback arrives while the app is quitting.
  assert.equal(await app.u.onQuit(), false);
  assert.equal(app.spawned.length, 0);
  assert.equal(app.quits(), 0);
});

test('if gameplay was already closed, graceful shutdown waits for cleanup before one handoff', async t => {
  const app = setup({ rel: release('0.3.0'), busy: { gameRunning: false, clipping: true } });
  t.after(() => fs.rmSync(app.dir, { recursive: true, force: true }));
  assert.equal((await app.u.install()).phase, 'waiting');
  app.u.beginShutdown();
  app.busy.clipping = false;
  await app.u.idle();
  assert.equal(app.spawned.length, 0);
  assert.equal(await app.u.onQuit(), true);
  assert.equal(await app.u.onQuit(), false);
  assert.equal(app.spawned.length, 1);
  assert.equal(app.quits(), 0);
});

test('the app does not quit when the installer could not be started', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-update-'));
  let quits = 0;
  const u = new Updater({
    currentVersion: '0.2.9', downloadDir: dir, installDir: 'F:\\App', libraryFolder: () => 'F:\\RivalsClips',
    busy: () => ({ gameRunning: false, clipping: false }), quit: () => { quits++; }, onChange: () => {}, pid: 1, platform: 'win32', packaged: true,
    fetch: fakeFetch(release('0.3.0')) as never, spawn: async () => { throw new Error('spawn powershell.exe ENOENT'); },
  });
  const s = await u.install();
  assert.equal(s.phase, 'error');
  assert.match(s.message!, /ENOENT/);
  assert.equal(quits, 0);
});

test('a newer release replaces a queued install instead of leaving it stuck', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-update-'));
  let rel = release('0.3.0');
  const lines: string[] = [];
  const spawned: string[] = [];
  const busy = { gameRunning: true, clipping: false };
  const u = new Updater({
    currentVersion: '0.2.9', downloadDir: dir, installDir: 'F:\\App', libraryFolder: () => 'F:\\RivalsClips',
    busy: () => busy, quit: () => {}, onChange: () => {}, pid: 1, platform: 'win32', packaged: true,
    fetch: (async (url: string) => fakeFetch(rel)(url)) as never, spawn: p => { spawned.push(p); }, log: (l) => lines.push(l),
  });
  assert.equal((await u.install()).phase, 'waiting');
  rel = release('0.3.1');
  const s = await u.check();
  assert.equal(s.phase, 'available');
  assert.equal(s.latest, '0.3.1');
  busy.gameRunning = false;
  await u.idle();
  assert.equal(spawned.length, 0, 'the old queued install is dropped');
  busy.gameRunning = true;
  assert.equal((await u.install()).phase, 'waiting');
  busy.gameRunning = false;
  assert.ok(await u.onQuit());
  await new Promise((r) => setImmediate(r));
  assert.ok(lines.some((l) => l.startsWith('waiting 0.3.1')), lines.join('\n'));
  assert.ok(lines.some((l) => l.startsWith('started installer')));
});

for (const mode of ['idle', 'quit', 'force'] as const) {
  for (const invalid of ['missing', 'same-size replacement', 'truncated'] as const) {
    test(`cached ${invalid} never schedules or quits via ${mode}`, async t => {
      const app = setup({ rel: release('0.3.0'), busy: { gameRunning: true, clipping: false } });
      t.after(() => fs.rmSync(app.dir, { recursive: true, force: true }));
      assert.equal((await app.u.install()).phase, 'waiting');
      const file = path.join(app.dir, 'RivalsClipper-Setup-0.3.0.exe');
      if (invalid === 'missing') fs.unlinkSync(file);
      else fs.writeFileSync(file, invalid === 'truncated' ? 'x' : Buffer.alloc(bytes.length, 37));
      app.busy.gameRunning = false;
      if (mode === 'idle') await app.u.idle();
      else if (mode === 'quit') assert.equal(await app.u.onQuit(), false);
      else await app.u.install(true);
      assert.equal(app.u.status.phase, 'error');
      assert.equal(app.spawned.length, 0);
      assert.equal(app.quits(), 0);
      assert.equal(await app.u.onQuit(), false);
    });
  }
}

for (const kind of ['digest', 'absent digest', 'version mismatch', 'withdrawn', 'size', 'url', 'not newer', 'draft', 'prerelease'] as const) {
  test(`fresh release metadata invalidates a queued receipt: ${kind}`, async t => {
    const rel = release('0.3.0');
    const app = setup({ rel, busy: { gameRunning: true, clipping: false } });
    t.after(() => fs.rmSync(app.dir, { recursive: true, force: true }));
    assert.equal((await app.u.install()).phase, 'waiting');
    const changed = release('0.3.0');
    if (kind === 'digest') changed.assets[1].digest = 'sha256:' + 'b'.repeat(64);
    else if (kind === 'absent digest') changed.assets[1].digest = null;
    else if (kind === 'version mismatch') changed.assets[1].name = 'RivalsClipper-Setup-0.4.0.exe';
    else if (kind === 'size') changed.assets[1].size++;
    else if (kind === 'url') changed.assets[1].browser_download_url += '?v=2';
    else if (kind === 'draft') changed.draft = true;
    else if (kind === 'prerelease') changed.prerelease = true;
    app.source.release = kind === 'withdrawn' ? 404 : kind === 'not newer' ? release('0.2.9') : changed;
    await app.u.check();
    app.busy.gameRunning = false;
    await app.u.idle();
    assert.equal(await app.u.onQuit(), false);
    assert.equal(app.spawned.length, 0);
    assert.equal(app.quits(), 0);
  });
}

test('a preexisting cache file cannot mint a receipt when the release has no digest', async t => {
  const app = setup({ rel: release('0.3.0', null) });
  t.after(() => fs.rmSync(app.dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(app.dir, 'RivalsClipper-Setup-0.3.0.exe'), bytes);
  assert.equal((await app.u.install()).phase, 'error');
  assert.equal(app.spawned.length, 0);
  assert.equal(app.quits(), 0);
});

test('the supported handoff waits, locks, hashes, and only then schedules the bound name', () => {
  const cmd = installerCommand(42, 'C:\\Cache\\RivalsClipper-Setup-1.2.3.exe', sha, bytes.length);
  const order = ['WaitForExit(180000)', 'ReparsePoint', '[IO.FileShare]::Read', '$f.Length', 'ComputeHash($f)', sha, 'Start-Process', '$f.Dispose()'];
  assert.deepEqual(order.map(x => cmd.indexOf(x)), order.map(x => cmd.indexOf(x)).sort((a, b) => a - b));
  assert.ok(order.every(x => cmd.includes(x)));
  assert.throws(() => installerCommand(42, 'C:\\Cache\\other.exe', sha, bytes.length));
  assert.throws(() => installerCommand(42, 'RivalsClipper-Setup-1.2.3.exe', '0', bytes.length));
});

test('an unobserved same-tag replacement between download and quit is denied using fresh metadata', async t => {
  const app = setup({ rel: release('0.3.0'), busy: { gameRunning: true, clipping: false } });
  t.after(() => fs.rmSync(app.dir, { recursive: true, force: true }));
  assert.equal((await app.u.install()).phase, 'waiting');
  app.source.release = release('0.3.0', 'sha256:' + '7'.repeat(64));
  app.busy.gameRunning = false;
  assert.equal(await app.u.onQuit(), false);
  assert.equal(app.u.status.phase, 'error');
  assert.equal(app.spawned.length, 0);
  assert.equal(app.quits(), 0);
});

test('an unavailable release cannot schedule a queued install; retry checks for a fresh release', async t => {
  const app = setup({ rel: release('0.3.0'), busy: { gameRunning: true, clipping: false } });
  t.after(() => fs.rmSync(app.dir, { recursive: true, force: true }));
  await app.u.install();
  app.source.release = 404;
  app.busy.gameRunning = false;
  await app.u.idle();
  assert.equal(app.u.status.phase, 'error');
  assert.equal(app.spawned.length, 0);
  assert.equal((await app.u.install()).phase, 'up-to-date');
  assert.equal(app.quits(), 0);
});

test('concurrent valid requests schedule a single mock launcher', async t => {
  const app = setup({ rel: release('0.3.0'), busy: { gameRunning: false, clipping: false } });
  t.after(() => fs.rmSync(app.dir, { recursive: true, force: true }));
  await Promise.all([app.u.install(), app.u.install(true)]);
  assert.equal(app.spawned.length, 1);
  assert.equal(app.quits(), 1);
});

// Exercise the actual Windows PowerShell verifier, with its only installer dispatch replaced by
// a receipt marker in the test script before execution. No installer process runs or gets built.
test('Windows PowerShell validates inert data after exit and never dispatches changed/missing bytes', {
  skip: process.platform !== 'win32',
}, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-verify-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "owner's temp");
  fs.mkdirSync(dir);
  const file = path.join(dir, 'RivalsClipper-Setup-0.3.0.exe');
  const launch = "Start-Process -FilePath $p -ArgumentList '/S','--updated','--force-run' -ErrorAction Stop";
  const original = installerCommand(2147483647, file, sha, bytes.length);
  assert.equal(original.split(launch).length, 2);
  const verifyOnly = original.replace(launch, "Write-Output 'verified-fixture'");
  assert.doesNotMatch(verifyOnly, /Start-Process/);
  const host = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  for (const data of [undefined, Buffer.alloc(bytes.length, 12), bytes]) {
    if (data) fs.writeFileSync(file, data);
    const result = spawnSync(host, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(verifyOnly, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 12_000 });
    assert.ifError(result.error);
    assert.equal(result.status === 0, data === bytes);
    assert.equal(result.stdout.includes('verified-fixture'), data === bytes);
  }
});

for (const mode of ['idle', 'quit', 'force'] as const) {
  test(`cancel revokes a queued ${mode} handoff while fresh metadata is pending`, async t => {
    const rel = release('0.3.0');
    const app = setup({ rel, busy: { gameRunning: true, clipping: false } });
    t.after(() => fs.rmSync(app.dir, { recursive: true, force: true }));
    assert.equal((await app.u.install()).phase, 'waiting');
    const complete = app.holdNextMetadata();
    app.busy.gameRunning = false;
    const handoff = mode === 'idle' ? app.u.idle() : mode === 'quit' ? app.u.onQuit() : app.u.install(true);
    assert.equal(app.u.cancel().phase, 'ready');
    complete(rel);
    const result = await handoff;
    if (mode === 'quit') assert.equal(result, false);
    assert.equal(app.u.status.phase, 'ready');
    await app.u.idle();
    assert.equal(app.spawned.length, 0);
    assert.equal(app.quits(), 0);
  });
}

test('late network failure does not turn a canceled handoff into an error or quit', async t => {
  const app = setup({ rel: release('0.3.0'), busy: { gameRunning: true, clipping: false } });
  t.after(() => fs.rmSync(app.dir, { recursive: true, force: true }));
  await app.u.install();
  const complete = app.holdNextMetadata();
  app.busy.gameRunning = false;
  const handoff = app.u.idle();
  app.u.cancel();
  complete(404);
  await handoff;
  assert.equal(app.u.status.phase, 'ready');
  assert.equal(app.spawned.length, 0);
  assert.equal(app.quits(), 0);
});

test('an in-flight idle handoff yields to graceful shutdown and does not bypass its game snapshot', async t => {
  const rel = release('0.3.0');
  const app = setup({ rel, busy: { gameRunning: true, clipping: false } });
  t.after(() => fs.rmSync(app.dir, { recursive: true, force: true }));
  await app.u.install();
  const complete = app.holdNextMetadata();
  app.busy.gameRunning = false;
  const idle = app.u.idle();
  app.busy.gameRunning = true;
  app.u.beginShutdown();
  app.busy.gameRunning = false;
  const quit = app.u.onQuit();
  complete(rel);
  await idle;
  assert.equal(await quit, false);
  assert.equal(app.spawned.length, 0);
  assert.equal(app.quits(), 0);
});

test('a Windows session ending during the metadata check stops the graceful-quit handoff', async t => {
  const rel = release('0.3.0');
  const app = setup({ rel, busy: { gameRunning: false, clipping: true } });
  t.after(() => fs.rmSync(app.dir, { recursive: true, force: true }));
  await app.u.install();
  const complete = app.holdNextMetadata();
  app.u.beginShutdown();
  app.busy.clipping = false;
  const quit = app.u.onQuit();
  await Promise.resolve();
  app.lifecycle.sessionEnding = true;
  complete(rel);
  assert.equal(await quit, false);
  assert.equal(app.spawned.length, 0);
  assert.equal(app.quits(), 0);
});

test('a library moved into the install folder while waiting is protected before dispatch', async t => {
  const options = { rel: release('0.3.0'), busy: { gameRunning: true, clipping: false }, library: 'F:\\RivalsClips' };
  const app = setup(options);
  t.after(() => fs.rmSync(app.dir, { recursive: true, force: true }));
  await app.u.install();
  options.library = 'F:\\New folder\\Rivals Clipper\\Clips';
  app.busy.gameRunning = false;
  await app.u.idle();
  assert.equal(app.u.status.phase, 'error');
  assert.match(app.u.status.message!, /inside the app folder/);
  assert.equal(app.spawned.length, 0);
  assert.equal(app.quits(), 0);
});

test('queued handoff protects a real nested ..Store clips folder but accepts a real sibling', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-path-boundary-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const installDir = path.join(root, 'Rivals Clipper');
  const nested = path.join(installDir, '..Store', 'Clips');
  const sibling = path.join(root, 'Rivals Clipper 2', 'Clips');
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(sibling, { recursive: true });
  assert.ok(fs.lstatSync(nested).isDirectory());
  assert.ok(fs.lstatSync(sibling).isDirectory());
  const options = { rel: release('0.3.0'), busy: { gameRunning: true, clipping: false }, library: sibling, installDir };
  const app = setup(options);
  t.after(() => fs.rmSync(app.dir, { recursive: true, force: true }));
  assert.equal((await app.u.install()).phase, 'waiting');
  options.library = nested;
  app.busy.gameRunning = false;
  await app.u.idle();
  assert.equal(app.u.status.phase, 'error');
  assert.match(app.u.status.message!, /inside the app folder/);
  assert.equal(app.spawned.length, 0);
  assert.equal(app.quits(), 0);
  options.library = sibling;
  assert.equal((await app.u.install()).phase, 'installing');
  assert.equal(app.spawned.length, 1);
  assert.equal(app.quits(), 1);
});
