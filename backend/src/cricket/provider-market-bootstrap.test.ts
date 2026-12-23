import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPlayerMarketResponse, ensureProviderMarketCreated, persistProviderMatchMarket } from './provider-market-bootstrap';

test('persists automatic Provider market bootstrap through the existing RPC', async () => {
  let rpcPath = '';
  let rpcBody: Record<string, unknown> = {};
  await persistProviderMatchMarket('185805', 0.5, { backA: 2, backB: 2 }, async (path, body) => {
    rpcPath = path;
    rpcBody = body;
  });
  assert.equal(rpcPath, 'rpc/cricket_set_auto_market');
  assert.equal(rpcBody.p_match_id, '185805');
  assert.equal(rpcBody.p_probability_a, 0.5);
  assert.equal(rpcBody.p_back_odds_a, 1.95);
  assert.equal(rpcBody.p_lay_odds_a, 1.97);
  assert.equal(rpcBody.p_back_odds_b, 1.95);
  assert.equal(rpcBody.p_lay_odds_b, 1.97);
  assert.equal(rpcBody.p_betting_open, true);
});

test('a fresh Provider LIVE match bootstraps a missing market and reloads it for Player visibility', async () => {
  let bootstrapCalls = 0;
  const marketRows = await ensureProviderMarketCreated(
    [],
    async () => { bootstrapCalls += 1; },
    async () => [{ match_id: '185805', betting_open: true, back_odds_a: 1.8, back_odds_b: 2.1 }],
  );
  const response = buildPlayerMarketResponse(
    { id: '185805', status: 'LIVE' },
    marketRows,
    [{ market_type: 'MATCH_ODDS', pricing_mode: 'AUTO_MODEL' }],
  );
  assert.equal(bootstrapCalls, 1);
  assert.equal(response.match.id, '185805');
  assert.equal(response.market?.match_id, '185805');
  assert.equal(response.market?.betting_open, true);
  assert.equal(response.pricing[0].pricing_mode, 'AUTO_MODEL');
});

test('an existing market is reused without creating a duplicate', async () => {
  let bootstrapCalls = 0;
  const existing = [{ match_id: '185810', betting_open: true }];
  const marketRows = await ensureProviderMarketCreated(
    existing,
    async () => { bootstrapCalls += 1; },
    async () => [],
  );
  assert.equal(bootstrapCalls, 0);
  assert.deepEqual(marketRows, existing);
});

test('Player market response safely returns null when a match has no market', () => {
  assert.deepEqual(buildPlayerMarketResponse({ id: 'match-1' }, [], null), {
    match: { id: 'match-1' }, market: null, pricing: [],
  });
});
