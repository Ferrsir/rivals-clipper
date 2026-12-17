'use strict';
// Test harness only: this imports the published and installed loader unchanged.
// Restrict the real outbound request to one ephemeral HTTP listener on this runner.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');

async function main() {
  const [asar, library, installDir, downloadDir, installer, sha] = process.argv.slice(2);
  assert.equal(process.platform, 'win32');
  assert.equal(process.env.RC_HOSTED_RUNNER, 'github-hosted');
  assert.equal(process.env.GITHUB_HEAD_REF, 'canary/rivals-windows-upgrade-46');
  assert.equal(require(path.join(asar, 'package.json')).version, '0.5.1');
  const { Updater, RELEASES_API, installerCommand } = require(path.join(asar, 'dist/main/updater.js'));
  assert.equal(RELEASES_API, 'https://api.github.com/repos/Ferrsir/rivals-clipper/releases/latest');
  const assetName = 'RivalsClipper-Setup-0.5.2.exe';
  assert.equal(path.basename(installer), assetName);
  assert.match(sha, /^[0-9a-f]{64}$/);
  const len = fs.statSync(installer).size;
  assert.ok(len >= 100000000 && len < 300000000);
  const stagedFile = path.join(downloadDir, assetName);
  let offers = 0, bytes = 0, launches = 0, quits = 0, origin;
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/latest') {
      offers++;
      res.writeHead(200, {'Content-Type':'application/json'});
      res.end(JSON.stringify({tag_name:'v0.5.2', name:'Canary, not a release', assets:[
        {name:assetName, size:len, digest:'sha256:'+sha, browser_download_url:origin+'/installer'}
      ]}));
    } else if (req.method === 'GET' && req.url === '/installer') {
      bytes++;
      res.writeHead(200, {'Content-Type':'application/octet-stream','Content-Length':String(len)});
      const transfer = fs.createReadStream(installer);
      transfer.on('error',error => res.destroy(error));
      transfer.pipe(res);
    } else { res.writeHead(404); res.end(); }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(installer)) hash.update(chunk);
  assert.equal(hash.digest('hex'), sha);
  let clipping = true;
  let dispatchError;
  let dispatch;
  const updater = new Updater({
    currentVersion:'0.5.1', packaged:true, pid:process.pid, downloadDir, installDir,
    libraryFolder:() => library, busy:() => ({gameRunning:false, clipping}),
    fetch(url, init) {
      const local = url===RELEASES_API ? origin+'/latest' : url;
      assert.ok(local===origin+'/latest' || local===origin+'/installer', 'Fixture requested external URL.');
      return fetch(local, {...init, redirect:'error'});
    },
    quit() { quits++; },
    spawn(cmd,args) {
      // Validate the exact argv produced by the old app. The Windows driver verifies a
      // scoped outbound firewall rule for the installed test app before permitting GUI relaunch.
      assert.equal(++launches,1);
      assert.equal(cmd,'powershell.exe');
      assert.deepEqual(args, ['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',
        installerCommand(process.pid, stagedFile)]);
      assert.match(args[5], /'\/S','--updated','--force-run'$/);
      const receipt = process.env.RC_NATIVE_RECEIPT;
      assert.equal(path.dirname(receipt),path.dirname(downloadDir), 'Receipt must stay in trusted scratch.');
      const quote = (s) => "'" + s.replaceAll("'","''") + "'";
      const [wait, delay, command] = args[5].split(';').map(s=>s.trim());
      assert.match(command, /^Start-Process /);
      const q = quote(receipt);
      // Keep the real Wait-Process and installer /S/--updated/--force-run arguments.
      // Synchronously observe the NSIS exit in this wrapper, without changing updater code.
      const traced = [
        "$ErrorActionPreference='Stop'",
        `Set-Content -LiteralPath ${q} -Value TRACE_START`,
        wait, delay,
        `Add-Content -LiteralPath ${q} -Value WAIT_COMPLETE`,
        `$native = ${command} -PassThru -Wait`,
        `Add-Content -LiteralPath ${q} -Value ('NSIS_EXIT=' + $native.ExitCode)`,
      ].join('; ');
      const env = {...process.env};
      delete env.ELECTRON_RUN_AS_NODE;
      dispatch = spawn(cmd, [...args.slice(0,5),traced], {detached:true,stdio:'ignore',windowsHide:true,env});
      dispatch.on('error',error => {dispatchError=error});
      dispatch.unref();
      return once(dispatch,'spawn').then(()=>undefined);
    },
    onChange() {},
    log: (line) => console.log('CANARY_UPDATER', line.replaceAll(downloadDir,'<scratch>')),
  });
  try {
    const offer = await updater.check();
    assert.equal(offer.phase,'available');
    assert.equal(offer.latest,'0.5.2');
    updater.idle();
    assert.deepEqual([offers,bytes,launches,quits],[1,0,0,0]);
    assert.equal(fs.existsSync(stagedFile),false);
    console.log('CANARY_OFFER_ONLY no download or installation on check.');
    assert.equal((await updater.install()).phase,'waiting'); // explicit equivalent of UI confirmation
    assert.deepEqual([bytes,launches,quits],[1,0,0]);
    assert.equal(updater.cancel().phase,'ready');
    clipping=false; updater.idle(); await sleep(250);
    assert.deepEqual([bytes,launches,quits],[1,0,0]);
    console.log('CANARY_CANCEL no install after cancelling the queued update.');
    clipping=true;
    assert.equal((await updater.install()).phase,'waiting');
    assert.deepEqual([bytes,launches,quits],[1,0,0]);
    clipping=false;
    updater.idle();
    for (let i=0; i<100 && !quits && !dispatchError; i++) await sleep(100);
    assert.ifError(dispatchError);
    assert.deepEqual([bytes,launches,quits],[1,1,1]);
    console.log('CANARY_DISPATCH downloaded checked bytes; explicit opt-in deferred while saving; once idle dispatched native NSIS.');
  } finally { server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
