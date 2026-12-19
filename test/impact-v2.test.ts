import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReport } from '../src/main/impact/model';
import { FoughtTally, mergedEvents } from '../src/main/impact/evidence';
import { ULT_WINDOW_SEC } from '../src/main/impact/score';
import { isCurrentImpact, IMPACT_ANALYZER, IMPACT_SCHEMA, type ImpactEvidence } from '../src/shared/impact';

const evidence = (o: Partial<ImpactEvidence> = {}): ImpactEvidence => ({
  durationSec: 30, fps: 10, finals: [], unconfirmedKOs: [], assists: [], deaths: [], feed: [], hudFraction: 1,
  ult: { spans: [], uses: [], seenFraction: 1 }, textReading: 'on', notes: [], ...o,
});
const sum = (r: ReturnType<typeof buildReport>) => r.v2.parts.reduce((n, p) => n + p.points, 0);

test('the parts add up to the score exactly, and every part stays inside its bar', () => {
  for (const e of [
    evidence({ finals: [5], assists: [9, 20], deaths: [22] }),
    evidence({ finals: [1, 2, 3, 4, 5, 6], assists: [7, 8, 9, 10, 11, 12], deaths: [] }),
    evidence({ deaths: [3, 9, 15, 21] }),
    evidence({ assists: [4] }),
  ]) {
    const r = buildReport(e);
    assert.equal(sum(r), r.v2.score);
    assert.ok(r.v2.score >= 0 && r.v2.score <= 100);
    for (const p of r.v2.parts) assert.ok(p.points >= 0 && p.points <= p.max, `${p.id} ${p.points}/${p.max}`);
  }
});

test('an assist-only clip is never described as having Finals', () => {
  const r = buildReport(evidence({ assists: [3, 8, 12] }));
  assert.equal(r.v2.parts.find((p) => p.id === 'finals')!.points, 0);
  assert.match(r.v2.verdict, /3 assists/);
  assert.doesNotMatch(r.v2.verdict, /Final/);
});

test('no Final, assist or death means no score and an honest verdict, not a made-up number', () => {
  const r = buildReport(evidence({ unconfirmedKOs: [4] }));
  assert.equal(r.v2.score, 0);
  assert.match(r.v2.verdict, /Not enough/);
  assert.equal(r.v2.coach.length, 0);
});

test('an ultimate followed by team KOs is credited, and dying with it ready is called out', () => {
  const paid = buildReport(evidence({
    finals: [15], assists: [16.5], deaths: [25],
    ult: { spans: [{ state: 'lit', start: 5, end: 14 }, { state: 'charging', start: 14, end: 30 }], uses: [{ start: 13.7, end: 14, startSeen: true, throughGap: false }], seenFraction: 1 },
  }));
  const use = paid.v2.ultimate.uses[0];
  assert.equal(use.verdict, 'paid-off');
  assert.equal(use.teamKos, 2);
  assert.equal(use.windowSec, ULT_WINDOW_SEC);
  assert.match(paid.v2.coach.map((c) => c.text).join(' '), /Ult at 13\.7s → 2 team KOs in 6s: paid off/);

  const held = buildReport(evidence({
    finals: [4], deaths: [20],
    ult: { spans: [{ state: 'charging', start: 0, end: 6 }, { state: 'lit', start: 6, end: 20.4 }], uses: [], seenFraction: 1 },
  }));
  assert.deepEqual(held.v2.ultimate.diedReady, [20]);
  assert.match(held.v2.coach.map((c) => c.text).join(' '), /Died with the ultimate ready/);
  assert.ok(held.v2.parts.find((p) => p.id === 'survival')!.points < 25);
});

test('coach notes are at most three, timestamped and in time order', () => {
  const r = buildReport(evidence({
    finals: [2, 3.5], deaths: [4, 25], assists: [10],
    feed: [{ t: 1, scorer: 'enemy', beforeClip: false }],
    ult: { spans: [{ state: 'lit', start: 0, end: 12 }, { state: 'charging', start: 12, end: 30 }], uses: [{ start: 9, end: 12, startSeen: true, throughGap: false }], seenFraction: 1 },
  }));
  assert.ok(r.v2.coach.length >= 1 && r.v2.coach.length <= 3);
  assert.deepEqual([...r.v2.coach].map((c) => c.t), [...r.v2.coach].map((c) => c.t).sort((a, b) => a - b));
  for (const c of r.v2.coach) assert.ok(Number.isFinite(c.t) && c.text.length > 10);
});

test('nothing unobservable is faked: abilities and positioning are listed as not read', () => {
  const r = buildReport(evidence({ finals: [3] }));
  assert.ok(!r.v2.parts.some((p) => /abilit|position/i.test(p.id + p.label)));
  assert.ok(r.v2.notObservable.some((x) => /abilit/i.test(x)) && r.v2.notObservable.some((x) => /position/i.test(x)));
  assert.equal(r.v2.estimate, true);
});

test('kill events of a Beta 5 sidecar are Finals; older sidecars keep them as unconfirmed KOs', () => {
  const sidecar = { startTimeEpoch: 1000, events: [{ type: 'kill' as const, at: 4000 }, { type: 'assist' as const, at: 8000 }] };
  const empty = { finals: [], unconfirmedKOs: [], assists: [], deaths: [], add: () => {} };
  const fresh = mergedEvents({ ...sidecar, finalsRule: 'feed-row' }, 30, empty);
  assert.deepEqual([fresh.finals, fresh.assists, fresh.unconfirmedKOs], [[3], [7], []]);
  const old = mergedEvents(sidecar, 30, empty);
  assert.deepEqual([old.finals, old.assists, old.unconfirmedKOs], [[], [7], [3]]);
});

test('a replayed KO-list pop-up beside a Final is that Final, not an extra assist', () => {
  const m = mergedEvents({ startTimeEpoch: 0, events: [{ type: 'kill', at: 5000 }], finalsRule: 'feed-row' }, 30,
    { finals: [], unconfirmedKOs: [], assists: [5.9], deaths: [], add: () => {} });
  assert.deepEqual([m.finals, m.assists], [[5], []]);
});

test('who you fought: Finals, assists and deaths per opponent, near-identical misreads merged', () => {
  const t = new FoughtTally();
  t.see('kill_feed', { attacker: 'Me', victim: 'WeonBezos' }, 'Me');
  t.see('kill_feed', { attacker: 'Me', victim: 'WeonBezoz' }, 'Me');
  t.see('kill_feed', { attacker: 'OlivGlass', victim: 'Me' }, 'Me');
  t.see('assist', { victim: 'OlivGlass' }, 'Me');
  t.see('kill_feed', { attacker: 'Me', victim: 'x' }, 'Me');
  const r = t.result();
  assert.equal(r.length, 2);
  assert.deepEqual(r.map((o) => [o.finals, o.deaths, o.assists]).sort(), [[0, 1, 1], [2, 0, 0]]);
});

test('Impact records from the previous schema are ignored and recomputed', () => {
  assert.equal(IMPACT_SCHEMA, 2);
  const report = buildReport(evidence({ finals: [3] }));
  const record = { schema: IMPACT_SCHEMA, analyzer: IMPACT_ANALYZER, analyzedAt: 1, evidence: evidence({ finals: [3] }), report };
  assert.equal(isCurrentImpact(record), true);
  assert.equal(isCurrentImpact({ ...record, schema: 1 }), false);
  assert.equal(isCurrentImpact({ ...record, report: { ...report, v2: undefined } }), false);
});
