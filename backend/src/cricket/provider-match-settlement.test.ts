import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveProviderMatchSettlement } from './provider-match-settlement';

const base = {
  team_a: 'India',
  team_b: 'Australia',
  status: 'COMPLETED',
};

test('resolves the winner from the Cricbuzz scraper status text', () => {
  const result = resolveProviderMatchSettlement({
    ...base,
    raw_payload: { score: { data: { status: 'India won by 5 wickets' } } },
  });
  assert.deepEqual(result, {
    kind: 'WINNER', selection: 'A', winner: 'India',
    providerResult: 'India won by 5 wickets',
  });
});

test('maps the second team to selection B without assuming team order', () => {
  const result = resolveProviderMatchSettlement({
    ...base,
    raw_payload: { score: { data: { status: 'Australia won by 3 runs' } } },
  });
  assert.equal(result?.kind, 'WINNER');
  if (result?.kind === 'WINNER') {
    assert.equal(result.selection, 'B');
    assert.equal(result.winner, 'Australia');
  }
});

test('supports explicit winner fields and nested team objects', () => {
  const result = resolveProviderMatchSettlement({
    ...base,
    raw_payload: { score: { data: { winner: { name: 'Australia' }, status: 'Match finished' } } },
  });
  assert.equal(result?.kind, 'WINNER');
  if (result?.kind === 'WINNER') assert.equal(result.selection, 'B');
});

test('returns VOID for tied, drawn, no-result and abandoned matches', () => {
  for (const [status, reason] of [
    ['Match tied', 'TIED'],
    ['Match drawn', 'DRAWN'],
    ['No Result', 'NO_RESULT'],
    ['Abandoned', 'ABANDONED'],
  ] as const) {
    const result = resolveProviderMatchSettlement({
      ...base, status,
      raw_payload: { score: { data: { status } } },
    });
    assert.equal(result?.kind, 'VOID', status);
    if (result?.kind === 'VOID') assert.equal(result.reason, reason);
  }
});

test('does not settle from LIVE status, probability, or a generic completed label', () => {
  assert.equal(resolveProviderMatchSettlement({
    ...base, status: 'LIVE',
    raw_payload: { score: { data: { status: 'India won by 5 wickets' } } },
  }), null);
  assert.equal(resolveProviderMatchSettlement({
    ...base, raw_payload: { score: { data: { status: 'Match finished', win_probability: { India: 99 } } } },
  }), null);
});

test('does not guess when the result mentions a team without declaring it the winner', () => {
  assert.equal(resolveProviderMatchSettlement({
    ...base, raw_payload: { score: { data: { status: 'India need 12 runs' } } },
  }), null);
});
