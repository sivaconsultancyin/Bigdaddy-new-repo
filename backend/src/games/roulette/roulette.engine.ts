import crypto from 'crypto';
import {
  TransactionType,
  UserRole,
  RouletteRoundStatus,
  RouletteRound,
  RouletteRoundBet,
} from '../../../../shared/src/types';
import { SYSTEM_WALLETS } from '../../../../shared/src/constants';
import { toPaise, fromPaise } from '../../../../shared/src/utils/money';
import { backendWalletService } from '../../services/wallet.service';
import { postgresStore } from '../../db/postgres';
import { db } from '../../db/storage';
import { mapWalletRow } from '../../db/mappers';
import { DurableGameWorker } from '../durable-game-worker';

export const RED_NUMBERS = new Set([
  1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36,
]);

export const BLACK_NUMBERS = new Set([
  2, 4, 6, 8, 10, 11, 13, 15, 17, 20, 22, 24, 26, 28, 29, 31, 33, 35,
]);

export const WHEEL_ORDER = [
  0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10,
  5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26,
];

export interface RouletteBetInput {
  id?: string;
  type: string;
  numbers: number[];
  amount: string;
}

export interface RouletteWinner {
  username: string;
  userId: string;
  totalBet: string;
  totalPayout: string;
  netProfit: string;
}

export type RouletteEventListener = (event: string, data: any) => void;

export class RouletteEngine {
  private currentRound: RouletteRound;
  private currentBets: Map<string, RouletteRoundBet> = new Map();
  private userBetsMap: Map<string, string[]> = new Map(); // userId -> betId[]
  private idempotencyResults: Map<string, { fingerprint: string; response: any }> = new Map();
  private history: Array<{ number: number; color: 'red' | 'black' | 'green'; timestamp: string }> = [];
  private listeners: Set<RouletteEventListener> = new Set();
  private timer: NodeJS.Timeout | null = null;
  private initialized = false;
  private roundReady = false;
  private readonly durableWorker = new DurableGameWorker('game-roulette', () => this.initializeDurableRound(), () => {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.clearSimTimeouts();
  });
  private simBetTimeouts: NodeJS.Timeout[] = [];
  private roundCount = 420;
  private BETTING_DURATION_MS = 14000; // 14 seconds betting countdown
  private SPIN_DURATION_MS = 9500;     // 9.5 seconds wheel spinning
  private RESULT_DURATION_MS = 5500;   // 5.5 seconds celebration and result showcase
  private lastSettledWinners: RouletteWinner[] = [];

  constructor() {
    // Initialize first round
    this.currentRound = {
      id: `round-roulette-${this.roundCount}`,
      roundNumber: this.roundCount,
      status: RouletteRoundStatus.BETTING,
      bettingEndsAt: Date.now() + this.BETTING_DURATION_MS,
      spinEndsAt: null,
      winningNumber: null,
      color: null,
      totalBetsCount: 0,
      totalBetAmount: '0',
    };

  }

  // Start timers only after the database has connected and recovery has run.
  public async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    await this.durableWorker.start();
  }

  public async shutdown(): Promise<void> {
    await this.durableWorker.stop();
  }

  public subscribe(listener: RouletteEventListener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: string, data: any) {
    for (const listener of this.listeners) {
      try {
        listener(event, data);
      } catch (e) {
        // Ignore listener exceptions
      }
    }
  }

  public getNumberColor(num: number): 'red' | 'black' | 'green' {
    if (num === 0) return 'green';
    return RED_NUMBERS.has(num) ? 'red' : 'black';
  }

  public getHistory() {
    return [...this.history];
  }

  public getMultiplier(type: string): number {
    switch (type) {
      case 'straight':
        return 36; // 35 to 1 payout
      case 'split':
        return 18; // 17 to 1
      case 'street':
        return 12; // 11 to 1
      case 'corner':
        return 9;  // 8 to 1
      case 'line':
        return 6;  // 5 to 1
      default:
        return 0;
    }
  }

  private getExpectedNumbersCount(type: string): number | null {
    switch (type) {
      case 'straight':
        return 1;
      case 'split':
        return 2;
      case 'street':
        return 3;
      case 'corner':
        return 4;
      case 'line':
        return 6;
      default:
        return null;
    }
  }

  public checkBetWin(bet: { type: string; numbers: number[] }, winningNumber: number): boolean {
    const { type, numbers } = bet;

    // Number 0 only wins on straight or combination bets containing 0
    if (winningNumber === 0) {
      if (type === 'straight' && numbers.includes(0)) return true;
      if ((type === 'split' || type === 'street' || type === 'corner') && numbers.includes(0)) return true;
      return false;
    }

    switch (type) {
      case 'straight':
      case 'split':
      case 'street':
      case 'corner':
      case 'line':
        return numbers.includes(winningNumber);

      default:
        return false;
    }
  }

  // ==========================================
  // CONTINUOUS AUTOMATED ROUND LIFECYCLE
  // ==========================================

  private async persistDurableRound(status: 'WAITING' | 'RUNNING' | 'SETTLING' | 'SETTLED', bettingOpen: boolean): Promise<void> {
    await postgresStore.persistGameRound({
      id:this.currentRound.id,gameId:'game-roulette',engineKey:'ROULETTE',
      roundNumber:this.currentRound.roundNumber,status,
      state:{
        round:this.currentRound,
        bets:Array.from(this.currentBets.values()).filter((bet)=>!bet.userId.startsWith('sim-')),
        betting_open:bettingOpen,
      },
      bettingClosesAt:new Date(this.currentRound.bettingEndsAt).toISOString(),
      endsAt:this.currentRound.spinEndsAt == null ? null : new Date(this.currentRound.spinEndsAt).toISOString(),
    },this.durableWorker.id,this.durableWorker.token);
  }

  private async initializeDurableRound(): Promise<void> {
    this.history = await postgresStore.fetchRecentRouletteHistory(30);
    const latest=await postgresStore.fetchLatestGameRound('game-roulette');
    if (!latest) {
      await this.startBettingPhase();
      return;
    }
    this.roundCount=latest.roundNumber;
    const restoredRound=(latest.state as any)?.round as RouletteRound | undefined;
    if (!restoredRound) {
      throw new Error('ROULETTE_RECOVERY_MISSING_ROUND_STATE');
    }
    this.currentRound=restoredRound;
    this.currentBets.clear();
    this.userBetsMap.clear();
    const storedBets=await postgresStore.fetchDurableGameBets(latest.id);
    for (const stored of storedBets) {
      if (stored.status !== 'PENDING') continue;
      const data=stored.betData || {};
      const bet:RouletteRoundBet={
        id:stored.id,roundId:stored.roundId,userId:stored.userId,
        username:String(data.username || 'Player'),type:String(data.type || ''),
        numbers:Array.isArray(data.numbers) ? data.numbers.map(Number) : [],
        amount:stored.amount,createdAt:stored.createdAt,
      };
      this.currentBets.set(bet.id,bet);
      const ids=this.userBetsMap.get(bet.userId) || [];
      ids.push(bet.id);this.userBetsMap.set(bet.userId,ids);
    }
    this.currentRound.totalBetsCount=this.currentBets.size;
    this.currentRound.totalBetAmount=fromPaise(Array.from(this.currentBets.values())
      .reduce((sum,bet)=>sum+toPaise(bet.amount),0n));
    this.roundReady = true;

    if (latest.status === 'WAITING') {
      this.currentRound.status=RouletteRoundStatus.BETTING;
      this.emit('roulette:round_betting',{round:this.getPublicRoundState(),history:this.history.slice(0,15)});
      const remaining=Math.max(0,this.currentRound.bettingEndsAt-Date.now());
      if (remaining===0) void this.startSpinningPhase();
      else this.timer=setTimeout(()=>{void this.startSpinningPhase();},remaining);
      return;
    }
    if (latest.status === 'RUNNING' || latest.status === 'SETTLING') {
      if (this.currentRound.winningNumber == null) {
        throw new Error('ROULETTE_RECOVERY_MISSING_AUTHORITATIVE_RESULT');
      }
      await this.handleResultPhase();
      return;
    }
    await this.startBettingPhase();
  }

  private async startBettingPhase(): Promise<void> {
    this.roundCount++;
    this.currentBets.clear();
    this.userBetsMap.clear();
    this.clearSimTimeouts();
    this.roundReady = false;

    const now = Date.now();
    this.currentRound = {
      id: `round-roulette-${this.roundCount}`,
      roundNumber: this.roundCount,
      status: RouletteRoundStatus.BETTING,
      bettingEndsAt: now + this.BETTING_DURATION_MS,
      spinEndsAt: null,
      winningNumber: null,
      color: null,
      totalBetsCount: 0,
      totalBetAmount: '0',
    };

    // Do not expose or accept bets until the durable round transaction commits.
    await this.persistDurableRound('WAITING',true);
    this.roundReady = true;

    this.emit('roulette:round_betting', {
      round: this.getPublicRoundState(),
      history: this.history.slice(0, 15),
    });

    // Only funded player bets are included in live round totals and public feeds.

    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.startSpinningPhase();
    }, this.BETTING_DURATION_MS);
  }

  private clearSimTimeouts() {
    for (const t of this.simBetTimeouts) {
      clearTimeout(t);
    }
    this.simBetTimeouts = [];
  }

  private scheduleSimulatedBets() {
    const simPlayers = [
      { name: 'arjun_pro', bets: [{ type: 'straight', numbers: [7], amount: '100' }] },
      { name: 'lucky_strike', bets: [{ type: 'straight', numbers: [17], amount: '50' }, { type: 'straight', numbers: [23], amount: '20' }] },
      { name: 'vegas_king', bets: [{ type: 'straight', numbers: [0], amount: '250' }] },
      { name: 'priya_99', bets: [{ type: 'straight', numbers: [32], amount: '50' }] },
      { name: 'rahul_ace', bets: [{ type: 'straight', numbers: [14], amount: '150' }, { type: 'straight', numbers: [29], amount: '50' }] },
    ];

    const delays = [2500, 5500, 8500, 11000];
    delays.forEach((delay, idx) => {
      const timeout = setTimeout(() => {
        if (this.currentRound.status !== RouletteRoundStatus.BETTING) return;
        const player = simPlayers[idx % simPlayers.length];
        for (const b of player.bets) {
          const betId = `sim-bet-${player.name}-${Date.now()}-${Math.random().toString(36).substring(2, 5)}`;
          const roundBet: RouletteRoundBet = {
            id: betId,
            roundId: this.currentRound.id,
            userId: `sim-${player.name}`,
            username: player.name,
            type: b.type,
            numbers: b.numbers,
            amount: b.amount,
            createdAt: new Date().toISOString(),
          };
          this.currentBets.set(betId, roundBet);
          const currentTotal = toPaise(this.currentRound.totalBetAmount) + toPaise(b.amount);
          this.currentRound.totalBetAmount = fromPaise(currentTotal);
          this.currentRound.totalBetsCount = this.currentBets.size;

          this.emit('roulette:bet_placed', {
            roundId: this.currentRound.id,
            bet: {
              id: betId,
              username: player.name,
              type: b.type,
              numbers: b.numbers,
              amount: b.amount,
            },
            totalBetsCount: this.currentBets.size,
            totalBetAmount: this.currentRound.totalBetAmount,
          });
        }
      }, delay);
      this.simBetTimeouts.push(timeout);
    });
  }

  private async startSpinningPhase() {
    this.clearSimTimeouts();

    // Generate provably-fair winning number (0 - 36)
    const winningNumber = crypto.randomInt(0, 37);
    const color = this.getNumberColor(winningNumber);
    const now = Date.now();

    this.currentRound.status = RouletteRoundStatus.SPINNING;
    this.currentRound.winningNumber = winningNumber;
    this.currentRound.color = color;
    this.currentRound.spinEndsAt = now + this.SPIN_DURATION_MS;

    await this.persistDurableRound('RUNNING',false);

    this.emit('roulette:round_spinning', {
      round: this.getPublicRoundState(),
      winningNumber,
      color,
      spinDurationMs: this.SPIN_DURATION_MS,
      spinEndsAt: this.currentRound.spinEndsAt,
      totalBetsCount: this.currentRound.totalBetsCount,
      totalBetAmount: this.currentRound.totalBetAmount,
    });

    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.handleResultPhase();
    }, this.SPIN_DURATION_MS);
  }

  private async handleResultPhase() {
    this.currentRound.status = RouletteRoundStatus.RESULT;
    await this.persistDurableRound('SETTLING',false);
    let settlementsComplete = true;
    const winningNumber = this.currentRound.winningNumber ?? 0;
    const color = this.currentRound.color ?? this.getNumberColor(winningNumber);

    // Group bets by player for atomic settlements
    const userBetsGroup = new Map<string, RouletteRoundBet[]>();
    for (const bet of this.currentBets.values()) {
      const list = userBetsGroup.get(bet.userId) || [];
      list.push(bet);
      userBetsGroup.set(bet.userId, list);
    }

    const winnersSummary: RouletteWinner[] = [];

    // Authoritative settlement for each user
    for (const [userId, bets] of userBetsGroup.entries()) {
      const isSimulated = userId.startsWith('sim-');
      const username = bets[0]?.username || 'Player';

      let totalBetBigInt = 0n;
      let totalPayoutBigInt = 0n;
      let winningEscrowRefundBigInt = 0n;
      let winningPoolNetWinBigInt = 0n;
      let losingEscrowBigInt = 0n;

      for (const bet of bets) {
        const stakeBigInt = toPaise(bet.amount);
        totalBetBigInt += stakeBigInt;
        const won = this.checkBetWin(bet, winningNumber);
        const mult = this.getMultiplier(bet.type);

        if (won && mult > 0) {
          const multBigInt = BigInt(mult);
          const payoutBigInt = stakeBigInt * multBigInt;
          const profitBigInt = payoutBigInt - stakeBigInt;

          totalPayoutBigInt += payoutBigInt;
          winningEscrowRefundBigInt += stakeBigInt;
          winningPoolNetWinBigInt += profitBigInt;

          bet.won = true;
          bet.payout = fromPaise(payoutBigInt);
          bet.profit = fromPaise(profitBigInt);
        } else {
          losingEscrowBigInt += stakeBigInt;
          bet.won = false;
          bet.payout = '0';
          bet.profit = fromPaise(-stakeBigInt);
        }
      }

      // Every real bet has exactly one durable terminal transition. PostgreSQL
      // splits winning stake refunds and pool profit, or sweeps losing stakes.
      if (!isSimulated) {
        for (const bet of bets) {
          try {
            await postgresStore.settleDurableGameBet({
              id:`roulette-settlement-${bet.id}`,
              betId:bet.id,
              idempotencyKey:`ROULETTE_SETTLE:${bet.id}`,
              outcome:bet.won ? 'WON' : 'LOST',
              payout:bet.payout || '0',
              resultData:{winningNumber,color,roundNumber:this.currentRound.roundNumber},
              workerId:this.durableWorker.id,
              fencingToken:this.durableWorker.token,
            });
          } catch (err) {
            settlementsComplete = false;
            console.error('Roulette durable bet settlement failed:',err);
          }
        }
      }

      if (totalPayoutBigInt > 0n) {
        winnersSummary.push({
          username,
          userId,
          totalBet: fromPaise(totalBetBigInt),
          totalPayout: fromPaise(totalPayoutBigInt),
          netProfit: fromPaise(totalPayoutBigInt - totalBetBigInt),
        });
      }
    }

    if (!settlementsComplete) {
      await this.persistDurableRound('SETTLING',false);
      this.timer=setTimeout(()=>{void this.handleResultPhase();},2000);
      return;
    }
    await this.persistDurableRound('SETTLED',false);

    // Push winning number to history
    this.history.unshift({
      number: winningNumber,
      color,
      timestamp: new Date().toISOString(),
    });
    if (this.history.length > 30) {
      this.history.pop();
    }

    this.lastSettledWinners = winnersSummary;

    // Get current pool balance after settlement
    const poolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.ROULETTE_POOL).catch(() => null);
    const poolBalance = poolWallet ? poolWallet.balance : '0';

    this.emit('roulette:round_result', {
      round: this.getPublicRoundState(),
      winningNumber,
      color,
      isEven: winningNumber !== 0 && winningNumber % 2 === 0,
      isOdd: winningNumber !== 0 && winningNumber % 2 !== 0,
      isLow: winningNumber >= 1 && winningNumber <= 18,
      isHigh: winningNumber >= 19 && winningNumber <= 36,
      dozen: winningNumber === 0 ? null : winningNumber <= 12 ? 1 : winningNumber <= 24 ? 2 : 3,
      column: winningNumber === 0 ? null : winningNumber % 3 === 1 ? 1 : winningNumber % 3 === 2 ? 2 : 3,
      winners: winnersSummary,
      history: this.history.slice(0, 15),
      poolBalance,
    });

    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.startBettingPhase().catch((error) => {
        this.roundReady = false;
        console.error('Roulette next-round persistence failed:', error);
      });
    }, this.RESULT_DURATION_MS);
  }

  // ==========================================
  // PLAYER BET PLACEMENT IN CURRENT ROUND
  // ==========================================

  public async placeBet(params: {
    userId: string;
    username: string;
    userRole: UserRole;
    bets: RouletteBetInput[];
    idempotencyKey?: string;
  }) {
    // 1. Role validation
    if (params.userRole !== UserRole.PLAYER) {
      throw new Error('Only Player accounts can place bets on casino games');
    }

    if (!params.idempotencyKey || params.idempotencyKey.trim().length < 8 || params.idempotencyKey.length > 200) {
      throw new Error('A valid Idempotency-Key header is required for roulette bets');
    }
    const fencingToken = this.durableWorker.token;

    // 2. Round phase validation
    if (!this.roundReady || this.currentRound.status !== RouletteRoundStatus.BETTING) {
      const remainingSec = this.currentRound.spinEndsAt
        ? Math.max(1, Math.ceil((this.currentRound.spinEndsAt - Date.now()) / 1000))
        : 5;
      throw new Error(`Round in progress (Wheel is spinning). Next betting round starts in ${remainingSec}s!`);
    }

    if (!params.bets || params.bets.length === 0) {
      throw new Error('At least one bet is required');
    }

    // 3. Validate bet types, inside-bet numbers, & compute total bet amount
    let totalBetBigInt = 0n;
    const normalizedBets: RouletteBetInput[] = [];
    for (const bet of params.bets) {
      if (this.getMultiplier(bet.type) <= 0) {
        throw new Error(`Unsupported roulette bet type: ${bet.type}`);
      }
      let amt: bigint;
      try {
        amt = toPaise(bet.amount);
      } catch {
        throw new Error('Bet amount must have at most two decimal places');
      }
      if (amt <= 0n) {
        throw new Error('Each bet amount must be greater than zero');
      }

      const expectedCount = this.getExpectedNumbersCount(bet.type);
      let validatedNumbers: number[] = [];
      if (expectedCount !== null) {
        const rawNums = Array.isArray(bet.numbers) ? bet.numbers : [];
        const uniqueNums = Array.from(new Set(rawNums));
        if (
          rawNums.length !== expectedCount ||
          uniqueNums.length !== expectedCount ||
          uniqueNums.some((n) => !Number.isInteger(n) || n < 0 || n > 36) ||
          (bet.type === 'line' && uniqueNums.includes(0))
        ) {
          throw new Error(`Invalid numbers selection for ${bet.type} bet`);
        }
        validatedNumbers = uniqueNums;
      }

      normalizedBets.push({
        id: bet.id,
        type: bet.type,
        numbers: validatedNumbers,
        amount: fromPaise(amt),
      });
      totalBetBigInt += amt;
    }

    const requestKey = params.idempotencyKey;
    const requestFingerprint = crypto.createHash('sha256').update(JSON.stringify(normalizedBets.map((bet) => ({
      type: bet.type, numbers: bet.numbers, amount: bet.amount,
    })))).digest('hex');
    const cachedRequest = this.idempotencyResults.get(requestKey);
    if (cachedRequest) {
      if (cachedRequest.fingerprint !== requestFingerprint) {
        throw new Error('ROULETTE_IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD');
      }
      return cachedRequest.response;
    }

    const minBet = 1000n;
    const maxBet = 25000000n;
    if (totalBetBigInt < minBet) {
      throw new Error(`Minimum total bet is ${fromPaise(minBet)} tokens`);
    }
    const existingUserIds = this.userBetsMap.get(params.userId) || [];
    const existingUserTotal = existingUserIds.reduce((sum, id) => {
      const existing = this.currentBets.get(id);
      return existing ? sum + toPaise(existing.amount) : sum;
    }, 0n);
    if (existingUserTotal + totalBetBigInt > maxBet) {
      throw new Error(`Maximum total bet per round is ${fromPaise(maxBet)} tokens`);
    }

    // 4. Pool solvency check (worst-case net profit across all 37 pockets for real player bets)
    const poolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.ROULETTE_POOL);
    if (!poolWallet) {
      throw new Error('European Roulette Game Pool is unavailable');
    }
    const poolBalanceBigInt = toPaise(poolWallet.balance);
    const existingRealBets = Array.from(this.currentBets.values()).filter((b) => !b.userId.startsWith('sim-'));
    let maxNetLiability = 0n;
    for (let n = 0; n <= 36; n++) {
      let outcomeNetProfit = 0n;
      for (const b of existingRealBets) {
        if (this.checkBetWin(b, n)) {
          outcomeNetProfit += toPaise(b.amount) * BigInt(this.getMultiplier(b.type) - 1);
        }
      }
      for (const b of normalizedBets) {
        if (this.checkBetWin(b, n)) {
          outcomeNetProfit += toPaise(b.amount) * BigInt(this.getMultiplier(b.type) - 1);
        }
      }
      if (outcomeNetProfit > maxNetLiability) {
        maxNetLiability = outcomeNetProfit;
      }
    }
    if (poolBalanceBigInt < maxNetLiability) {
      throw new Error('Roulette Game Pool liquidity is currently low. Please contact Admin.');
    }

    // 5. Player balance check
    const playerWallet = await backendWalletService.getWalletByUserId(params.userId, params.userRole);
    if (!playerWallet) {
      throw new Error('Player wallet not found');
    }
    const playerBalance = toPaise(playerWallet.balance);
    if (playerBalance < totalBetBigInt) {
      throw new Error(`Insufficient balance: available ${fromPaise(playerBalance)}, required ${fromPaise(totalBetBigInt)}`);
    }

    // 6. Persist the round and atomically place every selection with its wallet debit.
    const requestHash = crypto.createHash('sha256').update(requestKey).digest('hex');
    await this.persistDurableRound('WAITING',true);
    const durableInputs = normalizedBets.map((bet, index) => {
      const id = `roulette-bet-${requestHash.slice(0, 32)}-${index}`;
      return {
        id, gameId: 'game-roulette', roundId: this.currentRound.id, userId: params.userId,
        sourceWalletId: playerWallet.id, escrowWalletId: SYSTEM_WALLETS.BET_ESCROW,
        amount: bet.amount, idempotencyKey: `ROULETTE:${requestHash}:${index}`,
        betData: { type: bet.type, numbers: bet.numbers, username: params.username, requestFingerprint, requestBetCount: normalizedBets.length },
        workerId: this.durableWorker.id, fencingToken,
      };
    });
    const durableResults = await postgresStore.placeDurableGameBets(durableInputs);

    // The atomic RPC is the financial source of truth. Keep the legacy read cache
    // used by /wallet/my-wallet and /auth/me in sync with the committed balances.
    const lastDurableResult = durableResults[durableResults.length - 1];
    if (lastDurableResult?.source_wallet) {
      db.syncWalletSnapshot(mapWalletRow(lastDurableResult.source_wallet));
    } else {
      await db.refreshWalletById(playerWallet.id);
    }
    if (lastDurableResult?.escrow_wallet) {
      db.syncWalletSnapshot(mapWalletRow(lastDurableResult.escrow_wallet));
    } else {
      await db.refreshWalletById(SYSTEM_WALLETS.BET_ESCROW);
    }

    // 7. Store placed bets in current round
    const userBetIds: string[] = this.userBetsMap.get(params.userId) || [];
    const addedBets: RouletteRoundBet[] = [];

    for (const b of normalizedBets) {
      const betId = durableInputs[addedBets.length].id;
      const roundBet: RouletteRoundBet = {
        id: betId,
        roundId: this.currentRound.id,
        userId: params.userId,
        username: params.username,
        type: b.type,
        numbers: b.numbers,
        amount: b.amount,
        createdAt: new Date().toISOString(),
      };
      this.currentBets.set(betId, roundBet);
      userBetIds.push(betId);
      addedBets.push(roundBet);
    }
    this.userBetsMap.set(params.userId, userBetIds);

    // Update round totals
    const currentRoundTotal = toPaise(this.currentRound.totalBetAmount) + totalBetBigInt;
    this.currentRound.totalBetAmount = fromPaise(currentRoundTotal);
    this.currentRound.totalBetsCount = this.currentBets.size;
    // Durable game_bets rows are authoritative; recovery rebuilds these totals.

    // Broadcast bet placement to all connected multiplayer clients
    this.emit('roulette:bet_placed', {
      roundId: this.currentRound.id,
      username: params.username,
      totalAmount: fromPaise(totalBetBigInt),
      betCount: params.bets.length,
      totalBetsCount: this.currentBets.size,
      totalBetAmount: this.currentRound.totalBetAmount,
    });

    const updatedWallet = await backendWalletService.getWalletByUserId(params.userId, params.userRole);

    const response = {
      success: true,
      roundId: this.currentRound.id,
      roundNumber: this.currentRound.roundNumber,
      betCount: addedBets.length,
      totalBet: fromPaise(totalBetBigInt),
      remainingBalance: updatedWallet ? updatedWallet.balance : fromPaise(playerBalance - totalBetBigInt),
      bets: addedBets,
    };

    {
      this.idempotencyResults.set(params.idempotencyKey, { fingerprint: requestFingerprint, response });
      if (this.idempotencyResults.size > 500) {
        const oldest = this.idempotencyResults.keys().next().value;
        if (oldest) this.idempotencyResults.delete(oldest);
      }
    }

    return response;
  }

  // ==========================================
  // PUBLIC STATE RETRIEVAL
  // ==========================================

  public isAvailable(): boolean {
    return this.roundReady;
  }

  public getPublicRoundState() {
    return {
      id: this.currentRound.id,
      roundNumber: this.currentRound.roundNumber,
      status: this.currentRound.status,
      bettingEndsAt: this.currentRound.bettingEndsAt,
      spinEndsAt: this.currentRound.spinEndsAt,
      winningNumber:
        this.currentRound.status === RouletteRoundStatus.BETTING
          ? null
          : this.currentRound.winningNumber,
      color:
        this.currentRound.status === RouletteRoundStatus.BETTING
          ? null
          : this.currentRound.color,
      totalBetsCount: this.currentRound.totalBetsCount,
      totalBetAmount: this.currentRound.totalBetAmount,
      recentWinners: this.lastSettledWinners.slice(0, 5),
    };
  }

  public getCurrentRoundBets(userId?: string) {
    if (!userId) {
      // Return public recent bets (last 20)
      return Array.from(this.currentBets.values())
        .slice(-20)
        .map((b) => ({
          id: b.id,
          username: b.username,
          type: b.type,
          numbers: b.numbers,
          amount: b.amount,
        }));
    }

    // Return specific user's bets for this round
    const betIds = this.userBetsMap.get(userId) || [];
    return betIds.map((id) => this.currentBets.get(id)).filter(Boolean) as RouletteRoundBet[];
  }
}

export const rouletteEngine = new RouletteEngine();
