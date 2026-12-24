import assert from 'node:assert/strict';
import test from 'node:test';
import { retryCachedProviderFinalResult } from './provider-final-result-cache';

test('keeps a cached final result available when settlement fails and retries it', async () => {
  const finalResult = { matchId: 'match-1', winner: 'Team A' };
  const cache = new Map([[finalResult.matchId, finalResult]]);
  let attempts = 0;

  await assert.rejects(() => retryCachedProviderFinalResult(cache, 'match-1', async (result) => {
    attempts += 1;
    assert.equal(result, finalResult);
    throw new Error('temporary database failure');
  }), /temporary database failure/);

  assert.equal(cache.get('match-1'), finalResult);
  const settled = await retryCachedProviderFinalResult(cache, 'match-1', async (result) => {
    attempts += 1;
    assert.equal(result, finalResult);
    return true;
  });

  assert.equal(settled, true);
  assert.equal(attempts, 2);
});

test('returns false when no explicit final result is cached', async () => {
  const settled = await retryCachedProviderFinalResult(new Map(), 'missing', async () => true);
  assert.equal(settled, false);
});
