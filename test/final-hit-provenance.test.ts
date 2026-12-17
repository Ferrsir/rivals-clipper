import test from 'node:test';
import assert from 'node:assert/strict';
import { exactHudOpponent, ScreenFusion, type OcrResult } from '../src/main/vision/fusion';
import { FinalHitGate } from '../src/main/highlight-rule';
import { DEFAULT_SETTINGS as defaults } from '../src/main/settings';
import { heroOf } from '../src/main/studio/clip-rules';
import type { FinalHitEvidence } from '../src/shared/types';

const local = 'LocalPlayer';
const box = { x0: 0, x1: 1, y0: 0, y1: 1 };
const crop = { w: 0, h: 0, data: new Uint8Array(0) };
function row(...segments: [string, number, number?][]): OcrResult {
  return { text: segments.map(s => s[0]).join(' '), words: segments.map(([text,x0,conf = 92]) => ({text,x0,x1:x0+52,conf})) };
}

test('high-confidence anchored own row proves a distinct attributed final; noisy, ambiguous and reversed rows do not', () => {
  assert.equal(exactHudOpponent(row(['LocalPlayer', 0], ['RivalOne', 110]), local), 'RivalOne');
  for (const r of [
    row(['OtherPlayer', 0], [local, 110]),
    row(['Loca1Player', 0], ['RivalOne', 110]),
    row([local, 0, 79], ['RivalOne', 110]),
    row([local, 0], ['RivalOne', 60]),
    row([local, 0], [local, 110]),
    row([local, 0], ['Crowd', 110], ['Another', 220]),
    row([local, 0], ['!!', 110]),
  ]) assert.equal(exactHudOpponent(r, local), undefined);
});

function eventHarness(explicit = true, match = true) {
  const events: [string, number, FinalHitEvidence | undefined][] = [];
  const fusion = new ScreenFusion(
    { gameEvent: (key, _value, at, proof) => events.push([key, at, proof]), infoUpdate() {} },
    { ocr: true, playerName: local, strictPlayerName: explicit ? local : undefined, strictKills: true },
  );
  const hud = (t: number, matchHud: boolean) => fusion.onObservation({kind:'hud', t, matchHud, feedRows:0, koLines:0});
  if (match) for (const t of [0,100,200]) hud(t,true);
  const observation = (id: number, at: number, ocr: OcrResult) => {
    fusion.onObservation({kind:'feed-row', id, t:at, crop, box});
    fusion.onOcr('feed',id,ocr,at+1);
    if (match) hud(at+1500,true);
    fusion.tick(at+1800);
  };
  return { events, observation, fusion, hud };
}

test('provenance comes from actual OCR observations, not from the synthetic feed or learned player names', () => {
  const h = eventHarness();
  h.observation(17, 1000, row([local, 0], ['RivalOne', 110]));
  h.fusion.onObservation({kind:'ko-line', id:18, t:5100, crop, box, assist:false});
  h.fusion.onOcr('ko',18,row(['RivalTwo',0]),5101);
  h.fusion.tick(8000);
  assert.deepEqual(h.events.filter(e=>e[0]==='kill').map(e=>e[2]), [
    {source:'local-hud-kill-feed',rowId:17,victim:'RivalOne'},undefined,
  ]);
  const auto = eventHarness(false);
  auto.observation(17, 1000, row([local, 0], ['RivalOne', 110]));
  assert.deepEqual(auto.events.filter(e=>e[0]==='kill').map(e=>e[2]), [undefined]);
});

test('no strict proof when a matching row appears before a match, with no live HUD or across a HUD epoch break', () => {
  const noMatch = eventHarness(true,false);
  noMatch.observation(17,1000,row([local,0],['RivalOne',110]));
  assert.ok(noMatch.events.some(e=>e[0]==='kill'), 'legacy practice KO is not disabled');
  assert.ok(!noMatch.events.some(e=>e[2]), 'no match cannot yield strict proof');

  const h = eventHarness();
  h.fusion.onObservation({kind:'feed-row',id:2,t:1000,crop,box});
  h.hud(1005,false);
  h.hud(1200,true);
  h.fusion.onOcr('feed',2,row([local,0],['RivalTwo',110]),2000);
  h.hud(2400,true);
  h.fusion.tick(2700);
  assert.ok(!h.events.some(e=>e[2]), 'resolved row arrived in a newer HUD epoch');
});

test('late old ownership OCR cannot clear explicit spectating for itself or later rows', () => {
  const h = eventHarness();
  h.fusion.onObservation({kind:'feed-row',id:2,t:1000,crop,box});
  h.hud(1100,true);
  h.fusion.onOcr('status',0,{ text:'SPECTATING', words:[] },1200);
  h.fusion.onOcr('feed',2,row([local,0],['RivalOne',110]),1300);
  h.hud(2400,true);
  h.fusion.tick(2700);
  h.hud(5200,true);
  h.observation(3,5300,row([local,0],['RivalTwo',110]));
  assert.ok(!h.events.some(e=>e[2]));
});

test('seven anonymized clip streams cannot bootstrap strict final hits from fourteen legacy kill events', () => {
  const clips = [[3000],[1342],[3077],[3357],[3364],[3210,4646,6283],[3329,6192,15298,21225,21948,33537]];
  assert.equal(clips.flat().length,14);
  for (const [i,ats] of clips.entries()) {
    const gate = new FinalHitGate();
    for (const [j,at] of ats.entries()) {
      const totals = i === 0 ? undefined : i === 5 ? 9+j : j+1;
      assert.equal(gate.accept(at,totals),false);
      assert.equal(gate.offer({type:'kill',at,total:totals},{...defaults,minimumFinalHits:2}),undefined);
    }
  }
});

test('two attributed control rows pass two-hit minimum but a teammate finishing the third cannot pass three', () => {
  for (const minimum of [2,3]) {
    const g = new FinalHitGate();
    const hits = [3210,4646,6283].flatMap((at,i) => {
      const victim = exactHudOpponent(row([i === 2 ? 'AllyPlayer' : local,0], ['Rival'+i,110]),local);
      const finalHit = victim ? {source:'local-hud-kill-feed' as const,rowId:i,victim} : undefined;
      if (!g.accept(at,9+i,finalHit)) return [];
      return g.offer({at,type:'kill',finalHit},{...defaults,minimumFinalHits:minimum}) ?? [];
    });
    assert.deepEqual(hits.map(h=>h.at),minimum===2?[3210,4646]:[]);
  }
});

test('garbled metadata and tied recorded hero evidence yield unknown, not a plausible guess', () => {
  assert.equal(heroOf({hero:'CBSBEADPOOL',events:[]}),undefined);
  assert.equal(heroOf({events:[{type:'kill',at:1,myHero:'Magik'},{type:'kill',at:2,myHero:'Deadpool'}]}),undefined);
  assert.equal(heroOf({hero:'Deadpool',events:[]}), 'Deadpool');
});

