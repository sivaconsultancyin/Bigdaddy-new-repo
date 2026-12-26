import assert from 'node:assert/strict';
import test from 'node:test';
import { SYSTEM_WALLETS } from '../../../../shared/src/constants';
import { AviatorBet, BetStatus, RoundStatus, UserRole } from '../../../../shared/src/types';
import { postgresStore } from '../../db/postgres';
import { backendWalletService } from '../../services/wallet.service';
import { AviatorEngine } from './aviator.engine';

function makeRound(status: string, overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    id: 'aviator-persisted-round',
    roundNumber: 2042,
    status,
    multiplier: 1.5,
    crashMultiplier: 2.25,
    waitingEndsAtMs: now + 60_000,
    startedAtMs: status === RoundStatus.RUNNING || status === RoundStatus.CRASHED ? now - 2_000 : null,
    crashedAtMs: status === RoundStatus.CRASHED ? now : null,
    totalBetsCount: 1,
    totalBetAmount: '100',
    tickSequence: 10,
    serverSeed: 'test-server-seed',
    serverSeedHash: 'test-server-seed-hash',
    createdAt: new Date(now - 10_000).toISOString(),
    updatedAt: new Date(now).toISOString(),
    ...overrides,
  };
}

function makeBet(overrides: Partial<AviatorBet> = {}): AviatorBet {
  return {
    id: 'aviator-persisted-bet',
    roundId: 'aviator-persisted-round',
    userId: 'player-1',
    username: 'player',
    betAmount: '100',
    autoCashoutMultiplier: null,
    cashedOutMultiplier: null,
    winAmount: null,
    status: BetStatus.PENDING,
    createdAt: new Date(Date.now() - 1_000).toISOString(),
    ...overrides,
  };
}

function replaceMethods(target: any, replacements: Record<string, (...args: any[]) => any>) {
  const originals: Record<string, any> = {};
  for (const [key, value] of Object.entries(replacements)) {
    originals[key] = target[key];
    target[key] = value;
  }
  return () => {
    for (const [key, value] of Object.entries(originals)) target[key] = value;
  };
}

test('Aviator engine restores a persisted waiting round and its pending bets', async () => {
  const bet = makeBet();
  const restore = replaceMethods(postgresStore as any, {
    isConfigured: () => true,
    isReady: () => true,
    acquireGameWorkerLease: async () => 1,
    releaseGameWorkerLease: async () => true,
    assertAviatorSchemaVersion: async () => undefined,
    fetchLatestAviatorRound: async () => makeRound(RoundStatus.WAITING),
    fetchAviatorBets: async () => [bet],
    persistAviatorRound: async () => undefined,
  });
  const engine = new AviatorEngine();
  try {
    await engine.initialize();
    assert.equal(engine.getPublicRoundState().id, 'aviator-persisted-round');
    assert.equal(engine.getCurrentRoundBets().length, 1);
    assert.equal(engine.getCurrentRoundBets()[0].id, bet.id);
  } finally {
    await engine.shutdown();
    (engine as any).clearTimers();
    restore();
  }
});

test('Aviator restart recovery retries pending loss settlement with the stable idempotency key', async () => {
  const bet = makeBet();
  let transferInput: any = null;
  let persistedStatus: string | null = null;
  const restoreStore = replaceMethods(postgresStore as any, {
    isConfigured: () => true,
    isReady: () => true,
    acquireGameWorkerLease: async () => 1,
    releaseGameWorkerLease: async () => true,
    assertAviatorSchemaVersion: async () => undefined,
    fetchLatestAviatorRound: async () => makeRound(RoundStatus.CRASHED),
    fetchAviatorBets: async () => [bet],
    persistAviatorRound: async (round: any) => { persistedStatus = round.status; },
  });
  const restoreWallet = replaceMethods(backendWalletService as any, {
    executeTransfer: async (input: any) => { transferInput = input; return {}; },
  });
  const engine = new AviatorEngine();
  try {
    await engine.initialize();
    assert.equal(transferInput.idempotencyKey, `AVIATOR_LOSS_${bet.id}`);
    assert.equal(transferInput.sourceWalletId, SYSTEM_WALLETS.BET_ESCROW);
    assert.equal(transferInput.targetWalletId, SYSTEM_WALLETS.AVIATOR_POOL);
    assert.equal(transferInput.metadata.aviator_bet_update.status, BetStatus.LOST);
    assert.equal(bet.status, BetStatus.LOST);
    assert.equal(persistedStatus, RoundStatus.SETTLED);
  } finally {
    await engine.shutdown();
    (engine as any).clearTimers();
    restoreWallet();
    restoreStore();
  }
});

test('Aviator bet request includes durable bet journal data in the escrow transaction', async () => {
  let transferInput: any = null;
  const restoreStore = replaceMethods(postgresStore as any, {
    isConfigured: () => true,
    isReady: () => true,
    acquireGameWorkerLease: async () => 1,
    releaseGameWorkerLease: async () => true,
    assertAviatorSchemaVersion: async () => undefined,
    fetchLatestAviatorRound: async () => makeRound(RoundStatus.WAITING),
    fetchAviatorBets: async () => [],
    persistAviatorRound: async () => undefined,
    findAviatorBetByIdempotencyKey: async () => null,
  });
  const restoreWallet = replaceMethods(backendWalletService as any, {
    getWallet: async (walletId: string) => walletId === SYSTEM_WALLETS.AVIATOR_POOL
      ? { id: walletId, balance: '1000' }
      : null,
    getWalletByUserId: async () => ({ id: 'player-wallet-1', balance: '1000' }),
    executeTransfer: async (input: any) => { transferInput = input; return {}; },
  });
  const engine = new AviatorEngine();
  try {
    await engine.initialize();
    const { bet } = await engine.placeBet({
      userId: 'player-1',
      username: 'player',
      userRole: UserRole.PLAYER,
      amount: '50.25',
      idempotencyKey: 'aviator-recovery-test-key',
    });
    assert.equal(transferInput.type, 'BET_ESCROW_LOCK');
    assert.equal(transferInput.sourceWalletId, 'player-wallet-1');
    assert.equal(transferInput.targetWalletId, SYSTEM_WALLETS.BET_ESCROW);
    assert.equal(transferInput.metadata.aviator_bet.id, bet.id);
    assert.equal(transferInput.metadata.aviator_bet.user_id, 'player-1');
    assert.equal(transferInput.metadata.aviator_bet.bet_amount, '50.25');
    assert.equal(transferInput.metadata.aviator_bet.status, BetStatus.PENDING);
    assert.equal(transferInput.metadata.aviator_bet.idempotency_key, 'aviator-recovery-test-key');
  } finally {
    await engine.shutdown();
    (engine as any).clearTimers();
    restoreWallet();
    restoreStore();
  }
});


test('Aviator idempotency key cannot expose another player bet', async () => {
  const persisted = makeBet({ userId: 'another-player' });
  const restore = replaceMethods(postgresStore as any, {
    isConfigured: () => true,
    isReady: () => true,
    acquireGameWorkerLease: async () => 1,
    releaseGameWorkerLease: async () => true,
    assertAviatorSchemaVersion: async () => undefined,
    fetchLatestAviatorRound: async () => makeRound(RoundStatus.WAITING),
    fetchAviatorBets: async () => [],
    persistAviatorRound: async () => undefined,
    findAviatorBetByIdempotencyKey: async () => persisted,
  });
  const engine = new AviatorEngine();
  try {
    await engine.initialize();
    await assert.rejects(
      engine.placeBet({
        userId: 'player-1',
        username: 'player',
        userRole: UserRole.PLAYER,
        amount: '50',
        idempotencyKey: 'shared-idempotency-key',
      }),
      /IDEMPOTENCY_KEY_REUSED_BY_DIFFERENT_PLAYER/,
    );
  } finally {
    await engine.shutdown();
    (engine as any).clearTimers();
    restore();
  }
});
