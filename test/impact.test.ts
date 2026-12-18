import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyUlt, feedRows, FeedTracker, ultTimeline, type FeedRowSample, type Rgb, type UltSample } from '../src/main/impact/hud-signals';
import { buildReport, RULES, segmentFights } from '../src/main/impact/model';
import { buildOverviewPrompt, overviewFacts, parseOverviewReply } from '../src/main/impact/ai-overview';
import { registerImpact } from '../src/main/impact/register';
import { IMPACT_ANALYZER, IMPACT_SCHEMA, isCurrentImpact, type ImpactEvidence, type ImpactRecord } from '../src/shared/impact';

// ---------- synthetic fixtures ----------

const CHARGING: UltSample = { sat: 0, white: 0.2, dark: 0.45 };
const READY: UltSample = { sat: 0.45, white: 0, dark: 0 };
const ACTIVE: UltSample = { sat: 0.3, white: 0.08, dark: 0.4 };
const HIDDEN: UltSample = { sat: 0, white: 0, dark: 1 };

/** 10 samples per second of each state in order: [state, seconds]. */
function ultSamples(parts: Array<[UltSample, number]>) {
  const out: Array<{ t: number; s: UltSample }> = [];
  let t = 0;
  for (const [s, sec] of parts) for (let i = 0; i < sec * 10; i++, t += 0.1) out.push({ t: Math.round(t * 10) / 10, s });
  return out;
}

function evidence(p: Partial<ImpactEvidence> = {}): ImpactEvidence {
  return {
    durationSec: 30, fps: 10, finals: [], assists: [], deaths: [], feed: [], yourRows: [],
    ult: { spans: [], uses: [], seenFraction: 1 }, textReading: 'on', notes: [], ...p,
  };
}
const ally = (t: number) => ({ t, scorer: 'ally' as const, beforeClip: false });
const enemy = (t: number) => ({ t, scorer: 'enemy' as const, beforeClip: false });

/** A feed region image with name blocks: [x0, x1, colour] per row. */
function feedImage(rows: Array<Array<[number, number, 'blue' | 'red' | 'light' | 'orange']>>, u = 0.75): Rgb {
  const w = 570, h = 316;
  const data = new Uint8Array(w * h * 3).fill(20);
  const colour = { blue: [120, 140, 210], red: [225, 120, 110], light: [220, 220, 225], orange: [150, 70, 25] };
  rows.forEach((blocks, i) => {
    const y0 = 20 + i * 38;
    for (const [x0, x1, c] of blocks) {
      for (let y = y0; y < y0 + 14; y++) for (let x = x0; x < x1; x++) data.set(colour[c], (y * w + x) * 3);
    }
  });
  return { w, h, u, data };
}

// ---------- ultimate icon ----------

test('ultimate icon states follow the measured colour fractions', () => {
  assert.equal(classifyUlt(CHARGING), 'charging');
  assert.equal(classifyUlt({ sat: 0, white: 0.4, dark: 0 }), 'charging', 'charging on bright scenery');
  assert.equal(classifyUlt(READY), 'lit');
  assert.equal(classifyUlt(ACTIVE), 'lit');
  assert.equal(classifyUlt(HIDDEN), 'hidden');
  assert.equal(classifyUlt({ sat: 0.1, white: 0, dark: 0.3 }), 'unknown');
});

test('a ready → active → charging icon is one ultimate, with its start seen', () => {
  const tl = ultTimeline(ultSamples([[CHARGING, 3], [READY, 4], [ACTIVE, 5], [CHARGING, 3]]), 0.1);
  assert.equal(tl.uses.length, 1);
  const u = tl.uses[0];
  assert.ok(u.startSeen);
  assert.ok(Math.abs(u.start - 7) <= 0.3, `start ${u.start}`);
  assert.ok(Math.abs(u.end - 12) <= 0.3, `end ${u.end}`);
  assert.equal(u.throughDeath, false);
  assert.equal(tl.seenFraction, 1);
});

test('lit then dead then charging is a use through death; lit throughout is no use; flickers are ignored', () => {
  const through = ultTimeline(ultSamples([[READY, 3], [HIDDEN, 4], [CHARGING, 3]]), 0.1);
  assert.equal(through.uses.length, 1);
  assert.ok(through.uses[0].throughDeath);
  assert.equal(through.uses[0].startSeen, false);
  assert.equal(ultTimeline(ultSamples([[READY, 8]]), 0.1).uses.length, 0);
  const flicker = ultSamples([[CHARGING, 5]]);
  flicker[20].s = READY; // one bright frame (an explosion behind the icon)
  assert.equal(ultTimeline(flicker, 0.1).uses.length, 0);
});

// ---------- kill feed ----------

test('feed rows: scorer is whichever team’s name is on the left; light rows and scenery are skipped', () => {
  const rows = feedRows(feedImage([
    [[250, 330, 'blue'], [380, 450, 'red']],
    [[250, 330, 'red'], [380, 450, 'blue']],
    [[200, 480, 'light'], [250, 330, 'blue'], [380, 450, 'red']],
    [[0, 120, 'orange'], [250, 330, 'blue']],
  ]));
  assert.deepEqual(rows.map((r) => r.scorer), ['ally', 'enemy']);
});

test('feed tracker counts a row once, and a new row pushing the old one down as a new entry', () => {
  const row = (y: number, b: number, r: number, scorer: 'ally' | 'enemy' = 'ally'): FeedRowSample =>
    ({ y, scorer, blue: 300, red: 200, bx0: b, bx1: b + 60, rx0: r, rx1: r + 60 });
  const tr = new FeedTracker(0.75);
  const A = row(27, 250, 380), B = row(27, 200, 400, 'enemy');
  for (let i = 0; i < 20; i++) tr.update([A], 1 + i * 0.1);
  // A misread for two frames, without anything pushed down: not a new entry.
  tr.update([row(27, 220, 330)], 3.0);
  tr.update([row(27, 220, 330)], 3.1);
  for (let i = 0; i < 10; i++) tr.update([B, { ...A, y: 66 }], 4 + i * 0.1);
  assert.deepEqual(tr.entries.map((e) => [e.scorer, e.t]), [['ally', 1], ['enemy', 4]]);
  const early = new FeedTracker(0.75);
  for (let i = 0; i < 5; i++) early.update([A], i * 0.1);
  assert.equal(early.entries[0].beforeClip, true);
});

// ---------- impact model ----------

test('opening pick in a won fight rates well and is explained with a timestamp', () => {
  const r = buildReport(evidence({ finals: [5], yourRows: [5.2], feed: [ally(6), ally(7.5), enemy(8)] }));
  assert.equal(r.fights.length, 1);
  assert.equal(r.fights[0].result, 'won');
  assert.equal(r.fights[0].opening, 'you-killed');
  const pick = r.reasons.find((x) => x.rule === 'opening-pick');
  assert.equal(pick?.t, 5);
  assert.ok(['helpful', 'strong', 'decisive'].includes(r.band));
  assert.notEqual(r.confidence, 'high', 'confidence is capped until validated');
});

test('first death in a lost fight is costly and produces a timestamped suggestion', () => {
  const r = buildReport(evidence({ deaths: [10], feed: [enemy(11), enemy(12), ally(13)], yourRows: [10] }));
  assert.equal(r.fights[0].result, 'lost');
  assert.ok(r.reasons.some((x) => x.rule === 'opening-death' && x.t === 10));
  assert.ok(r.suggestions.some((s) => s.rule === 'opening-death' && s.t === 10));
  assert.ok(['costly', 'very-costly'].includes(r.band));
});

test('dying with the ultimate ready is called out only when the icon is lit again after respawn', () => {
  const spans = [{ state: 'lit' as const, start: 0, end: 10 }, { state: 'hidden' as const, start: 10, end: 20 }, { state: 'lit' as const, start: 20, end: 30 }];
  const ready = buildReport(evidence({ deaths: [10], ult: { spans, uses: [], seenFraction: 0.7 } }));
  assert.ok(ready.suggestions.some((s) => s.rule === 'died-with-ult' && /ultimate ready/.test(s.text)));
  const usedSpans = [spans[0], spans[1], { state: 'charging' as const, start: 20, end: 30 }];
  const used = buildReport(evidence({ deaths: [10], ult: { spans: usedSpans, uses: [{ start: 0, end: 20, startSeen: false, throughDeath: true }], seenFraction: 0.7 } }));
  assert.ok(!used.reasons.some((x) => x.rule.startsWith('died-with-ult')));
});

test('an ultimate with no eliminations around it is flagged as possibly wasted; one with kills is credited', () => {
  const wasted = buildReport(evidence({ ult: { spans: [], uses: [{ start: 5, end: 9, startSeen: true, throughDeath: false }], seenFraction: 1 } }));
  assert.ok(wasted.reasons.some((x) => x.rule === 'ult-no-value' && x.heuristic));
  assert.ok(wasted.suggestions.some((s) => s.rule === 'ult-no-value'));
  const good = buildReport(evidence({ finals: [6, 7.5], yourRows: [6, 7.5], ult: { spans: [], uses: [{ start: 5, end: 9, startSeen: true, throughDeath: false }], seenFraction: 1 } }));
  assert.ok(good.reasons.some((x) => x.rule === 'ult-value'));
});

test('a KO without a feed row that involves you counts like an assist when the feed was readable', () => {
  const r = buildReport(evidence({ finals: [4], feed: [ally(4.1)] }));
  assert.ok(r.reasons.some((x) => x.rule === 'ko-unconfirmed' && x.points === RULES.assist));
  // The teammate's row is the elimination; the unconfirmed KO is not counted a second time.
  assert.equal(segmentFights(evidence({ finals: [4], feed: [ally(4.1)] })).fights[0].enemyDeaths, 1);
  // With no feed read at all, the KO stays a final.
  assert.ok(buildReport(evidence({ finals: [4] })).reasons.some((x) => x.rule === 'final'));
});

test('nothing observed gives "not enough evidence", and unknowns are always listed', () => {
  const r = buildReport(evidence({ feed: [ally(3)] }));
  assert.equal(r.band, 'not-enough-evidence');
  assert.ok(r.unknowns.some((u) => /alive counts/i.test(u)));
});

test('fights split on gaps and mark clip-edge truncation', () => {
  const { fights } = segmentFights(evidence({ durationSec: 40, feed: [ally(1), enemy(2), ally(20), ally(21)] }));
  assert.equal(fights.length, 2);
  assert.equal(fights[0].truncated, true);
  assert.equal(fights[1].truncated, false);
});

// ---------- AI overview ----------

test('AI overview facts carry no names and the reply is clamped and never changes the rating', () => {
  const e = evidence({ finals: [4], yourRows: [4], hero: 'Magik' });
  const r = buildReport(e);
  const facts = JSON.stringify(overviewFacts(e, r));
  assert.ok(!/name|attacker|victim/i.test(facts));
  assert.match(buildOverviewPrompt(e, r), /Do not mention or guess any player names/);
  const parsed = parseOverviewReply({ overview: 'x'.repeat(900), tips: ['a', 'b', 'c', 'd'], band: 'decisive' }, 'claude');
  assert.equal(parsed.overview.length, 600);
  assert.equal(parsed.tips.length, 3);
  assert.ok(!('band' in parsed));
  assert.ok(parseOverviewReply({}, 'codex').error);
});

// ---------- sidecar caching ----------

test('impact results are cached under a versioned field and unknown sidecar fields survive', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'impact-test-'));
  try {
    const video = path.join(dir, 'clip.mp4');
    fs.writeFileSync(video, '');
    const e = evidence({ finals: [4], yourRows: [4] });
    const record: ImpactRecord = { schema: IMPACT_SCHEMA, analyzer: IMPACT_ANALYZER, analyzedAt: 1, evidence: e, report: buildReport(e) };
    fs.writeFileSync(path.join(dir, 'clip.json'), JSON.stringify({ version: 1, id: 'c', videoFile: video, events: [], futureField: { keep: true }, impact: record }));
    const handlers = new Map<string, (e: unknown, ...a: any[]) => unknown>();
    const saved: unknown[] = [];
    registerImpact({
      ipc: { handle: (ch, fn) => handlers.set(ch, fn) },
      clipsFolder: () => dir,
      ffmpeg: async () => path.join(dir, 'no-ffmpeg'),
      canRun: () => true,
      playerName: () => undefined,
      progress: () => {},
      onSaved: (c) => saved.push(c),
      ai: { status: async () => ({ signedIn: true, provider: 'claude' }), ask: async () => ({ text: '', provider: 'claude', json: { overview: 'Solid pick.', tips: ['Keep it up'] } }) },
      confirmAi: async () => ({ provider: 'claude', signal: new AbortController().signal }),
    });
    const got = await handlers.get('impact:get')!(null, video);
    assert.ok(isCurrentImpact(got));
    await assert.rejects(async () => handlers.get('impact:get')!(null, path.join(os.tmpdir(), 'elsewhere.mp4')));
    const next = await handlers.get('impact:ai')!(null, video) as ImpactRecord;
    assert.equal(next.ai?.overview, 'Solid pick.');
    const disk = JSON.parse(fs.readFileSync(path.join(dir, 'clip.json'), 'utf8'));
    assert.deepEqual(disk.futureField, { keep: true });
    assert.equal(disk.impact.schema, IMPACT_SCHEMA);
    assert.equal(disk.impact.report.band, record.report.band, 'AI never changes the rating');
    assert.equal(saved.length, 1);
    // An older or unknown schema is ignored, not shown.
    assert.equal(isCurrentImpact({ ...record, schema: 0 }), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
