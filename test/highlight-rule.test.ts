import test from 'node:test';
import assert from 'node:assert/strict';
import { FinalHitGate, requiredReplaySeconds } from '../src/main/highlight-rule';
import { DEFAULT_SETTINGS as defaults, sanitizeSettings } from '../src/main/settings';

test('old settings retain assist and timing choices; the new rule defaults off', () => {
  const s = sanitizeSettings({ clipAssists: true, chainSeconds: 14, recordMic: false });
  assert.equal(s.limitAutoClips,false); assert.equal(s.minimumFinalHits,3);
  assert.equal(s.clipAssists,true); assert.equal(s.chainSeconds,14); assert.equal(s.recordMic,false);
  assert.equal(requiredReplaySeconds(s),s.bufferSeconds);
  assert.equal(sanitizeSettings({minimumFinalHits:'9'}).minimumFinalHits,6);
  assert.equal(sanitizeSettings({minimumFinalHits:-1,limitAutoClips:'yes'}).minimumFinalHits,2);
  assert.equal(sanitizeSettings({limitAutoClips:true}).limitAutoClips,false,'pilot remains unavailable in normal settings');
  assert.equal(sanitizeSettings({minimumFinalHits:NaN}).minimumFinalHits,3);
});

test('buffer covers the maximum qualifying buildup incl. lag; ordinary and shorter chains need no extra buffer', () => {
  assert.equal(requiredReplaySeconds({...defaults, limitAutoClips:true, minimumFinalHits:3}),60);
  assert.equal(requiredReplaySeconds({...defaults, limitAutoClips:true, minimumFinalHits:6, chainSeconds:20, maxClipSeconds:300,bufferSeconds:20}),108);
  assert.equal(requiredReplaySeconds({...defaults, limitAutoClips:true, minimumFinalHits:6, chainSeconds:20, maxClipSeconds:60,bufferSeconds:20}),61);
});

test('shortest qualifying suffix fits the capture cap, and exact chain boundaries are inclusive', () => {
  const g = new FinalHitGate(); const s = {...defaults, minimumFinalHits:4, chainSeconds:20};
  const feed = (at:number)=>g.offer({type:'kill',at,finalHit:proof(at)},s)?.map(e=>e.at);
  assert.equal(feed(0),undefined); assert.equal(feed(20000),undefined); assert.equal(feed(40000),undefined);
  assert.equal(feed(60000),undefined); // oldest final falls outside the 53s body
  assert.deepEqual(feed(61000),[20000,40000,60000,61000]);
});

const proof = (rowId: number) => ({ source: 'local-hud-kill-feed' as const, rowId, victim: 'TaggedFoe' });

test('one source event equals at most one final, resets permit counter reuse but late old events are discarded', () => {
  const g = new FinalHitGate();
  assert.ok(g.accept(10,9,proof(1))); assert.ok(!g.accept(13,9,proof(2)));
  assert.ok(!g.accept(14,15,proof(1)), 'a new counter cannot reuse the same HUD row');
  assert.ok(g.accept(15,16,proof(3))); assert.ok(!g.accept(16,10,proof(4))); assert.ok(!g.accept(17,undefined,proof(4)));
  g.split(18); assert.ok(!g.accept(19,17,proof(3)), 'a fight boundary cannot revive a spent row');
  g.reset(20); assert.ok(!g.accept(18,77,proof(1))); assert.ok(g.accept(21,1,proof(1)));
});
