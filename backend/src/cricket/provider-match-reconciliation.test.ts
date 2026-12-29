import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasCricketMarketActivity } from './provider-match-reconciliation';

function response(rows: unknown[], ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 503,
    json: async () => rows,
  } as Response;
}

test('detects any existing Cricket market, bet or exchange market before changing team identity', async () => {
  const found = await hasCricketMarketActivity('https://db.example', 'key', 'match-1', async (input) => {
    const url = String(input);
    return url.includes('exchange_markets') ? response([{ id: 'exchange-1' }]) : response([]);
  });
  assert.equal(found, true);
});

test('allows Provider metadata reconciliation when there is no Cricket market activity', async () => {
  const found = await hasCricketMarketActivity('https://db.example', 'key', 'match-2', async () => response([]));
  assert.equal(found, false);
});

test('fails closed when market activity cannot be checked', async () => {
  await assert.rejects(
    hasCricketMarketActivity('https://db.example', 'key', 'match-3', async () => response([], false)),
    /CRICKET_MARKET_ACTIVITY_LOOKUP_HTTP_503/,
  );
});
