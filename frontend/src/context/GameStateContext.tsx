import React, { createContext, useContext, useEffect, useState, useRef, useCallback } from 'react';
import { useAuth } from './AuthContext';
import { ApiClient } from '../api/client';
import { isNewerRoundSnapshot } from '../../../shared/src/aviatorRealtime';
import {
  AndarBaharRound,
  AndarBaharRoundStatus,
  AndarBaharHistoryItem,
  AndarBaharRoundBet,
  DragonTigerRound,
  DragonTigerRoundStatus,
  DragonTigerHistoryItem,
  DragonTigerRoundBet,
  DiceRound,
  DiceRoundStatus,
  DiceHistoryItem,
  DiceRoundBet,
} from '../../../shared/src/types';

export interface RouletteLiveState {
  id: string;
  roundNumber: number;
  status: 'BETTING' | 'SPINNING' | 'RESULT';
  bettingEndsAt: number;
  spinEndsAt: number | null;
  winningNumber: number | null;
  color: 'red' | 'black' | 'green' | null;
  totalBetsCount: number;
  totalBetAmount: string;
  recentWinners?: Array<{ username: string; totalPayout: string; netProfit: string }>;
}

export interface RouletteBetFeedItem {
  id: string;
  username: string;
  type: string;
  amount: string;
  numbers?: number[];
}

interface GameStateContextType {
  isConnected: boolean;
  apiHealth: 'checking' | 'online' | 'degraded' | 'offline';
  apiLastCheckedAt: number | null;
  apiResponseTimeMs: number | null;
  roundDataStatus: 'waiting' | 'fresh' | 'stale' | 'offline';
  lastSuccessfulRoundAt: number | null;
  lastRoundError: string | null;
  isSimulatedFallback: boolean;
  isRealtimeConnected: boolean;
  lastRealtimeEventAt: number | null;
  realtimeEventLagMs: number | null;
  realtimeEventCount: number;
  realtimeSequenceGapCount: number;
  realtimeStaleEventCount: number;
  pollingFallbackCount: number;
  realtimeReconnectCount: number;
  multiplier: number;
  roundState: {
    id?: string;
    roundNumber?: number;
    status: 'WAITING' | 'RUNNING' | 'CRASHED' | 'SETTLED';
    startTime?: number;
    crashMultiplier?: number;
  };
  recentHistory: Array<{ roundNumber: number; crashMultiplier: number }>;
  // European Roulette live Render backend state
  rouletteRound: RouletteLiveState;
  rouletteHistory: Array<{ number: number; color: 'red' | 'black' | 'green'; timestamp?: string }>;
  addRouletteHistoryItem: (item: { number: number; color: 'red' | 'black' | 'green'; timestamp?: string }) => void;
  rouletteLiveBets: RouletteBetFeedItem[];
  // Andar Bahar live Render backend state
  andarBaharRound: AndarBaharRound;
  andarBaharHistory: AndarBaharHistoryItem[];
  andarBaharLiveBets: AndarBaharRoundBet[];
  // Dragon Tiger live Render backend state
  dragonTigerRound: DragonTigerRound;
  dragonTigerHistory: DragonTigerHistoryItem[];
  dragonTigerLiveBets: DragonTigerRoundBet[];
  dragonTigerMyBets: Array<{ id: string; roundId: string; amount: string; type: string; status: string; payoutAmount: string }>;
  // Lucky 10 Dice live Render backend state
  diceRound: DiceRound;
  diceHistory: DiceHistoryItem[];
  diceLiveBets: DiceRoundBet[];
  lastEvent: { event: string; data: any } | null;
}

const GameStateContext = createContext<GameStateContextType | undefined>(undefined);

const INITIAL_AVIATOR_ROUND: GameStateContextType['roundState'] = {
  id: 'round-aviator-init',
  roundNumber: 1,
  status: 'WAITING',
};

const INITIAL_ROULETTE_ROUND: RouletteLiveState = {
  id: 'round-roulette-init',
  roundNumber: 1,
  status: 'BETTING',
  bettingEndsAt: Date.now() + 14000,
  spinEndsAt: null,
  winningNumber: null,
  color: null,
  totalBetsCount: 0,
  totalBetAmount: '0',
  recentWinners: [],
};

const INITIAL_ANDAR_BAHAR_ROUND: AndarBaharRound = {
  id: 'round-ab-init',
  roundNumber: 1,
  status: AndarBaharRoundStatus.BETTING,
  jokerCard: null,
  bettingEndsAt: Date.now() + 14000,
  dealCards: [],
  winningSide: null,
  winningCard: null,
  totalCardsDealt: 0,
  firstSide: null,
  totalBetsCount: 0,
  totalBetAmount: '0',
  andarBetAmount: '0',
  baharBetAmount: '0',
};

const INITIAL_DRAGON_TIGER_ROUND: DragonTigerRound = {
  id: 'round-dt-init',
  roundNumber: 1,
  status: DragonTigerRoundStatus.BETTING,
  bettingEndsAt: Date.now() + 14000,
  dragonCard: null,
  tigerCard: null,
  winner: null,
  totalBetsCount: 0,
  totalBetAmount: '0',
  dragonBetAmount: '0',
  tigerBetAmount: '0',
  tieBetAmount: '0',
};

const INITIAL_DICE_ROUND: DiceRound = {
  id: 'round-dice-init',
  roundNumber: 1,
  status: DiceRoundStatus.BETTING,
  bettingEndsAt: Date.now() + 14000,
  rolledNumber: null,
  totalBetsCount: 0,
  totalBetAmount: '0',
  numberBetsAmount: {},
};

function mapAviatorRound(round: any): GameStateContextType['roundState'] {
  return {
    id: round?.id ?? 'round-aviator-init',
    roundNumber: round?.roundNumber !== undefined ? Number(round.roundNumber) : undefined,
    status: (round?.status ?? 'WAITING') as 'WAITING' | 'RUNNING' | 'CRASHED' | 'SETTLED',
    startTime: round?.startedAt ? new Date(round.startedAt).getTime() : undefined,
    crashMultiplier: round?.crashMultiplier !== null && round?.crashMultiplier !== undefined
      ? Number(round.crashMultiplier)
      : undefined,
  };
}

function mapRouletteRound(round: any): RouletteLiveState {
  return {
    id: round?.id ?? 'round-roulette-init',
    roundNumber: Number(round?.roundNumber ?? 1),
    status: (round?.status ?? 'BETTING') as 'BETTING' | 'SPINNING' | 'RESULT',
    bettingEndsAt: Number(round?.bettingEndsAt ?? Date.now() + 14000),
    spinEndsAt: round?.spinEndsAt !== null && round?.spinEndsAt !== undefined ? Number(round.spinEndsAt) : null,
    winningNumber: round?.winningNumber !== null && round?.winningNumber !== undefined ? Number(round.winningNumber) : null,
    color: (round?.color ?? null) as 'red' | 'black' | 'green' | null,
    totalBetsCount: Number(round?.totalBetsCount ?? 0),
    totalBetAmount: String(round?.totalBetAmount ?? '0'),
    recentWinners: Array.isArray(round?.recentWinners) ? round.recentWinners : [],
  };
}

export const GameStateProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, refreshWallet } = useAuth();
  const userRef = useRef(user);
  userRef.current = user;

  // All 6 casino game engines run on the Render Express backend;
  // only Login/Auth & Wallet/Ledger connect over HTTPS to Supabase.
  const [isConnected, setIsConnected] = useState(false);
  const [apiHealth, setApiHealth] = useState<'checking' | 'online' | 'degraded' | 'offline'>('checking');
  const [apiLastCheckedAt, setApiLastCheckedAt] = useState<number | null>(null);
  const [apiResponseTimeMs, setApiResponseTimeMs] = useState<number | null>(null);
  const [roundDataStatus, setRoundDataStatus] = useState<'waiting' | 'fresh' | 'stale' | 'offline'>('waiting');
  const [lastSuccessfulRoundAt, setLastSuccessfulRoundAt] = useState<number | null>(null);
  const [lastRoundError, setLastRoundError] = useState<string | null>(null);
  const [isSimulatedFallback] = useState(false);
  const [isRealtimeConnected, setIsRealtimeConnected] = useState(false);
  const [lastRealtimeEventAt, setLastRealtimeEventAt] = useState<number | null>(null);
  const [realtimeEventLagMs, setRealtimeEventLagMs] = useState<number | null>(null);
  const [realtimeEventCount, setRealtimeEventCount] = useState(0);
  const [realtimeSequenceGapCount] = useState(0);
  const [realtimeStaleEventCount, setRealtimeStaleEventCount] = useState(0);
  const [pollingFallbackCount, setPollingFallbackCount] = useState(0);
  const [realtimeReconnectCount] = useState(0);

  const [multiplier, setMultiplier] = useState<number>(1.0);
  const [authoritativeMultiplier, setAuthoritativeMultiplier] = useState<number>(1.0);
  const displayedMultiplierRef = useRef<number>(1.0);
  const lastAuthoritativeMultiplierRef = useRef<{ value: number; at: number; roundId: string | null }>({
    value: 1.0,
    at: Date.now(),
    roundId: null,
  });

  const animatedRoundIdRef = useRef<string | undefined>(INITIAL_AVIATOR_ROUND.id);
  const [roundState, setRoundState] = useState<GameStateContextType['roundState']>(INITIAL_AVIATOR_ROUND);
  const roundStateRef = useRef(roundState);
  roundStateRef.current = roundState;
  const latestObservedRoundRef = useRef<{ id?: string; roundNumber?: number; status: 'WAITING' | 'RUNNING' | 'CRASHED' | 'SETTLED' }>({
    id: INITIAL_AVIATOR_ROUND.id,
    roundNumber: INITIAL_AVIATOR_ROUND.roundNumber,
    status: 'WAITING',
  });

  const [recentHistory, setRecentHistory] = useState<Array<{ roundNumber: number; crashMultiplier: number }>>([]);

  // European Roulette state
  const [rouletteRound, setRouletteRound] = useState<RouletteLiveState>(INITIAL_ROULETTE_ROUND);
  const [rouletteHistory, setRouletteHistory] = useState<Array<{ number: number; color: 'red' | 'black' | 'green'; timestamp?: string }>>([]);
  const [rouletteLiveBets, setRouletteLiveBets] = useState<RouletteBetFeedItem[]>([]);

  // Andar Bahar state
  const [andarBaharRound, setAndarBaharRound] = useState<AndarBaharRound>(INITIAL_ANDAR_BAHAR_ROUND);
  const [andarBaharHistory, setAndarBaharHistory] = useState<AndarBaharHistoryItem[]>([]);
  const [andarBaharLiveBets, setAndarBaharLiveBets] = useState<AndarBaharRoundBet[]>([]);

  // Dragon Tiger state
  const [dragonTigerRound, setDragonTigerRound] = useState<DragonTigerRound>(INITIAL_DRAGON_TIGER_ROUND);
  const [dragonTigerHistory, setDragonTigerHistory] = useState<DragonTigerHistoryItem[]>([]);
  const [dragonTigerLiveBets, setDragonTigerLiveBets] = useState<DragonTigerRoundBet[]>([]);
  const [dragonTigerMyBets, setDragonTigerMyBets] = useState<
    Array<{ id: string; roundId: string; amount: string; type: string; status: string; payoutAmount: string }>
  >([]);

  // Lucky 10 Dice state
  const [diceRound, setDiceRound] = useState<DiceRound>(INITIAL_DICE_ROUND);
  const [diceHistory, setDiceHistory] = useState<DiceHistoryItem[]>([]);
  const [diceLiveBets, setDiceLiveBets] = useState<DiceRoundBet[]>([]);

  const [lastEvent, setLastEvent] = useState<{ event: string; data: any } | null>(null);
  const settledResultIdsRef = useRef<Record<string, string>>({});
  const emittedRouletteResultRef = useRef<string | null>(null);
  const prevAviatorCashedCountRef = useRef<number>(0);

  const addRouletteHistoryItem = useCallback(
    (item: { number: number; color: 'red' | 'black' | 'green'; timestamp?: string }) => {
      setRouletteHistory((prev) => {
        if (prev.length > 0 && prev[0].number === item.number) {
          return prev;
        }
        return [item, ...prev.slice(0, 24)];
      });
    },
    []
  );

  const notifyWalletSettlement = useCallback(
    (key: string, roundId: string | undefined, status: string | undefined) => {
      if (!roundId || !status || !['RESULT', 'SETTLED', 'CRASHED'].includes(status)) return;
      const resultKey = `${roundId}:${status}`;
      if (settledResultIdsRef.current[key] === resultKey) return;
      settledResultIdsRef.current[key] = resultKey;
      if (userRef.current) {
        void refreshWallet();
      }
    },
    [refreshWallet]
  );

  const touchRoundSuccess = useCallback((latencyMs?: number) => {
    const now = Date.now();
    setLastRealtimeEventAt(now);
    setLastSuccessfulRoundAt(now);
    setRoundDataStatus('fresh');
    setLastRoundError(null);
    setIsConnected(true);
    setIsRealtimeConnected(true);
    setRealtimeEventCount((c) => c + 1);
    if (latencyMs !== undefined) {
      setRealtimeEventLagMs(latencyMs);
    }
  }, []);

  // Poll Render backend /health and /ready every 10 seconds
  useEffect(() => {
    let mounted = true;
    let inFlight = false;

    const checkHealth = async () => {
      if (inFlight || !mounted) return;
      inFlight = true;
      const startedAt = performance.now();
      try {
        const [health, ready] = await Promise.all([
          ApiClient.request<{ status?: string }>('/health'),
          ApiClient.request<{ ready?: boolean }>('/ready').catch(() => ({ ready: false })),
        ]);
        if (!mounted) return;
        const elapsed = Math.round(performance.now() - startedAt);
        setApiResponseTimeMs(elapsed);
        setApiLastCheckedAt(Date.now());
        if (health?.status === 'ok' && ready?.ready !== false) {
          setApiHealth('online');
          setIsConnected(true);
          setIsRealtimeConnected(true);
        } else {
          setApiHealth('degraded');
          setIsConnected(true);
        }
      } catch {
        if (!mounted) return;
        setApiLastCheckedAt(Date.now());
        setApiHealth('offline');
        setIsConnected(false);
        setIsRealtimeConnected(false);
        setRoundDataStatus('offline');
      } finally {
        inFlight = false;
      }
    };

    void checkHealth();
    const timer = window.setInterval(() => void checkHealth(), 10000);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, []);

  // Fast Render backend poll for Aviator / Crash (every 300ms, overlap-guarded)
  useEffect(() => {
    let mounted = true;
    let inFlight = false;

    const pollAviator = async () => {
      if (inFlight || !mounted) return;
      inFlight = true;
      const startedAt = performance.now();
      try {
        const data = await ApiClient.request<any>('/games/aviator/state');
        if (!mounted || !data?.round) return;

        const latency = Math.round(performance.now() - startedAt);
        touchRoundSuccess(latency);
        setPollingFallbackCount((c) => c + 1);

        const rawRound = data.round;
        const mappedRound = mapAviatorRound(rawRound);
        const bets = Array.isArray(data.bets) ? data.bets : [];
        const history = Array.isArray(data.history)
          ? data.history.map((h: any) => ({
              roundNumber: Number(h.roundNumber),
              crashMultiplier: Number(h.crashMultiplier),
            }))
          : [];

        const incomingRound = {
          id: mappedRound.id,
          roundNumber: Number(mappedRound.roundNumber ?? 0),
          status: mappedRound.status,
        };
        const currentRound = latestObservedRoundRef.current ?? roundStateRef.current;

        if (isNewerRoundSnapshot(incomingRound, currentRound)) {
          latestObservedRoundRef.current = incomingRound;
          setRoundState(mappedRound);

          const incomingMultiplier = Number(
            ['CRASHED', 'SETTLED'].includes(mappedRound.status)
              ? rawRound.crashMultiplier ?? rawRound.multiplier ?? 1
              : rawRound.multiplier ?? 1
          );
          const prevMult = lastAuthoritativeMultiplierRef.current;
          const sameRunningRound = mappedRound.status === 'RUNNING' && prevMult?.roundId === mappedRound.id;
          const safeMultiplier = sameRunningRound
            ? Math.max(incomingMultiplier, prevMult?.value ?? incomingMultiplier)
            : incomingMultiplier;

          lastAuthoritativeMultiplierRef.current = {
            value: safeMultiplier,
            at: Date.now(),
            roundId: mappedRound.id ?? null,
          };
          setAuthoritativeMultiplier(safeMultiplier);
          notifyWalletSettlement('aviator', mappedRound.id, mappedRound.status);
        } else {
          setRealtimeStaleEventCount((c) => c + 1);
        }

        // Refresh wallet if an active bet cashed out (e.g. auto-cashout on Render backend)
        const cashedOutCount = bets.filter((b: any) => b.status === 'CASHED_OUT').length;
        if (cashedOutCount > prevAviatorCashedCountRef.current && userRef.current) {
          void refreshWallet();
        }
        prevAviatorCashedCountRef.current = mappedRound.status === 'WAITING' ? 0 : cashedOutCount;

        setRecentHistory(history.slice(0, 20));
        setLastEvent({
          event: 'production:crash_state',
          data: { round: mappedRound, bets, history },
        });
      } catch (err: any) {
        if (!mounted) return;
        setLastRoundError(err?.message || 'Aviator state poll failed');
      } finally {
        inFlight = false;
      }
    };

    void pollAviator();
    const timer = window.setInterval(() => void pollAviator(), 300);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [notifyWalletSettlement, refreshWallet, touchRoundSuccess]);

  // Synchronized Render backend poll for Roulette, Dice, Dragon Tiger & Andar Bahar (every 1000ms)
  useEffect(() => {
    let mounted = true;
    let rouletteInFlight = false;
    let diceInFlight = false;
    let dragonTigerInFlight = false;
    let andarBaharInFlight = false;

    const pollRoulette = async () => {
      if (rouletteInFlight || !mounted) return;
      rouletteInFlight = true;
      try {
        const data = await ApiClient.request<any>('/games/roulette/state');
        if (!mounted || !data?.round) return;
        touchRoundSuccess();

        const round = mapRouletteRound(data.round);
        const history = Array.isArray(data.history)
          ? data.history.map((item: any) => ({
              number: Number(item?.result?.number ?? item?.number ?? 0),
              color: (item?.result?.color ?? item?.color ?? 'green') as 'red' | 'black' | 'green',
              timestamp: item?.timestamp,
            }))
          : [];
        const bets: RouletteBetFeedItem[] = Array.isArray(data.allBets)
          ? data.allBets.map((b: any) => ({
              id: String(b.id),
              username: b.username || 'Player',
              type: String(b.type),
              amount: String(b.amount),
              numbers: Array.isArray(b.numbers) ? b.numbers : undefined,
            }))
          : [];

        setRouletteRound(round);
        setRouletteHistory(history);
        setRouletteLiveBets(bets);

        if (round.status === 'RESULT' && round.id && emittedRouletteResultRef.current !== round.id) {
          emittedRouletteResultRef.current = round.id;
          setLastEvent({
            event: 'roulette:round_result',
            data: {
              round,
              winningNumber: round.winningNumber,
              color: round.color,
              history,
            },
          });
          notifyWalletSettlement('roulette', round.id, round.status);
        }
      } catch {
        // Ignore transient poll errors; health check tracks connectivity
      } finally {
        rouletteInFlight = false;
      }
    };

    const pollDice = async () => {
      if (diceInFlight || !mounted) return;
      diceInFlight = true;
      try {
        const data = await ApiClient.request<any>('/games/dice/state');
        if (!mounted || !data?.round) return;
        touchRoundSuccess();
        setDiceRound(data.round);
        setDiceHistory(Array.isArray(data.history) ? data.history : []);
        setDiceLiveBets(Array.isArray(data.allBets) ? data.allBets : []);
        if (data.round.status === 'RESULT') {
          notifyWalletSettlement('dice', data.round.id, data.round.status);
        }
      } catch {
        // Ignore transient poll errors
      } finally {
        diceInFlight = false;
      }
    };

    const pollDragonTiger = async () => {
      if (dragonTigerInFlight || !mounted) return;
      dragonTigerInFlight = true;
      try {
        const data = await ApiClient.request<any>('/games/dragon-tiger/state');
        if (!mounted || !data?.round) return;
        touchRoundSuccess();
        setDragonTigerRound(data.round);
        setDragonTigerHistory(Array.isArray(data.history) ? data.history : []);
        setDragonTigerLiveBets(Array.isArray(data.allBets) ? data.allBets : []);
        setDragonTigerMyBets(userRef.current?.id && Array.isArray(data.myBets) ? data.myBets : []);
        if (data.round.status === 'RESULT') {
          notifyWalletSettlement('dragonTiger', data.round.id, data.round.status);
        }
      } catch {
        // Ignore transient poll errors
      } finally {
        dragonTigerInFlight = false;
      }
    };

    const pollAndarBahar = async () => {
      if (andarBaharInFlight || !mounted) return;
      andarBaharInFlight = true;
      try {
        const data = await ApiClient.request<any>('/games/andar-bahar/state');
        if (!mounted || !data?.round) return;
        touchRoundSuccess();
        setAndarBaharRound(data.round);
        setAndarBaharHistory(Array.isArray(data.history) ? data.history : []);
        setAndarBaharLiveBets(Array.isArray(data.allBets) ? data.allBets : []);
        if (data.round.status === 'RESULT') {
          notifyWalletSettlement('andarBahar', data.round.id, data.round.status);
        }
      } catch {
        // Ignore transient poll errors
      } finally {
        andarBaharInFlight = false;
      }
    };

    const pollAllTables = () => {
      void pollRoulette();
      void pollDice();
      void pollDragonTiger();
      void pollAndarBahar();
    };

    pollAllTables();
    const timer = window.setInterval(pollAllTables, 1000);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [notifyWalletSettlement, touchRoundSuccess]);

  // Synchronize user's Dragon Tiger bet list when active user changes
  useEffect(() => {
    if (!user?.id) {
      setDragonTigerMyBets([]);
      return;
    }
    let mounted = true;
    ApiClient.request<any>('/games/dragon-tiger/state')
      .then((data) => {
        if (mounted && Array.isArray(data?.myBets)) {
          setDragonTigerMyBets(data.myBets);
        }
      })
      .catch(() => {
        // Handled by main table poller
      });
    return () => {
      mounted = false;
    };
  }, [user?.id]);

  // Smooth 60fps Aviator multiplier easing loop between authoritative Render engine ticks
  const authoritativeMultiplierRef = useRef(authoritativeMultiplier);
  authoritativeMultiplierRef.current = authoritativeMultiplier;

  useEffect(() => {
    if (roundState.id !== animatedRoundIdRef.current) {
      animatedRoundIdRef.current = roundState.id;
      displayedMultiplierRef.current = 1.0;
      setMultiplier(1.0);
      if (roundState.id && lastAuthoritativeMultiplierRef.current?.roundId !== roundState.id) {
        lastAuthoritativeMultiplierRef.current = {
          value: 1,
          at: Date.now(),
          roundId: roundState.id,
        };
        authoritativeMultiplierRef.current = 1;
        setAuthoritativeMultiplier(1);
      }
    }

    if (roundState.status === 'WAITING') {
      displayedMultiplierRef.current = 1.0;
      setMultiplier(1.0);
      return;
    }

    const terminal = roundState.status === 'CRASHED' || roundState.status === 'SETTLED';
    if (terminal) {
      displayedMultiplierRef.current = authoritativeMultiplierRef.current;
      setMultiplier(authoritativeMultiplierRef.current);
      return;
    }

    let frame = 0;
    let previousTimestamp: number | null = null;
    const animate = (timestamp: number) => {
      if (previousTimestamp === null) previousTimestamp = timestamp;
      const deltaMs = Math.min(50, Math.max(0, timestamp - previousTimestamp));
      previousTimestamp = timestamp;

      const current = displayedMultiplierRef.current;
      const target = Math.max(current, authoritativeMultiplierRef.current);
      const difference = target - current;
      const blend = 1 - Math.exp(-deltaMs / 65);
      const nextValue = difference <= 0.0005 ? target : Math.min(target, current + difference * blend);
      if (nextValue !== current) {
        displayedMultiplierRef.current = nextValue;
        setMultiplier(nextValue);
      }
      frame = window.requestAnimationFrame(animate);
    };

    frame = window.requestAnimationFrame(animate);
    return () => window.cancelAnimationFrame(frame);
  }, [roundState.id, roundState.status]);

  return (
    <GameStateContext.Provider
      value={{
        isConnected,
        apiHealth,
        apiLastCheckedAt,
        apiResponseTimeMs,
        roundDataStatus,
        lastSuccessfulRoundAt,
        lastRoundError,
        isSimulatedFallback,
        isRealtimeConnected,
        lastRealtimeEventAt,
        realtimeEventLagMs,
        realtimeEventCount,
        realtimeSequenceGapCount,
        realtimeStaleEventCount,
        pollingFallbackCount,
        realtimeReconnectCount,
        multiplier,
        roundState,
        recentHistory,
        rouletteRound,
        rouletteHistory,
        addRouletteHistoryItem,
        rouletteLiveBets,
        andarBaharRound,
        andarBaharHistory,
        andarBaharLiveBets,
        dragonTigerRound,
        dragonTigerHistory,
        dragonTigerLiveBets,
        dragonTigerMyBets,
        diceRound,
        diceHistory,
        diceLiveBets,
        lastEvent,
      }}
    >
      {children}
    </GameStateContext.Provider>
  );
};

export function useGameState() {
  const context = useContext(GameStateContext);
  if (!context) {
    throw new Error('useGameState must be used within a GameStateProvider');
  }
  return context;
}
