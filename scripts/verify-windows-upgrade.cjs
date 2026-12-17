'use strict';
// Run by the installed Electron runtime as Node, against synthetic fixtures only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const [asar, library, profile, version, mode] = process.argv.slice(2);
assert.equal(process.platform, 'win32');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RC_HOSTED_UPGRADE, '1');
assert.equal(require(path.join(asar, 'package.json')).version, version);
const settings = require(path.join(asar, 'dist/main/settings.js'));
const media = path.join(library, 'clips', 'synthetic.mp4');
if (mode === 'seed') {
  assert.equal(version, '0.5.1');
  fs.mkdirSync(path.dirname(media), {recursive:true});
  fs.mkdirSync(profile, {recursive:true});
  settings.saveSettings({...settings.DEFAULT_SETTINGS, rootFolder:library, bufferSeconds:31,
    recordMic:false, aiProvider:'none', aiTagging:false, onboarded:true, manualClipHotkey:''});
  fs.writeFileSync(path.join(profile, 'library-root.txt'), library);
  fs.writeFileSync(path.join(library, 'clips', 'synthetic.json'), JSON.stringify({
    version:1,id:'upgrade-fixture',videoFile:media,createdAt:1,startTimeEpoch:1,durationMs:1000,
    trigger:'manual',match:{},events:[],tags:[],score:0,scoreBreakdown:{},
    video:{width:160,height:90,fps:24},audioTracks:[{index:0,label:'game'}]
  }));
  // A saved Studio project and unrelated asset must survive the installer too.
  fs.mkdirSync(path.join(library,'studio'),{recursive:true});
  fs.writeFileSync(path.join(library,'studio','keep.json'), JSON.stringify({fixture:'preserve exactly'}));
} else {
  const s = settings.loadSettings(library);
  assert.equal(s.rootFolder,library); assert.equal(s.bufferSeconds,31);
  assert.equal(s.recordMic,false); assert.equal(s.aiTagging,false); assert.equal(s.aiProvider,'none');
  const clips = require(path.join(asar,'dist/main/clip-store.js')).listClips(path.join(library,'clips'));
  assert.equal(clips.length,1); assert.equal(clips[0].id,'upgrade-fixture');
  assert.equal(fs.readFileSync(path.join(profile,'library-root.txt'),'utf8'),library);
  assert.equal(fs.existsSync(path.join(profile,'clip-tagging-consent.json')),false);
  if (version !== '0.5.1') {
    const { AiTagConsent } = require(path.join(asar,'dist/main/ai-tag-consent.js'));
    assert.equal(new AiTagConsent(path.join(profile,'clip-tagging-consent.json')).allows({provider:'codex',rootFolder:library}),false);
    assert.equal(s.limitAutoClips,false);
  }
}
console.log(`Installed ${version}: ${mode} fixture OK (no gameplay claim)`);
