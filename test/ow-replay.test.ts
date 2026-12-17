// Exercise the production adapter with an SDK double; do not import or launch Electron.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import type { ClipRecorder } from '../src/main/capture/types';
type Recorder = Pick<ClipRecorder, 'startClip' | 'stopClip' | 'clipInProgress' | 'stop'>;

const js = ts.transpileModule(fs.readFileSync(path.join(__dirname,'../../src/main/recorder.ts'),'utf8'), {
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
}).outputText;
const out = (filePath:string) => ({filePath, duration:1000, startTimeEpoch:0});
function adapter(captureReplay:Function):Recorder {
  const target:{Recorder?:new (log:()=>void)=>Recorder}={};
  vm.runInNewContext(js,{exports:target,module:{exports:target},require:(id:string)=>id==='electron'?
    {app:{overwolf:{packages:{recorder:{captureReplay,isReplayActive:async()=>false}}}}}:
    id==='./settings'?{}:require(id)});
  return new target.Recorder!(()=>{});
}

test('Overwolf marks pending opens busy, honors stop-before-open resolution, and ignores duplicate prior callbacks',async()=>{
  const launches:Array<{cb:Function,open:()=>void,stops:number}>=[];
  const rec=adapter((_opt:unknown,cb:Function)=>new Promise(resolve=>{
    const shot={cb,open:()=>resolve({stop:()=>shot.stops++}),stops:0};launches.push(shot);
  }));
  const saved:string[]=[];
  const one=rec.startClip('one',1000,v=>saved.push(v.filePath!));
  assert.equal(rec.clipInProgress,true);
  await assert.rejects(rec.startClip('unexpected',1000,()=>{}),/busy/);
  rec.stopClip();launches[0].open();await one;assert.equal(launches[0].stops,1);
  launches[0].cb(out('one.mp4'));assert.equal(rec.clipInProgress,false);
  const two=rec.startClip('two',1000,v=>saved.push(v.filePath!));
  launches[1].open();await two;
  launches[0].cb(out('duplicate.mp4'));assert.equal(rec.clipInProgress,true);
  rec.stopClip();assert.equal(launches[1].stops,1);
  launches[1].cb(out('two.mp4'));assert.deepEqual(saved,['one.mp4','two.mp4']);
});

test('a sync SDK completion before captureReplay resolves never resurrects an active handle',async()=>{
  const rec=adapter(async(_opt:unknown,cb:Function)=>{cb(out('sync.mp4'));return {stop(){}};});
  await rec.startClip('sync',1200,()=>{});assert.equal(rec.clipInProgress,false);
  await rec.startClip('again',1400,()=>{});assert.equal(rec.clipInProgress,false);
});

test('after shutdown, an old opening handle stops without clearing the newer handle',async()=>{
  const shots:Array<{cb:Function,go:()=>void,stops:number}>=[];
  const rec=adapter((_opt:unknown,cb:Function)=>new Promise(resolve=>{
    const q={cb,go:()=>resolve({stop:()=>q.stops++}),stops:0};shots.push(q);
  }));
  const old=rec.startClip('old',10,()=>{});await rec.stop();
  const next=rec.startClip('next',10,()=>{});shots[1].go();await next;
  shots[0].go();await old;assert.equal(shots[0].stops,1);
  shots[0].cb(out('old.mp4'));assert.equal(rec.clipInProgress,true);
  shots[1].cb(out('next.mp4'));assert.equal(rec.clipInProgress,false);
});
