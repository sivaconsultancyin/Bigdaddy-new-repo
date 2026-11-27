import crypto from 'crypto';
import {
  TransactionType,
  UserRole,
  DragonTigerRoundStatus,
  DragonTigerRound,
  DragonTigerRoundBet,
  DragonTigerHistoryItem,
} from '../../../../shared/src/types';
import { SYSTEM_WALLETS } from '../../../../shared/src/constants';
import { backendWalletService } from '../../services/wallet.service';
import { postgresStore } from '../../db/postgres';
import { DurableGameWorker } from '../durable-game-worker';
import {
  Card,
  createDeck,
  shuffleDeck,
} from '../../../../shared/src/utils/cards';

export interface DragonTigerBetInput {
  type: 'dragon' | 'tiger' | 'tie';
  amount: string;
}

export type DragonTigerEventListener = (event: string, data: any) => void;

export class DragonTigerEngine {
  private currentRound: DragonTigerRound;
  private currentBets: Map<string, DragonTigerRoundBet> = new Map();
  private userBetsMap: Map<string, string[]> = new Map();
  private idempotencyResults: Map<string, any> = new Map();
  private history: DragonTigerHistoryItem[] = [];
  private listeners: Set<DragonTigerEventListener> = new Set();
  private timer: NodeJS.Timeout | null = null;
  private initialized = false;
  private readonly durableWorker = new DurableGameWorker('game-dragon-tiger', () => this.startBettingPhase(), () => {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  });
  private roundCount = 0;

  private BETTING_DURATION_MS = 12000;  // 12 seconds betting phase
  private REVEAL_DURATION_MS = 6000;   // 6.0 seconds slow deal & suspenseful staggered card reveal
  private RESULT_DURATION_MS = 5500;   // 5.5 seconds celebration & roadmap display

  private dragonCard: Card | null = null;
  private tigerCard: Card | null = null;
  private roundWinner: 'dragon' | 'tiger' | 'tie' | null = null;

  constructor() {
    // History starts empty; never display fabricated rounds or community activity.

    this.currentRound = {
      id: `round-dt-${this.roundCount}`,
      roundNumber: this.roundCount,
      status: DragonTigerRoundStatus.BETTING,
      bettingEndsAt: Date.now() + this.BETTING_DURATION_MS,
      dragonCard: null,
      tigerCard: null,
      winner: null,
      totalBetsCount: 0,
      totalBetAmount: '0',
      dragonBetAmount: '0',
      tigerBetAmount: '0',
      tieBetAmount: '0',
    };

  }

  // Start timers only after the database has connected and recovery has run.
  public async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    await this.durableWorker.start();
  }

  public subscribe(listener: DragonTigerEventListener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: string, data: any) {
    for (const listener of this.listeners) {
      try {
        listener(event, data);
      } catch (e) {
        // Ignore listener errors
      }
    }
  }

  public getPublicRoundState(): DragonTigerRound {
    return { ...this.currentRound };
  }

  public getCurrentRoundBets(): DragonTigerRoundBet[] {
    return Array.from(this.currentBets.values());
  }

  public getHistory(): DragonTigerHistoryItem[] {
    return [...this.history];
  }

  // --- 1. BETTING PHASE ---
  private startBettingPhase() {
    if (this.timer) clearTimeout(this.timer);

    this.roundCount++;
    this.currentBets.clear();
    this.userBetsMap.clear();

    // Deal 2 fresh random cards (Dragon and Tiger) from shuffled deck
    const deck = shuffleDeck(createDeck());
    this.dragonCard = deck[0];
    this.tigerCard = deck[1];

    // Evaluate winner
    // In Dragon Tiger:
    // Rank 14 is Ace (in standard cards A=14, but in Dragon Tiger A is lowest = 1).
    // Let's normalize Ace rank to 1:
    const dVal = this.dragonCard.rank === 14 ? 1 : this.dragonCard.rank;
    const tVal = this.tigerCard.rank === 14 ? 1 : this.tigerCard.rank;

    if (dVal > tVal) {
      this.roundWinner = 'dragon';
    } else if (tVal > dVal) {
      this.roundWinner = 'tiger';
    } else {
      this.roundWinner = 'tie';
    }

    this.currentRound = {
      id: `round-dt-${this.roundCount}`,
      roundNumber: this.roundCount,
      status: DragonTigerRoundStatus.BETTING,
      bettingEndsAt: Date.now() + this.BETTING_DURATION_MS,
      dragonCard: null, // Hidden until reveal
      tigerCard: null,
      winner: null,
      totalBetsCount: 0,
      totalBetAmount: '0',
      dragonBetAmount: '0',
      tigerBetAmount: '0',
      tieBetAmount: '0',
    };

    this.emit('dragon_tiger:round_betting', {
      round: this.getPublicRoundState(),
      history: this.getHistory(),
    });

    // Schedule transition to REVEALING
    this.timer = setTimeout(() => {
      this.startRevealingPhase();
    }, this.BETTING_DURATION_MS);
  }

  // --- 2. REVEALING PHASE ---
  private startRevealingPhase() {
    if (this.timer) clearTimeout(this.timer);

    this.currentRound.status = DragonTigerRoundStatus.REVEALING;
    this.currentRound.dragonCard = this.dragonCard;
    this.currentRound.tigerCard = this.tigerCard;

    this.emit('dragon_tiger:round_revealing', {
      round: this.getPublicRoundState(),
      dragonCard: this.dragonCard,
      tigerCard: this.tigerCard,
    });

    // Pause for 3D flip card animations and clash suspense
    this.timer = setTimeout(() => {
      void this.startResultPhase();
    }, this.REVEAL_DURATION_MS);
  }

  // --- 3. RESULT & SETTLEMENT PHASE ---
  private async startResultPhase() {
    if (this.timer) clearTimeout(this.timer);

    this.currentRound.status = DragonTigerRoundStatus.RESULT;
    this.currentRound.winner = this.roundWinner;

    const winners: any[] = [];
    const poolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.DRAGON_TIGER_POOL).catch(() => null);

    for (const bet of this.currentBets.values()) {
      let won = false;
      let multiplier = 0;

      // 1. Dragon Bet (1:1 payout)
      if (bet.type === 'dragon' && this.roundWinner === 'dragon') {
        won = true;
        multiplier = 2.0;
      }
      // 2. Tiger Bet (1:1 payout)
      else if (bet.type === 'tiger' && this.roundWinner === 'tiger') {
        won = true;
        multiplier = 2.0;
      }
      // Tie is determined only by equal card rank; suit never creates a separate market.
      else if (bet.type === 'tie' && this.roundWinner === 'tie') {
        won = true;
        multiplier = 9.0;
      }

      bet.won = won;

      if (won) {
        const betAmountNum = parseInt(bet.amount, 10);
        const payoutNum = Math.floor(betAmountNum * multiplier);
        const profitNum = payoutNum - betAmountNum;
        bet.payout = payoutNum.toString();
        bet.profit = profitNum.toString();

        winners.push({
          username: bet.username,
          userId: bet.userId,
          type: bet.type,
          amount: bet.amount,
          payout: bet.payout,
        });

        // Atomic payout from DRAGON_TIGER_POOL to human player wallet
        if (!bet.userId.startsWith('sim-')) {
          const userWallet = await backendWalletService.getWalletByUserId(bet.userId, UserRole.PLAYER).catch(() => null);
          if (userWallet && poolWallet) {
            try {
              await backendWalletService.executeTransfer({
                sourceWalletId: SYSTEM_WALLETS.DRAGON_TIGER_POOL,
                targetWalletId: userWallet.id,
                amount: payoutNum.toString(),
                type: TransactionType.BET_WIN_PAYOUT,
                idempotencyKey: `dt-win-${this.currentRound.id}-${bet.id}`,
                description: `Dragon Tiger Win - Round #${this.currentRound.roundNumber} on ${bet.type.toUpperCase()}`,
                metadata: { roundNumber: this.currentRound.roundNumber, betType: bet.type, multiplier },
              });
            } catch (err: any) {
              console.error('Dragon Tiger win transfer error:', err);
            }
          }
        }
      } else {
        bet.payout = '0';
        bet.profit = `-${bet.amount}`;
      }
    }

    // Add to History
    this.history.unshift({
      roundNumber: this.currentRound.roundNumber,
      dragonCard: this.dragonCard!,
      tigerCard: this.tigerCard!,
      winner: this.roundWinner!,
      timestamp: new Date().toISOString(),
    });
    if (this.history.length > 20) this.history.pop();

    const updatedPoolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.DRAGON_TIGER_POOL).catch(() => null);

    this.emit('dragon_tiger:round_result', {
      round: this.getPublicRoundState(),
      winners,
      history: this.getHistory(),
      poolBalance: updatedPoolWallet ? updatedPoolWallet.balance : '0',
    });

    // Schedule transition to next round
    this.timer = setTimeout(() => {
      this.startBettingPhase();
    }, this.RESULT_DURATION_MS);
  }

  // --- 4. PLAYER BET PLACEMENT ---
  public async placeBet(params: {
    userId: string;
    username: string;
    userRole: UserRole;
    bets: DragonTigerBetInput[];
    idempotencyKey?: string;
  }) {
    if (params.idempotencyKey && this.idempotencyResults.has(params.idempotencyKey)) {
      return this.idempotencyResults.get(params.idempotencyKey);
    }
    const fencingToken = this.durableWorker.token;

    if (this.currentRound.status !== DragonTigerRoundStatus.BETTING) {
      throw new Error('Betting is closed for this round. Please wait for the next round.');
    }

    const userWallet = await backendWalletService.getWalletByUserId(params.userId, params.userRole);
    if (!userWallet) throw new Error('User wallet not found');

    let totalRequested = 0n;
    if (params.userRole !== UserRole.PLAYER) throw new Error('PLAYER_ROLE_REQUIRED');
    if (!Array.isArray(params.bets) || params.bets.length < 1 || params.bets.length > 20) throw new Error('INVALID_BET_COUNT');
    for (const b of params.bets) {
      if (!['dragon', 'tiger', 'tie'].includes(String(b.type).toLowerCase())) throw new Error('UNSUPPORTED_DRAGON_TIGER_MARKET');
      if (!/^\d+$/.test(b.amount)) throw new Error('INVALID_BET_AMOUNT');
      const amt = BigInt(b.amount);
      if (amt < 10n || amt > 100000n) throw new Error('BET_OUT_OF_RANGE');
      totalRequested += amt;
    }

    const poolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.DRAGON_TIGER_POOL);
    if (!poolWallet) {
      throw new Error('Dragon Tiger Game Pool is unavailable');
    }

    // Worst-case payout across dragon / tiger / tie
    const existingRealBets = Array.from(this.currentBets.values()).filter((b) => !b.userId.startsWith('sim-'));
    const payoutByOutcome: Record<'dragon' | 'tiger' | 'tie', bigint> = { dragon: 0n, tiger: 0n, tie: 0n };
    for (const b of existingRealBets) {
      const t = String(b.type).toLowerCase() as 'dragon' | 'tiger' | 'tie';
      if (t === 'dragon') payoutByOutcome.dragon += BigInt(b.amount) * 2n;
      else if (t === 'tiger') payoutByOutcome.tiger += BigInt(b.amount) * 2n;
      else if (t === 'tie') payoutByOutcome.tie += BigInt(b.amount) * 9n;
    }
    for (const b of params.bets) {
      const t = String(b.type).toLowerCase() as 'dragon' | 'tiger' | 'tie';
      if (t === 'dragon') payoutByOutcome.dragon += BigInt(b.amount) * 2n;
      else if (t === 'tiger') payoutByOutcome.tiger += BigInt(b.amount) * 2n;
      else if (t === 'tie') payoutByOutcome.tie += BigInt(b.amount) * 9n;
    }
    const maxPayout = [payoutByOutcome.dragon, payoutByOutcome.tiger, payoutByOutcome.tie].reduce(
      (max, v) => (v > max ? v : max),
      0n
    );
    if (BigInt(poolWallet.balance) + totalRequested < maxPayout) {
      throw new Error('Dragon Tiger Game Pool liquidity is currently low. Please contact Admin.');
    }

    if (BigInt(userWallet.balance) < totalRequested) {
      throw new Error('Insufficient wallet balance to place bets');
    }

    // Persist round and every selected outcome in the same database transaction as stake locks.
    const requestKey = params.idempotencyKey || crypto.randomUUID();
    await postgresStore.persistGameRound({
      id:this.currentRound.id,gameId:'game-dragon-tiger',engineKey:'DRAGON_TIGER',roundNumber:this.currentRound.roundNumber,
      status:'WAITING',state:{round:this.currentRound,betting_open:true},
      bettingClosesAt:new Date(this.currentRound.bettingEndsAt).toISOString(),
    });
    const durableInputs = params.bets.map((bet,index)=>{
      const market=String(bet.type).toLowerCase();
      const id=`dt-bet-${crypto.createHash('sha256').update(`DRAGON_TIGER:${requestKey}:${index}`).digest('hex').slice(0,32)}`;
      return {
        id,gameId:'game-dragon-tiger',roundId:this.currentRound.id,userId:params.userId,
        sourceWalletId:userWallet.id,escrowWalletId:SYSTEM_WALLETS.DRAGON_TIGER_POOL,
        amount:String(bet.amount),idempotencyKey:`DRAGON_TIGER:${requestKey}:${index}`,
        betData:{type:market,username:params.username},workerId:this.durableWorker.id,fencingToken,
      };
    });
    await postgresStore.placeDurableGameBets(durableInputs);

    const createdBets: DragonTigerRoundBet[] = [];
    for (const b of params.bets) {
      const betId = durableInputs[createdBets.length].id;
      const roundBet: DragonTigerRoundBet = {
        id: betId,
        roundId: this.currentRound.id,
        userId: params.userId,
        username: params.username,
        type: b.type,
        amount: b.amount,
        createdAt: new Date().toISOString(),
      };

      this.currentBets.set(betId, roundBet);
      createdBets.push(roundBet);

      this.currentRound.totalBetsCount++;
      this.currentRound.totalBetAmount = (
        BigInt(this.currentRound.totalBetAmount) + BigInt(b.amount)
      ).toString();

      if (b.type === 'dragon') {
        this.currentRound.dragonBetAmount = (
          BigInt(this.currentRound.dragonBetAmount) + BigInt(b.amount)
        ).toString();
      } else if (b.type === 'tiger') {
        this.currentRound.tigerBetAmount = (
          BigInt(this.currentRound.tigerBetAmount) + BigInt(b.amount)
        ).toString();
      } else if (b.type === 'tie') {
        this.currentRound.tieBetAmount = (
          BigInt(this.currentRound.tieBetAmount) + BigInt(b.amount)
        ).toString();
      }

      const existing = this.userBetsMap.get(params.userId) || [];
      existing.push(betId);
      this.userBetsMap.set(params.userId, existing);
    }

    this.emit('dragon_tiger:bet_placed', {
      roundId: this.currentRound.id,
      bets: createdBets,
      round: this.getPublicRoundState(),
    });

    const updatedWallet = await backendWalletService.getWalletByUserId(params.userId, params.userRole);

    const response = {
      success: true,
      roundId: this.currentRound.id,
      placedBets: createdBets,
      updatedBalance: updatedWallet?.balance,
    };

    if (params.idempotencyKey) {
      this.idempotencyResults.set(params.idempotencyKey, response);
      if (this.idempotencyResults.size > 500) {
        const oldest = this.idempotencyResults.keys().next().value;
        if (oldest) this.idempotencyResults.delete(oldest);
      }
    }

    return response;
  }

}

export const dragonTigerEngine = new DragonTigerEngine();
