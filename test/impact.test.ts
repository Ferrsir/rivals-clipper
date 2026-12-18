import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyUlt, feedRows, FeedTracker, ultTimeline, type FeedRowSample, type Rgb, type UltSample } from '../src/main/impact/hud-signals';
import { buildReport, segmentFights } from '../src/main/impact/model';
import { mergedEvents } from '../src/main/impact/evidence';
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
    durationSec: 30, fps: 10, finals: [], unconfirmedKOs: [], assists: [], deaths: [], feed: [], hudFraction: 1,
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
  assert.equal(u.throughGap, false);
  assert.equal(tl.seenFraction, 1);
});

test('lit then dead then charging is a use through death; lit throughout is no use; flickers are ignored', () => {
  const through = ultTimeline(ultSamples([[READY, 3], [HIDDEN, 4], [CHARGING, 3]]), 0.1);
  assert.equal(through.uses.length, 1);
  assert.ok(through.uses[0].throughGap);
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

const proof = (rowId: number) => ({ source: 'local-hud-kill-feed' as const, rowId, victim: 'opponent' });

test('only kills with strict feed proof become final hits; other KOs stay unconfirmed', () => {
  const sidecar = { startTimeEpoch: 1000, events: [
    { type: 'kill' as const, at: 4000, finalHit: proof(7) },
    { type: 'kill' as const, at: 4100, finalHit: proof(7) }, // same feed row twice
    { type: 'kill' as const, at: 9000 },
  ] };
  const m = mergedEvents(sidecar, 20);
  assert.deepEqual(m.finals, [3]);
  assert.deepEqual(m.unconfirmedKOs, [8]);
});

test('a confirmed final is a plus with a timestamp; the report never claims a fight result', () => {
  const r = buildReport(evidence({ finals: [5], feed: [ally(6), ally(7.5), enemy(8)] }));
  assert.ok(r.reasons.some((x) => x.rule === 'final' && x.t === 5 && x.kind === 'plus'));
  assert.ok(r.fights.every((f) => f.result === 'unknown'));
  assert.ok(r.reasons.filter((x) => x.rule === 'exchange').every((x) => /Outcome unknown/.test(x.text)));
  assert.ok(r.suggestions.some((x) => x.t === 5));
  assert.equal(r.band, 'helpful');
});

test('a death is a minus with a timestamped review prompt, and a nearby final marks a possible trade', () => {
  const r = buildReport(evidence({ deaths: [10], finals: [11] }));
  assert.ok(r.reasons.some((x) => x.rule === 'death' && x.t === 10 && x.kind === 'minus'));
  assert.ok(r.reasons.some((x) => x.rule === 'possible-trade' && x.heuristic));
  assert.ok(r.suggestions.some((x) => x.rule === 'review-death' && x.t === 10));
  assert.equal(buildReport(evidence({ deaths: [10] })).band, 'costly');
});

test('an ultimate icon change is reported as information, never scored as value or waste', () => {
  const use = { start: 5, end: 9, startSeen: true, throughGap: false };
  const r = buildReport(evidence({ ult: { spans: [], uses: [use], seenFraction: 1 } }));
  const icon = r.reasons.find((x) => x.rule === 'icon-change');
  assert.equal(icon?.kind, 'info');
  assert.equal(icon?.points, undefined);
  assert.equal(r.band, 'not-enough-evidence');
  assert.ok(r.suggestions.some((x) => x.rule === 'review-ultimate' && x.t === 5));
  const gap = buildReport(evidence({ ult: { spans: [], uses: [{ ...use, throughGap: true }], seenFraction: 1 } }));
  assert.ok(!gap.suggestions.some((x) => x.rule === 'review-ultimate'));
});

test('unconfirmed KOs alone give "not enough evidence" with low confidence and listed unknowns', () => {
  const r = buildReport(evidence({ unconfirmedKOs: [4], feed: [ally(4.1)] }));
  assert.equal(r.band, 'not-enough-evidence');
  assert.equal(r.confidence, 'low');
  assert.match(r.headline, /unconfirmed KO/);
  assert.ok(r.unknowns.some((u) => /Fight outcome/.test(u)));
});

test('exchanges split on gaps, mark clip-edge truncation, and only order events with lead-in', () => {
  const fights = segmentFights(evidence({ durationSec: 40, feed: [ally(1), enemy(2), ally(20), ally(21)] }));
  assert.equal(fights.length, 2);
  assert.equal(fights[0].truncated, true);
  assert.equal(fights[0].opening, undefined);
  assert.equal(fights[1].truncated, false);
  assert.equal(fights[1].opening, 'ally-killed');
});

test('confidence reaches medium only with several supported events in an un-truncated exchange', () => {
  const r = buildReport(evidence({ finals: [10, 12], deaths: [14] }));
  assert.equal(r.confidence, 'medium');
  assert.equal(buildReport(evidence({ finals: [10, 12], hudFraction: 0.4 })).confidence, 'low');
});

// ---------- AI overview ----------

test('AI overview facts are event times only, and the reply is clamped and never carries a rating', () => {
  const e = evidence({ finals: [4], ult: { spans: [], uses: [{ start: 2, end: 6, startSeen: true, throughGap: false }], seenFraction: 1 } });
  const facts = overviewFacts(e);
  assert.deepEqual(Object.keys(facts).sort(), ['assists', 'deaths', 'finalHits', 'possibleIconChanges']);
  assert.match(buildOverviewPrompt(e), /Do not mention or guess any player names/);
  const parsed = parseOverviewReply({ overview: 'x'.repeat(900), tips: ['a', 'b', 'c', 'd'], band: 'strong' }, 'claude');
  assert.equal(parsed.overview.length, 600);
  assert.equal(parsed.tips.length, 3);
  assert.ok(!('band' in parsed));
});

// ---------- sidecar caching ----------

test('impact results are cached under a versioned field and unknown sidecar fields survive', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'impact-test-'));
  try {
    const video = path.join(dir, 'clip.mp4');
    fs.writeFileSync(video, '');
    const e = evidence({ finals: [4] });
    const record: ImpactRecord = { schema: IMPACT_SCHEMA, analyzer: IMPACT_ANALYZER, analyzedAt: 1, evidence: e, report: buildReport(e) };
    fs.writeFileSync(path.join(dir, 'clip.json'), JSON.stringify({ version: 1, id: 'c', videoFile: video, events: [], futureField: { keep: true }, impact: record }));
    const handlers = new Map<string, (e: unknown, ...a: any[]) => unknown>();
    registerImpact({
      ipc: { handle: (ch, fn) => handlers.set(ch, fn) },
      clipsFolder: () => dir,
      ffmpeg: async () => path.join(dir, 'no-ffmpeg'),
      canRun: () => true,
      settings: () => ({ playerName: '', readScreenText: false, hudScale: 1, hudAspect: 0 }),
      progress: () => {},
      ai: { status: async () => ({ signedIn: true, provider: 'claude' }), ask: async (o: { imagePaths?: string[] }) => { assert.ok(!o.imagePaths?.length, 'no frames are sent'); return { text: '', provider: 'claude', json: { overview: 'Solid pick.', tips: ['Keep it up'] } }; } },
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
    // An older or unknown schema is ignored, not shown.
    assert.equal(isCurrentImpact({ ...record, schema: 0 }), false);
    assert.equal(isCurrentImpact({ ...record, evidence: { ...e, feed: [null] } }), false);
    assert.equal(isCurrentImpact({ ...record, report: { ...record.report, fights: [{ start: 0, end: 2, result: 'won' }] } }), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('zero-time final hits and deaths get no opening claim, even beside other feed entries', () => {
  for (const events of [{ finals: [0] }, { deaths: [0] }]) {
    const report = buildReport(evidence({ ...events, feed: [ally(1), enemy(2)] }));
    assert.equal(report.fights[0].opening, undefined);
    assert.doesNotMatch(JSON.stringify(report.reasons), /first event|opening/i);
    assert.equal(report.confidence, 'low');
  }
});

test('unproven KOs do not become finals, assists or trades when the feed is missing', () => {
  const events = mergedEvents({ startTimeEpoch: 0, events: [
    { type: 'kill', at: 3000 }, { type: 'kill', at: 3700, finalHit: proof(-1) }, { type: 'death', at: 4000 },
  ] }, 6);
  const e = evidence(events);
  const r = buildReport(e);
  assert.deepEqual(overviewFacts(e).finalHits, []);
  assert.match(r.headline, /0 final hits · 0 assists · 1 death · 2 unconfirmed KOs/);
  assert.equal(r.points, -3);
  assert.ok(!r.reasons.some((x) => x.rule === 'possible-trade'));
});

test('real local IPC analysis reads icon pixels, cancels without saving and preserves unrelated fields', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'impact-media-'));
  const video = path.join(dir, 'fixture.mp4');
  const metadata = path.join(dir, 'fixture.json');
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
  try {
    // The sidecar has no information about this transition. Only the video changes at 1s.
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=640x360:r=10:d=2',
      '-vf', "drawbox=x=584:y=314:w=32:h=32:c=red:t=fill,drawbox=x=584:y=314:w=32:h=32:c=white:t=fill:enable='gte(t,1)'",
      '-an', '-c:v', ...(process.platform === 'win32' ? ['h264_mf', '-hw_encoding', '0'] : ['libx264']), '-pix_fmt', 'yuv420p', video]);
    const original = { version: 1, id: 'test', videoFile: video, startTimeEpoch: 1000,
      events: [{ type: 'kill', at: 1800, victim: 'PrivateTestString' }], score: 49, unknown: { keep: true } };
    fs.writeFileSync(metadata, JSON.stringify(original));
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const invoke = async (channel: string, ...args: unknown[]) => handlers.get('impact:' + channel)!(null, video, ...args);
    let cancel = true, available = true;
    const progress: number[] = [];
    registerImpact({
      ipc: { handle: (ch, fn) => handlers.set(ch, fn) }, clipsFolder: () => dir,
      ffmpeg: async () => ffmpeg, canRun: () => available,
      settings: () => ({ playerName: '', readScreenText: false, hudScale: 1, hudAspect: 0 }),
      progress: ({ fraction }) => { progress.push(fraction); if (cancel) void invoke('cancel'); },
      ai: { status: async () => ({ signedIn: false, provider: 'none' }), ask: async () => assert.fail('Unexpected provider call') },
      confirmAi: async () => undefined,
    });
    assert.equal(await invoke('get'), null);
    await assert.rejects(invoke('analyze', true), /player name/);
    const pending = invoke('analyze');
    await assert.rejects(invoke('analyze'), /already/);
    assert.equal(await pending, null);
    assert.deepEqual(JSON.parse(fs.readFileSync(metadata, 'utf8')), original);
    cancel = false;
    const record = await invoke('analyze') as ImpactRecord;
    assert.equal(record.evidence.textReading, 'disabled');
    assert.equal(record.evidence.ult.uses.length, 1);
    assert.ok(Math.abs(record.evidence.ult.uses[0].end - 1) < 0.2);
    assert.equal(record.report.band, 'not-enough-evidence');
    assert.doesNotMatch(JSON.stringify(record), /PrivateTestString/);
    assert.equal(progress.at(-1), 1);
    assert.ok(progress.some((v) => v > 0 && v < 1));
    assert.deepEqual(await invoke('get'), record);
    assert.equal(await invoke('ai'), null);
    available = false;
    await assert.rejects(invoke('analyze'), /match/);
    assert.deepEqual(JSON.parse(fs.readFileSync(metadata, 'utf8')), { ...original, impact: record });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
