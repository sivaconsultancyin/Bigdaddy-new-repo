import assert from 'node:assert/strict';
import test from 'node:test';
import { postgresStore } from '../db/postgres';
import { DurableGameWorker } from './durable-game-worker';
import { RouletteEngine } from './roulette/roulette.engine';
import { DiceEngine } from './dice/dice.engine';
import { DragonTigerEngine } from './dragon-tiger/dragon-tiger.engine';
import { AndarBaharEngine } from './andar-bahar/andar-bahar.engine';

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

async function assertRoundRecovery(params: {
  engine: any;
  gameId: string;
  engineKey: string;
  betData: Record<string, unknown>;
  stateExtras?: Record<string, unknown>;
  persistedStatus?: string;
  expectedRecoveryError?: RegExp;
}) {
  const { engine, gameId, engineKey, betData, stateExtras = {}, persistedStatus = 'WAITING', expectedRecoveryError } = params;
  const round = {
    ...engine.currentRound,
    id: `persisted-${engineKey.toLowerCase()}-round`,
    roundNumber: 9901,
    status: 'BETTING',
    bettingEndsAt: Date.now() + 60_000,
  };
  const persistedBet = {
    id: `persisted-${engineKey.toLowerCase()}-bet`,
    gameId,
    roundId: round.id,
    userId: 'player-recovery-test',
    sourceWalletId: 'player-wallet-recovery-test',
    escrowWalletId: 'game-wallet-recovery-test',
    amount: '25',
    status: 'PENDING',
    betData: { username: 'recovery-player', ...betData },
    payout: '0',
    idempotencyKey: `recovery:${engineKey.toLowerCase()}:bet`,
    createdAt: new Date().toISOString(),
    settledAt: null,
  };
  const restore = replaceMethods(postgresStore as any, {
    acquireGameWorkerLease: async () => 7,
    // Roulette loads settled history before fetching the active round. Keep this
    // unit test isolated from a real database while exercising restart recovery.
    fetchRecentRouletteHistory: async () => [],
    releaseGameWorkerLease: async () => true,
    fetchLatestGameRound: async (requestedGameId: string) => {
      assert.equal(requestedGameId, gameId);
      return {
        id: round.id, gameId, engineKey, roundNumber: round.roundNumber,
        status: persistedStatus,
        state: { round, betting_open: true, ...stateExtras },
        startsAt: null, bettingClosesAt: new Date(round.bettingEndsAt).toISOString(),
        endsAt: null, updatedAt: new Date().toISOString(),
      };
    },
    fetchDurableGameBets: async (roundId: string) => {
      assert.equal(roundId, round.id);
      return [persistedBet];
    },
    persistGameRound: async () => undefined,
  });

  try {
    if (expectedRecoveryError) {
      const originalError = console.error;
      const recoveryErrors: string[] = [];
      console.error = (...args: unknown[]) => recoveryErrors.push(args.map(String).join(' '));
      try {
        // DurableGameWorker deliberately catches acquisition/recovery errors,
        // releases its lease and logs the failure instead of rejecting start().
        await engine.initialize();
      } finally {
        console.error = originalError;
      }
      assert.ok(
        recoveryErrors.some((message) => expectedRecoveryError.test(message)),
        `Expected recovery failure ${expectedRecoveryError}, received: ${recoveryErrors.join(' | ')}`,
      );
      return;
    }
    await engine.initialize();
    assert.equal(engine.getPublicRoundState().id, round.id);
    const restoredBets = engine.getCurrentRoundBets();
    assert.equal(restoredBets.length, 1);
    assert.equal(restoredBets[0].id, persistedBet.id);
    assert.equal(engine.currentBets.get(persistedBet.id)?.userId, persistedBet.userId);
  } finally {
    await engine.shutdown();
    restore();
  }
}

test('durable game worker uses a 60-second heartbeat and 3-minute fenced lease', async () => {
  const calls: Array<{ gameId: string; workerId: string; leaseSeconds: number }> = [];
  const originalSetInterval = global.setInterval;
  const originalClearInterval = global.clearInterval;
  const restore = replaceMethods(postgresStore as any, {
    acquireGameWorkerLease: async (gameId: string, workerId: string, leaseSeconds: number) => {
      calls.push({ gameId, workerId, leaseSeconds });
      return 21;
    },
    releaseGameWorkerLease: async () => true,
  });
  let heartbeatMs = 0;
  (global as any).setInterval = (_callback: () => void, delay: number) => {
    heartbeatMs = delay;
    return { unref() {} } as any;
  };
  (global as any).clearInterval = () => undefined;
  const worker = new DurableGameWorker('game-worker-timing-test', () => undefined, () => undefined);
  try {
    await worker.start();
    assert.equal(heartbeatMs, 60_000);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].leaseSeconds, 180);
    assert.equal(worker.isActive, true);
  } finally {
    await worker.stop();
    restore();
    global.setInterval = originalSetInterval;
    global.clearInterval = originalClearInterval;
  }
});

test('Roulette restores the durable waiting round and pending bet after restart', async () => {
  await assertRoundRecovery({
    engine: new RouletteEngine(),
    gameId: 'game-roulette',
    engineKey: 'ROULETTE',
    betData: { type: 'straight', numbers: [7] },
  });
});

test('Dice restores the durable waiting round, seed and pending bet after restart', async () => {
  await assertRoundRecovery({
    engine: new DiceEngine(),
    gameId: 'game-dice',
    engineKey: 'DICE',
    betData: { type: 'big' },
    stateExtras: { serverSeed: 'recovery-seed', serverSeedHash: 'recovery-hash' },
  });
});

test('Dragon Tiger restores the durable waiting round and pending bet after restart', async () => {
  await assertRoundRecovery({
    engine: new DragonTigerEngine(),
    gameId: 'game-dragon-tiger',
    engineKey: 'DRAGON_TIGER',
    betData: { type: 'dragon' },
    stateExtras: {
      dragonCard: { suit: 'H', rank: 10 },
      tigerCard: { suit: 'S', rank: 8 },
      roundWinner: 'dragon',
    },
  });
});

test('Andar Bahar restores the durable waiting round, deal queue and pending bet after restart', async () => {
  await assertRoundRecovery({
    engine: new AndarBaharEngine(),
    gameId: 'game-andar-bahar',
    engineKey: 'ANDAR_BAHAR',
    betData: { type: 'andar' },
    stateExtras: { remainingDeck: [], fullDealQueue: [], winningCard: null, winningSide: null },
  });
});


test('Roulette refuses RUNNING recovery without a persisted winning number', async () => {
  await assertRoundRecovery({
    engine: new RouletteEngine(),
    gameId: 'game-roulette',
    engineKey: 'ROULETTE',
    betData: { type: 'straight', numbers: [7] },
    persistedStatus: 'RUNNING',
    expectedRecoveryError: /ROULETTE_RECOVERY_MISSING_AUTHORITATIVE_RESULT/,
  });
});

test('Dice refuses SETTLING recovery without its authoritative server seed', async () => {
  await assertRoundRecovery({
    engine: new DiceEngine(),
    gameId: 'game-dice',
    engineKey: 'DICE',
    betData: { type: 'big' },
    persistedStatus: 'SETTLING',
    expectedRecoveryError: /DICE_RECOVERY_MISSING_SERVER_SEED/,
  });
});

test('Dragon Tiger refuses SETTLING recovery without persisted cards and winner', async () => {
  await assertRoundRecovery({
    engine: new DragonTigerEngine(),
    gameId: 'game-dragon-tiger',
    engineKey: 'DRAGON_TIGER',
    betData: { type: 'dragon' },
    persistedStatus: 'SETTLING',
    stateExtras: { dragonCard: null, tigerCard: null, roundWinner: null },
    expectedRecoveryError: /DRAGON_TIGER_RECOVERY_MISSING_RESULT/,
  });
});

test('Andar Bahar resumes RUNNING recovery from the last persisted card checkpoint', async () => {
  const engine: any = new AndarBaharEngine();
  const baseRound = engine.currentRound;
  const dealt = [
    { side: 'bahar', card: { suit: 'H', rank: 2 } },
    { side: 'andar', card: { suit: 'S', rank: 5 } },
    { side: 'bahar', card: { suit: 'D', rank: 7 } },
  ];
  const remainingQueue = [
    ...dealt,
    { side: 'andar', card: { suit: 'C', rank: 9 } },
    { side: 'bahar', card: { suit: 'H', rank: 8 } },
  ];
  const round = {
    ...baseRound,
    id: 'andar-bahar-running-recovery-round',
    roundNumber: 9902,
    status: 'DEALING',
    dealCards: dealt,
    totalCardsDealt: dealt.length,
    jokerCard: { suit: 'S', rank: 8 },
    bettingEndsAt: Date.now() - 1,
  };
  const persistedStatuses: string[] = [];
  const restore = replaceMethods(postgresStore as any, {
    acquireGameWorkerLease: async () => 8,
    releaseGameWorkerLease: async () => true,
    fetchLatestGameRound: async (gameId: string) => {
      assert.equal(gameId, 'game-andar-bahar');
      return {
        id: round.id,
        gameId: 'game-andar-bahar',
        engineKey: 'ANDAR_BAHAR',
        roundNumber: round.roundNumber,
        status: 'RUNNING',
        state: {
          round,
          remainingDeck: [],
          fullDealQueue: remainingQueue,
          winningCard: { suit: 'H', rank: 8 },
          winningSide: 'bahar',
        },
        startsAt: null,
        bettingClosesAt: new Date(round.bettingEndsAt).toISOString(),
        endsAt: null,
        updatedAt: new Date().toISOString(),
      };
    },
    fetchDurableGameBets: async () => [],
    persistGameRound: async (payload: any) => { persistedStatuses.push(payload.status); },
  });

  try {
    await engine.initialize();
    assert.equal(engine.getPublicRoundState().id, round.id);
    assert.equal(engine.getPublicRoundState().totalCardsDealt, dealt.length);
    assert.deepEqual(engine.getPublicRoundState().dealCards, dealt);
    assert.ok(persistedStatuses.includes('RUNNING'), 'recovery must durably persist the resumed dealing phase');
    assert.ok(engine.dealTimer, 'recovery must restart the card-dealing timer');
  } finally {
    await engine.shutdown();
    restore();
  }
});

test('Andar Bahar refuses SETTLING recovery without its authoritative winning card and side', async () => {
  await assertRoundRecovery({
    engine: new AndarBaharEngine(),
    gameId: 'game-andar-bahar',
    engineKey: 'ANDAR_BAHAR',
    betData: { type: 'andar' },
    persistedStatus: 'SETTLING',
    stateExtras: { remainingDeck: [], fullDealQueue: [], winningCard: null, winningSide: null },
    expectedRecoveryError: /ANDAR_BAHAR_RECOVERY_MISSING_RESULT/,
  });
});


test('Roulette does not publish or accept a round when durable round creation fails', async () => {
  const engine: any = new RouletteEngine();
  const events: string[] = [];
  engine.subscribe((event: string) => events.push(event));
  const originalPersist = engine.persistDurableRound;
  engine.persistDurableRound = async () => {
    throw new Error('simulated database write failure');
  };

  try {
    await assert.rejects(engine.startBettingPhase(), /simulated database write failure/);
    assert.equal(engine.roundReady, false);
    assert.deepEqual(events, []);
    assert.equal(engine.getCurrentRoundBets().length, 0);
  } finally {
    engine.persistDurableRound = originalPersist;
    await engine.shutdown();
  }
});
