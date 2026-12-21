// The microphone is opt-in: off by default, off for settings files written before it was, and the recorder
// only asks the audio helper for a mic when the setting is on.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SETTINGS, loadSettings, paths, sanitizeSettings, type Settings } from '../src/main/settings';
import { LocalRecorder } from '../src/main/capture/local-recorder';
import { audioCaptureArgs } from '../src/main/capture/audio-helper';

const fixture = fs.readFileSync(path.join(__dirname, '../../test/fixtures/gop10.mpegts'));

test('the mic is off by default', () => {
  assert.equal(DEFAULT_SETTINGS.recordMic, false);
  assert.equal(sanitizeSettings({}).recordMic, false);
  assert.equal(sanitizeSettings({ recordMic: 'yes' }).recordMic, false);
  assert.equal(sanitizeSettings({ recordMic: true }).recordMic, true);
});

function withSettingsFile(file: Record<string, unknown>): Settings {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mic-optin-'));
  fs.writeFileSync(paths(root).settings, JSON.stringify(file));
  try {
    return loadSettings(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('a settings file from when the mic was on by default is switched off once; a later choice sticks', () => {
  const old = withSettingsFile({ recordMic: true, micDeviceId: 'headset' });
  assert.equal(old.recordMic, false);
  assert.equal(old.micDeviceId, 'headset', 'the chosen device is kept for when they turn it on');
  assert.equal(old.micOptInVersion, DEFAULT_SETTINGS.micOptInVersion);
  // Saved again after the migration with the mic on: that is a choice.
  assert.equal(withSettingsFile({ recordMic: true, micOptInVersion: DEFAULT_SETTINGS.micOptInVersion }).recordMic, true);
  assert.equal(withSettingsFile({ recordMic: false, micOptInVersion: DEFAULT_SETTINGS.micOptInVersion }).recordMic, false);
});

test('the audio helper gets --mic only when asked for one', () => {
  assert.deepEqual(audioCaptureArgs({ gamePid: 42, desktopAudio: false, bufferMs: 1000 }), ['capture', '--game-pid', '42']);
  assert.deepEqual(audioCaptureArgs({ gamePid: 42, desktopAudio: false, mic: 'default', bufferMs: 1000 }), ['capture', '--game-pid', '42', '--mic', 'default']);
});

async function startRecorder(settings: Settings): Promise<{ helperArgs: string[][]; micRecorded: boolean | undefined }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mic-rec-'));
  const helperArgs: string[][] = [];
  const events = new EventEmitter();
  const child = Object.assign(events, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null,
    kill() { this.exitCode = 0; setImmediate(() => events.emit('close', 0)); return true; } });
  const audio = () => Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, kill() { return true; } });
  const rec = new LocalRecorder(() => {}, {
    ffmpeg: async () => 'ffmpeg',
    probe: async () => ({ ok: true, width: 640, height: 360, encoder: { id: 'mf', gpuFrames: false }, adapters: [], tried: [] }),
    audioHelperPath: () => 'rc-audio-fake',
    spawnAudio: (_bin: string, args: string[]) => { helperArgs.push(args); return audio() as unknown as ChildProcessWithoutNullStreams; },
    spawnVideo: () => { queueMicrotask(() => child.stdout.write(fixture)); return child as unknown as ChildProcessWithoutNullStreams; },
  });
  try {
    const info = await rec.start(settings, { pid: 4242 }, root);
    return { helperArgs, micRecorded: info.micRecorded };
  } finally {
    await rec.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('the recorder records no mic with default settings', async () => {
  const r = await startRecorder({ ...DEFAULT_SETTINGS });
  assert.equal(r.helperArgs.length, 1);
  assert.ok(!r.helperArgs[0].includes('--mic'), `audio helper was started with ${r.helperArgs[0].join(' ')}`);
  assert.equal(r.micRecorded, false);
});

test('the recorder records the chosen mic on its own track once it is turned on', async () => {
  const on = await startRecorder({ ...DEFAULT_SETTINGS, recordMic: true, micDeviceId: 'headset-1' });
  assert.deepEqual(on.helperArgs[0].slice(on.helperArgs[0].indexOf('--mic')), ['--mic', 'headset-1']);
  assert.equal(on.micRecorded, true);
  const dflt = await startRecorder({ ...DEFAULT_SETTINGS, recordMic: true });
  assert.deepEqual(dflt.helperArgs[0].slice(dflt.helperArgs[0].indexOf('--mic')), ['--mic', 'default']);
});
