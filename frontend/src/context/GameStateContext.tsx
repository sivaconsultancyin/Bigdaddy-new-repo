import { getActiveRealtimeGame } from '../hooks/useActiveRealtimeGame';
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
    waitingEndsAt?: number | null;
    startTime?: number;
    crashMultiplier?: number;
    serverSeedHash?: string;
    serverSeed?: string | null;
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
  serverClockOffsetMs: number;
  getServerNow: () => number;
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
    waitingEndsAt: round?.waitingEndsAt !== null && round?.waitingEndsAt !== undefined
      ? Number(round.waitingEndsAt)
      : null,
    startTime: round?.startedAt ? new Date(round.startedAt).getTime() : undefined,
    crashMultiplier: round?.crashMultiplier !== null && round?.crashMultiplier !== undefined
      ? Number(round.crashMultiplier)
      : undefined,
    serverSeedHash: typeof round?.serverSeedHash === 'string' ? round.serverSeedHash : undefined,
    serverSeed: typeof round?.serverSeed === 'string' ? round.serverSeed : null,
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

  // All 5 casino game engines, auth, and double-entry wallet ledger run on the Render Express backend.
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
  const [realtimeReconnectCount, setRealtimeReconnectCount] = useState(0);
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState(0);
  const serverClockOffsetRef = useRef(0);
  const wsConnectedRef = useRef(false);
  const activeRealtimeGameRef = useRef(getActiveRealtimeGame());
  const lastWsMessageAtRef = useRef(0);

  const [multiplier, setMultiplier] = useState<number>(1.0);
  const [authoritativeMultiplier, setAuthoritativeMultiplier] = useState<number>(1.0);
  const displayedMultiplierRef = useRef<number>(1.0);
  const localFlightOriginPerfRef = useRef<number | null>(null);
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

  const getServerNow = useCallback(() => Date.now() + serverClockOffsetRef.current, []);

  const updateServerClockOffset = useCallback((rawServerTime: unknown) => {
    if (rawServerTime === undefined || rawServerTime === null) return;
    const serverMs =
      typeof rawServerTime === 'number'
        ? rawServerTime
        : new Date(String(rawServerTime)).getTime();
    if (!Number.isFinite(serverMs) || serverMs <= 0) return;

    const measuredOffset = serverMs - Date.now();
    // Ignore obvious jitter when already aligned, smoothly converge otherwise
    if (Math.abs(measuredOffset - serverClockOffsetRef.current) > 150) {
      const nextOffset =
        serverClockOffsetRef.current === 0
          ? measuredOffset
          : Math.round(serverClockOffsetRef.current * 0.6 + measuredOffset * 0.4);
      serverClockOffsetRef.current = nextOffset;
      setServerClockOffsetMs(nextOffset);
    }
  }, []);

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

  const applyAviatorPayload = useCallback(
    (data: any, latencyMs = 0) => {
      if (!data?.round) return;
      const rawRound = data.round;
      updateServerClockOffset(data.serverTime ?? rawRound.serverTime);

      const mappedRound = mapAviatorRound(rawRound);
      const bets = Array.isArray(data.bets) ? data.bets : [];
      const incomingHistory = Array.isArray(data.history)
        ? data.history.map((h: any) => ({
            roundNumber: Number(h.roundNumber),
            crashMultiplier: Number(h.crashMultiplier),
          }))
        : null;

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

        if (mappedRound.status === 'RUNNING') {
          const serverNowMs = rawRound.serverTime
            ? new Date(rawRound.serverTime).getTime()
            : data.serverTime
            ? Number(data.serverTime)
            : getServerNow();
          const startedAtMs = rawRound.startedAt ? new Date(rawRound.startedAt).getTime() : serverNowMs;
          const elapsedFromServerMs = Math.max(0, serverNowMs - startedAtMs);
          const elapsedFromMultMs =
            safeMultiplier > 1.0 ? Math.max(0, (Math.log(safeMultiplier) / 0.06) * 1000) : elapsedFromServerMs;
          const syncedOriginPerf = performance.now() - Math.max(elapsedFromServerMs, elapsedFromMultMs) - latencyMs * 0.5;
          if (localFlightOriginPerfRef.current === null) {
            localFlightOriginPerfRef.current = syncedOriginPerf;
          } else {
            localFlightOriginPerfRef.current =
              localFlightOriginPerfRef.current * 0.75 + syncedOriginPerf * 0.25;
          }
        } else {
          localFlightOriginPerfRef.current = null;
        }

        setAuthoritativeMultiplier(safeMultiplier);
        notifyWalletSettlement('aviator', mappedRound.id, mappedRound.status);
      } else {
        setRealtimeStaleEventCount((c) => c + 1);
      }

      // High-frequency multiplier ticks intentionally omit the unchanged bet list.
      // Only recalculate cash-out wallet refreshes when a bet snapshot is present.
      if (Array.isArray(data.bets)) {
        const cashedOutCount = bets.filter((b: any) => b.status === 'WON' || b.status === 'CASHED_OUT').length;
        if (cashedOutCount > prevAviatorCashedCountRef.current && userRef.current) {
          void refreshWallet();
        }
        prevAviatorCashedCountRef.current = mappedRound.status === 'WAITING' ? 0 : cashedOutCount;
      }

      if (incomingHistory) {
        setRecentHistory(incomingHistory.slice(0, 20));
      }
      if (Array.isArray(data.bets) || incomingHistory) {
        setLastEvent({
          event: 'production:crash_state',
          data: { round: mappedRound, bets, history: incomingHistory ?? [] },
        });
      }
    },
    [getServerNow, notifyWalletSettlement, refreshWallet, updateServerClockOffset]
  );

  const applyRoulettePayload = useCallback(
    (data: any) => {
      if (!data?.round) return;
      updateServerClockOffset(data.serverTime);

      const round = mapRouletteRound(data.round);
      const history = Array.isArray(data.history)
        ? data.history.map((item: any) => ({
            number: Number(item?.result?.number ?? item?.number ?? 0),
            color: (item?.result?.color ?? item?.color ?? 'green') as 'red' | 'black' | 'green',
            timestamp: item?.timestamp,
          }))
        : null;
      const bets: RouletteBetFeedItem[] | null = Array.isArray(data.allBets)
        ? data.allBets.map((b: any) => ({
            id: String(b.id),
            username: b.username || 'Player',
            type: String(b.type),
            amount: String(b.amount),
            numbers: Array.isArray(b.numbers) ? b.numbers : undefined,
          }))
        : null;

      setRouletteRound(round);
      if (history) setRouletteHistory(history);
      if (bets) setRouletteLiveBets(bets);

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
    },
    [notifyWalletSettlement, updateServerClockOffset]
  );

  const applyDicePayload = useCallback(
    (data: any) => {
      if (!data?.round) return;
      updateServerClockOffset(data.serverTime);
      setDiceRound(data.round);
      if (Array.isArray(data.history)) {
        setDiceHistory(data.history);
      }
      if (Array.isArray(data.allBets)) {
        setDiceLiveBets(data.allBets);
      }
      if (data.round.status === 'RESULT') {
        notifyWalletSettlement('dice', data.round.id, data.round.status);
      }
    },
    [notifyWalletSettlement, updateServerClockOffset]
  );

  const applyDragonTigerPayload = useCallback(
    (data: any) => {
      if (!data?.round) return;
      updateServerClockOffset(data.serverTime);
      setDragonTigerRound(data.round);
      if (Array.isArray(data.history)) {
        setDragonTigerHistory(data.history);
      }
      if (Array.isArray(data.allBets)) {
        setDragonTigerLiveBets(data.allBets);
      }
      if (userRef.current?.id && Array.isArray(data.myBets)) {
        setDragonTigerMyBets(data.myBets);
      }
      if (data.round.status === 'RESULT') {
        notifyWalletSettlement('dragonTiger', data.round.id, data.round.status);
      }
    },
    [notifyWalletSettlement, updateServerClockOffset]
  );

  const applyAndarBaharPayload = useCallback(
    (data: any) => {
      if (!data?.round) return;
      updateServerClockOffset(data.serverTime);
      setAndarBaharRound(data.round);
      if (Array.isArray(data.history)) {
        setAndarBaharHistory(data.history);
      }
      if (Array.isArray(data.allBets)) {
        setAndarBaharLiveBets(data.allBets);
      }
      if (data.round.status === 'RESULT') {
        notifyWalletSettlement('andarBahar', data.round.id, data.round.status);
      }
    },
    [notifyWalletSettlement, updateServerClockOffset]
  );

  // Real-time WebSocket connection (/ws) so all players stay locked onto the exact same server round
  useEffect(() => {
    let active = true;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let reconnectAttempt = 0;

    const clearTimers = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const connect = () => {
      if (!active) return;
      clearTimers();

      let wsUrl: string;
      try {
        wsUrl = ApiClient.getWebSocketUrl();
      } catch {
        return;
      }

      try {
        socket = new WebSocket(wsUrl);
      } catch {
        const backoff = Math.min(5000, 1000 * Math.pow(1.5, reconnectAttempt));
        reconnectAttempt += 1;
        reconnectTimer = window.setTimeout(connect, backoff);
        return;
      }

      socket.onopen = () => {
        if (!active) {
          socket?.close();
          return;
        }
        wsConnectedRef.current = true;
        lastWsMessageAtRef.current = Date.now();
        reconnectAttempt = 0;
        setIsConnected(true);
        setIsRealtimeConnected(true);
        activeRealtimeGameRef.current = getActiveRealtimeGame();
        if (activeRealtimeGameRef.current) {
          socket?.send(JSON.stringify({ type: 'subscribe', game: activeRealtimeGameRef.current }));
        }

        pingTimer = window.setInterval(() => {
          if (socket && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: 'ping' }));
          }
        }, 20_000);
      };

      socket.onmessage = (event) => {
        if (!active) return;
        lastWsMessageAtRef.current = Date.now();
        try {
          const msg = JSON.parse(String(event.data || '{}'));
          if (msg.serverTime) {
            updateServerClockOffset(msg.serverTime);
          }

          if (msg.type === 'pong') {
            return;
          }

          const lag =
            typeof msg.serverTime === 'number'
              ? Math.max(0, Math.min(2000, Math.abs(Date.now() + serverClockOffsetRef.current - msg.serverTime)))
              : undefined;
          touchRoundSuccess(lag);

          if (msg.type === 'sync:init') {
            if (msg.aviator) applyAviatorPayload({ ...msg.aviator, serverTime: msg.serverTime }, lag ?? 0);
            if (msg.roulette) applyRoulettePayload({ ...msg.roulette, serverTime: msg.serverTime });
            if (msg.dice) applyDicePayload({ ...msg.dice, serverTime: msg.serverTime });
            if (msg.dragonTiger) applyDragonTigerPayload({ ...msg.dragonTiger, serverTime: msg.serverTime });
            if (msg.andarBahar) applyAndarBaharPayload({ ...msg.andarBahar, serverTime: msg.serverTime });
          } else if (msg.type === 'aviator:update') {
            applyAviatorPayload(msg, lag ?? 0);
          } else if (msg.type === 'roulette:update') {
            applyRoulettePayload(msg);
          } else if (msg.type === 'dice:update') {
            applyDicePayload(msg);
          } else if (msg.type === 'dragon_tiger:update') {
            applyDragonTigerPayload(msg);
          } else if (msg.type === 'andar_bahar:update') {
            applyAndarBaharPayload(msg);
          }
        } catch {
          // Ignore malformed WS frame
        }
      };

      socket.onclose = () => {
        wsConnectedRef.current = false;
        clearTimers();
        if (!active) return;
        setIsRealtimeConnected(false);
        setRealtimeReconnectCount((c) => c + 1);
        const backoff = Math.min(5000, 1000 * Math.pow(1.5, reconnectAttempt));
        reconnectAttempt += 1;
        reconnectTimer = window.setTimeout(connect, backoff);
      };

      socket.onerror = () => {
        wsConnectedRef.current = false;
      };
    };

    const onActiveGameChange = (event: Event) => {
      const detail = (event as CustomEvent<{ game: 'aviator' | 'roulette' | 'dice' | 'dragon_tiger' | 'andar_bahar'; active: boolean }>).detail;
      if (!detail?.game) return;
      if (detail.active) {
        activeRealtimeGameRef.current = detail.game;
        if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'subscribe', game: detail.game }));
      } else if (activeRealtimeGameRef.current === detail.game) {
        activeRealtimeGameRef.current = null;
        if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'unsubscribe' }));
      }
    };
    window.addEventListener('bigdaddy:active-realtime-game', onActiveGameChange);

    connect();

    return () => {
      window.removeEventListener('bigdaddy:active-realtime-game', onActiveGameChange);
      active = false;
      wsConnectedRef.current = false;
      clearTimers();
      if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
        socket.close();
      }
    };
  }, [
    applyAndarBaharPayload,
    applyAviatorPayload,
    applyDicePayload,
    applyDragonTigerPayload,
    applyRoulettePayload,
    touchRoundSuccess,
    updateServerClockOffset,
  ]);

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
        } else {
          setApiHealth('degraded');
          setIsConnected(true);
        }
      } catch {
        if (!mounted) return;
        setApiLastCheckedAt(Date.now());
        setApiHealth('offline');
        if (!wsConnectedRef.current) {
          setIsConnected(false);
          setIsRealtimeConnected(false);
          setRoundDataStatus('offline');
        }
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

  // HTTP fallback poll for Aviator / Crash (active when WebSocket is disconnected/stalled)
  useEffect(() => {
    let mounted = true;
    let inFlight = false;

    const pollAviator = async (force = false) => {
      if (inFlight || !mounted || activeRealtimeGameRef.current !== 'aviator') return;
      if (!force && wsConnectedRef.current && Date.now() - lastWsMessageAtRef.current < 3000) {
        return;
      }
      inFlight = true;
      const startedAt = performance.now();
      try {
        const data = await ApiClient.request<any>('/games/aviator/state');
        if (!mounted || !data?.round) return;

        const latency = Math.round(performance.now() - startedAt);
        touchRoundSuccess(latency);
        setPollingFallbackCount((c) => c + 1);
        applyAviatorPayload(data, latency);
      } catch (err: any) {
        if (!mounted) return;
        setLastRoundError(err?.message || 'Aviator state poll failed');
      } finally {
        inFlight = false;
      }
    };

    void pollAviator(false);
    const timer = window.setInterval(() => void pollAviator(false), 250);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [applyAviatorPayload, touchRoundSuccess]);

  // HTTP fallback poll for Roulette, Dice, Dragon Tiger & Andar Bahar (runs on mount & when WS is down/stalled)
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
        applyRoulettePayload(data);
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
        applyDicePayload(data);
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
        applyDragonTigerPayload(data);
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
        applyAndarBaharPayload(data);
      } catch {
        // Ignore transient poll errors
      } finally {
        andarBaharInFlight = false;
      }
    };

    const pollAllTables = () => {
      if (wsConnectedRef.current && Date.now() - lastWsMessageAtRef.current < 3000) return;
      switch (activeRealtimeGameRef.current) {
        case 'roulette': void pollRoulette(); break;
        case 'dice': void pollDice(); break;
        case 'dragon_tiger': void pollDragonTiger(); break;
        case 'andar_bahar': void pollAndarBahar(); break;
      }
    };

    pollAllTables();
    const timer = window.setInterval(pollAllTables, 1000);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [
    applyAndarBaharPayload,
    applyDicePayload,
    applyDragonTigerPayload,
    applyRoulettePayload,
    touchRoundSuccess,
  ]);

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
      localFlightOriginPerfRef.current = null;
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
      localFlightOriginPerfRef.current = null;
      setMultiplier(1.0);
      return;
    }

    const terminal = roundState.status === 'CRASHED' || roundState.status === 'SETTLED';
    if (terminal) {
      localFlightOriginPerfRef.current = null;
      displayedMultiplierRef.current = authoritativeMultiplierRef.current;
      setMultiplier(authoritativeMultiplierRef.current);
      return;
    }

    if (localFlightOriginPerfRef.current === null) {
      const seedMult = Math.max(1.0, authoritativeMultiplierRef.current);
      const seedElapsedMs = seedMult > 1.0 ? (Math.log(seedMult) / 0.06) * 1000 : 0;
      localFlightOriginPerfRef.current = performance.now() - seedElapsedMs;
    }

    let frame = 0;
    let previousTimestamp: number | null = null;
    const animate = (timestamp: number) => {
      if (previousTimestamp === null) previousTimestamp = timestamp;
      const deltaMs = Math.min(50, Math.max(0, timestamp - previousTimestamp));
      previousTimestamp = timestamp;

      const originPerf = localFlightOriginPerfRef.current ?? timestamp;
      const elapsedSec = Math.max(0, (timestamp - originPerf) / 1000);
      const continuousTarget = Math.max(1.0, Math.exp(0.06 * elapsedSec));

      const current = displayedMultiplierRef.current;
      const target = Math.max(current, authoritativeMultiplierRef.current, continuousTarget);
      const difference = target - current;
      const blend = 1 - Math.exp(-deltaMs / 40);
      const nextValue = difference <= 0.0002 ? target : current + difference * blend;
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
        serverClockOffsetMs,
        getServerNow,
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
