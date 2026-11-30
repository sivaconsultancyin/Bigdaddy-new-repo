import crypto from 'crypto';
import {
  AviatorBet,
  BetStatus,
  RoundStatus,
  TransactionType,
  UserRole,
} from '../../../../shared/src/types';
import { SYSTEM_WALLETS } from '../../../../shared/src/constants';
import { toPaise, fromPaise } from '../../../../shared/src/utils/money';
import { backendWalletService } from '../../services/wallet.service';
import { settleAviatorLossBet } from './aviator.settlement';
import { postgresStore, AviatorRoundRecord } from '../../db/postgres';
import { DurableGameWorker } from '../durable-game-worker';
import { generateRangeCrashPoint } from './aviator.distribution';

export type AviatorEventListener = (event: string, data: any) => void;

interface InternalAviatorRound {
  id: string;
  roundNumber: number;
  status: RoundStatus;
  multiplier: number;
  crashMultiplier: number;
  algorithmVersion: 'HMAC_V1' | 'RANGE_70_20_10_V1';
  waitingEndsAtMs: number | null;
  startedAtMs: number | null;
  crashedAtMs: number | null;
  totalBetsCount: number;
  totalBetAmount: string;
  tickSequence: number;
  serverSeed: string;
  serverSeedHash: string;
}

export class AviatorEngine {
  private currentRound: InternalAviatorRound;
  private currentBets: Map<string, AviatorBet> = new Map();
  private idempotencyBets: Map<string, AviatorBet> = new Map();
  private playerBetsHistory: Map<string, AviatorBet[]> = new Map();
  private settlingPromises: Map<string, Promise<any>> = new Map();
  private crashingRoundId: string | null = null;
  private lossSettlementInProgress = false;
  private lossSettlementRetryTimer: NodeJS.Timeout | null = null;
  private finalizedCrashRoundId: string | null = null;
  private history: Array<{ roundNumber: number; crashMultiplier: number; timestamp: string }> = [];
  private listeners: Set<AviatorEventListener> = new Set();
  private phaseTimer: NodeJS.Timeout | null = null;
  private tickInterval: NodeJS.Timeout | null = null;
  private roundCount = 1000;
  private initialized = false;
  private recoveryInProgress = false;
  private readonly durableWorker = new DurableGameWorker('game-aviator', () => this.initializeAsWorker(), () => {
    if (this.phaseTimer) clearTimeout(this.phaseTimer);
    if (this.tickInterval) clearInterval(this.tickInterval);
    if (this.lossSettlementRetryTimer) clearTimeout(this.lossSettlementRetryTimer);
    this.phaseTimer = null;
    this.tickInterval = null;
    this.lossSettlementRetryTimer = null;
  });
  private roundPersisted = false;

  private readonly WAITING_DURATION_MS = 5000;
  private readonly CRASHED_DURATION_MS = 4000;
  private readonly TICK_INTERVAL_MS = 100;

  constructor() {
    const seedMultipliers = [2.41, 1.35, 5.82, 1.08, 3.19, 1.76, 12.4, 1.94, 1.15, 4.65];
    this.history = seedMultipliers.map((crashMultiplier, idx) => ({
      roundNumber: this.roundCount - idx,
      crashMultiplier,
      timestamp: new Date(Date.now() - (idx + 1) * 15000).toISOString(),
    }));

    this.currentRound = this.createNextRound();
  }

  private async persistCurrentRound(): Promise<void> {
    if (!postgresStore.isConfigured()) {
      this.roundPersisted = true;
      return;
    }
    if (!postgresStore.isReady()) {
      throw new Error('AVIATOR_DATABASE_NOT_READY: refusing to run a non-durable round');
    }
    this.roundPersisted = false;
    const now = new Date().toISOString();
    const round: AviatorRoundRecord = {
      id: this.currentRound.id,
      roundNumber: this.currentRound.roundNumber,
      algorithmVersion: this.currentRound.algorithmVersion,
      status: this.currentRound.status,
      multiplier: this.currentRound.multiplier,
      crashMultiplier: this.currentRound.crashMultiplier,
      algorithmVersion: this.currentRound.algorithmVersion,
      waitingEndsAtMs: this.currentRound.waitingEndsAtMs,
      startedAtMs: this.currentRound.startedAtMs,
      crashedAtMs: this.currentRound.crashedAtMs,
      totalBetsCount: this.currentRound.totalBetsCount,
      totalBetAmount: this.currentRound.totalBetAmount,
      tickSequence: this.currentRound.tickSequence,
      serverSeed: this.currentRound.serverSeed,
      serverSeedHash: this.currentRound.serverSeedHash,
      createdAt: now,
      updatedAt: now,
    };
    await postgresStore.persistAviatorRound(round,this.durableWorker.id,this.durableWorker.token);
    this.roundPersisted = true;
  }

  private restoreRound(record: AviatorRoundRecord): InternalAviatorRound {
    return {
      id: record.id,
      roundNumber: record.roundNumber,
      status: record.status as RoundStatus,
      multiplier: record.multiplier,
      crashMultiplier: record.crashMultiplier,
      algorithmVersion: record.algorithmVersion || 'HMAC_V1',
      waitingEndsAtMs: record.waitingEndsAtMs,
      startedAtMs: record.startedAtMs,
      crashedAtMs: record.crashedAtMs,
      totalBetsCount: record.totalBetsCount,
      totalBetAmount: record.totalBetAmount,
      tickSequence: record.tickSequence,
      serverSeed: record.serverSeed,
      serverSeedHash: record.serverSeedHash,
    };
  }

  private hydrateRoundBets(bets: AviatorBet[]): void {
    this.currentBets.clear();
    this.playerBetsHistory.clear();
    this.idempotencyBets.clear();
    let count = 0;
    let total = 0n;
    for (const bet of bets) {
      const history = this.playerBetsHistory.get(bet.userId) ?? [];
      this.playerBetsHistory.set(bet.userId, [bet, ...history].slice(0, 50));
      if (bet.status !== BetStatus.CANCELLED) {
        count += 1;
        total += toPaise(bet.betAmount);
      }
      if (bet.status === BetStatus.PENDING) this.currentBets.set(bet.id, bet);
    }
    this.currentRound.totalBetsCount = count;
    this.currentRound.totalBetAmount = fromPaise(total);
  }

  private async settleEligibleAutoCashouts(roundId: string, maxMultiplier: number): Promise<void> {
    if (roundId !== this.currentRound.id) return;
    const eligible = Array.from(this.currentBets.values()).filter(
      (bet) =>
        bet.status === BetStatus.PENDING &&
        bet.autoCashoutMultiplier != null &&
        bet.autoCashoutMultiplier < this.currentRound.crashMultiplier &&
        bet.autoCashoutMultiplier <= maxMultiplier &&
        !this.settlingPromises.has(bet.id),
    );
    for (const bet of eligible) {
      try {
        await this.settleWinningBet(bet, bet.autoCashoutMultiplier!);
      } catch (error) {
        console.error('Aviator auto-cashout recovery deferred:', bet.id, error);
      }
    }
  }

  public async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    const isProduction =
      process.env.APP_MODE === 'production' || process.env.NODE_ENV === 'production';
    if (!postgresStore.isConfigured() && !isProduction) {
      await this.initializeAsWorker();
      return;
    }
    await this.durableWorker.start();
  }

  private async initializeAsWorker(): Promise<void> {
    if (this.recoveryInProgress) return;
    this.recoveryInProgress = true;
    try {
  
      if (!postgresStore.isConfigured()) {
        const isProduction =
          process.env.APP_MODE === 'production' || process.env.NODE_ENV === 'production';
        if (isProduction) {
          throw new Error('AVIATOR_PERSISTENCE_REQUIRED: production game rounds must use a durable database');
        }
        await this.startWaitingPhase();
        return;
      }
      if (!postgresStore.isReady()) {
        throw new Error('AVIATOR_DATABASE_NOT_READY: cannot initialize persistent game engine');
      }
      await postgresStore.assertAviatorSchemaVersion();
  
      const storedRound = await postgresStore.fetchLatestAviatorRound();
      if (!storedRound) {
        await this.startWaitingPhase();
        return;
      }
  
      this.currentRound = this.restoreRound(storedRound);
      this.roundCount = storedRound.roundNumber;
      const bets = await postgresStore.fetchAviatorBets(storedRound.id);
      this.hydrateRoundBets(bets);
      this.roundPersisted = true;
  
      if (this.currentRound.status === RoundStatus.SETTLED) {
        this.history.unshift({
          roundNumber: this.currentRound.roundNumber,
          crashMultiplier: this.currentRound.crashMultiplier,
          timestamp: new Date(this.currentRound.crashedAtMs ?? Date.now()).toISOString(),
        });
        await this.startWaitingPhase();
        return;
      }
  
      if (this.currentRound.status === RoundStatus.WAITING) {
        this.emit('aviator:round_state', this.getPublicRoundState());
        const remaining = Math.max(0, (this.currentRound.waitingEndsAtMs ?? Date.now()) - Date.now());
        if (remaining === 0) {
          await this.startRunningPhase();
        } else {
          this.phaseTimer = setTimeout(() => { void this.startRunningPhase(); }, remaining);
        }
        return;
      }
  
      if (this.currentRound.status === RoundStatus.RUNNING) {
        const elapsedSec = this.currentRound.startedAtMs == null
          ? 0
          : Math.max(0, (Date.now() - this.currentRound.startedAtMs) / 1000);
        const elapsedMultiplier = Math.max(1.0, Number(Math.exp(0.06 * elapsedSec).toFixed(2)));
        await this.settleEligibleAutoCashouts(
          this.currentRound.id,
          Math.min(elapsedMultiplier, this.currentRound.crashMultiplier - 0.01),
        );
        if (elapsedMultiplier >= this.currentRound.crashMultiplier) {
          await this.crashCurrentRound(this.currentRound.crashMultiplier);
        } else {
          await this.startRunningPhase(true);
        }
        return;
      }
  
      if (this.currentRound.status === RoundStatus.CRASHED) {
        await this.settleEligibleAutoCashouts(
          this.currentRound.id,
          this.currentRound.crashMultiplier - 0.01,
        );
        await this.settleCrashedRoundLosses();
        return;
      }
  
      throw new Error(`AVIATOR_UNKNOWN_PERSISTED_ROUND_STATUS: ${this.currentRound.status}`);
    } finally {
      this.recoveryInProgress = false;
    }
  }

  public async resumeIfStopped(): Promise<void> {
    if (this.currentRound.status === RoundStatus.SETTLED) {
      await this.startWaitingPhase();
    }
  }

  public getEngineAlgorithmVersion(): 'HMAC_V1' | 'RANGE_70_20_10_V1' {
    return this.currentRound.algorithmVersion;
  }

  public async shutdown(): Promise<void> {
    await this.durableWorker.stop();
  }

  private generateCrashPoint(serverSeed: string, roundNumber: number): number {
    const hmac = crypto.createHmac('sha256', serverSeed).update(`aviator:${roundNumber}`).digest('hex');
    const intVal = BigInt('0x' + hmac.slice(0, 13));
    const maxVal = 0x10000000000000n; // 2^52
    // 3% instant crash house edge + heavy-tailed distribution capped at 100x
    if (intVal % 33n === 0n) {
      return 1.0;
    }
    const r = Number(intVal) / Number(maxVal);
    const raw = Math.floor((97 / Math.max(0.0097, 1 - r)) ) / 100;
    return Math.min(100.0, Math.max(1.01, Number(raw.toFixed(2))));
  }

  private createNextRound(algorithmVersion: 'HMAC_V1' | 'RANGE_70_20_10_V1' = 'HMAC_V1'): InternalAviatorRound {
    this.roundCount += 1;
    const serverSeed = crypto.randomBytes(32).toString('hex');
    const serverSeedHash = crypto.createHash('sha256').update(serverSeed).digest('hex');
    const crashMultiplier = algorithmVersion === 'RANGE_70_20_10_V1'
      ? generateRangeCrashPoint(serverSeed, this.roundCount)
      : this.generateCrashPoint(serverSeed, this.roundCount);

    return {
      id: crypto.randomUUID(),
      roundNumber: this.roundCount,
      status: RoundStatus.WAITING,
      multiplier: 1.0,
      crashMultiplier,
      algorithmVersion,
      waitingEndsAtMs: Date.now() + this.WAITING_DURATION_MS,
      startedAtMs: null,
      crashedAtMs: null,
      totalBetsCount: 0,
      totalBetAmount: '0',
      tickSequence: 0,
      serverSeed,
      serverSeedHash,
    };
  }

  public subscribe(listener: AviatorEventListener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: string, data: any) {
    for (const listener of this.listeners) {
      try {
        listener(event, data);
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  private clearTimers() {
    if (this.phaseTimer) {
      clearTimeout(this.phaseTimer);
      this.phaseTimer = null;
    }
    if (this.tickInterval) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
  }

  private schedulePersistenceRetry(task: () => Promise<void>, reason: string): void {
    if (this.lossSettlementRetryTimer) return;
    this.lossSettlementRetryTimer = setTimeout(() => {
      this.lossSettlementRetryTimer = null;
      void task().catch((error) => {
        console.error(`Aviator persistence retry failed (${reason}); retrying again:`, error);
        this.schedulePersistenceRetry(task, reason);
      });
    }, 2000);
  }

  private activateWaitingRound(): void {
    this.emit('aviator:round_state', this.getPublicRoundState());
    this.phaseTimer = setTimeout(() => { void this.startRunningPhase(); }, this.WAITING_DURATION_MS);
  }

  private async startWaitingPhase(): Promise<void> {
    this.clearTimers();
    this.crashingRoundId = null;
    this.currentBets.clear();
    this.settlingPromises.clear();
    this.lossSettlementInProgress = false;
    if (this.lossSettlementRetryTimer) {
      clearTimeout(this.lossSettlementRetryTimer);
      this.lossSettlementRetryTimer = null;
    }
    this.finalizedCrashRoundId = null;
    let algorithmVersion: 'HMAC_V1' | 'RANGE_70_20_10_V1' = 'HMAC_V1';
    try {
      if (postgresStore.isConfigured()) {
        const config = await postgresStore.getAviatorEngineConfig();
        if (config.activeEngine === 'NONE') {
          this.emit('aviator:round_state', this.getPublicRoundState());
          return;
        }
        algorithmVersion = config.activeEngine;
      }
    } catch (error) {
      console.error('Aviator engine config unavailable; refusing to start an unconfigured round:', error);
      this.schedulePersistenceRetry(() => this.startWaitingPhase(), 'engine-config');
      return;
    }
    this.currentRound = this.createNextRound(algorithmVersion);
    this.roundPersisted = false;
    try {
      await this.persistCurrentRound();
      this.activateWaitingRound();
    } catch (error) {
      console.error('Aviator waiting round persistence failed; betting remains disabled:', error);
      const reason = error instanceof Error ? error.message : String(error);
      if (reason.includes('AVIATOR_ENGINE_CONFIG_CHANGED_RETRY')) {
        this.schedulePersistenceRetry(() => this.startWaitingPhase(), 'engine-config-race');
      } else {
        this.schedulePersistenceRetry(async () => {
          await this.persistCurrentRound();
          this.activateWaitingRound();
        }, 'waiting-round');
      }
    }
  }

  private async startRunningPhase(resume = false): Promise<void> {
    this.clearTimers();
    this.currentRound.status = RoundStatus.RUNNING;
    this.currentRound.waitingEndsAtMs = null;
    if (!resume || this.currentRound.startedAtMs === null) {
      this.currentRound.startedAtMs = Date.now();
    }
    const elapsedSec = Math.max(0, (Date.now() - this.currentRound.startedAtMs) / 1000);
    const computed = Math.max(1.0, Number(Math.exp(0.06 * elapsedSec).toFixed(2)));
    this.currentRound.multiplier = Math.min(computed, this.currentRound.crashMultiplier);
    this.currentRound.tickSequence += 1;
    try {
      await this.persistCurrentRound();
    } catch (error) {
      console.error('Aviator running round persistence failed; retry scheduled:', error);
      this.schedulePersistenceRetry(() => this.startRunningPhase(true), 'running-round');
      return;
    }

    this.emit('aviator:round_state', this.getPublicRoundState());
    if (computed >= this.currentRound.crashMultiplier) {
      await this.crashCurrentRound(this.currentRound.crashMultiplier);
      return;
    }

    this.tickInterval = setInterval(() => {
      if (this.currentRound.status !== RoundStatus.RUNNING || this.currentRound.startedAtMs === null) return;
      const elapsed = Math.max(0, (Date.now() - this.currentRound.startedAtMs) / 1000);
      const liveMultiplier = Number(Math.exp(0.06 * elapsed).toFixed(2));
      if (liveMultiplier >= this.currentRound.crashMultiplier) {
        void this.crashCurrentRound(this.currentRound.crashMultiplier);
        return;
      }
      this.currentRound.multiplier = Math.max(1.0, liveMultiplier);
      this.currentRound.tickSequence += 1;
      for (const bet of this.currentBets.values()) {
        if (
          bet.status === BetStatus.PENDING &&
          bet.autoCashoutMultiplier != null &&
          this.currentRound.multiplier >= bet.autoCashoutMultiplier &&
          !this.settlingPromises.has(bet.id)
        ) {
          void this.settleWinningBet(bet, bet.autoCashoutMultiplier).catch(() => {
            // Keep the bet pending for retry or crash settlement if the pool is unavailable.
          });
        }
      }
      this.emit('aviator:round_state', this.getPublicRoundState());
    }, this.TICK_INTERVAL_MS);
  }

  private async crashCurrentRound(finalMultiplier: number) {
    if (this.currentRound.status === RoundStatus.SETTLED) return;

    if (this.currentRound.status !== RoundStatus.CRASHED) {
      if (this.crashingRoundId === this.currentRound.id) return;
      this.crashingRoundId = this.currentRound.id;
      this.clearTimers();
      this.currentRound.status = RoundStatus.CRASHED;
      this.currentRound.multiplier = finalMultiplier;
      this.currentRound.crashedAtMs = Date.now();
      this.currentRound.tickSequence += 1;
      this.roundPersisted = false;
    }

    if (!this.roundPersisted) {
      try {
        await this.persistCurrentRound();
      } catch (error) {
        console.error('Aviator crashed round persistence failed; settlement is paused:', error);
        this.schedulePersistenceRetry(() => this.crashCurrentRound(finalMultiplier), 'crashed-round');
        return;
      }
    }

    await this.settleEligibleAutoCashouts(this.currentRound.id, finalMultiplier - 0.01);
    await this.settleCrashedRoundLosses();
  }

  private async settleCrashedRoundLosses() {
    if (this.lossSettlementInProgress || this.finalizedCrashRoundId === this.currentRound.id) return;
    this.lossSettlementInProgress = true;

    const roundId = this.currentRound.id;
    const roundNumber = this.currentRound.roundNumber;
    const crashMultiplier = this.currentRound.crashMultiplier;
    const pendingBets = Array.from(this.currentBets.values()).filter(
      (bet) => bet.status === BetStatus.PENDING,
    );

    const results = await Promise.allSettled(
      pendingBets.map((bet) =>
        settleAviatorLossBet({
          bet,
          roundId,
          roundNumber,
          crashMultiplier,
          executeTransfer: backendWalletService.executeTransfer.bind(backendWalletService),
        }).then(() => {
          this.emit('aviator:bet_settled', { roundId, bet });
        }),
      ),
    );

    this.lossSettlementInProgress = false;
    const failedBetIds = results
      .map((result, index) => (result.status === 'rejected' ? pendingBets[index]?.id : null))
      .filter((id): id is string => Boolean(id));

    if (failedBetIds.length > 0) {
      console.error('Aviator loss settlements remain pending; retry scheduled:', failedBetIds);
      this.emit('aviator:settlement_failed', {
        roundId,
        failedBetIds,
        retrying: true,
      });
      // Keep failed bets PENDING and keep this crashed round active. Do not
      // clear the bets or advance the round until every escrow transfer commits.
      this.schedulePersistenceRetry(() => this.settleCrashedRoundLosses(), 'loss-settlement');
      return;
    }

    if (this.finalizedCrashRoundId === roundId) return;
    this.currentRound.status = RoundStatus.SETTLED;
    try {
      await this.persistCurrentRound();
    } catch (error) {
      this.currentRound.status = RoundStatus.CRASHED;
      console.error('Aviator settled round persistence failed; retry scheduled:', error);
      this.schedulePersistenceRetry(() => this.settleCrashedRoundLosses(), 'round-finalization');
      return;
    }
    this.finalizedCrashRoundId = roundId;
    this.history.unshift({
      roundNumber,
      crashMultiplier,
      timestamp: new Date().toISOString(),
    });
    if (this.history.length > 25) this.history.pop();

    this.emit('aviator:round_state', {
      ...this.getPublicRoundState(),
      history: this.getHistory(),
    });

    this.phaseTimer = setTimeout(() => { void this.startWaitingPhase(); }, this.CRASHED_DURATION_MS);
  }

  private async settleWinningBet(bet: AviatorBet, cashoutMultiplier: number) {
    const existingPromise = this.settlingPromises.get(bet.id);
    if (existingPromise) {
      return existingPromise;
    }

    const promise = (async () => {
      if (bet.status === BetStatus.WON) {
        return {
          betId: bet.id,
          status: BetStatus.WON,
          payoutAmount: bet.winAmount || bet.betAmount,
          cashoutMultiplier: bet.cashedOutMultiplier || cashoutMultiplier,
        };
      }

      const stakeBigInt = toPaise(bet.betAmount);
      const multiplierBps = BigInt(Math.max(100, Math.round(cashoutMultiplier * 100)));
      const computedPayout = (stakeBigInt * multiplierBps) / 100n;
      const payoutBigInt = computedPayout > stakeBigInt ? computedPayout : stakeBigInt;
      const profitBigInt = payoutBigInt - stakeBigInt;

      const playerWallet = await backendWalletService.getWalletByUserId(bet.userId, UserRole.PLAYER);
      if (!playerWallet) {
        throw new Error('Player wallet not found');
      }

      const poolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.AVIATOR_POOL);
      if (!poolWallet || toPaise(poolWallet.balance) < profitBigInt) {
        throw new Error('Aviator Game Pool liquidity is insufficient for payout');
      }

      // Refund original stake from Escrow
      await backendWalletService.executeTransfer({
        sourceWalletId: SYSTEM_WALLETS.BET_ESCROW,
        targetWalletId: playerWallet.id,
        amount: fromPaise(stakeBigInt),
        type: TransactionType.BET_ESCROW_REFUND,
        idempotencyKey: `AVIATOR_REFUND_${bet.id}`,
        description: `Aviator Round #${this.currentRound.roundNumber} Cashout Stake Return (${cashoutMultiplier.toFixed(2)}x)`,
        metadata: {
          roundId: this.currentRound.id,
          betId: bet.id,
          cashoutMultiplier,
          ...(profitBigInt === 0n ? { aviator_bet_update: {
            id: bet.id, status: BetStatus.WON,
            cashed_out_multiplier: cashoutMultiplier.toFixed(2),
            win_amount: fromPaise(payoutBigInt),
          } } : {}),
        },
      });

      // Pay net profit from Aviator Pool
      if (profitBigInt > 0n) {
        await backendWalletService.executeTransfer({
          sourceWalletId: SYSTEM_WALLETS.AVIATOR_POOL,
          targetWalletId: playerWallet.id,
          amount: fromPaise(profitBigInt),
          type: TransactionType.BET_WIN_PAYOUT,
          idempotencyKey: `AVIATOR_WIN_${bet.id}`,
          description: `Aviator Round #${this.currentRound.roundNumber} Cashout Profit (${cashoutMultiplier.toFixed(2)}x)`,
          metadata: {
            roundId: this.currentRound.id,
            betId: bet.id,
            cashoutMultiplier,
            aviator_bet_update: {
              id: bet.id, status: BetStatus.WON,
              cashed_out_multiplier: cashoutMultiplier.toFixed(2),
              win_amount: fromPaise(payoutBigInt),
            },
          },
        });
      }

      bet.status = BetStatus.WON;
      bet.cashedOutMultiplier = cashoutMultiplier;
      bet.winAmount = fromPaise(payoutBigInt);

      this.emit('aviator:bet_cashed_out', {
        roundId: this.currentRound.id,
        bet,
      });

      return {
        betId: bet.id,
        status: BetStatus.WON,
        payoutAmount: bet.winAmount,
        cashoutMultiplier,
      };
    })();

    this.settlingPromises.set(bet.id, promise);
    try {
      return await promise;
    } finally {
      this.settlingPromises.delete(bet.id);
    }
  }

  public async placeBet(params: {
    userId: string;
    username: string;
    userRole: UserRole;
    amount: string;
    autoCashoutMultiplier?: number | null;
    idempotencyKey?: string;
  }): Promise<{ bet: AviatorBet }> {
    if (params.userRole !== UserRole.PLAYER) {
      throw new Error('Only Player accounts can place bets on casino games');
    }

    if (params.idempotencyKey && this.idempotencyBets.has(params.idempotencyKey)) {
      const existing = this.idempotencyBets.get(params.idempotencyKey)!;
      if (existing.userId !== params.userId) {
        throw new Error('IDEMPOTENCY_KEY_REUSED_BY_DIFFERENT_PLAYER');
      }
      return { bet: existing };
    }
    if (postgresStore.isConfigured()) this.durableWorker.token;
    if (params.idempotencyKey && postgresStore.isReady()) {
      const persisted = await postgresStore.findAviatorBetByIdempotencyKey(params.idempotencyKey);
      if (persisted) {
        if (persisted.userId !== params.userId) {
          throw new Error('IDEMPOTENCY_KEY_REUSED_BY_DIFFERENT_PLAYER');
        }
        this.idempotencyBets.set(params.idempotencyKey, persisted);
        const history = this.playerBetsHistory.get(persisted.userId) ?? [];
        if (!history.some((item) => item.id === persisted.id)) {
          this.playerBetsHistory.set(persisted.userId, [persisted, ...history].slice(0, 50));
        }
        if (persisted.roundId === this.currentRound.id && persisted.status === BetStatus.PENDING) {
          this.currentBets.set(persisted.id, persisted);
        }
        return { bet: persisted };
      }
    }

    if (!this.roundPersisted) {
      throw new Error('AVIATOR_ROUND_NOT_PERSISTED: betting is temporarily unavailable');
    }
    if (this.currentRound.status !== RoundStatus.WAITING) {
      throw new Error('Betting is closed while flight is in progress. Wait for the next round.');
    }

    const amt = toPaise(params.amount);
    if (amt < 1000n || amt > 10000000n) {
      throw new Error('Bet amount must be between 10 and 100,000 tokens');
    }

    const poolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.AVIATOR_POOL);
    if (!poolWallet || toPaise(poolWallet.balance) < amt) {
      throw new Error('Aviator Game Pool liquidity is currently low. Please contact Admin.');
    }

    const playerWallet = await backendWalletService.getWalletByUserId(params.userId, params.userRole);
    if (!playerWallet) {
      throw new Error('Player wallet not found');
    }
    if (toPaise(playerWallet.balance) < amt) {
      throw new Error(`Insufficient balance: available ${playerWallet.balance}, required ${fromPaise(amt)}`);
    }

    let normalizedAutoCashout: number | null = null;
    if (params.autoCashoutMultiplier != null) {
      if (
        !Number.isFinite(params.autoCashoutMultiplier) ||
        params.autoCashoutMultiplier < 1.01 ||
        params.autoCashoutMultiplier > 1000
      ) {
        throw new Error('Auto-cashout multiplier must be between 1.01x and 1000x');
      }
      normalizedAutoCashout = Number(params.autoCashoutMultiplier.toFixed(2));
    }

    const betId = `aviator-bet-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
    const txKey = params.idempotencyKey ? `AVIATOR_LOCK_${params.idempotencyKey}` : `AVIATOR_LOCK_${betId}`;

    const createdAt = new Date().toISOString();
    const bet: AviatorBet = {
      id: betId,
      roundId: this.currentRound.id,
      userId: params.userId,
      username: params.username,
      betAmount: fromPaise(amt),
      autoCashoutMultiplier: normalizedAutoCashout,
      cashedOutMultiplier: null,
      winAmount: null,
      status: BetStatus.PENDING,
      createdAt,
    };

    await backendWalletService.executeTransfer({
      sourceWalletId: playerWallet.id,
      targetWalletId: SYSTEM_WALLETS.BET_ESCROW,
      amount: fromPaise(amt),
      type: TransactionType.BET_ESCROW_LOCK,
      idempotencyKey: txKey,
      description: `Aviator Round #${this.currentRound.roundNumber} Stake Escrowed`,
      metadata: {
        roundId: this.currentRound.id,
        betId,
        aviator_bet: {
          id: bet.id,
          round_id: bet.roundId,
          round_number: this.currentRound.roundNumber,
          user_id: bet.userId,
          username: bet.username,
          bet_amount: bet.betAmount,
          auto_cashout_multiplier: bet.autoCashoutMultiplier,
          status: bet.status,
          idempotency_key: params.idempotencyKey || '',
          created_at: bet.createdAt,
        },
      },
    });

    this.currentBets.set(bet.id, bet);
    const existingPlayerHistory = this.playerBetsHistory.get(params.userId) ?? [];
    this.playerBetsHistory.set(params.userId, [bet, ...existingPlayerHistory].slice(0, 50));

    if (params.idempotencyKey) {
      this.idempotencyBets.set(params.idempotencyKey, bet);
      if (this.idempotencyBets.size > 500) {
        const firstKey = this.idempotencyBets.keys().next().value;
        if (firstKey) this.idempotencyBets.delete(firstKey);
      }
    }

    this.currentRound.totalBetsCount += 1;
    this.currentRound.totalBetAmount = fromPaise(toPaise(this.currentRound.totalBetAmount) + amt);

    this.emit('aviator:bet_placed', {
      roundId: this.currentRound.id,
      bet,
      totalBetsCount: this.currentRound.totalBetsCount,
      totalBetAmount: this.currentRound.totalBetAmount,
    });

    return { bet };
  }

  public async cashoutBet(params: { betId: string; userId: string }) {
    if (postgresStore.isConfigured()) this.durableWorker.token;
    const bet = this.currentBets.get(params.betId);
    if (!bet) {
      throw new Error('Active bet not found in current round');
    }
    if (bet.userId !== params.userId) {
      throw new Error('Not authorized to cash out this bet');
    }
    if (bet.status === BetStatus.WON) {
      return {
        result: {
          betId: bet.id,
          status: BetStatus.WON,
          payoutAmount: bet.winAmount || bet.betAmount,
          cashoutMultiplier: bet.cashedOutMultiplier || 1.0,
        },
        bet,
      };
    }
    if (this.currentRound.status !== RoundStatus.RUNNING || this.currentRound.startedAtMs === null) {
      throw new Error('Round has already crashed or has not started');
    }
    if (bet.status !== BetStatus.PENDING) {
      throw new Error(`Bet is already ${bet.status}`);
    }

    const elapsedSec = Math.max(0, (Date.now() - this.currentRound.startedAtMs) / 1000);
    const liveMultiplier = Math.max(1.0, Number(Math.exp(0.06 * elapsedSec).toFixed(2)));
    if (liveMultiplier >= this.currentRound.crashMultiplier) {
      void this.crashCurrentRound(this.currentRound.crashMultiplier);
      throw new Error('Plane already crashed before cashout completed');
    }

    const result = await this.settleWinningBet(bet, liveMultiplier);
    return { result, bet };
  }

  public async cancelBet(params: { betId: string; userId: string }): Promise<{ bet: AviatorBet }> {
    if (postgresStore.isConfigured()) this.durableWorker.token;
    const bet = this.currentBets.get(params.betId);
    if (!bet) {
      throw new Error('Active bet not found in current round');
    }
    if (bet.userId !== params.userId) {
      throw new Error('Not authorized to cancel this bet');
    }
    if (this.currentRound.status !== RoundStatus.WAITING) {
      throw new Error('Cannot cancel bet after flight has started');
    }
    if (bet.status !== BetStatus.PENDING) {
      throw new Error(`Bet is already ${bet.status}`);
    }

    const existingPromise = this.settlingPromises.get(bet.id);
    if (existingPromise) {
      await existingPromise;
      return { bet };
    }

    const cancelPromise = (async () => {
      const playerWallet = await backendWalletService.getWalletByUserId(bet.userId, UserRole.PLAYER);
      if (!playerWallet) {
        throw new Error('Player wallet not found');
      }

      await backendWalletService.executeTransfer({
        sourceWalletId: SYSTEM_WALLETS.BET_ESCROW,
        targetWalletId: playerWallet.id,
        amount: bet.betAmount,
        type: TransactionType.BET_ESCROW_REFUND,
        idempotencyKey: `AVIATOR_CANCEL_${bet.id}`,
        description: `Aviator Round #${this.currentRound.roundNumber} Bet Cancelled`,
        metadata: {
          roundId: this.currentRound.id,
          betId: bet.id,
          aviator_bet_update: { id: bet.id, status: BetStatus.CANCELLED, win_amount: '0' },
        },
      });

      bet.status = BetStatus.CANCELLED;
      this.currentBets.delete(bet.id);
      this.currentRound.totalBetsCount = Math.max(0, this.currentRound.totalBetsCount - 1);
      const nextTotal = toPaise(this.currentRound.totalBetAmount) - toPaise(bet.betAmount);
      this.currentRound.totalBetAmount = fromPaise(nextTotal > 0n ? nextTotal : 0n);

      this.emit('aviator:bet_cancelled', {
        roundId: this.currentRound.id,
        betId: bet.id,
      });

      return { bet };
    })();

    this.settlingPromises.set(bet.id, cancelPromise);
    try {
      return await cancelPromise;
    } finally {
      this.settlingPromises.delete(bet.id);
    }
  }

  public getPublicRoundState() {
    const isTerminal =
      this.currentRound.status === RoundStatus.CRASHED ||
      this.currentRound.status === RoundStatus.SETTLED;

    return {
      id: this.currentRound.id,
      roundNumber: this.currentRound.roundNumber,
      status: this.currentRound.status,
      multiplier: isTerminal ? this.currentRound.crashMultiplier : this.currentRound.multiplier,
      waitingEndsAt: this.currentRound.status === RoundStatus.WAITING ? this.currentRound.waitingEndsAtMs : null,
      startedAt: this.currentRound.startedAtMs
        ? new Date(this.currentRound.startedAtMs).toISOString()
        : null,
      crashMultiplier: isTerminal ? this.currentRound.crashMultiplier : null,
      totalBetsCount: this.currentRound.totalBetsCount,
      totalBetAmount: this.currentRound.totalBetAmount,
      tickSequence: this.currentRound.tickSequence,
      serverSeedHash: this.currentRound.serverSeedHash,
      serverSeed: isTerminal ? this.currentRound.serverSeed : null,
      serverTime: new Date().toISOString(),
    };
  }

  public getCurrentRoundBets(): AviatorBet[] {
    return Array.from(this.currentBets.values()).reverse();
  }

  public getPlayerBets(userId: string): AviatorBet[] {
    return (this.playerBetsHistory.get(userId) ?? []).map((b) => ({ ...b }));
  }

  public getHistory() {
    return this.history.map((h) => ({
      roundNumber: h.roundNumber,
      crashMultiplier: h.crashMultiplier,
      timestamp: h.timestamp,
    }));
  }
}

export const aviatorEngine = new AviatorEngine();
