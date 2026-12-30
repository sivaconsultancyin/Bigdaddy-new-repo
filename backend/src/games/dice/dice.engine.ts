import crypto from 'crypto';
import {
  TransactionType,
  UserRole,
  DiceRoundStatus,
  DiceRound,
  DiceRoundBet,
  DiceHistoryItem,
} from '../../../../shared/src/types';
import { SYSTEM_WALLETS } from '../../../../shared/src/constants';
import { backendWalletService } from '../../services/wallet.service';
import { postgresStore } from '../../db/postgres';
import { DurableGameWorker } from '../durable-game-worker';
import { toPaise, fromPaise, multiplyRupees, subtractRupees } from '../../../../shared/src/utils/money';

export interface DiceBetInput {
  type: string; // '1'..'10' | 'small' | 'big' | 'even' | 'odd'
  amount: string;
}

export type DiceEventListener = (event: string, data: any) => void;

export class DiceEngine {
  private currentRound: DiceRound;
  private currentBets: Map<string, DiceRoundBet> = new Map();
  private userBetsMap: Map<string, string[]> = new Map();
  private idempotencyResults: Map<string, any> = new Map();
  private history: DiceHistoryItem[] = [];
  private listeners: Set<DiceEventListener> = new Set();
  private timer: NodeJS.Timeout | null = null;
  private initialized = false;
  private roundReady = false;
  private readonly durableWorker = new DurableGameWorker('game-dice', () => this.initializeDurableRound(), () => {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  });
  private roundCount = 601;

  private BETTING_DURATION_MS = 14000; // 14 seconds betting phase
  private ROLLING_DURATION_MS = 4500;  // 4.5 seconds rolling phase
  private RESULT_DURATION_MS = 5000;   // 5.0 seconds celebration & settlement

  private serverSeed: string = '';
  private serverSeedHash: string = '';
  private winningNumber: number | null = null;

  constructor() {
    // Seed initial realistic 1 to 10 history (newest first)
    const seed = [4, 1, 9, 5, 8, 6, 2, 10, 3, 7];
    this.history = seed.map((num, idx) => ({
      roundNumber: this.roundCount - 1 - idx,
      rolledNumber: num,
      timestamp: new Date(Date.now() - (idx + 1) * 30000).toISOString(),
    }));

    this.currentRound = {
      id: `round-dice-${this.roundCount}`,
      roundNumber: this.roundCount,
      status: DiceRoundStatus.BETTING,
      bettingEndsAt: Date.now() + this.BETTING_DURATION_MS,
      rolledNumber: null,
      totalBetsCount: 0,
      totalBetAmount: '0',
      numberBetsAmount: {},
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

  public subscribe(listener: DiceEventListener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: string, data: any) {
    for (const listener of this.listeners) {
      try {
        listener(event, data);
      } catch (e) {
        // Ignore listener error
      }
    }
  }

  public getPublicRoundState(): DiceRound {
    return {
      ...this.currentRound,
      rolledNumber: this.currentRound.status === DiceRoundStatus.RESULT ? this.currentRound.rolledNumber : null,
    };
  }

  public getCurrentRoundBets(): DiceRoundBet[] {
    return Array.from(this.currentBets.values());
  }

  public getHistory(): DiceHistoryItem[] {
    return [...this.history];
  }

  public getServerSeedHash(): string {
    return this.serverSeedHash;
  }

  // --- 1. BETTING PHASE ---
  private async persistDurableRound(status:'WAITING'|'RUNNING'|'SETTLING'|'SETTLED',bettingOpen:boolean):Promise<void> {
    await postgresStore.persistGameRound({
      id:this.currentRound.id,gameId:'game-dice',engineKey:'DICE',roundNumber:this.currentRound.roundNumber,status,
      state:{
        round:this.currentRound,serverSeed:this.serverSeed,serverSeedHash:this.serverSeedHash,
        bets:Array.from(this.currentBets.values()).filter((bet)=>!bet.userId.startsWith('sim-')),
        betting_open:bettingOpen,
      },
      bettingClosesAt:new Date(this.currentRound.bettingEndsAt).toISOString(),
    },this.durableWorker.id,this.durableWorker.token);
  }

  private async initializeDurableRound():Promise<void> {
    const latest=await postgresStore.fetchLatestGameRound('game-dice');
    if(!latest){await this.startBettingPhase();return;}
    this.roundCount=latest.roundNumber;
    const state=latest.state as any;
    const restoredRound=state?.round as DiceRound | undefined;
    if(!restoredRound){await this.startBettingPhase();return;}
    this.currentRound=restoredRound;
    this.serverSeed=String(state.serverSeed || '');
    this.serverSeedHash=String(state.serverSeedHash || '');
    this.winningNumber=this.currentRound.rolledNumber ?? null;
    this.currentBets.clear();this.userBetsMap.clear();
    const storedBets=await postgresStore.fetchDurableGameBets(latest.id);
    for(const stored of storedBets){
      if(stored.status!=='PENDING') continue;
      const data=stored.betData || {};
      const bet:DiceRoundBet={
        id:stored.id,roundId:stored.roundId,userId:stored.userId,
        username:String(data.username || 'Player'),type:String(data.type || ''),
        amount:stored.amount,createdAt:stored.createdAt,
      };
      this.currentBets.set(bet.id,bet);
      const ids=this.userBetsMap.get(bet.userId)||[];ids.push(bet.id);this.userBetsMap.set(bet.userId,ids);
    }
    this.currentRound.totalBetsCount=this.currentBets.size;
    this.currentRound.totalBetAmount=fromPaise(Array.from(this.currentBets.values()).reduce((sum,bet)=>sum+toPaise(bet.amount),0n));
    this.currentRound.numberBetsAmount={};
    for(const bet of this.currentBets.values()){
      this.currentRound.numberBetsAmount[bet.type]=fromPaise(
        toPaise(this.currentRound.numberBetsAmount[bet.type]||'0')+toPaise(bet.amount)
      );
    }
    if(latest.status==='WAITING'){
      this.roundReady = true;
      this.currentRound.status=DiceRoundStatus.BETTING;
      this.emit('dice:round_betting',{round:this.getPublicRoundState(),history:this.getHistory(),serverSeedHash:this.serverSeedHash});
      const remaining=Math.max(0,this.currentRound.bettingEndsAt-Date.now());
      if(remaining===0) this.startRollingPhase();
      else this.timer=setTimeout(()=>this.startRollingPhase(),remaining);
      return;
    }
    if(latest.status==='RUNNING'||latest.status==='SETTLING'){
      if(!this.serverSeed) throw new Error('DICE_RECOVERY_MISSING_SERVER_SEED');
      await this.startResultPhase();
      return;
    }
    await this.startBettingPhase();
  }

  private async startBettingPhase(): Promise<void> {
    this.roundReady = false;
    if (this.timer) clearTimeout(this.timer);

    this.roundCount++;
    this.currentBets.clear();
    this.userBetsMap.clear();

    // Generate fresh provably fair cryptographic seed for this round
    this.serverSeed = crypto.randomBytes(32).toString('hex');
    this.serverSeedHash = crypto.createHash('sha256').update(this.serverSeed).digest('hex');
    this.winningNumber = null;

    this.currentRound = {
      id: `round-dice-${this.roundCount}`,
      roundNumber: this.roundCount,
      status: DiceRoundStatus.BETTING,
      bettingEndsAt: Date.now() + this.BETTING_DURATION_MS,
      rolledNumber: null,
      totalBetsCount: 0,
      totalBetAmount: '0',
      numberBetsAmount: {},
    };

    await this.persistDurableRound('WAITING',true);
    this.roundReady = true;

    this.emit('dice:round_betting', {
      round: this.getPublicRoundState(),
      history: this.getHistory(),
      serverSeedHash: this.serverSeedHash,
    });

    // Transition to ROLLING phase after timer expires
    this.timer = setTimeout(() => {
      this.startRollingPhase();
    }, this.BETTING_DURATION_MS);
  }

  // --- 2. ROLLING PHASE ---
  private startRollingPhase() {
    if (this.timer) clearTimeout(this.timer);

    this.roundReady = false;
    this.currentRound.status = DiceRoundStatus.ROLLING;
    this.currentRound.rolledNumber = null;
    this.winningNumber = null;

    void this.persistDurableRound('RUNNING',false).catch((error)=>console.error('Dice round persistence failed:',error));

    this.emit('dice:round_rolling', {
      round: this.getPublicRoundState(),
    });

    // Pause for 3D dice tumbling and number cycle animation
    this.timer = setTimeout(() => {
      void this.startResultPhase();
    }, this.ROLLING_DURATION_MS);
  }

  // --- 3. RESULT & SETTLEMENT PHASE ---
  private async startResultPhase() {
    if (this.timer) clearTimeout(this.timer);

    // Calculate provably fair winning number (1 to 10) only after betting & rolling finish
    const hash = crypto.createHmac('sha256', this.serverSeed).update('dice').digest('hex');
    this.winningNumber = Number(BigInt('0x' + hash.slice(0, 13)) % 10n) + 1; // 1 to 10

    this.currentRound.status = DiceRoundStatus.RESULT;
    this.currentRound.rolledNumber = this.winningNumber;
    await this.persistDurableRound('SETTLING',false);
    let settlementsComplete = true;

    const rolled = this.winningNumber;
    const winners: any[] = [];

    for (const bet of this.currentBets.values()) {
      let won = false;
      let multiplier = 0;

      // 1. Exact Number 1 to 10 (9x Payout)
      const numVal = parseInt(bet.type, 10);
      if (!isNaN(numVal) && numVal >= 1 && numVal <= 10) {
        if (numVal === rolled) {
          won = true;
          multiplier = 9.0;
        }
      }
      // 2. Small 1 to 5 (2x Payout)
      else if (bet.type === 'small' && rolled <= 5) {
        won = true;
        multiplier = 2.0;
      }
      // 3. Big 6 to 10 (2x Payout)
      else if (bet.type === 'big' && rolled >= 6) {
        won = true;
        multiplier = 2.0;
      }
      // 4. Even (2, 4, 6, 8, 10) (2x Payout)
      else if (bet.type === 'even' && rolled % 2 === 0) {
        won = true;
        multiplier = 2.0;
      }
      // 5. Odd (1, 3, 5, 7, 9) (2x Payout)
      else if (bet.type === 'odd' && rolled % 2 !== 0) {
        won = true;
        multiplier = 2.0;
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
            id:`dice-settlement-${bet.id}`,betId:bet.id,
            idempotencyKey:`DICE_SETTLE:${bet.id}`,
            outcome:won ? 'WON' : 'LOST',payout:bet.payout || '0',
            resultData:{rolledNumber:rolled,roundNumber:this.currentRound.roundNumber,serverSeed:this.serverSeed},
            workerId:this.durableWorker.id,fencingToken:this.durableWorker.token,
          });
        } catch (err) {
          settlementsComplete = false;
          console.error('Dice durable bet settlement failed:',err);
        }
      }
    }

    if(!settlementsComplete){
      await this.persistDurableRound('SETTLING',false);
      this.timer=setTimeout(()=>{void this.startResultPhase();},2000);
      return;
    }
    await this.persistDurableRound('SETTLED',false);

    // Add to history
    this.history.unshift({
      roundNumber: this.currentRound.roundNumber,
      rolledNumber: rolled,
      timestamp: new Date().toISOString(),
    });
    if (this.history.length > 25) this.history.pop();

    const updatedPoolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.DICE_POOL).catch(() => null);

    this.emit('dice:round_result', {
      round: this.getPublicRoundState(),
      rolledNumber: rolled,
      winners,
      history: this.getHistory(),
      serverSeed: this.serverSeed,
      poolBalance: updatedPoolWallet ? updatedPoolWallet.balance : '0',
    });

    // Schedule transition to next round
    this.timer = setTimeout(() => {
      void this.startBettingPhase().catch((error)=>{this.roundReady=false;console.error('Dice next-round persistence failed:',error);});
    }, this.RESULT_DURATION_MS);
  }

  private getDiceMultiplier(type: string, rolled: number): number {
    const numVal = parseInt(type, 10);
    if (!isNaN(numVal) && String(numVal) === type && numVal >= 1 && numVal <= 10) {
      return numVal === rolled ? 9 : 0;
    }
    if (type === 'small' && rolled <= 5) return 2;
    if (type === 'big' && rolled >= 6) return 2;
    if (type === 'even' && rolled % 2 === 0) return 2;
    if (type === 'odd' && rolled % 2 !== 0) return 2;
    return 0;
  }

  private isValidDiceMarket(type: string): boolean {
    if (['small', 'big', 'even', 'odd'].includes(type)) return true;
    if (/^(10|[1-9])$/.test(type)) return true;
    return false;
  }

  // --- 4. PLAYER BET PLACEMENT ---
  public async placeBet(params: {
    userId: string;
    username: string;
    userRole: UserRole;
    bets: DiceBetInput[];
    idempotencyKey?: string;
  }) {
    if (params.userRole !== UserRole.PLAYER) {
      throw new Error('Only Player accounts can place bets on casino games');
    }

    if (params.idempotencyKey && this.idempotencyResults.has(params.idempotencyKey)) {
      return this.idempotencyResults.get(params.idempotencyKey);
    }
    const fencingToken = this.durableWorker.token;

    if (!this.roundReady || this.currentRound.status !== DiceRoundStatus.BETTING) {
      throw new Error('Betting is closed for this round. Please wait for the next round.');
    }

    const userWallet = await backendWalletService.getWalletByUserId(params.userId, params.userRole);
    if (!userWallet) throw new Error('User wallet not found');

    if (!Array.isArray(params.bets) || params.bets.length < 1 || params.bets.length > 20) {
      throw new Error('Please provide between 1 and 20 valid bets');
    }

    let totalRequested = 0n;
    for (const b of params.bets) {
      const market = String(b.type || '').trim().toLowerCase();
      if (!this.isValidDiceMarket(market)) {
        throw new Error(`Unsupported Dice bet market: ${b.type}`);
      }
      let amt: bigint;
      try { amt = toPaise(String(b.amount)); } catch { throw new Error('INVALID_BET_AMOUNT'); }
      if (amt < 1000n || amt > 10000000n) {
        throw new Error('Each Dice bet must be between 10 and 100,000 tokens');
      }
      totalRequested += amt;
    }

    const poolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.DICE_POOL);
    if (!poolWallet) {
      throw new Error('Dice Game Pool is unavailable');
    }

    // Worst-case payout across rolled numbers 1..10 (stakes are transferred into DICE_POOL)
    const existingRealBets = Array.from(this.currentBets.values()).filter((b) => !b.userId.startsWith('sim-'));
    let maxRoundPayout = 0n;
    for (let rolled = 1; rolled <= 10; rolled++) {
      let outcomePayout = 0n;
      for (const b of existingRealBets) {
        const mult = BigInt(this.getDiceMultiplier(b.type, rolled));
        if (mult > 0n) outcomePayout += toPaise(b.amount) * mult;
      }
      for (const b of params.bets) {
        const market = String(b.type).trim().toLowerCase();
        const mult = BigInt(this.getDiceMultiplier(market, rolled));
        if (mult > 0n) outcomePayout += toPaise(String(b.amount)) * mult;
      }
      if (outcomePayout > maxRoundPayout) {
        maxRoundPayout = outcomePayout;
      }
    }

    if (toPaise(poolWallet.balance) + totalRequested < maxRoundPayout) {
      throw new Error('Dice Game Pool liquidity is currently low. Please contact Admin.');
    }

    if (toPaise(userWallet.balance) < totalRequested) {
      throw new Error('Insufficient wallet balance to place bets');
    }

    // Persist round and all selections together with their wallet debits.
    const requestKey = params.idempotencyKey || crypto.randomUUID();
    const requestHash = crypto.createHash('sha256').update(requestKey).digest('hex');
    const durableInputs = params.bets.map((bet,index)=>{
      const market=String(bet.type || '').trim().toLowerCase();
      const id=`dice-bet-${requestHash.slice(0,32)}-${index}`;
      return {
        id,gameId:'game-dice',roundId:this.currentRound.id,userId:params.userId,
        sourceWalletId:userWallet.id,escrowWalletId:SYSTEM_WALLETS.DICE_POOL,
        amount:fromPaise(toPaise(String(bet.amount))),idempotencyKey:`DICE:${requestHash}:${index}`,
        betData:{type:market,username:params.username},workerId:this.durableWorker.id,fencingToken,
      };
    });
    await postgresStore.placeDurableGameBets(durableInputs);

    const createdBets: DiceRoundBet[] = [];
    for (const b of params.bets) {
      const market = String(b.type || '').trim().toLowerCase();
      const betId = durableInputs[createdBets.length].id;
      const roundBet: DiceRoundBet = {
        id: betId,
        roundId: this.currentRound.id,
        userId: params.userId,
        username: params.username,
        type: market,
        amount: fromPaise(toPaise(String(b.amount))),
        createdAt: new Date().toISOString(),
      };

      this.currentBets.set(betId, roundBet);
      createdBets.push(roundBet);

      this.currentRound.totalBetsCount++;
      this.currentRound.totalBetAmount = fromPaise(
        toPaise(this.currentRound.totalBetAmount) + toPaise(String(b.amount))
      );

      const prevNumAmt = this.currentRound.numberBetsAmount[market] || '0';
      this.currentRound.numberBetsAmount[market] = fromPaise(
        toPaise(prevNumAmt) + toPaise(String(b.amount))
      );

      const existing = this.userBetsMap.get(params.userId) || [];
      existing.push(betId);
      this.userBetsMap.set(params.userId, existing);
    }

    // The atomic game_bets rows are the durable bet source of truth. Recovery
    // rebuilds round totals from those rows, so a second round snapshot write is unnecessary.
    this.emit('dice:bet_placed', {
      roundId: this.currentRound.id,
      bets: createdBets,
      round: this.getPublicRoundState(),
    });

    const updatedWallet = await backendWalletService.getWalletByUserId(params.userId, params.userRole);

    const response = {
      success: true,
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

export const diceEngine = new DiceEngine();
