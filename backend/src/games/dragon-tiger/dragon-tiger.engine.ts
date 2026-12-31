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
import { toPaise, fromPaise, multiplyRupees, subtractRupees } from '../../../../shared/src/utils/money';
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
  private roundReady = false;
  private readonly durableWorker = new DurableGameWorker('game-dragon-tiger', () => this.initializeDurableRound(), () => {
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

  public async shutdown(): Promise<void> {
    await this.durableWorker.stop();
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

  private async persistDurableRound(status:'WAITING'|'RUNNING'|'SETTLING'|'SETTLED',bettingOpen:boolean):Promise<void> {
    await postgresStore.persistGameRound({
      id:this.currentRound.id,gameId:'game-dragon-tiger',engineKey:'DRAGON_TIGER',
      roundNumber:this.currentRound.roundNumber,status,
      state:{
        round:this.currentRound,dragonCard:this.dragonCard,tigerCard:this.tigerCard,roundWinner:this.roundWinner,
        bets:Array.from(this.currentBets.values()).filter((bet)=>!bet.userId.startsWith('sim-')),
        betting_open:bettingOpen,
      },
      bettingClosesAt:new Date(this.currentRound.bettingEndsAt).toISOString(),
    },this.durableWorker.id,this.durableWorker.token);
  }

  private async initializeDurableRound():Promise<void> {
    const latest=await postgresStore.fetchLatestGameRound('game-dragon-tiger');
    if(!latest){await this.startBettingPhase();return;}
    this.roundCount=latest.roundNumber;
    const state=latest.state as any;
    const restoredRound=state?.round as DragonTigerRound | undefined;
    if(!restoredRound){await this.startBettingPhase();return;}
    this.currentRound=restoredRound;
    this.dragonCard=state.dragonCard || restoredRound.dragonCard || null;
    this.tigerCard=state.tigerCard || restoredRound.tigerCard || null;
    this.roundWinner=state.roundWinner || restoredRound.winner || null;
    this.currentBets.clear();this.userBetsMap.clear();
    const storedBets=await postgresStore.fetchDurableGameBets(latest.id);
    for(const stored of storedBets){
      if(stored.status!=='PENDING') continue;
      const data=stored.betData || {};
      const bet:DragonTigerRoundBet={
        id:stored.id,roundId:stored.roundId,userId:stored.userId,
        username:String(data.username || 'Player'),type:String(data.type || 'dragon').toLowerCase() as 'dragon' | 'tie' | 'tiger',
        amount:stored.amount,createdAt:stored.createdAt,
      };
      this.currentBets.set(bet.id,bet);
      const ids=this.userBetsMap.get(bet.userId)||[];ids.push(bet.id);this.userBetsMap.set(bet.userId,ids);
    }
    this.currentRound.totalBetsCount=this.currentBets.size;
    this.currentRound.totalBetAmount=fromPaise(Array.from(this.currentBets.values()).reduce((sum,bet)=>sum+toPaise(bet.amount),0n));
    this.currentRound.dragonBetAmount='0';this.currentRound.tigerBetAmount='0';this.currentRound.tieBetAmount='0';
    for(const bet of this.currentBets.values()){
      const key: 'dragonBetAmount' | 'tigerBetAmount' | 'tieBetAmount' = bet.type==='dragon'?'dragonBetAmount':bet.type==='tiger'?'tigerBetAmount':'tieBetAmount';
      this.currentRound[key]=fromPaise(toPaise(this.currentRound[key])+toPaise(bet.amount));
    }
    if(latest.status==='WAITING'){
      this.roundReady = true;
      this.currentRound.status=DragonTigerRoundStatus.BETTING;
      this.emit('dragon_tiger:round_betting',{round:this.getPublicRoundState(),history:this.getHistory()});
      const remaining=Math.max(0,this.currentRound.bettingEndsAt-Date.now());
      if(remaining===0) void this.startRevealingPhase();
      else this.timer=setTimeout(()=>{void this.startRevealingPhase();},remaining);
      return;
    }
    if(latest.status==='RUNNING'||latest.status==='SETTLING'){
      if(!this.dragonCard||!this.tigerCard||!this.roundWinner) throw new Error('DRAGON_TIGER_RECOVERY_MISSING_RESULT');
      await this.startResultPhase();
      return;
    }
    await this.startBettingPhase();
  }

  // --- 1. BETTING PHASE ---
  private async startBettingPhase(): Promise<void> {
    this.roundReady = false;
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

    await this.persistDurableRound('WAITING',true);
    this.roundReady = true;

    this.emit('dragon_tiger:round_betting', {
      round: this.getPublicRoundState(),
      history: this.getHistory(),
    });

    // Schedule transition to REVEALING
    this.timer = setTimeout(() => {
      void this.startRevealingPhase();
    }, this.BETTING_DURATION_MS);
  }

  // --- 2. REVEALING PHASE ---
  private async startRevealingPhase() {
    if (this.timer) clearTimeout(this.timer);

    this.roundReady = false;
    this.currentRound.status = DragonTigerRoundStatus.REVEALING;
    this.currentRound.dragonCard = this.dragonCard;
    this.currentRound.tigerCard = this.tigerCard;

    await this.persistDurableRound('RUNNING',false);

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
    await this.persistDurableRound('SETTLING',false);
    let settlementsComplete = true;

    const winners: any[] = [];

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
        bet.payout = multiplyRupees(bet.amount, BigInt(Math.round(multiplier)));
        bet.profit = subtractRupees(bet.payout, bet.amount);

        winners.push({
          username: bet.username,
          userId: bet.userId,
          type: bet.type,
          amount: bet.amount,
          payout: bet.payout,
        });

      } else {
        bet.payout = '0';
        bet.profit = `-${bet.amount}`;
      }

      if (!bet.userId.startsWith('sim-')) {
        try {
          await postgresStore.settleDurableGameBet({
            id:`dragon-tiger-settlement-${bet.id}`,betId:bet.id,
            idempotencyKey:`DRAGON_TIGER_SETTLE:${bet.id}`,
            outcome:won ? 'WON' : 'LOST',payout:bet.payout || '0',
            resultData:{winner:this.roundWinner,dragonCard:this.dragonCard,tigerCard:this.tigerCard,roundNumber:this.currentRound.roundNumber},
            workerId:this.durableWorker.id,fencingToken:this.durableWorker.token,
          });
        } catch (err) {
          settlementsComplete = false;
          console.error('Dragon Tiger durable bet settlement failed:',err);
        }
      }
    }

    if(!settlementsComplete){
      await this.persistDurableRound('SETTLING',false);
      this.timer=setTimeout(()=>{void this.startResultPhase();},2000);
      return;
    }
    await this.persistDurableRound('SETTLED',false);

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
      void this.startBettingPhase().catch((error)=>{this.roundReady=false;console.error('Dragon Tiger next-round persistence failed:',error);});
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

    if (!this.roundReady || this.currentRound.status !== DragonTigerRoundStatus.BETTING) {
      throw new Error('Betting is closed for this round. Please wait for the next round.');
    }

    const userWallet = await backendWalletService.getWalletByUserId(params.userId, params.userRole);
    if (!userWallet) throw new Error('User wallet not found');

    let totalRequested = 0n;
    if (params.userRole !== UserRole.PLAYER) throw new Error('PLAYER_ROLE_REQUIRED');
    if (!Array.isArray(params.bets) || params.bets.length < 1 || params.bets.length > 20) throw new Error('INVALID_BET_COUNT');
    for (const b of params.bets) {
      if (!['dragon', 'tiger', 'tie'].includes(String(b.type).toLowerCase())) throw new Error('UNSUPPORTED_DRAGON_TIGER_MARKET');
      let amt: bigint;
      try { amt = toPaise(String(b.amount)); } catch { throw new Error('INVALID_BET_AMOUNT'); }
      if (amt < 1000n || amt > 10000000n) throw new Error('BET_OUT_OF_RANGE');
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
      if (t === 'dragon') payoutByOutcome.dragon += toPaise(b.amount) * 2n;
      else if (t === 'tiger') payoutByOutcome.tiger += toPaise(b.amount) * 2n;
      else if (t === 'tie') payoutByOutcome.tie += toPaise(b.amount) * 9n;
    }
    for (const b of params.bets) {
      const t = String(b.type).toLowerCase() as 'dragon' | 'tiger' | 'tie';
      if (t === 'dragon') payoutByOutcome.dragon += toPaise(String(b.amount)) * 2n;
      else if (t === 'tiger') payoutByOutcome.tiger += toPaise(String(b.amount)) * 2n;
      else if (t === 'tie') payoutByOutcome.tie += toPaise(String(b.amount)) * 9n;
    }
    const maxPayout = [payoutByOutcome.dragon, payoutByOutcome.tiger, payoutByOutcome.tie].reduce(
      (max, v) => (v > max ? v : max),
      0n
    );
    if (toPaise(poolWallet.balance) + totalRequested < maxPayout) {
      throw new Error('Dragon Tiger Game Pool liquidity is currently low. Please contact Admin.');
    }

    if (toPaise(userWallet.balance) < totalRequested) {
      throw new Error('Insufficient wallet balance to place bets');
    }

    // Persist round and every selected outcome in the same database transaction as stake locks.
    const requestKey = params.idempotencyKey || crypto.randomUUID();
    const requestHash = crypto.createHash('sha256').update(requestKey).digest('hex');
    const durableInputs = params.bets.map((bet,index)=>{
      const market=String(bet.type).toLowerCase();
      const id=`dt-bet-${requestHash.slice(0,32)}-${index}`;
      return {
        id,gameId:'game-dragon-tiger',roundId:this.currentRound.id,userId:params.userId,
        sourceWalletId:userWallet.id,escrowWalletId:SYSTEM_WALLETS.DRAGON_TIGER_POOL,
        amount:fromPaise(toPaise(String(bet.amount))),idempotencyKey:`DRAGON_TIGER:${requestHash}:${index}`,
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
        amount: fromPaise(toPaise(String(b.amount))),
        createdAt: new Date().toISOString(),
      };

      this.currentBets.set(betId, roundBet);
      createdBets.push(roundBet);

      this.currentRound.totalBetsCount++;
      this.currentRound.totalBetAmount = fromPaise(
        toPaise(this.currentRound.totalBetAmount) + toPaise(String(b.amount))
      );

      if (b.type === 'dragon') {
        this.currentRound.dragonBetAmount = fromPaise(
          toPaise(this.currentRound.dragonBetAmount) + toPaise(String(b.amount))
        );
      } else if (b.type === 'tiger') {
        this.currentRound.tigerBetAmount = fromPaise(
          toPaise(this.currentRound.tigerBetAmount) + toPaise(String(b.amount))
        );
      } else if (b.type === 'tie') {
        this.currentRound.tieBetAmount = fromPaise(
          toPaise(this.currentRound.tieBetAmount) + toPaise(String(b.amount))
        );
      }

      const existing = this.userBetsMap.get(params.userId) || [];
      existing.push(betId);
      this.userBetsMap.set(params.userId, existing);
    }

    // The atomic game_bets rows are the durable bet source of truth. Recovery
    // rebuilds round totals from those rows, so a second round snapshot write is unnecessary.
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
