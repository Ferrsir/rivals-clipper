import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Library, facetsOf, queryClips } from '../src/main/library';
import type { ClipSidecar } from '../src/shared/types';

let n = 0;
function clip(p: Partial<ClipSidecar> & { kills?: number }): ClipSidecar {
  n += 1;
  const { kills = 1, ...rest } = p;
  return {
    version: 1,
    id: `c${n}`,
    videoFile: `F:\\RivalsClips\\clips\\c${n}.mp4`,
    createdAt: n * 1000,
    startTimeEpoch: n * 1000,
    durationMs: 20_000,
    trigger: 'auto',
    match: {},
    events: Array.from({ length: kills }, (_, i) => ({ type: 'kill' as const, at: i })),
    ultUsedBeforeKills: false,
    video: { width: 2560, height: 1440, fps: 120 },
    audioTracks: [{ index: 0, label: 'game' }],
    useMic: false,
    score: 10,
    tags: [],
    scoreBreakdown: {},
    ...rest,
  };
}

const magik = clip({ hero: 'Magik', kills: 4, score: 90, tags: ['quad', 'fast', 'hero:Magik'], match: { map: 'Tokyo 2099', gameType: 'Competitive' }, rating: 5 });
const luna = clip({ hero: 'Luna Snow', kills: 1, score: 15, tags: ['single'], match: { map: 'Klyntar', gameType: 'Quick match' } });
const magik2 = clip({ hero: 'Magik', kills: 2, score: 40, tags: ['double', 'healer-hunt'], match: { map: 'Klyntar', gameType: 'Competitive' }, trigger: 'manual', rating: 3 });
const all = [magik, luna, magik2];

test('malformed valid JSON sidecars cannot break library query or facets', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'library-invalid-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bad = [null, { version: 1, videoFile: 'bad.mp4' }, { ...magik, events: [null] },
    { ...magik, tags: [4] }, { ...magik, match: { map: 4 } }, { ...magik, ai: { tags: [], summary: {} } }];
  bad.forEach((c, i) => fs.writeFileSync(path.join(dir, `bad-${i}.json`), JSON.stringify(c)));
  fs.writeFileSync(path.join(dir, 'good.json'), JSON.stringify(magik));
  const lib = new Library(() => dir);
  assert.equal(lib.facets().total, 1);
  assert.equal(lib.query({ text: 'magik', sort: 'kills' }).total, 1);
  fs.writeFileSync(path.join(dir, 'bad-0.json'), JSON.stringify(luna));
  assert.equal(lib.facets().total, 2, 'a repaired file becomes readable again');
});

test('library filters by hero, map, mode, kills, rating and trigger', () => {
  assert.deepEqual(queryClips(all, { hero: 'magik' }).items.map((c) => c.id), [magik2.id, magik.id]);
  assert.deepEqual(queryClips(all, { map: 'Klyntar', gameType: 'Competitive' }).items, [magik2]);
  assert.deepEqual(queryClips(all, { minKills: 3 }).items, [magik]);
  assert.deepEqual(queryClips(all, { minRating: 4 }).items, [magik]);
  assert.deepEqual(queryClips(all, { trigger: 'manual' }).items, [magik2]);
});

test('library needs every selected tag and searches free text', () => {
  assert.deepEqual(queryClips(all, { tags: ['quad', 'fast'] }).items, [magik]);
  assert.deepEqual(queryClips(all, { tags: ['quad', 'double'] }).items, []);
  assert.deepEqual(queryClips(all, { text: 'luna klyntar' }).items, [luna]);
  assert.deepEqual(queryClips(all, { text: 'tokyo' }).items, [magik]);
});

test('library sorts and pages, reporting the full match count', () => {
  assert.deepEqual(queryClips(all, { sort: 'score' }).items.map((c) => c.id), [magik.id, magik2.id, luna.id]);
  assert.deepEqual(queryClips(all, { sort: 'kills' }).items[0], magik);
  assert.deepEqual(queryClips(all, { sort: 'new' }).items[0], magik2);
  const page = queryClips(all, { sort: 'score', limit: 1, offset: 1 });
  assert.deepEqual(page.items, [magik2]);
  assert.equal(page.total, 3);
});

test('facets count heroes, maps and plain tags', () => {
  const f = facetsOf(all);
  assert.deepEqual(f.heroes[0], { value: 'Magik', count: 2 });
  assert.deepEqual(f.maps[0], { value: 'Klyntar', count: 2 });
  assert.ok(!f.tags.some((t) => t.value.includes(':')));
  assert.equal(f.total, 3);
});

test('library index picks up new, changed and deleted sidecars', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lib-'));
  try {
    const sub = path.join(dir, '2026-11');
    fs.mkdirSync(sub);
    const a = path.join(sub, 'a.json');
    fs.writeFileSync(a, JSON.stringify(magik));
    fs.writeFileSync(path.join(sub, 'broken.json'), '{ not json');
    const lib = new Library(() => dir);
    assert.equal(lib.query().total, 1);

    fs.writeFileSync(path.join(sub, 'b.json'), JSON.stringify(luna));
    assert.equal(lib.query().total, 2);

    fs.writeFileSync(a, JSON.stringify({ ...magik, rating: 1 }));
    fs.utimesSync(a, new Date(), new Date(Date.now() + 5000));
    assert.equal(lib.query({ hero: 'Magik' }).items[0].rating, 1);

    fs.rmSync(a);
    assert.deepEqual(lib.query().items.map((c) => c.id), [luna.id]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('indexed query reports the current library total independently of its matching page', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'library-query-total-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const c of all) fs.writeFileSync(path.join(dir, `${c.id}.json`), JSON.stringify(c));
  const lib = new Library(() => dir);
  assert.deepEqual(lib.query({ hero: 'Magik', offset: 1, limit: 1 }), {
    items: [{ ...magik, finals: 4, assists: 0 }], total: 2, libraryTotal: 3,
    summary: { hitDetections: 6, topHeroes: [{ value: 'Magik', count: 2 }], bestRuleScore: null },
  });
  fs.unlinkSync(path.join(dir, `${luna.id}.json`));
  assert.deepEqual(lib.query({ hero: 'Luna Snow' }), { items: [], total: 0, libraryTotal: 2,
    summary: { hitDetections: null, topHeroes: [], bestRuleScore: null },
  });
});

test('201 Library matches use one filter snapshot across all nine pages', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'library-summary-pages-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clips = Array.from({ length: 201 }, (_, i) => clip(i === 0
    ? { hero: 'Magik', kills: 5, score: 80, scoreBreakdown: { kills: 50, multiKill: 30 } }
    : i === 200
    ? { hero: 'Luna Snow', kills: 1, score: 60, scoreBreakdown: { kills: 10, rating: 50 } }
    : { hero: i % 2 ? 'Luna Snow' : 'Magik', score: 10, scoreBreakdown: { kills: 10 } }));
  clips.forEach((c) => fs.writeFileSync(path.join(dir, c.id + '.json'), JSON.stringify(c)));
  const lib = new Library(() => dir);
  const expected = { hitDetections: 205, topHeroes: [{ value: 'Luna Snow', count: 101 }], bestRuleScore: 80 };
  const returned = [];
  for (let offset = 0; offset < 201; offset += 24) {
    const page = lib.query({ sort: 'new', offset, limit: 24 });
    assert.equal(page.total, 201);
    assert.deepEqual(page.summary, expected);
    returned.push(...page.items);
  }
  assert.equal(new Set(returned.map((c) => c.id)).size, 201);
  assert.equal(returned[0].score, 60, 'newest clip and its raw score do not define the header');
  assert.equal(returned.at(-1)?.score, 80, 'best rule score is on the last page');
  assert.deepEqual(lib.query({ sort: 'score', offset: 72, limit: 24 }).summary, expected);
  const narrow = lib.query({ hero: 'Luna Snow', offset: 96, limit: 24 });
  assert.equal(narrow.total, 101);
  assert.equal(narrow.libraryTotal, 201);
  assert.deepEqual(narrow.summary, { hitDetections: 101, topHeroes: [{ value: 'Luna Snow', count: 101 }], bestRuleScore: 10 });
});

test('summary shows tied heroes and distinguishes stored detections from missing score evidence', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'library-summary-legacy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const legacy = clip({ hero: 'Magik', kills: 2, score: 999 });
  const unscored = clip({ hero: 'Luna Snow', events: [{ type: 'assist', at: 0 }], score: 100,
    scoreBreakdown: { rating: 100 } });
  const malformed = clip({ events: [], score: 500, scoreBreakdown: { kills: 10 } });
  const absent = clip({ events: [], score: 700, trigger: 'manual' });
  const { scoreBreakdown: omitted, ...withoutBreakdown } = legacy;
  const rows = [withoutBreakdown, unscored, malformed, absent];
  const original = rows.map(c => [path.join(dir, c.id + '.json'), JSON.stringify(c)] as const);
  original.forEach(([file, content]) => fs.writeFileSync(file, content));
  const lib = new Library(() => dir);
  assert.deepEqual(lib.query({ limit: 1 }).summary, {
    hitDetections: 2, topHeroes: [{ value: 'Luna Snow', count: 1 }, { value: 'Magik', count: 1 }], bestRuleScore: null,
  });
  const empty = { hitDetections: null, topHeroes: [], bestRuleScore: null };
  assert.deepEqual(lib.query({ trigger: 'manual' }).summary, empty);
  assert.deepEqual(lib.query({ text: 'missing' }).summary, empty);
  assert.equal(lib.query({ trigger: 'manual' }).total, 1);
  for (const [file, content] of original) assert.equal(fs.readFileSync(file, 'utf8'), content, 'legacy data not migrated');
});

test('favorites sort puts most recently favorited first and composes with filters, rating sort and paging', () => {
  const a = clip({ score: 50, rating: 5, favoritedAt: 1000 });
  const b = clip({ score: 10, rating: 1, favoritedAt: 5000 });
  const c = clip({ score: 90, rating: 3 });
  const d = clip({ score: 30, rating: 4, favoritedAt: 'bad' as unknown as number });
  const set = [a, b, c, d];
  assert.deepEqual(queryClips(set, { sort: 'favorites' }).items.map((x) => x.id), [b.id, a.id, c.id, d.id]);
  assert.deepEqual(queryClips(set, { sort: 'rating' }).items.map((x) => x.id), [a.id, d.id, c.id, b.id]);
  assert.deepEqual(queryClips(set, { sort: 'favorites', favoritesOnly: true }).items.map((x) => x.id), [b.id, a.id]);
  const p = queryClips(set, { sort: 'favorites', offset: 1, limit: 2 });
  assert.deepEqual(p.items.map((x) => x.id), [a.id, c.id]);
  assert.equal(p.total, 4);
  assert.equal(queryClips(set, { sort: 'bogus' as never }).items[0].id, d.id, 'unknown sort falls back to newest');
});
