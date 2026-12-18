import assert from 'node:assert/strict';
import test from 'node:test';
import { FEATURES, betaDefaultSettings, entitlementsFor, isFeatureEnabled } from '../src/shared/entitlements';
import { DEFAULT_AUTO_SHARE, OWNER_LIMITS, communityEnabled, validateDisplayName } from '../src/shared/community';
import { DEFAULT_SETTINGS } from '../src/main/settings';

test('beta unlocks every feature that exists, including all Pro candidates', () => {
  const e = entitlementsFor({ beta: true });
  for (const f of FEATURES) assert.equal(isFeatureEnabled(f.id, { beta: true }), f.exists, f.id);
  assert.ok(e.proCandidatesUnlocked.length >= 8);
  assert.ok(e.proCandidatesUnlocked.every((f) => f.tier === 'pro-candidate' && f.exists));
  assert.ok(FEATURES.filter((f) => f.tier === 'pro-candidate').every((f) => f.exists === isFeatureEnabled(f.id, { beta: true })));
});

test('shipped stable builds are unchanged: exactly what stable has today, community and evidence stay off', () => {
  const on = FEATURES.filter((f) => isFeatureEnabled(f.id, { beta: false })).map((f) => f.id).sort();
  // Pinned snapshot: changing stable behaviour must be a deliberate edit of this list AND shared/entitlements.ts.
  assert.deepEqual(on, ['advanced-content', 'ai-editing', 'auto-montage', 'beat-sync', 'enhanced-edit-controls', 'library', 'local-recording', 'local-scoring', 'premium-templates', 'studio-basic', 'vertical-crop']);
  assert.equal(isFeatureEnabled('community', { beta: false }), false);
  assert.equal(isFeatureEnabled('local-kill-feed-evidence', { beta: false }), false);
  assert.equal(communityEnabled({ beta: false, serverUrl: 'https://aurora.example.com' }), false);
  assert.equal(DEFAULT_SETTINGS.localScreenEvidence, false, 'stable default for the kill-feed evidence setting is unchanged');
  assert.equal(isFeatureEnabled('nope' as never, { beta: true }), false);
});

test('beta defaults: kill-feed text evidence on, community enabled by the beta flag (still needs a server URL + consent)', () => {
  assert.deepEqual(betaDefaultSettings(), { localScreenEvidence: true });
  assert.equal(communityEnabled({ beta: true, serverUrl: 'https://aurora.example.com' }), true);
  assert.equal(communityEnabled({ beta: true }), false, 'no server, no community');
});

test('owner decisions are the defaults', () => {
  assert.equal(OWNER_LIMITS.totalStorageBytes, 45 * 1024 ** 3);
  assert.equal(OWNER_LIMITS.perUserStorageBytes, 5 * 1024 ** 3);
  assert.equal(OWNER_LIMITS.maxSharedClipSeconds, 60);
  assert.equal(OWNER_LIMITS.accountDeletionGraceDays, 30);
  assert.deepEqual(DEFAULT_AUTO_SHARE, { enabled: false, topX: 5, visibility: 'unlisted' });
});

test('display-name rule is shared by the form and the server', () => {
  assert.equal(validateDisplayName('Storm_Main-1'), undefined);
  for (const bad of ['ab', 'a'.repeat(25), 'has space', 'sh1t', 'h1tler', 5, undefined]) assert.ok(validateDisplayName(bad), String(bad));
});
