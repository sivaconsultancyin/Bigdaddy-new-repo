import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildOrderBookSnapshot, cancelExchangeOrder, matchExchangeOrder, type ExchangeOrder } from './matching-engine';

function order(overrides: Partial<ExchangeOrder> = {}): ExchangeOrder {
  return {
    id: 'o1', marketId: 'm1', userId: 'u1', selection: 'A', side: 'BACK', odds: 2.2,
    stake: 100, remainingStake: 100, sequence: 1, createdAt: 1, status: 'OPEN',
    liquiditySource: 'PLAYER', ...overrides,
  };
}

test('matches a crossing Back against the best Lay first and uses resting price', () => {
  const incoming = order({ id: 'back', userId: 'buyer', side: 'BACK', odds: 2.2, sequence: 10 });
  const layBest = order({ id: 'lay-best', userId: 'seller-1', side: 'LAY', odds: 2.1, sequence: 2 });
  const layNext = order({ id: 'lay-next', userId: 'seller-2', side: 'LAY', odds: 2.15, sequence: 3 });
  const result = matchExchangeOrder(incoming, [layNext, layBest], 100);
  assert.deepEqual(result.matches.map(x => [x.layOrderId, x.odds]), [['lay-best', 2.1]]);
  assert.equal(result.incoming.remainingStake, 0);
  assert.equal(result.incoming.status, 'FILLED');
  assert.equal(result.orders[0].status, 'FILLED');
});

test('partial fills leave both order remainders open', () => {
  const incoming = order({ id: 'back', userId: 'buyer', side: 'BACK', stake: 150, remainingStake: 150, odds: 2.3 });
  const resting = order({ id: 'lay', userId: 'seller', side: 'LAY', stake: 60, remainingStake: 60, odds: 2.2 });
  const result = matchExchangeOrder(incoming, [resting], 5);
  assert.equal(result.matches[0].stake, 60);
  assert.equal(result.incoming.remainingStake, 90);
  assert.equal(result.incoming.status, 'PARTIAL');
  assert.equal(result.orders[0].remainingStake, 0);
});

test('price-time priority sorts better prices before older worse prices', () => {
  const incoming = order({ id: 'lay', userId: 'lay-user', side: 'LAY', odds: 2.0 });
  const lower = order({ id: 'back-low', userId: 'a', odds: 2.05, sequence: 1 });
  const higher = order({ id: 'back-high', userId: 'b', odds: 2.15, sequence: 20 });
  const result = matchExchangeOrder(incoming, [lower, higher], 1);
  assert.equal(result.matches[0].backOrderId, 'back-high');
  assert.equal(result.matches[0].odds, 2.15);
});

test('same user cannot self-match and non-crossing orders stay unmatched', () => {
  const incoming = order({ id: 'back', userId: 'same', side: 'BACK', odds: 2.1 });
  const ownLay = order({ id: 'own-lay', userId: 'same', side: 'LAY', odds: 2.0 });
  const farLay = order({ id: 'far-lay', userId: 'other', side: 'LAY', odds: 2.2 });
  const result = matchExchangeOrder(incoming, [ownLay, farLay], 1);
  assert.equal(result.matches.length, 0);
  assert.equal(result.incoming.status, 'OPEN');
});

test('Lay liability is exact to paise at the resting odds', () => {
  const incoming = order({ id: 'lay', userId: 'lay-user', side: 'LAY', odds: 2.15, stake: 12.34, remainingStake: 12.34 });
  const resting = order({ id: 'back', userId: 'back-user', side: 'BACK', odds: 2.2, stake: 12.34, remainingStake: 12.34 });
  const result = matchExchangeOrder(incoming, [resting], 9);
  assert.equal(result.matches[0].odds, 2.2);
  assert.equal(result.matches[0].layLiability, 14.81);
});

test('cancellation is owner-scoped and book exposes best quotes', () => {
  const back = order({ id: 'b', odds: 2.4 });
  const lay = order({ id: 'l', side: 'LAY', userId: 'u2', odds: 2.5 });
  assert.throws(() => cancelExchangeOrder(back, 'u2'), /NOT_OWNED/);
  assert.equal(cancelExchangeOrder(back, 'u1').status, 'CANCELLED');
  const book = buildOrderBookSnapshot('m1', 'A', [back, lay], 50, 7);
  assert.equal(book.bestBack, 2.4);
  assert.equal(book.bestLay, 2.5);
  assert.equal(book.spread, 0.1);
  assert.equal(book.matchedVolume, 50);
});

test('rejects invalid odds, amounts and sequence values', () => {
  const invalid = order({ odds: 1, stake: 0 });
  assert.throws(() => matchExchangeOrder(invalid, [], 1), /INVALID_EXCHANGE_ORDER/);
});
