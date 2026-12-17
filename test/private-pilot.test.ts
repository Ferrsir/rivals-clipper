import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {inertUpdater, pilotParent, pilotSettings, pinPilotSettings, preparePilot} from '../src/main/private-pilot';
import {paths,saveSettings} from '../src/main/settings';
import {Library} from '../src/main/library';

function temp(t:{after:(cb:()=>void)=>unknown}) {const d=fs.mkdtempSync(path.join(os.tmpdir(),'sixstack-private-test-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true})); return d;}
test('isolated profile ignores stable pointer, clip and settings; restart keeps only pilot choices',t=>{
  const d=temp(t), stable=path.join(d,'Rivals Clipper'), legacy=path.join(d,'old-library');
  fs.mkdirSync(stable);fs.mkdirSync(legacy);fs.writeFileSync(path.join(stable,'library-root.txt'),legacy);
  fs.writeFileSync(path.join(legacy,'not-migrated.mp4'),'unchanged');
  const p=preparePilot(d); const opts=pilotSettings(p.library);
  assert.notEqual(p.profile,stable);assert.notEqual(p.library,legacy);assert.notEqual(p.profile,p.session);assert.equal(opts.manualClipHotkey,'');assert.equal(opts.recordMic,false);assert.equal(opts.aiProvider,'none');assert.equal(opts.limitAutoClips,false);assert.equal(opts.onboarded,true);
  assert.deepEqual(new Library(()=>paths(p.library).clips).query({limit:5}).items,[]);
  saveSettings({...opts,minimumFinalHits:5,rootFolder:p.library});
  const saved=JSON.parse(fs.readFileSync(paths(p.library).settings,'utf8'));saved.rootFolder=legacy;saved.limitAutoClips=true;
  fs.writeFileSync(paths(p.library).settings, JSON.stringify(saved));
  const again=pilotSettings(preparePilot(d).library); assert.equal(again.rootFolder,p.library);assert.equal(again.limitAutoClips,false);assert.equal(again.minimumFinalHits,5);
  assert.equal(pinPilotSettings(p.library,{...opts,rootFolder:legacy}).rootFolder,p.library);
  assert.deepEqual(fs.readdirSync(legacy),['not-migrated.mp4']);assert.equal(fs.readFileSync(path.join(legacy,'not-migrated.mp4'),'utf8'),'unchanged');
  assert.equal(fs.readFileSync(path.join(stable,'library-root.txt'),'utf8'),legacy);
});
test('refuses unidentified or unreadable private folder instead of a stable fallback',t=>{
  const d=temp(t), existing=path.join(d,'SixStack-Private-Pilot-v1');fs.mkdirSync(existing);fs.writeFileSync(path.join(existing,'foreign'),'keep me');
  assert.throws(()=>preparePilot(d),/unrelated/);assert.deepEqual(fs.readdirSync(existing),['foreign']);
  assert.throws(()=>pilotParent({}),/not available/);
});
test('refuses junction to unrelated library even when a previous pilot profile exists',t=>{
  const d=temp(t),p=preparePilot(d),stable=path.join(d,'stable');fs.mkdirSync(stable);fs.rmdirSync(paths(p.library).clips);
  fs.symlinkSync(stable,paths(p.library).clips,'junction');assert.throws(()=>preparePilot(d),/not a real directory/);assert.deepEqual(fs.readdirSync(stable),[]);
});
test('pilot updater cannot check, queue, install or resume on quit',async()=>{
  const u=inertUpdater('0.5.1-pilot.2');assert.match(u.status.message,/off/);
  assert.deepEqual(await u.check(),u.status);assert.deepEqual(await u.install(true),u.status);assert.deepEqual(u.cancel(),u.status);await u.idle();u.beginShutdown();assert.equal(await u.onQuit({sessionEnding:false}),false);
});
