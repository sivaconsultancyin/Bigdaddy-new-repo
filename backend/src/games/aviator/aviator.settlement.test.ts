import assert from 'node:assert/strict';
import test from 'node:test';
import { AviatorBet, BetStatus, TransactionType } from '../../../../shared/src/types';
import { aviatorBetSchema } from '../../../../shared/src/schemas';

test('Aviator bet schema accepts positive rupee amounts with up to two decimal places', () => {
  for (const amount of ['10', '10.5', '10.50', '0.01', '100000.00']) {
    assert.equal(aviatorBetSchema.safeParse({ amount }).success, true, amount);
  }
});

test('Aviator bet schema rejects zero, negative, malformed, and over-precision amounts', () => {
  for (const amount of ['0', '0.00', '-10', '10.001', '1e2', '.50', '10.']) {
    assert.equal(aviatorBetSchema.safeParse({ amount }).success, false, amount);
  }
});

import { settleAviatorLossBet } from './aviator.settlement';

function makeBet(): AviatorBet {
  return {
    id: 'aviator-test-bet-1',
    roundId: 'aviator-test-round-1',
    userId: 'player-test-1',
    username: 'player',
    betAmount: '100',
    autoCashoutMultiplier: null,
    cashedOutMultiplier: null,
    winAmount: null,
    status: BetStatus.PENDING,
    createdAt: new Date(0).toISOString(),
  };
}

test('Aviator loss bet is marked LOST only after the atomic transfer succeeds', async () => {
  const bet = makeBet();
  let transferCalls = 0;
  await settleAviatorLossBet({
    bet,
    roundId: bet.roundId,
    roundNumber: 1001,
    crashMultiplier: 1.75,
    executeTransfer: (async (input: { idempotencyKey: string; type: TransactionType; amount: string }) => {
      transferCalls += 1;
      assert.equal(input.idempotencyKey, `AVIATOR_LOSS_${bet.id}`);
      assert.equal(input.type, TransactionType.BET_LOSS_TREASURY);
      assert.equal(input.amount, '100');
      return {} as any;
    }) as any,
  });

  assert.equal(transferCalls, 1);
  assert.equal(bet.status, BetStatus.LOST);
  assert.equal(bet.winAmount, '0');
});

test('Aviator loss transfer rejection leaves the bet pending and retryable', async () => {
  const bet = makeBet();
  let transferCalls = 0;
  const executeTransfer = (async (input: { idempotencyKey: string }) => {
    transferCalls += 1;
    assert.equal(input.idempotencyKey, `AVIATOR_LOSS_${bet.id}`);
    throw new Error('temporary database failure');
  }) as any;

  await assert.rejects(
    settleAviatorLossBet({
      bet,
      roundId: bet.roundId,
      roundNumber: 1001,
      crashMultiplier: 1.75,
      executeTransfer,
    }),
    /temporary database failure/,
  );
  assert.equal(bet.status, BetStatus.PENDING);
  assert.equal(bet.winAmount, null);

  await settleAviatorLossBet({
    bet,
    roundId: bet.roundId,
    roundNumber: 1001,
    crashMultiplier: 1.75,
    executeTransfer: (async (input: { idempotencyKey: string }) => {
      transferCalls += 1;
      assert.equal(input.idempotencyKey, `AVIATOR_LOSS_${bet.id}`);
      return {} as any;
    }) as any,
  });

  assert.equal(transferCalls, 2);
  assert.equal(bet.status, BetStatus.LOST);
  assert.equal(bet.winAmount, '0');
});
