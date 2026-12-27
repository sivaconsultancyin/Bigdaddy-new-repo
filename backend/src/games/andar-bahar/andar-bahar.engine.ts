import crypto from 'crypto';
import {
  TransactionType,
  UserRole,
  AndarBaharRoundStatus,
  AndarBaharRound,
  AndarBaharRoundBet,
  AndarBaharHistoryItem,
} from '../../../../shared/src/types';
import { SYSTEM_WALLETS } from '../../../../shared/src/constants';
import { backendWalletService } from '../../services/wallet.service';
import { postgresStore } from '../../db/postgres';
import { DurableGameWorker } from '../durable-game-worker';
import { toPaise, fromPaise, multiplyRupeesByBps, subtractRupees } from '../../../../shared/src/utils/money';
import {
  Card,
  createDeck,
  shuffleDeck,
  SUIT_COLORS,
} from '../../../../shared/src/utils/cards';

export interface AndarBaharBetInput {
  type: string; // 'andar' | 'bahar' | 'joker_red' | 'joker_black' | 'cards_1_5' | 'cards_6_10' | 'cards_11_15' | 'cards_16_25' | 'cards_25_plus'
  amount: string;
}

export type AndarBaharEventListener = (event: string, data: any) => void;

export class AndarBaharEngine {
  private currentRound: AndarBaharRound;
  private currentBets: Map<string, AndarBaharRoundBet> = new Map();
  private userBetsMap: Map<string, string[]> = new Map();
  private idempotencyResults: Map<string, any> = new Map();
  private history: AndarBaharHistoryItem[] = [];
  private listeners: Set<AndarBaharEventListener> = new Set();
  private timer: NodeJS.Timeout | null = null;
  private initialized = false;
  private readonly durableWorker = new DurableGameWorker('game-andar-bahar', () => this.initializeDurableRound(), () => {
    if (this.timer) clearTimeout(this.timer);
    if (this.dealTimer) clearTimeout(this.dealTimer);
    this.timer = null;
    this.dealTimer = null;
    for (const timeout of this.simBetTimeouts) clearTimeout(timeout);
    this.simBetTimeouts = [];
  });
  private dealTimer: NodeJS.Timeout | null = null;
  private simBetTimeouts: NodeJS.Timeout[] = [];
  // Serialize durable writes so a slower earlier checkpoint cannot overwrite a newer snapshot.
  private persistenceQueue: Promise<void> = Promise.resolve();
  private roundCount = 301;
  private activeEngineVersion: 'ENGINE_1' | 'ENGINE_2' = 'ENGINE_1';

  private BETTING_DURATION_MS = 13000; // 13 seconds betting phase
  private RESULT_DURATION_MS = 6000;   // 6 seconds result showcase
  private DEAL_SPEED_MS = 650;        // 650ms per card deal animation

  // Active dealing deck & pre-calculated deal steps for the round
  private remainingDeck: Card[] = [];
  private fullDealQueue: Array<{ side: 'andar' | 'bahar'; card: Card }> = [];
  private winningCard: Card | null = null;
  private winningSide: 'andar' | 'bahar' | null = null;

  constructor() {
    // Seed initial realistic history
    const seedRanks = [
      { r: 8, s: 'H' as const, win: 'andar' as const, winR: 8, winS: 'S' as const, count: 5 },
      { r: 13, s: 'S' as const, win: 'bahar' as const, winR: 13, winS: 'C' as const, count: 8 },
      { r: 2, s: 'D' as const, win: 'andar' as const, winR: 2, winS: 'H' as const, count: 3 },
      { r: 10, s: 'C' as const, win: 'andar' as const, winR: 10, winS: 'D' as const, count: 11 },
      { r: 14, s: 'H' as const, win: 'bahar' as const, winR: 14, winS: 'S' as const, count: 4 },
      { r: 7, s: 'S' as const, win: 'bahar' as const, winR: 7, winS: 'C' as const, count: 9 },
    ];

    this.history = seedRanks.map((item, idx) => ({
      roundNumber: this.roundCount - seedRanks.length + idx,
      jokerCard: { suit: item.s, rank: item.r },
      winningSide: item.win,
      winningCard: { suit: item.winS, rank: item.winR },
      totalCards: item.count,
      timestamp: new Date(Date.now() - (seedRanks.length - idx) * 35000).toISOString(),
    }));

    // Start with blank round structure
    this.currentRound = {
      id: `round-ab-${this.roundCount}`,
      roundNumber: this.roundCount,
      status: AndarBaharRoundStatus.BETTING,
      jokerCard: { suit: 'H', rank: 8 },
      bettingEndsAt: Date.now() + this.BETTING_DURATION_MS,
      dealCards: [],
      winningSide: null,
      winningCard: null,
      totalCardsDealt: 0,
      firstSide: 'bahar',
      totalBetsCount: 0,
      totalBetAmount: '0',
      andarBetAmount: '0',
      baharBetAmount: '0',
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

  public subscribe(listener: AndarBaharEventListener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: string, data: any) {
    for (const listener of this.listeners) {
      try {
        listener(event, data);
      } catch (e) {
        // Ignore errors
      }
    }
  }

  public getPublicRoundState(): AndarBaharRound {
    return { ...this.currentRound };
  }

  public getCurrentRoundBets(): AndarBaharRoundBet[] {
    return Array.from(this.currentBets.values());
  }

  public getHistory(): AndarBaharHistoryItem[] {
    return [...this.history];
  }

  private async persistDurableRound(status:'WAITING'|'RUNNING'|'SETTLING'|'SETTLED',bettingOpen:boolean):Promise<void> {
    // Capture an immutable checkpoint now; the queued write may run after the live
    // round has advanced to another card or phase.
    const round = {
      ...this.currentRound,
      dealCards: [...this.currentRound.dealCards],
    };
    const state = {
      round,
      remainingDeck: [...this.remainingDeck],
      fullDealQueue: [...this.fullDealQueue],
      winningCard: this.winningCard,
      winningSide: this.winningSide,
      bets: Array.from(this.currentBets.values())
        .filter((bet)=>!bet.userId.startsWith('sim-'))
        .map((bet)=>({...bet})),
      betting_open:bettingOpen,
      engineVersion: this.activeEngineVersion,
    };
    const payload = {
      id:round.id,gameId:'game-andar-bahar',engineKey:'ANDAR_BAHAR' as const,
      roundNumber:round.roundNumber,status,state,
      bettingClosesAt:new Date(round.bettingEndsAt).toISOString(),
    };
    const workerId = this.durableWorker.id;
    const fencingToken = this.durableWorker.token;
    const persist = this.persistenceQueue.then(() =>
      postgresStore.persistGameRound(payload,workerId,fencingToken));
    this.persistenceQueue = persist.catch(() => undefined);
    await persist;
  }

  private async initializeDurableRound():Promise<void> {
    const latest=await postgresStore.fetchLatestGameRound('game-andar-bahar');
    if(!latest){await this.startBettingPhase();return;}
    this.roundCount=latest.roundNumber;
    const state=latest.state as any;
    const restoredRound=state?.round as AndarBaharRound | undefined;
    if(!restoredRound){await this.startBettingPhase();return;}
    this.currentRound=restoredRound;
    this.activeEngineVersion=state?.engineVersion === 'ENGINE_2' ? 'ENGINE_2' : 'ENGINE_1';
    this.remainingDeck=Array.isArray(state.remainingDeck)?state.remainingDeck:[];
    this.fullDealQueue=Array.isArray(state.fullDealQueue)?state.fullDealQueue:[];
    this.winningCard=state.winningCard || restoredRound.winningCard || null;
    this.winningSide=state.winningSide || restoredRound.winningSide || null;
    this.currentBets.clear();this.userBetsMap.clear();
    const storedBets=await postgresStore.fetchDurableGameBets(latest.id);
    for(const stored of storedBets){
      if(stored.status!=='PENDING') continue;
      const data=stored.betData || {};
      const bet:AndarBaharRoundBet={
        id:stored.id,roundId:stored.roundId,userId:stored.userId,
        username:String(data.username || 'Player'),type:String(data.type || ''),
        amount:stored.amount,createdAt:stored.createdAt,
      };
      this.currentBets.set(bet.id,bet);
      const ids=this.userBetsMap.get(bet.userId)||[];ids.push(bet.id);this.userBetsMap.set(bet.userId,ids);
    }
    this.currentRound.totalBetsCount=this.currentBets.size;
    this.currentRound.totalBetAmount=fromPaise(Array.from(this.currentBets.values()).reduce((sum,bet)=>sum+toPaise(bet.amount),0n));
    this.currentRound.andarBetAmount='0';this.currentRound.baharBetAmount='0';
    for(const bet of this.currentBets.values()){
      const key=bet.type==='andar'?'andarBetAmount':bet.type==='bahar'?'baharBetAmount':null;
      if(key) this.currentRound[key]=fromPaise(toPaise(this.currentRound[key])+toPaise(bet.amount));
    }
    if(latest.status==='WAITING'){
      this.currentRound.status=AndarBaharRoundStatus.BETTING;
      this.emit('andar_bahar:round_betting',{round:this.getPublicRoundState(),history:this.getHistory()});
      const remaining=Math.max(0,this.currentRound.bettingEndsAt-Date.now());
      if(remaining===0) void this.startDealingPhase();
      else this.timer=setTimeout(()=>{void this.startDealingPhase();},remaining);
      return;
    }
    if(latest.status==='RUNNING'){
      this.currentRound.status=AndarBaharRoundStatus.DEALING;
      await this.startDealingPhase(true);
      return;
    }
    if(latest.status==='SETTLING'){
      if(!this.winningCard||!this.winningSide) throw new Error('ANDAR_BAHAR_RECOVERY_MISSING_RESULT');
      await this.startResultPhase();
      return;
    }
    await this.startBettingPhase();
  }

  public getEngineVersion(): 'ENGINE_1' | 'ENGINE_2' {
    return this.activeEngineVersion;
  }

  private shuffleDeckForEngine(deck: Card[]): Card[] {
    if (this.activeEngineVersion === 'ENGINE_1') return shuffleDeck(deck);
    const shuffled = [...deck];
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = crypto.randomInt(i + 1);
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
  }

  // --- 1. BETTING PHASE ---
  private async startBettingPhase(): Promise<void> {
    try {
      const config = await postgresStore.getAndarBaharEngineConfig();
      this.activeEngineVersion = config.activeEngine;
    } catch (error) {
      console.error('Andar Bahar engine config unavailable; next round is paused:', error);
      this.timer = setTimeout(() => { void this.startBettingPhase(); }, 2000);
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    if (this.dealTimer) clearInterval(this.dealTimer);
    this.simBetTimeouts.forEach((t) => clearTimeout(t));
    this.simBetTimeouts = [];

    this.roundCount++;
    this.currentBets.clear();
    this.userBetsMap.clear();

    // Shuffle full 52-card deck
    const deck = this.shuffleDeckForEngine(createDeck());
    const jokerCard = deck[0];
    this.remainingDeck = deck.slice(1);

    // Official Andar Bahar Rule:
    // If Joker is Black (Spades or Clubs), 1st card goes to ANDAR.
    // If Joker is Red (Hearts or Diamonds), 1st card goes to BAHAR.
    const isBlack = SUIT_COLORS[jokerCard.suit] === 'black';
    const firstSide: 'andar' | 'bahar' = isBlack ? 'andar' : 'bahar';

    // Pre-calculate full sequence of cards until rank matches Joker
    this.fullDealQueue = [];
    let currentSide = firstSide;
    let winnerFound = false;

    for (const card of this.remainingDeck) {
      this.fullDealQueue.push({ side: currentSide, card });
      if (card.rank === jokerCard.rank) {
        this.winningSide = currentSide;
        this.winningCard = card;
        winnerFound = true;
        break;
      }
      currentSide = currentSide === 'andar' ? 'bahar' : 'andar';
    }

    // Safety fallback (should never trigger since standard deck has 3 matching ranks)
    if (!winnerFound) {
      this.winningSide = 'andar';
      this.winningCard = { suit: 'S', rank: jokerCard.rank };
      this.fullDealQueue.push({ side: 'andar', card: this.winningCard });
    }

    this.currentRound = {
      id: `round-ab-${this.roundCount}`,
      roundNumber: this.roundCount,
      status: AndarBaharRoundStatus.BETTING,
      jokerCard,
      bettingEndsAt: Date.now() + this.BETTING_DURATION_MS,
      dealCards: [],
      winningSide: null,
      winningCard: null,
      totalCardsDealt: 0,
      firstSide,
      totalBetsCount: 0,
      totalBetAmount: '0',
      andarBetAmount: '0',
      baharBetAmount: '0',
    };

    void this.persistDurableRound('WAITING',true).catch((error)=>console.error('Andar Bahar round persistence failed:',error));

    this.emit('andar_bahar:round_betting', {
      round: this.getPublicRoundState(),
      history: this.getHistory(),
    });

    // Schedule community simulated bets
    this.scheduleSimulatedCommunityBets();

    // Schedule transition to DEALING
    this.timer = setTimeout(() => {
      void this.startDealingPhase();
    }, this.BETTING_DURATION_MS);
  }

  // --- 2. DEALING PHASE ---
  private async startDealingPhase(resume = false): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.simBetTimeouts.forEach((t) => clearTimeout(t));

    this.currentRound.status = AndarBaharRoundStatus.DEALING;
    if (!resume) this.currentRound.dealCards = [];
    await this.persistDurableRound('RUNNING',false);

    this.emit('andar_bahar:round_dealing', {
      round: this.getPublicRoundState(),
    });

    // Deal cards sequentially alternating sides
    let dealIndex = this.currentRound.dealCards.length;
    const totalToDeal = this.fullDealQueue.length;

    this.dealTimer = setInterval(() => {
      if (dealIndex >= totalToDeal) {
        if (this.dealTimer) clearInterval(this.dealTimer);
        void this.startResultPhase();
        return;
      }

      const nextCardItem = this.fullDealQueue[dealIndex];
      this.currentRound.dealCards.push(nextCardItem);
      this.currentRound.totalCardsDealt = this.currentRound.dealCards.length;

      const isMatch = nextCardItem.card.rank === this.currentRound.jokerCard!.rank;

      // The complete deterministic deal queue is already durable. Checkpoint every
      // third card (and always the winning/final card); after a crash, recovery can
      // safely replay at most two already-dealt cards from the last checkpoint.
      if ((dealIndex + 1) % 3 === 0 || isMatch || dealIndex === totalToDeal - 1) {
        void this.persistDurableRound('RUNNING',false).catch((error)=>console.error('Andar Bahar card checkpoint failed:',error));
      }

      this.emit('andar_bahar:card_dealt', {
        roundId: this.currentRound.id,
        item: nextCardItem,
        totalDealt: this.currentRound.totalCardsDealt,
        isMatch,
      });

      if (isMatch) {
        if (this.dealTimer) clearInterval(this.dealTimer);
        // Pause briefly on winning card then announce result
        this.timer = setTimeout(() => {
          void this.startResultPhase();
        }, 1200);
      }

      dealIndex++;
    }, this.DEAL_SPEED_MS);
  }

  // --- 3. RESULT & SETTLEMENT PHASE ---
  private async startResultPhase() {
    if (this.dealTimer) clearInterval(this.dealTimer);
    if (this.timer) clearTimeout(this.timer);

    this.currentRound.status = AndarBaharRoundStatus.RESULT;
    this.currentRound.winningSide = this.winningSide;
    this.currentRound.winningCard = this.winningCard;
    await this.persistDurableRound('SETTLING',false);
    let settlementsComplete = true;

    // Process all bets and compute payouts
    const winners: any[] = [];

    for (const bet of this.currentBets.values()) {
      let won = false;
      let multiplier = 0;

      // 1. Primary Andar / Bahar Bet
      if (bet.type === this.winningSide) {
        won = true;
        // Standard Andar Bahar odds:
        // First card side pays 1.9x (or 1.95x). Second card side pays 2.0x.
        multiplier = this.winningSide === this.currentRound.firstSide ? 1.9 : 2.0;
      }
      // 2. Joker Color Side Bets
      else if (bet.type === 'joker_red' && SUIT_COLORS[this.currentRound.jokerCard!.suit] === 'red') {
        won = true;
        multiplier = 1.95;
      } else if (bet.type === 'joker_black' && SUIT_COLORS[this.currentRound.jokerCard!.suit] === 'black') {
        won = true;
        multiplier = 1.95;
      }
      // 3. Total Cards Dealt Range Side Bets
      else if (bet.type === 'cards_1_5' && this.currentRound.totalCardsDealt <= 5) {
        won = true;
        multiplier = 3.5;
      } else if (bet.type === 'cards_6_10' && this.currentRound.totalCardsDealt >= 6 && this.currentRound.totalCardsDealt <= 10) {
        won = true;
        multiplier = 4.5;
      } else if (bet.type === 'cards_11_15' && this.currentRound.totalCardsDealt >= 11 && this.currentRound.totalCardsDealt <= 15) {
        won = true;
        multiplier = 5.5;
      } else if (bet.type === 'cards_16_25' && this.currentRound.totalCardsDealt >= 16 && this.currentRound.totalCardsDealt <= 25) {
        won = true;
        multiplier = 4.5;
      } else if (bet.type === 'cards_25_plus' && this.currentRound.totalCardsDealt > 25) {
        won = true;
        multiplier = 25.0;
      }

      bet.won = won;

      if (won) {
        bet.payout = multiplyRupeesByBps(bet.amount, BigInt(Math.round(multiplier * 10000)));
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
            id:`andar-bahar-settlement-${bet.id}`,betId:bet.id,
            idempotencyKey:`ANDAR_BAHAR_SETTLE:${bet.id}`,
            outcome:won ? 'WON' : 'LOST',payout:bet.payout || '0',
            resultData:{
              winningSide:this.winningSide,winningCard:this.winningCard,jokerCard:this.currentRound.jokerCard,
              totalCardsDealt:this.currentRound.totalCardsDealt,roundNumber:this.currentRound.roundNumber,
            },
            workerId:this.durableWorker.id,fencingToken:this.durableWorker.token,
          });
        } catch (err) {
          settlementsComplete = false;
          console.error('Andar Bahar durable bet settlement failed:',err);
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
      jokerCard: this.currentRound.jokerCard!,
      winningSide: this.winningSide!,
      winningCard: this.winningCard!,
      totalCards: this.currentRound.totalCardsDealt,
      timestamp: new Date().toISOString(),
    });
    if (this.history.length > 20) this.history.pop();

    const updatedPoolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.ANDAR_BAHAR_POOL).catch(() => null);

    this.emit('andar_bahar:round_result', {
      round: this.getPublicRoundState(),
      winners,
      history: this.getHistory(),
      poolBalance: updatedPoolWallet ? updatedPoolWallet.balance : '0',
    });

    // Schedule transition to next round
    this.timer = setTimeout(() => {
      void this.startBettingPhase();
    }, this.RESULT_DURATION_MS);
  }

  private getMaxMultiplierForMarket(market: string): number {
    switch (market) {
      case 'andar':
      case 'bahar':
        return 2;
      case 'joker_red':
      case 'joker_black':
        return 2;
      case 'cards_1_5':
        return 4;
      case 'cards_6_10':
        return 5;
      case 'cards_11_15':
        return 6;
      case 'cards_16_25':
        return 5;
      case 'cards_25_plus':
        return 25;
      default:
        return 0;
    }
  }

  // --- 4. PLAYER BET PLACEMENT ---
  public async placeBet(params: {
    userId: string;
    username: string;
    userRole: UserRole;
    bets: AndarBaharBetInput[];
    idempotencyKey?: string;
  }) {
    if (params.userRole !== UserRole.PLAYER) {
      throw new Error('Only Player accounts can place bets on casino games');
    }

    if (params.idempotencyKey && this.idempotencyResults.has(params.idempotencyKey)) {
      return this.idempotencyResults.get(params.idempotencyKey);
    }
    const fencingToken = this.durableWorker.token;

    if (this.currentRound.status !== AndarBaharRoundStatus.BETTING) {
      throw new Error('Betting is closed for this round. Please wait for the next round.');
    }

    const userWallet = await backendWalletService.getWalletByUserId(params.userId, params.userRole);
    if (!userWallet) throw new Error('User wallet not found');

    if (!Array.isArray(params.bets) || params.bets.length < 1 || params.bets.length > 20) {
      throw new Error('Please provide between 1 and 20 valid bets');
    }

    let totalRequested = 0n;
    let incomingMaxPayout = 0n;
    for (const b of params.bets) {
      const market = String(b.type || '').trim().toLowerCase();
      const maxMult = this.getMaxMultiplierForMarket(market);
      if (maxMult <= 0) {
        throw new Error(`Unsupported Andar Bahar bet market: ${b.type}`);
      }
      let amt: bigint;
      try { amt = toPaise(String(b.amount)); } catch { throw new Error('INVALID_BET_AMOUNT'); }
      if (amt < 1000n || amt > 20000000n) {
        throw new Error('Each Andar Bahar bet must be between 10 and 200,000 tokens');
      }
      totalRequested += amt;
      incomingMaxPayout += amt * BigInt(maxMult);
    }

    const poolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.ANDAR_BAHAR_POOL);
    if (!poolWallet) {
      throw new Error('Andar Bahar Game Pool is unavailable');
    }

    const existingRealExposure = Array.from(this.currentBets.values())
      .filter((b) => !b.userId.startsWith('sim-'))
      .reduce((sum, b) => sum + toPaise(b.amount) * BigInt(Math.max(1, this.getMaxMultiplierForMarket(b.type))), 0n);

    if (toPaise(poolWallet.balance) + totalRequested < existingRealExposure + incomingMaxPayout) {
      throw new Error('Andar Bahar Game Pool liquidity is currently low. Please contact Admin.');
    }

    if (toPaise(userWallet.balance) < totalRequested) {
      throw new Error('Insufficient wallet balance to place bets');
    }

    // Persist round and every selection with its stake lock in one PostgreSQL transaction.
    const requestKey = params.idempotencyKey || crypto.randomUUID();
    const requestHash = crypto.createHash('sha256').update(requestKey).digest('hex');
    await this.persistDurableRound('WAITING',true);
    const durableInputs = params.bets.map((bet,index)=>{
      const market=String(bet.type || '').trim().toLowerCase();
      const id=`ab-bet-${requestHash.slice(0,32)}-${index}`;
      return {
        id,gameId:'game-andar-bahar',roundId:this.currentRound.id,userId:params.userId,
        sourceWalletId:userWallet.id,escrowWalletId:SYSTEM_WALLETS.ANDAR_BAHAR_POOL,
        amount:fromPaise(toPaise(String(bet.amount))),idempotencyKey:`ANDAR_BAHAR:${requestHash}:${index}`,
        betData:{type:market,username:params.username},workerId:this.durableWorker.id,fencingToken,
      };
    });
    await postgresStore.placeDurableGameBets(durableInputs);

    // Record individual bets
    const createdBets: AndarBaharRoundBet[] = [];
    for (const b of params.bets) {
      const market = String(b.type || '').trim().toLowerCase();
      const betId = durableInputs[createdBets.length].id;
      const roundBet: AndarBaharRoundBet = {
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

      // Update round counters
      this.currentRound.totalBetsCount++;
      this.currentRound.totalBetAmount = fromPaise(toPaise(this.currentRound.totalBetAmount) + toPaise(String(b.amount)));

      if (market === 'andar') {
        this.currentRound.andarBetAmount = fromPaise(toPaise(this.currentRound.andarBetAmount) + toPaise(String(b.amount)));
      } else if (market === 'bahar') {
        this.currentRound.baharBetAmount = fromPaise(toPaise(this.currentRound.baharBetAmount) + toPaise(String(b.amount)));
      }

      // Track by user
      const existing = this.userBetsMap.get(params.userId) || [];
      existing.push(betId);
      this.userBetsMap.set(params.userId, existing);
    }

    // The atomic game_bets rows are the durable bet source of truth. Recovery
    // rebuilds round totals from those rows; no second round snapshot write is needed.
    // Broadcast community bet placed event
    this.emit('andar_bahar:bet_placed', {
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

  // Simulated bets from online players to make the synchronized table feel live & active
  private scheduleSimulatedCommunityBets() {
    const simUsers = ['karthik_pro', 'arjun_m', 'priya_reddy', 'deepak_99', 'suresh_v'];
    const delays = [1500, 3500, 6000, 8500, 10500];

    delays.forEach((delay, idx) => {
      const t = setTimeout(() => {
        if (this.currentRound.status !== AndarBaharRoundStatus.BETTING) return;
        const u = simUsers[idx % simUsers.length];
        const side = Math.random() < 0.52 ? 'andar' : 'bahar';
        const amount = [50, 100, 250, 500][Math.floor(Math.random() * 4)].toString();

        const simBetId = `sim-ab-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
        const roundBet: AndarBaharRoundBet = {
          id: simBetId,
          roundId: this.currentRound.id,
          userId: `sim-${u}`,
          username: u,
          type: side,
          amount,
          createdAt: new Date().toISOString(),
        };

        this.currentBets.set(simBetId, roundBet);
        this.currentRound.totalBetsCount++;
        this.currentRound.totalBetAmount = fromPaise(toPaise(this.currentRound.totalBetAmount) + toPaise(amount));

        if (side === 'andar') {
          this.currentRound.andarBetAmount = fromPaise(toPaise(this.currentRound.andarBetAmount) + toPaise(amount));
        } else {
          this.currentRound.baharBetAmount = fromPaise(toPaise(this.currentRound.baharBetAmount) + toPaise(amount));
        }

        this.emit('andar_bahar:bet_placed', {
          roundId: this.currentRound.id,
          bets: [roundBet],
          round: this.getPublicRoundState(),
        });
      }, delay);

      this.simBetTimeouts.push(t);
    });
  }
}

export const andarBaharEngine = new AndarBaharEngine();
