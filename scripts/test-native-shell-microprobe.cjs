'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const common = ['-NoProfile','-NonInteractive','-WindowStyle','Hidden'];
const safeError = (value) => String(value ?? '').replace(/[^ a-zA-Z0-9_\-.,:()/\[\]\r\n']/g,'?').slice(0,500);
const quote = s => "'" + s.replaceAll("'","''") + "'";
const argsFor = (mode, code, dir) => {
  if (mode==='command') return [...common,'-Command',code];
  if (mode==='encoded') return [...common,'-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')];
  if (mode==='file') {
    const script = path.join(dir,'fixed-probe.ps1');
    fs.writeFileSync(script,code);
    return [...common,'-File',script];
  }
  throw new Error('Unknown diagnostic route');
};
const markers = (dir, name) => ({open:path.join(dir,name+'.open'), complete:path.join(dir,name+'.complete')});
function codeFor(dir,name,wait) {
  const {open,complete}=markers(dir,name);
  return [
    "$ErrorActionPreference='Stop'",
    `[IO.File]::WriteAllText(${quote(open)}, 'OPEN')`,
    wait,
    `[IO.File]::WriteAllText(${quote(complete)}, 'COMPLETE')`,
    "Write-Output 'RC_BENIGN_CHILD_COMPLETED'",
  ].filter(Boolean).join('; ');
}
function present(dir,name) {
  const {open,complete}=markers(dir,name);
  return {started:fs.existsSync(open), completed:fs.existsSync(complete)};
}
const stockNode = path.basename(process.execPath).toLowerCase()==='node.exe';
async function child(dir,mode,asar) {
  const channel=mode.replace(/-ready$/,'');
  const requireReady=mode.endsWith('-ready');
  const installerCommand = stockNode
    ? (id) => `Wait-Process -Id ${id} -Timeout 180 -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1; DoNotExecute`
    : require(path.join(asar,'dist/main/updater.js')).installerCommand;
  // Read only the benign production wait prefix. Never execute the returned installer launch.
  const [wait,delay] = installerCommand(process.pid,path.join(dir,'never-executed.exe')).split(';');
  assert.match(wait,/^Wait-Process -Id [0-9]+ -Timeout 180 -ErrorAction SilentlyContinue$/);
  assert.equal(delay.trim(),'Start-Sleep -Seconds 1');
  const cmd = codeFor(dir,mode,wait+'; '+delay.trim());
  assert.doesNotMatch(cmd,/Start-Process|never-executed/);
  const stdout = fs.openSync(path.join(dir,mode+'.stdout'),'w');
  const stderr = fs.openSync(path.join(dir,mode+'.stderr'),'w');
  const env={...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    let exitObserved;
    const proc=spawn('powershell.exe',argsFor(channel,cmd,dir),{detached:true,windowsHide:true,stdio:['ignore',stdout,stderr],env});
    proc.on('exit', code=>{exitObserved=code;});
    await once(proc,'spawn');
    if (requireReady) {
      const end=Date.now()+6000;
      while (!present(dir,mode).started && exitObserved===undefined && Date.now()<end) await sleep(110);
    }
    proc.unref();
    console.log(JSON.stringify({phase:'parent-exit',mode,pid:proc.pid,startedBeforeParentExit:present(dir,mode).started,exitObserved}));
  } finally {fs.closeSync(stdout);fs.closeSync(stderr);}
}
async function main() {
  assert.equal(process.platform,'win32');
  assert.equal(process.env.RC_HOSTED_RUNNER,'github-hosted');
  assert.equal(process.env.GITHUB_HEAD_REF,'canary/rivals-windows-upgrade-46');
  const [dir,asar,mode]=process.argv.slice(2);
  if (!stockNode) assert.equal(require(path.join(asar,'package.json')).version,'0.5.1');
  const runtime = stockNode ? 'host-node' : 'published-electron';
  if (mode) return child(dir,mode,asar);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  for (const channel of ['command']) {
    const at=path.join(dir,'direct-'+channel);
    fs.mkdirSync(at);
    const cmd=codeFor(at,channel);
    const proc=spawnSync('powershell.exe',argsFor(channel,cmd,at),{encoding:'utf8',windowsHide:true,timeout:15000,env});
    console.log('RC_SHELL_DIRECT',JSON.stringify({runtime,channel,exit:proc.status,signal:proc.signal,...present(at,channel),stdout:safeError(proc.stdout),stderr:safeError(proc.stderr),error:safeError(proc.error?.message)}));
  }
  for (const channel of ['command','command-ready','encoded-ready']) {
    const at=path.join(dir,'detached-'+channel);
    fs.mkdirSync(at);
    const proc=spawnSync(process.execPath,[__filename,at,asar,channel],{encoding:'utf8',windowsHide:true,timeout:15000,env:{...env,ELECTRON_RUN_AS_NODE:'1'}});
    let data=present(at,channel);
    const end=Date.now()+12000;
    while (!data.completed && Date.now()<end) {await sleep(200);data=present(at,channel);}
    const read=(suffix)=>{const f=path.join(at,channel+'.'+suffix);return fs.existsSync(f)?fs.readFileSync(f,'utf8'):'';};
    console.log('RC_SHELL_DETACHED',JSON.stringify({runtime,channel,parentExit:proc.status,parentStdout:safeError(proc.stdout),parentStderr:safeError(proc.stderr),...data,stdout:safeError(read('stdout')),stderr:safeError(read('stderr'))}));
  }
  console.log('RC_SHELL_MICROPROBE_COMPLETED '+runtime+' diagnostic only; no update offered, downloaded or installed.');
}
main().catch(err=>{console.error(safeError(err?.message));process.exitCode=1;});
