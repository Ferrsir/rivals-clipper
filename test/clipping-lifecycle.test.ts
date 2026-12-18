import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { AiTagConsent } from '../src/main/ai-tag-consent';
import ts from 'typescript';
import { writeSidecar } from '../src/main/clip-store';
import { StreakTracker } from '../src/main/streak';
import { FinalHitGate, isVerifiedFinalHit, requiredReplaySeconds, DETECTION_SLACK_MS } from '../src/main/highlight-rule';
import { DEFAULT_SETTINGS } from '../src/main/settings';
import { MatchState, isPracticeMode, parseMaybeJson } from '../src/main/match-state';

// Exercise the real Electron event handlers without launching Electron or the game.
function harness() {
  let now = 100000;
  let active = false;
  const timers: Array<{ fn: () => void; due: number; cancelled: boolean }> = [];
  const starts: Array<{ file: string; past: number; cb: (video: any) => void }> = [];
  const saved: any[] = [];
  const taggingQueue: string[] = [];
  // No writes or user profile reads: the simulated app has a unique, nonexistent profile.
  const profile = path.join(os.tmpdir(), `rc-lifecycle-${randomUUID()}`);
  const state = new MatchState();
  const recorder = {
    info: { width: 320, height: 180, fps: 30, micRecorded: false },
    async startClip(file: string, _past: number, cb: (v: any) => void) {
      if (active) return;
      active = true; starts.push({ file, past: _past, cb });
    },
    stopClip() { active = false; },
  };
  const ctx = vm.createContext({ recorder, state, settings: { ...DEFAULT_SETTINGS },
    quitting: false, pending: undefined, stopTimer: undefined,
    streak: new StreakTracker({ preRollMs: 12000, postRollMs: 5000, maxClipMs: 90000 }),
    Date: class extends Date { static now() { return now; } }, path,
    lateBy: (at: number, n: number) => Math.max(0, n - at), clipFileName: () => `clip-${now}`,
    setTimeout: (fn: () => void, ms: number) => { const t = { fn, due: now + ms, cancelled: false }; timers.push(t); return t; },
    clearTimeout: (t: typeof timers[number]) => { t.cancelled = true; },
    FinalHitGate, isVerifiedFinalHit, requiredReplaySeconds, DETECTION_SLACK_MS, isPracticeMode, parseMaybeJson, log: { write() {} }, status() {}, writeSidecar: (c: any) => { saved.push(c); return { ...c, score: 0 }; },
    app: { getPath: (key: string) => { assert.equal(key, 'userData'); return profile; } }, AiTagConsent, AbortController,
    matchClips: [], pushClip() {}, tagger: { enqueue: (file: string) => taggingQueue.push(file), kick() {} }, updater: { idle() {} }, inMatch: false,
    lastDeathAt: -Infinity, hudGoneAt: undefined, engine: 'overwolf',
    fs, paths: () => ({ clips: path.join(profile, 'clips'), heroRoles: path.join(require('node:os').tmpdir(), 'rc-test-hero-roles.json') }), sidecarPath: (f: string) => f, updateSidecar: () => undefined,
  });
  const source = fs.readFileSync(path.join(__dirname, '../../src/main/main.ts'), 'utf8');
  // Load the same consent initialization and scope lookup that onClipSaved uses in the app.
  const code = [
    source.slice(source.indexOf('const tagConsent ='), source.indexOf('function readRootPointer')),
    source.slice(source.indexOf('function tagAccess()'), source.indexOf('function automaticTagging()')),
    source.slice(source.indexOf('async function beginClip'), source.indexOf('function setupGep')),
  ].join('\n');
  vm.runInContext(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, ctx);
  const advance = (to: number) => {
    now = to;
    for (const t of timers) if (!t.cancelled && t.due <= now) { t.cancelled = true; t.fn(); }
  };
  const complete = (i: number) => starts[i].cb({ filePath: `${starts[i].file}.mp4`, duration: 17000, startTimeEpoch: 88000 });
  return { ctx, starts, saved, taggingQueue, advance, complete };
}

test('saving a clip with a selected provider but no consent keeps the clip local', async () => {
  const h = harness();
  h.ctx.settings.aiProvider = 'codex';
  h.ctx.handleManualClip(); await Promise.resolve();
  h.ctx.stopCapture(); h.complete(0);
  await vm.runInContext('Promise.all([...clipChecks])', h.ctx);
  assert.equal(h.saved.length, 1);
  assert.deepEqual(h.taggingQueue, []);
});

test('new kills record while a previous mux saves; out-of-order callbacks keep ownership', async () => {
  const h = harness();
  h.ctx.handleKill(100000); await Promise.resolve();
  h.advance(105000);
  assert.equal(h.ctx.pending, undefined);
  h.advance(105100); h.ctx.handleKill(105100); await Promise.resolve();
  assert.equal(h.starts.length, 2);
  const second = h.ctx.pending;
  h.complete(0);
  assert.equal(h.ctx.pending, second, 'old save cannot clear new capture or its timer');
  assert.equal(h.saved[0].events.length, 1);
  h.advance(110100); h.complete(1);
  assert.equal(h.saved[1].events.length, 1);
  assert.equal(h.saved[1].events[0].at, 105100);
});

test('manual capture retains trigger and receives kills and assists without phantom kills', async () => {
  const h = harness();
  h.ctx.handleManualClip(); await Promise.resolve();
  h.advance(100500); h.ctx.handleKill(100500);
  h.ctx.onGameEvent('screen', 'assist', {}, 101000);
  h.advance(101100);
  assert.equal(h.starts.length, 1);
  assert.equal(h.ctx.pending.trigger, 'manual');
  assert.equal(h.ctx.pending.events.filter((e: any) => e.type === 'kill').length, 1);
  assert.equal(h.ctx.pending.events.filter((e: any) => e.type === 'assist').length, 1);
  h.ctx.stopCapture(); h.complete(0);
  assert.equal(h.saved[0].trigger, 'manual');
});

test('reverse save completion preserves each clip and its original match and dimensions', async () => {
  const h = harness();
  h.ctx.state.context.map = 'Original map';
  h.ctx.handleKill(100000); await Promise.resolve(); h.ctx.stopCapture();
  h.ctx.state.onMatchStart(); h.ctx.state.context.map = 'Next map';
  h.ctx.recorder.info.width = 640;
  h.advance(106000); h.ctx.handleKill(106000); await Promise.resolve(); h.ctx.stopCapture();
  h.complete(1); h.complete(0);
  assert.equal(h.saved[0].match.map, 'Next map');
  assert.equal(h.saved[1].match.map, 'Original map');
  assert.equal(h.saved[0].video.width, 640);
  assert.equal(h.saved[1].video.width, 320);
  assert.equal(h.ctx.matchClips.length, 1);
});

test('late kill enrichment cannot migrate an event into a later clip', async () => {
  const h = harness();
  h.ctx.handleKill(100000); await Promise.resolve();
  h.ctx.stopCapture(); h.complete(0);
  h.advance(100100); h.ctx.handleManualClip(); await Promise.resolve();
  h.advance(100500);
  assert.equal(h.ctx.pending.events.length, 0);
  assert.equal(h.saved[0].events.length, 1);
});

test('failed old startup cannot clear a newer clip', async () => {
  const h = harness();
  let reject!: (err: Error) => void;
  const original = h.ctx.recorder.startClip;
  h.ctx.recorder.startClip = () => new Promise((_resolve, r) => { reject = r; });
  h.ctx.handleManualClip();
  h.ctx.stopCapture();
  h.ctx.recorder.startClip = original;
  h.ctx.handleKill(100000); await Promise.resolve();
  const current = h.ctx.pending;
  reject(new Error('old start failed')); await Promise.resolve();
  assert.equal(h.ctx.pending, current);
});

test('an assist starts a clip on its own', async () => {
  const h = harness();
  h.ctx.onGameEvent('screen', 'assist', { victim: 'Mokka' }, 100000); await Promise.resolve();
  assert.equal(h.starts.length, 1);
  assert.equal(JSON.stringify(h.ctx.pending.events.map((e: any) => [e.type, e.victim])), JSON.stringify([['assist', 'Mokka']]));
});

test('Overwolf: kills while you are dead or spectating do not clip', async () => {
  const h = harness();
  h.ctx.state.onInfoUpdate('match_info', 'roster_0', { name: 'Me', is_local: true, is_alive: false }, 99000);
  h.ctx.state.onInfoUpdate('match_info', 'roster_1', { name: 'Mate', is_local: false, is_alive: true }, 99000);
  h.ctx.onGameEvent('gep', 'death', 1, 95000);
  h.ctx.onGameEvent('gep', 'kill', 1, 100000); await Promise.resolve();
  assert.equal(h.starts.length, 0);
  // A KO right as you die still counts.
  h.ctx.onGameEvent('gep', 'death', 2, 100500);
  h.ctx.onGameEvent('gep', 'kill', 2, 101000); await Promise.resolve();
  assert.equal(h.starts.length, 1);
});

test('Overwolf: a roster with nobody marked as you is spectating', () => {
  const s = new MatchState();
  s.onInfoUpdate('match_info', 'roster_0', { name: 'A', is_local: false }, 0);
  s.onInfoUpdate('match_info', 'roster_1', { name: 'B', is_local: false }, 0);
  assert.equal(s.notPlaying(1000), 'spectating');
  s.onInfoUpdate('match_info', 'roster_2', { name: 'Me', is_local: true, is_alive: true }, 0);
  assert.equal(s.notPlaying(1000), undefined);
});

test('a misread hero is unknown rather than guessed, and junk keeps independently known evidence', () => {
  const s = new MatchState();
  s.onInfoUpdate('game_info', 'local_hero', 'CBSBEADPOOL', 0);
  assert.equal(s.myHero, undefined);
  s.onInfoUpdate('game_info', 'local_hero', 'Deadpool', 0);
  s.onInfoUpdate('game_info', 'local_hero', 'R CAA', 0);
  assert.equal(s.myHero, 'Deadpool');
});

test('match_start clears the previous hero and a clip takes the hero recognised while it records', async () => {
  const h = harness();
  h.ctx.state.onInfoUpdate('game_info', 'local_hero', 'Deadpool', 0);
  h.ctx.onGameEvent('screen', 'match_start', undefined, 99000);
  assert.equal(h.ctx.state.myHero, undefined);
  h.ctx.handleKill(100000); await Promise.resolve();
  assert.equal(h.ctx.pending.hero, undefined);
  h.ctx.onInfoUpdate('game_info', 'local_hero', 'Magik');
  assert.equal(h.ctx.pending.hero, 'Magik');
});

// 2026-11-09 22:33 (0.2.7): a double at 3.3 s and 4.5 s, then the death; the clip ran 4 s on into the
// death screen. Now the death ends it a second later.
test('your death ends an auto clip a second after it', async () => {
  const h = harness();
  const stops: Array<number | undefined> = [];
  h.ctx.recorder.stopClip = (until?: number) => stops.push(until);
  h.ctx.handleKill(100000); await Promise.resolve();
  h.ctx.handleKill(101200);
  h.ctx.onGameEvent('screen', 'death', 1, 101700);
  h.advance(101800);
  assert.ok(h.ctx.pending, 'still waits briefly for a late report of a kill made just before the death');
  h.advance(106300);
  assert.equal(h.ctx.pending, undefined);
  assert.deepEqual(stops, [102700]);
});

test('a manual clip is not cut by a death', async () => {
  const h = harness();
  h.ctx.handleManualClip(); await Promise.resolve();
  const stopAt = h.ctx.streak.currentStopAt;
  h.ctx.onGameEvent('screen', 'death', 1, 100500);
  assert.equal(h.ctx.streak.currentStopAt, stopAt);
});

// 2026-11-09 18:42: two kills in the last second of a round, then the clip ran on into "CONTROL KRAKOA".
test('a clip ends where the match bar went away after its last kill', async () => {
  const h = harness();
  const stops: Array<number | undefined> = [];
  h.ctx.recorder.stopClip = (until?: number) => stops.push(until);
  h.ctx.handleKill(100000); await Promise.resolve();
  h.ctx.handleKill(100500);
  h.ctx.onGameEvent('screen', 'hud', false, 102000);
  h.advance(130000);
  assert.deepEqual(stops, [102300]);
});

test('the match bar coming back leaves the clip end alone', async () => {
  const h = harness();
  const stops: Array<number | undefined> = [];
  h.ctx.recorder.stopClip = (until?: number) => stops.push(until);
  h.ctx.handleKill(100000); await Promise.resolve();
  h.ctx.onGameEvent('screen', 'hud', false, 101000);
  h.ctx.onGameEvent('screen', 'hud', true, 101500);
  h.advance(130000);
  assert.deepEqual(stops, [105000]);
});

test('a round change ends the clip even when the match bar is back before the clip stops', async () => {
  const h = harness();
  const stops: Array<number | undefined> = [];
  h.ctx.recorder.stopClip = (until?: number) => stops.push(until);
  h.ctx.handleKill(100000); await Promise.resolve();
  h.ctx.onGameEvent('screen', 'hud', false, 102000);
  h.ctx.onGameEvent('screen', 'hud', true, 108000);
  h.advance(130000);
  assert.deepEqual(stops, [102300]);
});

test('a match bar lost long before the kills does not shorten the clip', async () => {
  const h = harness();
  const stops: Array<number | undefined> = [];
  h.ctx.recorder.stopClip = (until?: number) => stops.push(until);
  h.ctx.onGameEvent('screen', 'hud', false, 80000);
  h.ctx.handleKill(100000); await Promise.resolve();
  h.advance(130000);
  assert.deepEqual(stops, [105000]);
});


const proof = (rowId: number) => ({ source: 'local-hud-kill-feed', rowId, victim: 'FixtureFoe' });

function filtered(h: ReturnType<typeof harness>, n = 3) {
  h.ctx.engine = 'local';
  const candidateKill = h.ctx.handleKill;
  h.ctx.handleKill = (at: number, total?: number, evidence = total === undefined ? undefined : proof(total)) =>
    candidateKill(at, total, evidence);
  h.ctx.settings.limitAutoClips = true;
  h.ctx.settings.minimumFinalHits = n;
  h.ctx.settings.chainSeconds = 5;
}

test('opt-in: wait for three distinct final-hit events, include the entire pre-roll, and extend for a fourth', async () => {
  const h = harness(); filtered(h);
  h.ctx.onGameEvent('screen','kill',4,100000,proof(4));
  h.advance(100500); h.ctx.onGameEvent('screen','kill',4,100500,proof(4)); // same source counter
  h.ctx.onGameEvent('screen', 'assist', {}, 100600);
  h.ctx.onGameEvent('screen', 'streak', 5, 100700); // cumulative announcement is not a final hit
  h.advance(104000); h.ctx.onGameEvent('screen','kill',6,104000,proof(6)); // do not infer number 5
  assert.equal(h.starts.length,0);
  h.advance(108000); h.ctx.onGameEvent('screen','kill',8,108000,proof(8));
  assert.equal(h.starts.length,1);
  assert.equal(h.starts[0].past,12000 + 8000); // configured test tracker pre-roll plus first-to-last span
  assert.deepEqual(Array.from(h.ctx.pending.events,(e:any)=>e.total),[4,6,8]);
  h.advance(112000); h.ctx.onGameEvent('screen','kill',9,112000,proof(9));
  assert.equal(h.starts.length,1);
  assert.deepEqual(Array.from(h.ctx.pending.events,(e:any)=>e.total),[4,6,8,9]);
});

test('assists and streak banners cannot bridge two unrelated final hits; a manual save is not gated', () => {
  const h = harness(); filtered(h,2);
  h.ctx.onGameEvent('screen','kill',1,100000,proof(1));
  h.advance(104000); h.ctx.onGameEvent('gep','assist',{},104000);
  h.ctx.onGameEvent('gep','streak',2,104000);
  h.advance(106000); h.ctx.onGameEvent('screen','kill',2,106000,proof(2));
  assert.equal(h.starts.length,0);
  h.ctx.handleManualClip();
  assert.equal(h.starts.length,1);
  assert.equal(h.ctx.pending.trigger,'manual');
});

test('round, death, match start/end, and confirmed HUD breaks cannot carry hits to the next fight', () => {
  for (const barrier of ['round_start','death','match_start','match_end','hud']) {
    const h = harness(); filtered(h,2); h.ctx.settings.chainSeconds = 15;
    h.ctx.onGameEvent('screen','kill',1,100000,proof(1));
    h.advance(101000);
    if (barrier === 'hud') {
      h.ctx.onGameEvent('screen','hud',false,101000);
      h.advance(106000); h.ctx.onGameEvent('screen','hud',true,106000);
    } else h.ctx.onGameEvent('screen',barrier,{},101000);
    h.advance(106500); h.ctx.onGameEvent('screen','kill',2,106500,proof(2));
    assert.equal(h.starts.length,0,barrier);
  }
});

test('when enabled, settings do not change manual pre-roll, Practice Range exclusion, or missing-counter handling', () => {
  const h = harness(); filtered(h,2);
  h.ctx.state.context.gameType = 'Practice';
  h.ctx.handleKill(100000,1); h.ctx.handleKill(100200,2);
  assert.equal(h.starts.length,0);
  h.ctx.handleManualClip(); assert.equal(h.starts[0].past,30000);
  const g = harness(); filtered(g,2);
  g.ctx.handleKill(100000); g.ctx.handleKill(100100,7);
  assert.equal(g.starts.length,0);
});

test('the main handler ignores legacy totals, even with nearby synthesized rows', () => {
  // Use the real handler without the fixture-only proof default.
  const g = harness(); g.ctx.settings.limitAutoClips = true; g.ctx.settings.minimumFinalHits = 2;
  g.ctx.engine = 'local';
  for (const [ms,n] of [[3210,9],[4646,10],[6283,11]]) {
    const at = 100000 + ms; g.advance(at);
    g.ctx.onGameEvent('screen','kill_feed',{attacker:'Owner',victim:'FixtureFoe'},at);
    g.ctx.onGameEvent('screen','kill',n,at);
  }
  assert.equal(g.starts.length,0);
  g.ctx.onGameEvent('external','kill',12,106283,proof(4));
  g.ctx.onGameEvent('external','kill',13,106283,proof(5));
  assert.equal(g.starts.length,0);
});

test('qualified filtered clip respects a manual request while it is recording', () => {
  const h = harness(); filtered(h,2);
  h.ctx.handleKill(100000,1); h.ctx.handleKill(100100,2);
  h.ctx.handleManualClip();
  assert.equal(h.starts.length,1);
  assert.equal(h.ctx.pending.trigger,'manual');
  assert.equal(h.ctx.pending.hitRule,undefined);
});

test('save-time gate rechecks the real footage bounds and never recycles other files', async () => {
  for (const [count, expected] of [[2,0],[1,1]] as const) {
    const h = harness(); filtered(h,2); const moved:string[]=[];
    h.ctx.engine = 'overwolf'; // recorder behavior only; proofs are injected at the handler.
    h.ctx.isClipFile = () => true;
    h.ctx.shell = {trashItem: async(f:string)=>{moved.push(f);}};
    h.ctx.sendIfOpen = ()=>{}; h.ctx.win = {};
    h.ctx.handleKill(100000,1); h.ctx.handleKill(102000,2);
    const root = h.ctx.pending.hitRule.clipsRoot;
    const file = path.join(root,h.ctx.pending.fileName + '.mp4');
    h.ctx.stopCapture();
    h.starts[0].cb({filePath:file,startTimeEpoch:count===2?99000:101000,duration:5000});
    await vm.runInContext('Promise.all([...clipChecks])',h.ctx);
    assert.deepEqual(moved,expected?[file]:[]);
    assert.equal(h.ctx.matchClips.length,expected?0:1);
    assert.equal(h.saved.length,expected?0:1);
  }
  const h=harness(); filtered(h,2);
  h.ctx.isClipFile=()=>true;
  let trashed=false;h.ctx.shell={trashItem:async()=>{trashed=true;}};
  h.ctx.handleKill(100000,1);h.ctx.handleKill(102000,2);
  h.starts[0].cb({filePath:'different-existing.mp4',startTimeEpoch:101000,duration:5000});
  await vm.runInContext('Promise.all([...clipChecks])',h.ctx);
  assert.equal(trashed,false);assert.equal(h.saved.length,0);
});

test('death-screen correction can disqualify a clip, without tagging or broadcasting it as a saved highlight', async()=>{
  const h=harness(); filtered(h,2);
  h.ctx.engine='local';
  h.ctx.localFfmpeg=async()=>'synthetic';
  h.ctx.scanDeathScreen=async()=>[];
  h.ctx.deadSpans=()=>[];
  h.ctx.killWhileDead=(t:number)=>t>2;
  h.ctx.judgeClip=()=>({action:'trim',untilSec:1.9});
  h.ctx.isClipFile=()=>true; const recycled:string[]=[];
  h.ctx.shell={trashItem:async (f:string)=>{recycled.push(f);}};
  h.ctx.fs={...fs,existsSync:(f:string)=>f.endsWith('.cover.jpg')};
  h.ctx.sendIfOpen=()=>{};h.ctx.win={};
  h.ctx.trimClipFile=async()=>assert.fail('a rejected clip should not be transcoded');
  let broadcasts=0;h.ctx.pushClip=()=>broadcasts++;
  h.ctx.handleKill(100000,1); h.ctx.handleKill(102000,2);
  h.starts[0].cb({filePath:path.join(h.ctx.pending.hitRule.clipsRoot,h.ctx.pending.fileName+'.mp4'),startTimeEpoch:99000,duration:6000});
  await vm.runInContext('Promise.all([...clipChecks])',h.ctx);
  assert.equal(broadcasts,0);assert.equal(h.taggingQueue.length,0);assert.equal(h.ctx.matchClips.length,0);assert.equal(h.saved.length,0);
  assert.equal(recycled.length,2);assert.equal(recycled[1],recycled[0].replace(/\.mp4$/i,'.cover.jpg'));
});

test('a rejected candidate remains unindexed and untagged if Windows refuses to recycle the video', async()=>{
  const h=harness();filtered(h,2);
  h.ctx.isClipFile=()=>true; h.ctx.shell={trashItem:async()=>{throw new Error('locked');}};
  h.ctx.handleKill(100000,1);h.ctx.handleKill(102000,2);
  h.starts[0].cb({filePath:path.join(h.ctx.pending.hitRule.clipsRoot,h.ctx.pending.fileName+'.mp4'),startTimeEpoch:101000,duration:3000});
  await vm.runInContext('Promise.all([...clipChecks])',h.ctx);
  assert.equal(h.saved.length,0);assert.equal(h.taggingQueue.length,0);assert.equal(h.ctx.matchClips.length,0);
});

test('a qualifying but truncated video scores, displays and tags only events in its actual footage', async()=>{
  for (const engine of ['overwolf','local-keep','local-trim']) {
    const h=harness();filtered(h,2);
    h.ctx.engine=engine==='overwolf'?'overwolf':'local';h.ctx.isClipFile=()=>true;
    h.ctx.localFfmpeg=async()=>'synthetic';h.ctx.scanDeathScreen=async()=>[];
    h.ctx.deadSpans=()=>[];h.ctx.killWhileDead=(t:number)=>t===3;
    h.ctx.judgeClip=()=>engine==='local-trim'?({action:'trim',untilSec:6}):({action:'keep'});
    h.ctx.trimClipFile=async()=>{};
    h.ctx.handleKill(100000,1);h.ctx.handleKill(102000,2);h.ctx.handleKill(104000,3);h.ctx.handleKill(106000,4);
    h.ctx.pending.events.push({type:'death', at:105000});
    h.ctx.pending.events.push({type:'death', at:99000});  // outside range
    h.ctx.pending.events.push({type:'assist',at:109000}); // beyond verified local trim only
    const clip=h.ctx.pending;
    h.starts[0].cb({filePath:path.join(clip.hitRule.clipsRoot,clip.fileName+'.mp4'),startTimeEpoch:101000,duration:10000});
    await vm.runInContext('Promise.all([...clipChecks])',h.ctx);
    assert.equal(h.saved.length,1);
    const ev=Array.from(h.saved[0].events,(e:any)=>[e.type,e.at]);
    const kills=engine==='overwolf'?[102000,104000,106000]:[102000,106000];
    assert.deepEqual(ev.filter(e=>e[0]==='kill').map(e=>e[1]),kills);
    assert.deepEqual(ev.filter(e=>e[0]==='death'),[['death',105000]]);
    assert.deepEqual(ev.filter(e=>e[0]==='assist'),engine==='local-trim'?[]:[['assist',109000]]);
  }
});

test('filtered Overwolf handoff waits for the prior callback; elapsed delay is included in the new replay', async()=>{
  const h=harness();filtered(h,2); h.ctx.engine = 'overwolf';
  const captures:Array<{past:number;cb:(v:any)=>void}>=[];
  const rec=h.ctx.recorder;
  rec.clipInProgress=false; rec.startClip=async(_f:string,past:number,cb:(v:any)=>void)=>{
    assert.equal(rec.clipInProgress,false);rec.clipInProgress=true;captures.push({past,cb});
  };
  rec.stopClip=()=>{}; // asynchronous SDK stop: still busy until completion
  h.ctx.handleKill(100000,1);h.advance(101000);h.ctx.handleKill(101000,2);
  h.advance(101500);h.ctx.onGameEvent('gep','round_start',{},101500);
  h.advance(102000);h.ctx.handleKill(102000,3);h.advance(103000);h.ctx.handleKill(103000,4);
  assert.equal(captures.length,1);assert.equal(h.ctx.pending.waitingForRecorder,true);
  rec.clipInProgress=false;captures[0].cb({error:'synthetic stop',duration:0,startTimeEpoch:0});
  h.advance(103500);await Promise.resolve();await new Promise(r=>setImmediate(r));
  assert.equal(captures.length,2);assert.equal(captures[1].past,12000+1000+500);
  assert.equal(h.ctx.pending.waitingForRecorder,false);
});

test('a stuck previous replay yields an explicit bounded failure and clears pending; no phantom starts',async()=>{
  const h=harness();filtered(h,2); h.ctx.engine = 'overwolf';
  h.ctx.recorder.clipInProgress=true;const msgs:string[]=[];h.ctx.status=(m:string)=>msgs.push(m);
  h.ctx.handleKill(100000,1);h.advance(101000);h.ctx.handleKill(101000,2);
  assert.equal(h.ctx.pending.waitingForRecorder,true);
  h.advance(102600);await new Promise(r=>setImmediate(r));
  assert.equal(h.starts.length,0);assert.equal(h.ctx.pending,undefined);assert.ok(msgs.some(m=>m.includes('could not be saved')));
});

test('a provider repeating a final seen during a manual save cannot count it in the next automatic sequence',async()=>{
  const h=harness();filtered(h,2);
  h.ctx.handleKill(100000,1);h.ctx.handleManualClip();h.advance(101000);h.ctx.handleKill(101000,2);
  h.ctx.stopCapture(); h.advance(102000);h.ctx.handleKill(102000,2);h.advance(103000);h.ctx.handleKill(103000,3);
  assert.equal(h.starts.length,1);
  h.advance(104000);h.ctx.handleKill(104000,4);
  assert.equal(h.starts.length,2);assert.deepEqual(Array.from(h.ctx.pending.events,(e:any)=>e.total),[3,4]);
});

test('hero backfill applies only within the captured life, including delayed and pending saves', async () => {
  for (const barrier of ['none', 'death', 'round_start', 'match_start', 'match_end', 'hud']) {
    const h = harness();
    const edits: string[] = [];
    h.ctx.updateSidecar = (_file: string, patch: { hero: string }) => { edits.push(patch.hero); };
    h.ctx.handleKill(100000);
    h.ctx.stopCapture();
    h.complete(0);
    h.advance(106000);
    h.ctx.handleKill(106000);
    h.ctx.stopCapture();
    h.advance(112000);
    h.ctx.handleKill(112000);
    if (barrier === 'hud') {
      h.ctx.onGameEvent('screen', 'hud', false, 112100);
      h.ctx.onGameEvent('screen', 'hud', true, 117100);
    } else if (barrier !== 'none') h.ctx.onGameEvent('screen', barrier, undefined, 112100);
    h.ctx.onInfoUpdate('game_info', 'local_hero', 'Magik');
    if (h.ctx.pending) assert.equal(h.ctx.pending.hero, barrier === 'none' ? 'Magik' : undefined, barrier);
    h.advance(220000);
    h.complete(1);
    h.complete(2);
    assert.deepEqual(edits, barrier === 'none' ? ['Magik'] : [], barrier);
    for (const clip of h.saved.slice(1)) assert.equal(clip.hero, barrier === 'none' ? 'Magik' : undefined, barrier);
  }
});

test('a repeated HUD row cannot satisfy the persisted minimum even if the candidate contained two reports', async t => {
  const h = harness(); filtered(h, 2);
  h.ctx.engine = 'overwolf';
  h.ctx.isClipFile = () => true;
  const recycled: string[] = [];
  h.ctx.shell = { trashItem: async (file: string) => recycled.push(file) };
  h.ctx.handleKill(100000, 1);
  h.ctx.handleKill(101000, 2);
  const clip = h.ctx.pending;
  clip.events[1].finalHit = clip.events[0].finalHit;
  clip.hitRule.clipsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'repeat-row-'));
  t.after(() => fs.rmSync(clip.hitRule.clipsRoot, { recursive: true, force: true }));
  h.ctx.writeSidecar = writeSidecar;
  h.starts[0].cb({ filePath: path.join(clip.hitRule.clipsRoot, clip.fileName + '.mp4'), startTimeEpoch: 99000, duration: 5000 });
  await vm.runInContext('Promise.all([...clipChecks])', h.ctx);
  assert.deepEqual(fs.readdirSync(clip.hitRule.clipsRoot), []);
  assert.equal(recycled.length, 1);
});
