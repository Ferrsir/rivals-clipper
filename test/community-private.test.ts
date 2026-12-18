import assert from 'node:assert/strict';
import test from 'node:test';
import { proxyAddress } from '../server/src/app';
import { loadConfig } from '../server/src/config';
import { providersFromEnv } from '../server/src/oauth';
import { resolveServerUrl, sanitizeCommunity } from '../src/main/community/settings';
import { harness } from './helpers/community-server';

test('private beta defaults to Aurora HTTPS and closed access, including for administrators', async () => {
  const config = loadConfig({ COMMUNITY_SIGNING_SECRET: 'q'.repeat(40) });
  assert.equal(config.publicDiscovery, false);
  assert.deepEqual(config.allowList, []);
  assert.equal(config.publicBaseUrl, 'https://aurora-server.tail56439f.ts.net:8443');
  const s = sanitizeCommunity({});
  assert.equal(resolveServerUrl(s, {}, true, true), config.publicBaseUrl);
  assert.equal(resolveServerUrl(s, {}, false, true), undefined);
  assert.equal(resolveServerUrl(s, { SIXSTACK_COMMUNITY_URL: 'http://localhost:8787' }, true, true), undefined);
  assert.throws(() => loadConfig({ COMMUNITY_SIGNING_SECRET: 'q'.repeat(40), COMMUNITY_PUBLIC_URL: 'http://example.org' }), /HTTPS/);
  const h = await harness({ COMMUNITY_ALLOW: ' , ', COMMUNITY_ADMINS: 'fake:owner' });
  try {
    await assert.rejects(h.signIn('owner'), /not_allowed/);
    await assert.rejects(h.signIn('visitor'), /not_allowed/);
    assert.equal(h.db.prepare('SELECT COUNT(*) n FROM accounts').get()!.n, 0);
    h.config.allowList = ['fake:owner'];
    const owner = await h.signIn('owner');
    const staff = () => h.call('GET', '/v1/admin/overview', { token: owner.token });
    assert.equal((await staff()).status, 200);
    h.config.admins = [];
    assert.equal((await staff()).status, 403);
    h.config.allowList = [];
    assert.equal((await h.call('GET', '/v1/me', { token: owner.token })).status, 401);
  } finally { await h.close(); }
});

test('signed-out visitors cannot discover members or clips, exact shared links play without revealing comments', async () => {
  const h = await harness({ COMMUNITY_PUBLIC_DISCOVERY: '0' });
  try {
    const owner = await h.signIn('owner', 'NovaStorm');
    const guest = await h.signIn('guest', 'HiddenTester');
    const pending = await h.signIn('pending', 'DoNotPublish', undefined, { setup: false });
    const { id } = await h.publish(owner.token, { title: 'Synthetic play' });
    const other = await h.publish(owner.token, { visibility: 'unlisted', title: 'Unlisted play' });
    const comment = await h.call('POST', '/v1/clips/' + id + '/comments', { token: guest.token, body: { body: 'Invited only' } });
    assert.equal(comment.status, 201);
    for (const url of ['/', '/cotd', '/admin', '/v1/providers', '/v1/profiles/' + owner.id]) {
      const res = await h.call('GET', url);
      assert.doesNotMatch(res.text, /NovaStorm|HiddenTester|Synthetic play|Invited only|Unlisted play/);
      assert.match(res.headers.get('x-robots-tag')!, /noindex/);
    }
    for (const url of ['/v1/feed', '/v1/feed?sort=top_day', '/v1/heroes', '/v1/leaderboards/clips', '/v1/cotd', '/v1/cotd/archive', '/v1/clips/' + id, '/v1/clips/' + id + '/comments']) {
      assert.equal((await h.call('GET', url)).status, 401, url);
      assert.equal((await h.call('GET', url, { token: pending.token })).status, 403, url);
      assert.equal((await h.call('GET', url, { token: guest.token })).status, 200, url);
    }
    assert.equal((await h.call('PATCH', '/v1/me', { token: pending.token, body: { displayName: 'Eager' } })).status, 403);
    for (const clip of [id, other.id]) {
      const page = await h.call('GET', '/c/' + clip);
      assert.equal(page.status, 200);
      assert.match(page.text, /NovaStorm/);
      assert.doesNotMatch(page.text, /HiddenTester|Invited only|DoNotPublish/);
      assert.match(page.headers.get('x-robots-tag')!, /noindex/);
      const media = page.text.match(/<video [^>]*src="([^"]+)"/)![1].replaceAll('&amp;', '&');
      const res = await h.call('GET', media);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('x-robots-tag')!, /noindex/);
      await h.call('PATCH', '/v1/clips/' + clip, { token: owner.token, body: { visibility: 'private' } });
      assert.equal((await h.call('GET', media)).status, 404);
      assert.equal((await h.call('GET', '/c/' + clip)).status, 404);
    }
  } finally { await h.close(); }
});

test('Discord alone supports first-time authorization, incomplete providers are hidden', () => {
  const credentials = { DISCORD_CLIENT_ID: 'synthetic', DISCORD_CLIENT_SECRET: 'fixture', GOOGLE_CLIENT_ID: 'partial' };
  const providers = providersFromEnv(credentials);
  assert.deepEqual(providers.map(p => p.id), ['discord']);
  const redirectUri = 'https://aurora-server.tail56439f.ts.net:8443/v1/auth/callback';
  const auth = new URL(providers[0].authorizeUrl({ state: 'qa', redirectUri }));
  assert.equal(auth.searchParams.get('redirect_uri'), redirectUri);
  assert.notEqual(auth.searchParams.get('prompt'), 'none');
  assert.deepEqual(providersFromEnv({ ...credentials, GOOGLE_CLIENT_SECRET: 'fixture' }).map(p => p.id), ['discord', 'google']);
  assert.deepEqual(providersFromEnv({}), []);
});

test('forwarded addresses only come from a local proxy and signed-in limits follow the account', async () => {
  assert.equal(proxyAddress('203.0.113.10', '192.0.2.1'), '203.0.113.10');
  assert.equal(proxyAddress('127.0.0.1', '192.0.2.1, 2001:db8::1'), '2001:db8::1');
  assert.equal(proxyAddress('::1', 'bad'), '::1');
  const h = await harness({ COMMUNITY_PUBLIC_DISCOVERY: '0' });
  try {
    const u = await h.signIn('alpha');
    const other = await h.signIn('bravo');
    for (let i = 1; i < 120; i++) {
      const res = await h.call('GET', '/v1/heroes', { token: u.token, headers: { 'x-forwarded-for': '192.0.2.' + i } });
      assert.equal(res.status, 200);
    }
    assert.equal((await h.call('GET', '/v1/feed', { token: u.token })).status, 429);
    assert.equal((await h.call('GET', '/v1/feed', { token: other.token })).status, 200);
  } finally { await h.close(); }
});
