import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { AiClient } from '../src/main/ai-auth';
import type { ClipSidecar } from '../src/shared/types';
import { checkHeroes, HeroChecks, parseHeroes } from '../src/main/studio/hero-check';
import { checkClip, describeRules, exactHero, filterLibrary, heroOf, readClipRules } from '../src/main/studio/clip-rules';

function inScratch(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-roster-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function clip(dir: string, id: string, extra: Partial<ClipSidecar> = {}): ClipSidecar {
  const videoFile = path.join(dir, id + '.mp4');
  fs.writeFileSync(videoFile, 'placeholder, never sent to a provider');
  return { id, version: 1, videoFile, durationMs: 1500, createdAt: 1, startTimeEpoch: 0, trigger: 'manual',
    events: [{type:'kill',at:500}], match: {}, ultUsedBeforeKills: false,
    video: {width: 320, height: 180, fps: 30}, audioTracks: [], score: 10, tags: [], scoreBreakdown: {},
    ...extra } as ClipSidecar;
}

test('Studio uses exact roster titles for evidence and preserves fuzzy user commands', () => {
  assert.deepEqual(parseHeroes({heroes:[' DEADPOOL ', 'SPIDER‑MAN', 'Cloak & Dagger','CBSBEADPOOL','D.E.A.D.P.O.O.L.',
    'maybe Deadpool', 'Storm / Rogue', 'spidey', 'Dead Pool', null]}, 10),
    ['Deadpool','Spider-Man','Cloak & Dagger',null,null,null,null,null,null,null]);
  assert.equal(exactHero('Elsa   Bloodstone'), 'Elsa Bloodstone');
  assert.equal(exactHero('Elsa Bloodstone!'), undefined);
  assert.deepEqual(readClipRules('spidey plays').heroes, ['Spider-Man']);
  assert.deepEqual(readClipRules('only spiderman clips').heroes, ['Spider-Man']);
  const rules=readClipRules('only Deadpool');
  assert.equal(checkClip(rules,{hero:'DEADPOOL',kills:2,tags:[]}).ok,true);
  assert.deepEqual(checkClip(rules,{hero:'CBSBEADPOOL',kills:2,tags:[]}),{ok:false,reason:'unknown-hero'});
});

test('old fuzzy cache stays byte-identical, does not enqueue reanalysis; exact evidence saves separately', async (t) => {
  const root = inScratch(t);
  const old = path.join(root,'hero-checks.json');
  const prior = '{ "manual": { "hero": "Magik", "durationMs": 1500 }, "legacyGuess": { "hero": "Deadpool", "durationMs": 1500 }, "legacyStale": { "hero": "Deadpool", "durationMs": 20 }, "legacyMalformed": null }\n';
  fs.writeFileSync(old,prior);
  const legacy = clip(root,'legacyGuess');
  const manual = clip(root,'manual',{hero:'Spider-Man'});
  const stale = clip(root,'legacyStale');
  const malformed = clip(root,'legacyMalformed');
  const originalMedia = fs.readFileSync(legacy.videoFile);
  const checks = new HeroChecks(old);
  let providerCalls = 0;
  let ffmpegAttempts = 0;
  const ai = { ask: async () => { providerCalls++; throw Error('should not be called'); } } as unknown as AiClient;
  const result = await checkHeroes({
    ai, ffmpeg: 'should-not-launch', clips: [legacy,manual,stale,malformed], checks, wanted: ['Spider-Man'],
    onProgress: () => { ffmpegAttempts++; }
  });
  assert.deepEqual([...result.entries()],[['legacyGuess',null],['manual',null],['legacyStale',null],['legacyMalformed',null]]);
  assert.equal(providerCalls, 0);
  assert.equal(ffmpegAttempts, 0);
  assert.equal(heroOf(manual,result),'Spider-Man');
  assert.equal(heroOf(legacy,result),undefined);
  const fresh = clip(root,'fresh');
  checks.set(fresh,'SPIDER-MAN');
  checks.set(legacy,'maybe Deadpool');
  checks.flush();
  const r = new HeroChecks(old).known([legacy,manual,fresh]);
  assert.deepEqual([...r.entries()],[['legacyGuess',null],['manual',null],['fresh','Spider-Man']]);
  assert.deepEqual(filterLibrary(readClipRules('only Spider-Man'),[legacy,manual,fresh],r).map(c=>c.id),['manual','fresh']);
  assert.equal(fs.readFileSync(old,'utf8'),prior);
  assert.deepEqual(fs.readFileSync(legacy.videoFile),originalMedia);
  assert.ok(fs.existsSync(path.join(root,'hero-checks-exact-v1.json')));
});

test('unknown or malformed current cache evidence is never promoted to a positive identity', (t) => {
  const root = inScratch(t);
  const old = path.join(root,'hero-checks.json');
  const file=path.join(root,'hero-checks-exact-v1.json');
  fs.writeFileSync(file,JSON.stringify({old:{hero:'D.E.A.D.P.O.O.L.',durationMs:1500},
    current:{hero:'Wolverine',durationMs:1500},stale:{hero:'Deadpool',durationMs:100},
    missing:{durationMs:1500}}));
  const r=new HeroChecks(old).known(['old','current','stale','missing'].map(id=>clip(root,id)));
  assert.deepEqual([...r.entries()],[['old',null],['current','Wolverine'],['stale',null],['missing',null]]);
});

test('no confirmed wipe from stale tag, generic events or untrusted evidence field; manual clip unchanged', (t) => {
  const root = inScratch(t);
  const legacy=clip(root,'legacy',{hero:'Magik',tags:['team-wipe','assists'],events:Array.from({length:6},(_,i)=>({
    type:'kill',at:i*150,victim:'Repeated',enemiesAlive:0,teamWipeEvidence:'explicit-hud',
  }))});
  const input = JSON.stringify(legacy);
  const rules = readClipRules('only team wipes');
  assert.match(describeRules(rules),/not verifiable/);
  assert.deepEqual(filterLibrary(rules,[legacy]),[]);
  assert.deepEqual(checkClip(rules,{hero:legacy.hero,kills:6,tags:legacy.tags}),{ok:false,reason:'tag'});
  assert.deepEqual(filterLibrary({heroes:[],notHeroes:[],needTags:['assists']},[legacy]),[legacy]);
  assert.deepEqual(filterLibrary(readClipRules('any hero'),[legacy]),[legacy]);
  assert.equal(JSON.stringify(legacy),input);
});

test('fresh Studio results use exact titles from a recording handled only by a fake provider', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
  if (spawnSync(ffmpeg, ['-version'], { encoding: 'utf8' }).status !== 0) return t.skip('FFmpeg not available');
  const root = inScratch(t);
  const old = path.join(root,'hero-checks.json');
  const fresh = clip(root,'fresh-synthetic');
  const made = spawnSync(ffmpeg, ['-nostdin','-v','error','-y','-f','lavfi','-i','color=c=blue:s=160x90:r=30:d=1.5',
    '-c:v',(process.platform === 'win32' ? 'h264_mf' : 'libx264'),'-threads','2','-pix_fmt','yuv420p',fresh.videoFile], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  let calls=0;
  const ai = { ask: async (req: {imagePaths: string[]}) => {
    calls++;
    assert.equal(req.imagePaths.length,1);
    const jpg = fs.readFileSync(req.imagePaths[0]);
    assert.ok(jpg.length > 20 && jpg[0] === 255 && jpg[1] === 216);
    return {json:{heroes:['Spider-Man']}};
  }} as unknown as AiClient;
  const result = await checkHeroes({ai,ffmpeg,checks:new HeroChecks(old),clips:[fresh],wanted:['Spider-Man']});
  assert.equal(calls,1);
  assert.equal(result.get(fresh.id),'Spider-Man');
  assert.equal(new HeroChecks(old).known([fresh]).get(fresh.id),'Spider-Man');
  assert.equal(fs.existsSync(old),false);
});
