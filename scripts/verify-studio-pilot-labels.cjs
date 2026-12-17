const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
(async()=>{
 const dir=path.join(__dirname,'../renderer/studio');
 const { loggedHits,markerTag }=await import('data:text/javascript;base64,'+fs.readFileSync(path.join(dir,'evidence.js')).toString('base64'));
 assert.equal(loggedHits(1),'1 hit (unverified)');assert.equal(loggedHits(6),'6 hits (unverified)');
 for(const [raw,label] of [['team-wipe','Wipe tag (unverified)'],['6k','6 hits (unverified)'],['hexa','hexa (unverified)'],['manual','manual']])assert.equal(markerTag(raw),label);
 const s=fs.readFileSync(path.join(dir,'index.js'),'utf8');assert.match(s,/\[6, '6\+ logged hits'\]/);assert.doesNotMatch(s,/\[6, 'Team wipe'\]/);
 assert.match(s,/loggedHits\(c.reel.kills\)/);assert.match(s,/map\(markerTag\)/);
 console.log('PASS unverified counts, six-hit filter, display-only tag labels');
})().catch(err=>{console.error(err);process.exitCode=1;});
