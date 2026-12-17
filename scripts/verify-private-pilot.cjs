// Headless test of the compiled pilot entry, real handlers, real local Library and Studio store.
// Electron OS plumbing is faked; this does not certify Windows recording, GPU, or a built executable.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'), Module=require('node:module'),EventEmitter=require('node:events');
const work=fs.mkdtempSync(path.join(os.tmpdir(),'sixstack-entry-test-'));
const stable=path.join(work,'Rivals Clipper'), legacy=path.join(work,'RivalsClips');fs.mkdirSync(stable);fs.mkdirSync(legacy);fs.writeFileSync(path.join(stable,'library-root.txt'),legacy);fs.writeFileSync(path.join(legacy,'keep.mp4'),'stable fixture');
process.env.LOCALAPPDATA=work;
// Never touch real developer homes: path sentinels + reject a forbidden module at load time.
const secretPaths=['.codex/auth.json','.claude/.credentials.json','studio-accounts.bin'].map(v=>path.join(work,v));
for(const file of secretPaths){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'synthetic receipt, not a credential');}
const read=fs.readFileSync;let secretProbes=0;
fs.readFileSync=function(file,...args){if (typeof file==='string' && (/auth\.json|credentials|studio-accounts\.bin/i).test(file)){secretProbes++;throw Error('credential access forbidden');}return read.call(fs,file,...args)};
let network, activeWatcher, actualStartCalls=0;
let calls=[],handlers=new Map(),ready=Promise.resolve(),name='unset',osPaths={};const app=new EventEmitter();
Object.assign(app,{setName:v=>{name=v;},getName:()=>name,setPath:(k,v)=>{osPaths[k]=v;},setAppLogsPath:v=>{osPaths.logs=v;},getPath:k=>{assert.ok(Object.hasOwn(osPaths,k),'unexpected OS directory: '+k);return osPaths[k];},setAppUserModelId:v=>{osPaths.id=v;},requestSingleInstanceLock:()=>true,whenReady:()=>({then:fn=>{ready=Promise.resolve().then(fn);return ready;}}),getVersion:()=>require('../package.json').version,isPackaged:true,exit:c=>{throw Error('unexpected bootstrap exit '+c);}});
class Win extends EventEmitter{constructor(){super();this.webContents={isDestroyed:()=>false,send:()=>{},on:()=>{},setWindowOpenHandler:fn=>assert.deepEqual(fn(),{action:'deny'})};}loadFile(f){assert.equal(path.basename(f),'index.html');assert.ok(fs.existsSync(f));calls.push('load window');return Promise.resolve();}isDestroyed(){return false;}}
const fake={app,BrowserWindow:Win,session:{defaultSession:{webRequest:{onBeforeRequest(filter,fn){assert.ok(filter.urls.includes('<all_urls>')); network=fn;}}}},shell:{openExternal(){throw Error('No remote links');}},globalShortcut:{unregisterAll(){},register(){calls.push('global hotkey');return true;}},ipcMain:{removeHandler:k=>handlers.delete(k),handle:(k,fn)=>handlers.set(k,fn)},dialog:{showErrorBox:(_t,s)=>{throw Error(s);}}};
const original=Module._load;Module._load=function(req,...args){if (/(?:ai-auth|openverse|publish|(?:^|\/)updater|ai-tag-consent)(?:\.js)?$/.test(req)) throw Error('credential or network module loaded: '+req); return req==='electron'?fake:original.call(this,req,...args);};
const call=(k,...args)=>handlers.get(k)({},...args);
(async()=>{try{
  // Fake the game/capture boundary only. App start and actual IPC still run from the compiled entry.
  const {GameWatcher}=require('../dist/main/capture/game-watcher.js');
  GameWatcher.prototype.start=function(){activeWatcher=this;calls.push('watch game');};
  GameWatcher.prototype.stop=function(){activeWatcher=undefined;};
  const {LocalRecorder}=require('../dist/main/capture/local-recorder.js');
  LocalRecorder.prototype.start=async function(s,game,clips){
    actualStartCalls++;assert.equal(game.pid,701);assert.equal(s.recordMic,false);assert.equal(s.gameAudio,'game-only');
    assert.match(clips,/Pilot-v1[\\/]Library[\\/]clips$/);this.info={width:1280,height:720,fps:60,micRecorded:false};
    return this.info;
  };
  LocalRecorder.prototype.stop=async function(){this.info=undefined;};
  const {ScreenDetector}=require('../dist/main/vision/screen-detector.js');
  ScreenDetector.prototype.start=async function(){calls.push('local detector');};
  ScreenDetector.prototype.shutdown=async()=>{};
  const main=require('../package.json').main;assert.equal(main,'dist/main/pilot-entry.js');require(path.resolve(__dirname,'..',main));await ready;
  const base=path.join(work,'SixStack-Private-Pilot-v1');assert.equal(osPaths.userData,path.join(base,'Profile'));assert.equal(osPaths.sessionData,path.join(base,'Session'));assert.equal(osPaths.logs,path.join(base,'ApplicationLogs'));assert.equal(osPaths.crashDumps,path.join(base,'CrashDumps'));assert.equal(osPaths.id,'com.ferris.sixstack.privatepilot');assert.equal(name,'SixStack Pilot');assert.deepEqual(calls,['load window']);
  const p=await call('app:paths'),s=await call('settings:get');assert.equal(p.root,path.join(base,'Library'));assert.equal(s.recordMic,false);assert.equal(s.limitAutoClips,false);assert.equal(s.manualClipHotkey,'');assert.deepEqual(await call('clips:list'),[]);
  assert.equal((await call('status')).captureEnabled,false);assert.equal(actualStartCalls,0);assert.equal(activeWatcher,undefined);
  let a=await call('ai:status',true);assert.equal(a.provider,'none');assert.equal(a.onboarded,true);assert.equal(a.providersChecked,false);
  let st=await call('settings:set',{rootFolder:legacy,limitAutoClips:true,engine:'overwolf',recordMic:true,gameAudio:'desktop',aiProvider:'codex',aiTagging:true});assert.equal(st.rootFolder,p.root);assert.equal(st.limitAutoClips,false);assert.equal(st.engine,'local');assert.deepEqual(calls,['load window']);assert.equal(await call('folder:pick'),undefined);
  assert.equal(st.recordMic,false);assert.equal(st.gameAudio,'game-only');assert.equal(st.aiProvider,'none');assert.equal(st.aiTagging,false);
  for (const k of ['ai:install','ai:login','ai:logout','ai:use','ai:ask','ai:tagAuto','clip:aiTag','clips:aiTagUntagged',
        'studio:music:aiIdeas','studio:ai:reviewReel','studio:ai:reviseReel','studio:ideas:ai','studio:free:search','studio:free:downloadImage','studio:free:downloadMusic','studio:openExternal','studio:publish:connect','studio:publish:configure','studio:publish:disconnect','studio:publish:upload']) {
    await assert.rejects(async()=>call(k,'codex','https://example.invalid/test.mp4'),/offline/);
  }
  assert.deepEqual(await call('studio:publish:status'),[]); assert.equal((await call('studio:ai:status')).signedIn,false);
  for(const url of ['http://example.invalid/a','https://example.invalid/b','wss://example.invalid/c']) network({url},r=>assert.equal(r.cancel,true));
  network({url:'file:///local-synthetic.mp4'},r=>assert.equal(r.cancel,false));
  assert.equal(secretProbes,0);
  await assert.rejects(async()=>call('pilot:saveReplay'),/Enable capture/);
  assert.equal((await call('pilot:capture',true)).captureEnabled,true);
  assert.equal(actualStartCalls,0);
  assert.ok(activeWatcher);
  activeWatcher.emit('launched',{pid:701,name:'Marvel-Win64-Shipping.exe'});
  await new Promise(setImmediate);
  assert.equal(actualStartCalls,1);assert.equal((await call('status')).buffer.width,1280);
  assert.equal((await call('pilot:capture',false)).captureEnabled,false);
  assert.equal((await call('status')).buffer,undefined);assert.equal(activeWatcher,undefined);
  assert.equal(actualStartCalls,1);
  await assert.rejects(async()=>call('pilot:saveReplay'),/Enable capture/);
  for(const op of ['status','check','install','cancel'])assert.match((await call('update:'+op,true)).message,/off/);
  assert.deepEqual(await call('studio:projects:list'),[]);const created=await call('studio:projects:create',{name:'Pilot proof'});assert.equal(created.name,'Pilot proof');assert.equal((await call('studio:projects:list')).length,1);assert.equal(await call('studio:exportDir:choose'),p.reels);
  await assert.rejects(async()=>call('studio:projects:save',{...created,intro:{text:'remote',image:'https://example.invalid/f.png',seconds:3}}),/local video/);
  assert.deepEqual(await call('studio:assets:import',['https://example.invalid/test.mp4']),[]);
  assert.equal(secretProbes,0);
  if (process.env.PILOT_REAL_RENDER === '1') {
    const {execFileSync}=require('node:child_process');
    const file=path.join(p.root,'synthetic.mp4');
    execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=288x192:rate=24',
      '-f','lavfi','-i','sine=frequency=400:sample_rate=48000','-t','1.6','-c:v','libx264','-c:a','aac',file]);
    const c=await call('studio:assets:asClip',{id:'synthetic',kind:'video',file,name:'Synthetic',durationSec:1.6,width:288,height:192,hasAudio:true});
    c.in=0.2; c.out=1.4;
    const proj=await call('studio:projects:save',{...created,format:'youtube',clips:[c]});
    const done = new Promise((resolve,reject)=>{
      const alarm=setTimeout(()=>reject(Error('Local render did not finish in 80 seconds')),80000);
      handlers.get('studio:render')({sender:{isDestroyed:()=>false,send(_k,msg){
        if(msg.stage==='done'){clearTimeout(alarm);resolve(msg.files);}
        if(msg.stage==='error'){clearTimeout(alarm);reject(Error(msg.error));}
      }}},proj,{preview:false,formats:['youtube'],gpu:false}).catch(e=>{clearTimeout(alarm);reject(e);});
    });
    const [output]=await done;
    assert.equal(path.dirname(output),p.reels);
    const info=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',output]));
    assert.ok(info.streams.some(x=>x.codec_type==='video'));
    assert.ok(info.streams.some(x=>x.codec_type==='audio'));
    assert.ok(Number(info.format.duration)>0.5);
    console.log('PASS real Studio IPC: import synthetic local clip, trim, export MP4, FFprobe verifies video/audio inside isolated reels folder.');
  }
  assert.deepEqual(fs.readdirSync(legacy),['keep.mp4']);assert.equal(fs.readFileSync(path.join(legacy,'keep.mp4'),'utf8'),'stable fixture');assert.deepEqual(fs.readdirSync(stable),['library-root.txt']);
  console.log('PASS compiled pilot entry → empty Library → save pinned settings → updater remains inert → create and list Studio project. Capture requires opt-in, stays game-only; stopping disarms. Remote actions and host credential reads blocked. Electron/Windows capture boundary mocked.');
} finally{Module._load=original;fs.readFileSync=read;fs.rmSync(work,{recursive:true,force:true});}})().then(()=>process.exit(0),e=>{console.error(e);process.exit(1);});
