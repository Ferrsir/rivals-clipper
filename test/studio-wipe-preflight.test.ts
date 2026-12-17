import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { DEFAULT_SETTINGS } from '../src/main/settings';
import { mergeRules, readClipRules, requireSupportedClipRules } from '../src/main/studio/clip-rules';
import type { StudioContext } from '../src/main/studio/register';

const unavailable = /Studio can’t verify team wipes in this version/;
const supported = [
  'no team wipes, only triples', 'skip team-wipe clips, just show doubles', 'not just team wipes',
  'only triples, then add a team wipe to the title', 'title it “Team Wipe Montage”',
  'what is a team wipe?', 'drop the verified team wipe rule', 'not a team wipe', 'no Magik, only triples',
  'only wipe the top of the screen', 'wipe only the overlay area', 'no full team wipes, just doubles',
  'skip whole team wipes, show triples', 'not only entire team wipes', 'I don’t want team wipes, do triples only',
];
const unsupported = [
  'only team wipes', 'only confirmed team wipes', 'verified team wipes only',
  'team wipe montage', 'team-wipe reel', 'find actual team wipes', 'a compilation of team wipes',
  'only triples and team wipes', 'no slow-mo; team wipes only', 'team wipes clips only',
  'only full team wipes', 'only full-team wipes', 'just whole team wipes', 'use entire team wipes',
  'only confirmed full team wipes', 'a montage of entire team wipes', 'only wipes',
  'only a team wipe', 'just show me team wipes', 'include some team wipes',
];

test('the confirmed-wipe rule is scoped to the phrase, not unrelated rules or title text', () => {
  for(const input of supported) assert.doesNotThrow(() => requireSupportedClipRules(readClipRules(input)),input);
  for(const input of unsupported) assert.throws(() => requireSupportedClipRules(readClipRules(input)),unavailable,input);
  const asBefore = readClipRules('only team wipes');
  assert.throws(() => requireSupportedClipRules(mergeRules(asBefore, readClipRules('make it vertical'), 'make it vertical')),unavailable);
  assert.equal(mergeRules(asBefore, readClipRules('no team wipes, only triples'), 'no team wipes, only triples').minKills,3);
  for (const input of ['no team wipes, only triples', 'drop the confirmed team wipe rule', 'not just team wipes',
    'no full team wipes', 'skip whole team wipes', 'not only entire team wipes', 'I don’t want team wipes, do triples only', 'do not use an entire team wipe']) {
    assert.doesNotThrow(() => requireSupportedClipRules(mergeRules(asBefore, readClipRules(input), input)),input);
  }
});

test('real Studio IPC guards every automatic picker before touching project storage, tools, or providers', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'studio-ipc-preflight-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const imports = Module as unknown as { _load: (id: string, parent: unknown, isMain: boolean) => unknown };
  const previous = imports._load;
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  const electron = {
    app: { getPath: () => dir },
    ipcMain: {
      removeHandler: (channel: string) => handlers.delete(channel),
      handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(channel, handler),
    },
    BrowserWindow: {}, dialog: {}, safeStorage: {}, shell: {},
  };
  let register: typeof import('../src/main/studio/register').registerStudio;
  try {
    imports._load = function(id, parent, isMain) {
      return id === 'electron' ? electron : previous.call(this, id, parent, isMain);
    };
    register = require('../src/main/studio/register').registerStudio;
  } finally { imports._load = previous; }
  const calls = { settings: 0, ffmpeg: 0, provider: 0 };
  const ctx: StudioContext = {
    getSettings: () => {calls.settings++; return {...DEFAULT_SETTINGS,rootFolder:dir};},
    ffmpegPath: () => {calls.ffmpeg++; throw Error('should not call FFmpeg');},
    ai: {ask: async () => {calls.provider++; throw Error('should not call provider');}} as unknown as StudioContext['ai'],
  };
  const close = register(ctx);
  t.after(close);
  const project = {format:'tiktok',clips:[],clipRules:readClipRules('team-wipe reel')};
  const file = path.join(dir,'imported-fixture.mp4');
  fs.writeFileSync(file,'would be a long imported video, do not read it');
  const original = fs.readFileSync(file);
  const assets = [{kind:'video',file,durationSec:60,title:'Fixture',hasAudio:true}];
  for (const [name,args] of [
    ['studio:ideas:ai',['tiktok','confirmed team wipes only',1,assets]],
    ['studio:ideas:ai',['tiktok','team-wipe reel',1,[]]],
    ['studio:ideas:ai',['tiktok','only full team wipes',1,assets]],
    ['studio:ideas:apply',[{title:'Stored draft',clipIds:[],assets},'team wipe montage']],
    ['studio:ai:reviseReel',[project,'make it vertical',assets]],
    ['studio:ai:reviseReel',[{...project,clipRules:null},'only verified team wipes',assets]],
    ['studio:autoFill',[project,15]],
    ['studio:ai:pickClips',[project,15,[]]],
  ] as const) {
    assert.ok(handlers.has(name),name);
    await assert.rejects(handlers.get(name)!({},...args),unavailable,name);
    assert.deepEqual(calls,{settings:0,ffmpeg:0,provider:0},name);
    assert.deepEqual(fs.readdirSync(dir),['imported-fixture.mp4'],name);
  }
  // A supported local workflow still runs. Planning keeps the requested exclusion instead
  // of accidentally requiring wipes; manually saving a draft still works.
  const pickOnlyTriples = readClipRules('no team wipes, only triples');
  assert.deepEqual(await handlers.get('studio:autoFill')!({}, {...project,clipRules:pickOnlyTriples},15),[]);
  const saved = await handlers.get('studio:projects:save')!({}, {...project,id:'deadbeef1212',name:'Manual draft'});
  assert.ok(saved);
  assert.ok(fs.existsSync(path.join(dir,'studio','projects','deadbeef1212.json')));
  assert.deepEqual(fs.readFileSync(file),original);
  assert.equal(calls.ffmpeg,0);
  assert.equal(calls.provider,0);
});
