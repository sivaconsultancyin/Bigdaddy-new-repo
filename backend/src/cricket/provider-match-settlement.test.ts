import assert from 'node:assert/strict';
import { test } from 'node:test';
import { executeProviderWinnerMarketSettlements, resolveProviderMatchSettlement } from './provider-match-settlement';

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

test('resolves winner when the provider puts the result sentence in top-level status', () => {
  const result = resolveProviderMatchSettlement({
    ...base, status: 'India won by 5 wickets',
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

test('does not execute settlement RPC without an explicit provider winner', async () => {
  const calls: unknown[] = [];
  const result = await executeProviderWinnerMarketSettlements({
    resolution: null, teamA: 'India', teamB: 'Australia', marketTypes: ['MATCH_ODDS'],
    settle: async (...args) => { calls.push(args); },
  });
  assert.deepEqual(result, { executed: false, fancyPending: false });
  assert.deepEqual(calls, []);
});

test('executes the correct winner RPC outcome for either canonical team', async () => {
  const calls: unknown[] = [];
  const makeResolution = (winner: string, selection: 'A' | 'B') => ({
    kind: 'WINNER' as const, winner, selection, providerResult: winner + ' won',
  });
  await executeProviderWinnerMarketSettlements({
    resolution: makeResolution('India', 'A'), teamA: 'India', teamB: 'Australia',
    marketTypes: ['MATCH_ODDS', 'BOOKMAKER'],
    settle: async (...args) => { calls.push(args); },
  });
  await executeProviderWinnerMarketSettlements({
    resolution: makeResolution('Australia', 'B'), teamA: 'India', teamB: 'Australia',
    marketTypes: ['MATCH_ODDS'],
    settle: async (...args) => { calls.push(args); },
  });
  assert.deepEqual(calls, [['MATCH_ODDS', 'A'], ['BOOKMAKER', 'A'], ['MATCH_ODDS', 'B']]);
});

test('skips settlement RPC when provider winner mismatches canonical teams', async () => {
  const calls: unknown[] = [];
  const result = await executeProviderWinnerMarketSettlements({
    resolution: { kind: 'WINNER', winner: 'England', selection: 'A', providerResult: 'England won' },
    teamA: 'India', teamB: 'Australia', marketTypes: ['MATCH_ODDS'],
    settle: async (...args) => { calls.push(args); },
  });
  assert.deepEqual(result, { executed: false, fancyPending: false });
  assert.deepEqual(calls, []);
});

test('propagates RPC failure so the next poll can retry', async () => {
  let attempts = 0;
  const args = {
    resolution: { kind: 'WINNER' as const, winner: 'India', selection: 'A' as const, providerResult: 'India won' },
    teamA: 'India', teamB: 'Australia', marketTypes: ['MATCH_ODDS'],
    settle: async () => { attempts += 1; if (attempts === 1) throw new Error('rpc failed'); },
  };
  await assert.rejects(() => executeProviderWinnerMarketSettlements(args), /rpc failed/);
  const result = await executeProviderWinnerMarketSettlements(args);
  assert.equal(result.executed, true);
  assert.equal(attempts, 2);
});

test('keeps Fancy score-line markets pending when only the match winner is known', async () => {
  const calls: unknown[] = [];
  const result = await executeProviderWinnerMarketSettlements({
    resolution: {
      kind: 'WINNER', winner: 'India', selection: 'A', providerResult: 'India won by 30 runs',
    },
    teamA: 'India', teamB: 'Sri Lanka',
    marketTypes: ['MATCH_ODDS', 'FANCY_6_OVERS', 'FANCY_10_OVERS'],
    settle: async (...args) => { calls.push(args); },
  });
  assert.deepEqual(result, { executed: true, fancyPending: true });
  assert.deepEqual(calls, [['MATCH_ODDS', 'A']]);
});
