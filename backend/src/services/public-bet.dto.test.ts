import assert from 'node:assert/strict';
import test from 'node:test';
import { isPublicWebSocketOriginAllowed, toPlayerBets, toPublicBet, toPublicBets, toPublicBetId } from './public-bet.dto';

test('public bet projection keeps display fields and removes private identifiers and settlement metadata', () => {
  const result = toPublicBet({
    id: 'internal-bet-id',
    userId: 'private-user-id',
    username: 'player-name',
    type: 'dragon',
    amount: '250',
    betAmount: '250',
    payout: '500',
    winAmount: '500',
    status: 'WON',
    cashedOutMultiplier: 2,
    idempotencyKey: 'secret-idempotency-key',
    metadata: { internal: true },
  });

  assert.deepEqual(result, {
    publicBetId: toPublicBetId('internal-bet-id'),
    username: 'player-name',
    type: 'dragon',
    amount: '250',
    betAmount: '250',
    status: 'WON',
    cashedOutMultiplier: 2,
    winAmount: '500',
  });
  assert.equal('userId' in result, false);
  assert.equal('id' in result, false);
  assert.equal(typeof result.publicBetId, 'string');
  assert.notEqual(result.publicBetId, 'internal-bet-id');
  assert.equal('payout' in result, false);
});

test('public bet projection bounds roulette number arrays and maps collections', () => {
  const result = toPublicBets([
    { username: 'one', type: 'straight', numbers: [0, 17, 99, -1, 2.5], amount: '10', userId: 'secret' },
    { username: 'two', type: 'red', numbers: [1], amount: '20', userId: 'secret-2' },
  ]);
  assert.deepEqual(result, [
    { username: 'one', type: 'straight', numbers: [0, 17], amount: '10' },
    { username: 'two', type: 'red', numbers: [1], amount: '20' },
  ]);
});

test('public bet projection omits oversized and non-string display fields', () => {
  const result = toPublicBet({ username: 'x'.repeat(129), amount: 100, type: 'even', userId: 'secret' });
  assert.deepEqual(result, { type: 'even' });
});

test('Origin-less native WebSocket clients remain supported without relaxing public DTO redaction', () => {
  const allowConfiguredOrigin = (origin: string) => origin === 'https://app.example.com';
  assert.equal(isPublicWebSocketOriginAllowed(undefined, 'api.example.com', allowConfiguredOrigin), true);
  assert.equal(isPublicWebSocketOriginAllowed('https://app.example.com', 'api.example.com', allowConfiguredOrigin), true);
  assert.equal(isPublicWebSocketOriginAllowed('https://evil.example', 'api.example.com', allowConfiguredOrigin), false);
});


test('authenticated player bet projection retains only the requesting player private bet details', () => {
  const bets = [
    { id: 'own-bet', userId: 'player-1', username: 'one', amount: '50', payout: '100', idempotencyKey: 'private-1' },
    { id: 'other-bet', userId: 'player-2', username: 'two', amount: '75', payout: '150', idempotencyKey: 'private-2' },
  ];
  assert.deepEqual(toPlayerBets(bets, 'player-1'), [bets[0]]);
  assert.equal(toPlayerBets(bets, 'unknown').length, 0);
});


test('public bet identifier is stable and does not expose the internal identifier', () => {
  const first = toPublicBetId('bet-123');
  assert.equal(first, toPublicBetId('bet-123'));
  assert.notEqual(first, toPublicBetId('bet-456'));
  assert.equal(first?.includes('bet-123'), false);
});


test('public Aviator settlement fields are validated and private data remains redacted', () => {
  const result = toPublicBet({
    id: 'aviator-bet',
    username: 'aviator-player',
    betAmount: '100.00',
    status: 'WON',
    cashedOutMultiplier: 2.5,
    winAmount: '250.00',
    userId: 'private-user',
    idempotencyKey: 'private-key',
  });
  assert.deepEqual(result, {
    publicBetId: toPublicBetId('aviator-bet'),
    username: 'aviator-player',
    betAmount: '100.00',
    status: 'WON',
    cashedOutMultiplier: 2.5,
    winAmount: '250.00',
  });

  const invalid = toPublicBet({
    username: 'bad-values',
    status: 'INTERNAL',
    cashedOutMultiplier: 0,
    winAmount: '1e99',
  });
  assert.deepEqual(invalid, { username: 'bad-values' });
});
