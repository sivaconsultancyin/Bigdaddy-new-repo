import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearProviderMarketOddsCache,
  getProviderMarketOdds,
  listProviderMarketOdds,
  setProviderMarketOdds,
} from './provider-market-odds-cache';

const baseNow = Date.now();
const odds = {
  matchId: 'match-1',
  marketType: 'MATCH_ODDS' as const,
  probabilityA: 0.6,
  fairOdds: { backA: 1.67, layA: 1.69, backB: 2.5, layB: 2.52 },
  effectiveOdds: { backA: 1.63, layA: 1.65, backB: 2.44, layB: 2.46 },
  marginBps: 250,
  source: 'SCORE_MODEL' as const,
  updatedAt: new Date(baseNow).toISOString(),
};

test('stores and returns generated odds without database persistence', () => {
  clearProviderMarketOddsCache();
  setProviderMarketOdds(odds);
  assert.deepEqual(getProviderMarketOdds('match-1', 'MATCH_ODDS', baseNow + 1), odds);
  assert.equal(listProviderMarketOdds('match-1', baseNow + 1).length, 1);
});

test('expires odds after the live-score cache freshness window', () => {
  clearProviderMarketOddsCache();
  setProviderMarketOdds(odds);
  assert.equal(getProviderMarketOdds('match-1', 'MATCH_ODDS', baseNow + 180_001), null);
});

test('isolates markets and supports clearing one match', () => {
  clearProviderMarketOddsCache();
  setProviderMarketOdds(odds);
  setProviderMarketOdds({ ...odds, matchId: 'match-2', marketType: 'BOOKMAKER' });
  clearProviderMarketOddsCache('match-1');
  assert.equal(getProviderMarketOdds('match-1', 'MATCH_ODDS', 10_001), null);
  assert.ok(getProviderMarketOdds('match-2', 'BOOKMAKER', baseNow + 1));
});
