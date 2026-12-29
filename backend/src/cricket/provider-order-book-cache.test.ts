import test from 'node:test';
import assert from 'node:assert/strict';
import { clearProviderOrderBookQuotesForTests, getProviderOrderBookQuotes, invalidateProviderOrderBookQuotes } from './provider-order-book-cache';

test('reuses order-book quotes briefly between score-driven reprices', async () => {
  clearProviderOrderBookQuotesForTests();
  let reads = 0;
  const load = async () => { reads += 1; return [{ selection: 'A', odds: '1.90', remaining_stake: '10.00' }]; };
  const first = await getProviderOrderBookQuotes('market-1', load);
  const second = await getProviderOrderBookQuotes('market-1', load);
  assert.deepEqual(second, first);
  assert.equal(reads, 1);
});

test('invalidates cached quotes after an order book mutation', async () => {
  clearProviderOrderBookQuotesForTests();
  let reads = 0;
  const load = async () => [{ version: ++reads }];
  assert.deepEqual(await getProviderOrderBookQuotes('market-1', load), [{ version: 1 }]);
  invalidateProviderOrderBookQuotes('market-1');
  assert.deepEqual(await getProviderOrderBookQuotes('market-1', load), [{ version: 2 }]);
  assert.equal(reads, 2);
});

test('keeps quote caches isolated by market', async () => {
  clearProviderOrderBookQuotesForTests();
  let reads = 0;
  const load = async () => ++reads;
  assert.equal(await getProviderOrderBookQuotes('market-a', load), 1);
  assert.equal(await getProviderOrderBookQuotes('market-b', load), 2);
  assert.equal(await getProviderOrderBookQuotes('market-a', load), 1);
  assert.equal(reads, 2);
});
