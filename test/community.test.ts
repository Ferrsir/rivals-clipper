import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONSENT_TEXT_VERSION, COMMUNITY_ENABLED, canChangeVisibility, isFeedEligible, rankClipLeaderboard, rankClipOfDay,
  validatePublishRequest, voteWeight, type CandidateClip, type VoteInput,
} from '../src/shared/community';

const DAY = 86_400_000;
const T0 = 1_800_000_000_000;
const clip = (id: string, ownerId: string, publishedAt = T0): CandidateClip =>
  ({ id, ownerId, publishedAt, visibility: 'public', moderation: 'approved' });
const vote = (voterId: string, clipId: string, over: Partial<VoteInput> = {}): VoteInput =>
  ({ voterId, clipId, at: T0 + 1000, watchedSeconds: 10, voterAccountCreatedAt: T0 - 30 * DAY, voterPublishedClips: 1, ...over });
const voters = (clipId: string, n: number, prefix = 'v') => Array.from({ length: n }, (_, i) => vote(`${prefix}${i}`, clipId));

test('community is off and consent must match current text', () => {
  assert.equal(COMMUNITY_ENABLED, false);
  const consent = { textVersion: CONSENT_TEXT_VERSION, acceptedAt: 1, ownsContent: true, understandsNamesVisible: true };
  const ok = { clipId: 'c', title: ' Nice ', visibility: 'public' as const, consent };
  assert.equal(validatePublishRequest(ok), undefined);
  assert.ok(validatePublishRequest({ ...ok, title: '  ' }));
  assert.ok(validatePublishRequest({ ...ok, consent: { ...consent, ownsContent: false } }));
  assert.ok(validatePublishRequest({ ...ok, consent: { ...consent, textVersion: 'old' } }));
});

test('visibility transitions and feed eligibility', () => {
  assert.equal(canChangeVisibility('public', 'private'), true);
  assert.equal(canChangeVisibility('public', 'public'), false);
  assert.equal(isFeedEligible({ visibility: 'public', moderation: 'pending' }), false);
  assert.equal(isFeedEligible({ visibility: 'unlisted', moderation: 'approved' }), false);
  assert.equal(isFeedEligible({ visibility: 'public', moderation: 'approved', ownerSuspended: true }), false);
  assert.equal(isFeedEligible({ visibility: 'public', moderation: 'approved' }), true);
});

test('new accounts cannot vote; weight grows with age', () => {
  assert.equal(voteWeight(vote('a', 'c', { voterAccountCreatedAt: T0 - DAY }), T0), 0);
  assert.ok(voteWeight(vote('a', 'c', { voterAccountCreatedAt: T0 - 4 * DAY, voterPublishedClips: 0 }), T0) < 1);
  assert.equal(voteWeight(vote('a', 'c'), T0), 1);
});

test('Clip of the Day needs distinct voters and ignores self votes, short watches and duplicates', () => {
  const clips = [clip('a', 'ownerA'), clip('b', 'ownerB')];
  assert.equal(rankClipOfDay(clips, voters('a', 2), T0 - 1000), undefined);
  const votes = [
    ...voters('a', 3), vote('ownerA', 'a'), vote('v0', 'a'), vote('x', 'a', { watchedSeconds: 1 }),
    ...voters('b', 4, 'w'),
  ];
  const r = rankClipOfDay(clips, votes, T0 - 1000)!;
  assert.equal(r.clipId, 'b');
  assert.equal(r.distinctVoters, 4);
  assert.equal(rankClipOfDay(clips, votes.filter((v) => v.clipId === 'a'), T0 - 1000)!.distinctVoters, 3);
});

test('Clip of the Day caps votes per voter, skips ineligible clips and breaks ties deterministically', () => {
  const clips = [clip('a', 'o1', T0 + 5), clip('b', 'o2', T0), { ...clip('c', 'o3'), moderation: 'pending' as const }];
  const heavy = ['a', 'b', 'c', 'a'].map((id, i) => vote('h', id, { at: T0 + i }));
  const votes = [...voters('a', 3, 'p'), ...voters('b', 3, 'q'), ...voters('c', 5, 'r'), ...heavy];
  const r = rankClipOfDay(clips, votes, T0 - 1000)!;
  assert.notEqual(r.clipId, 'c');
  assert.equal(r.clipId, 'b'); // tie on score/voters -> earlier publishedAt (heavy voter's 3-vote cap spans a,b,c)
  assert.equal(rankClipOfDay(clips, votes, T0 + DAY), undefined); // votes outside the day window
});

test('community clip leaderboards use only SixStack counts', () => {
  const rows = [
    { clipId: 'a', hero: 'Storm', votes: 5, uniqueViews: 10 },
    { clipId: 'b', hero: 'Storm', votes: 7, uniqueViews: 3 },
    { clipId: 'c', hero: 'Hela', votes: 9, uniqueViews: 99 },
  ];
  assert.deepEqual(rankClipLeaderboard(rows, 'votes', 'Storm').map((r) => r.clipId), ['b', 'a']);
  assert.deepEqual(rankClipLeaderboard(rows, 'views').map((r) => r.clipId), ['c', 'a', 'b']);
  assert.equal(rankClipLeaderboard(rows, 'views', undefined, 1).length, 1);
});
