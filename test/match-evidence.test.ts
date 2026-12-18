import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as mod from '../src/shared/match-evidence';

// The flag is a const; tests exercise the parser through a copy with the flag lifted, via require cache patching.
test('import is disabled by default and parsing is a no-op', () => {
  assert.equal(mod.MATCH_EVIDENCE_IMPORT_ENABLED, false);
  assert.equal(mod.parseGepMatchInfo({ match_id: 'x' }, { observedAt: 1 }), undefined);
});

function enabled(): typeof mod {
  const p = require.resolve('../src/shared/match-evidence');
  const src = require('node:fs').readFileSync(p, 'utf8').replace('MATCH_EVIDENCE_IMPORT_ENABLED = false', 'MATCH_EVIDENCE_IMPORT_ENABLED = true');
  const m: { exports: typeof mod } = { exports: {} as typeof mod };
  new Function('module', 'exports', 'require', src)(m, m.exports, require);
  return m.exports;
}

const info = {
  match_id: '5664983_1735659917_267_11001_50', game_type: 'Competitive', map: 'Hall of djaalia', match_outcome: 'Victory',
  roster_0: JSON.stringify({ name: 'Me', uid: '1', character_name: 'LOKI', is_teammate: 'true', is_local: 'true' }),
  roster_1: { name: 'hidden', uid: '2', character_name: 'HELA', is_teammate: true, is_local: false },
  roster_7: { name: 'Foe', uid: '9', character_name: 'STAR-LORD', is_teammate: false },
  roster_8: 'not-an-object',
};

test('default drops other players\' identities, keeps local, never confirmed', () => {
  const m = enabled();
  assert.equal(m.MATCH_EVIDENCE_IMPORT_ENABLED, true);
  const ev = m.parseGepMatchInfo(info, { observedAt: 5 })!;
  assert.equal(ev.status, 'observed-unverified');
  assert.equal(ev.namespace, 'overwolf-gep:marvel-rivals');
  assert.equal(ev.providerMatchId, info.match_id);
  assert.equal(ev.players.length, 3);
  assert.deepEqual(ev.players[0].identity, { kind: 'observed', uid: '1', name: 'Me' });
  assert.deepEqual(ev.players[1].identity, { kind: 'unknown' });
  assert.equal(ev.players[2].team, 'enemy');
  assert.equal(ev.outcome, 'Victory');
});

test('opt-in preserves hidden names as hidden, not as a name', () => {
  const ev = enabled().parseGepMatchInfo(info, { observedAt: 5, includeOtherPlayers: true })!;
  assert.deepEqual(ev.players[1].identity, { kind: 'hidden' });
  assert.deepEqual(ev.players[2].identity, { kind: 'observed', uid: '9', name: 'Foe' });
});

test('no match id means no evidence', () => {
  assert.equal(enabled().parseGepMatchInfo({ roster_0: {} }, { observedAt: 1 }), undefined);
});
