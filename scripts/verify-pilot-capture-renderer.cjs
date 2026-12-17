const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../renderer');const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const elements=new Map();
function elem(){return {value:'',classList:{toggle(){},add(){},remove(){},contains(){return true}}, style:{}, callback:{}, attrs:{},dataset:{},
  removeAttribute(k){delete this.attrs[k]}, setAttribute(k,v){this.attrs[k]=v}, addEventListener(k,fn){this.callback[k]=fn;}, querySelector(){return elem()}, contains(){return false},replaceChildren(){},
  querySelectorAll(){return []}, append(){}, firstElementChild:{style:{}},remove(){}}}
for(const m of html.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)){const e=elem();e.type=m[0].match(/type="([^"]+)"/)?.[1];elements.set(m[1],e);}
let enabled=false,toggles=[];
const snap=()=>({msg:enabled?'Capture is on. Waiting for Marvel Rivals.':'Capture is off',captureEnabled:enabled,engine:'local'});
const clipper={status:async()=>snap(),capture:async v=>{enabled=v;toggles.push(v);return snap();},getSettings:async()=>({engine:'local'}),
  setSettings:async()=>({}),queryClips:async()=>({items:[],total:0}),clipFacets:async()=>({heroes:[],maps:[],gameTypes:[],tags:[]}),
  onStatus(){},onClip(){},update:{onStatus(){},status:async()=>({phase:'up-to-date',current:'pilot',message:'Automatic updates are off.'})}};
const ctx=vm.createContext({clipper,document:{getElementById:id=>{if(!elements.has(id)) throw Error('missing #'+id);return elements.get(id)},
  addEventListener(){},querySelectorAll(){return []},querySelector(){return elem()},createElement:elem},setTimeout:()=>0,clearTimeout(){},setInterval(){},Intl,console});
(async()=>{
  assert.match(html,/No microphone, desktop capture or uploads/);
  assert.doesNotMatch(html,/Sign in with (Claude|ChatGPT)/);
  await vm.runInContext(fs.readFileSync(path.join(root,'renderer.js'),'utf8'),ctx);
  const cap=elements.get('pilotCapture'),play=elements.get('pilotReplay');
  assert.equal(cap.attrs['aria-pressed'],'false');assert.equal(play.disabled,true);assert.equal(toggles.length,0);
  await cap.callback.click();assert.equal(cap.attrs['aria-pressed'],'true');assert.equal(toggles.length,1);
  assert.equal(elements.get('status').textContent,'Capture is on. Waiting for Marvel Rivals.');
  assert.equal(play.disabled,true);
  await cap.callback.click();assert.equal(cap.attrs['aria-pressed'],'false');assert.deepEqual(toggles,[true,false]);
  console.log('PASS first-run renderer wiring with synthetic DOM and mocked IPC. No real Chromium window was exercised.');
})().catch(e=>{console.error(e);process.exitCode=1;});
