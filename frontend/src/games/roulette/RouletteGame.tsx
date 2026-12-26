import { useActiveRealtimeGame } from '../../hooks/useActiveRealtimeGame';
import React, { useState, useEffect, useRef } from 'react';
import { toPaise, formatINR } from '../../../../shared/src/utils/money';
import {
  ArrowLeft,
  Volume2,
  VolumeX,
  Sparkles,
  Coins,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  Timer,
  X,
  Flame,
} from 'lucide-react';
import { RouletteWheel, RED_SET } from './RouletteWheel';
import { rouletteAudio } from './RouletteAudio';
import { emitGameResultPopup } from '../../components/common/GameResultPopup';
import { RouletteApi } from './roulette.api';
import { useAuth } from '../../context/AuthContext';
import { useGameState } from '../../context/GameStateContext';
import { UserRole } from '../../../../shared/src/types';

interface RouletteBet {
  id: string;
  type: string;
  numbers: number[];
  amount: number;
}

const CHIP_VALUES = [10, 50, 100, 500, 1000, 5000];

export const RouletteGame: React.FC<{ onBackToLobby: () => void }> = ({ onBackToLobby }) => {
  useActiveRealtimeGame('roulette');
  const { user, wallet, refreshWallet } = useAuth();
  const { rouletteRound: polledRound, rouletteHistory: polledHistory, getServerNow } = useGameState();
  const [authoritativeRound, setAuthoritativeRound] = useState<any | null>(null);
  const [authoritativeHistory, setAuthoritativeHistory] = useState<any[]>([]);
  // Prefer live WebSocket-synced GameStateContext round once initialized so all players see transitions together.
  const hasLivePolledRound = Boolean(polledRound?.id && polledRound.id !== 'round-roulette-init');
  const rouletteRound = hasLivePolledRound ? polledRound : (authoritativeRound ?? polledRound);
  const rouletteHistory =
    hasLivePolledRound && polledHistory.length > 0
      ? polledHistory
      : authoritativeHistory.length > 0
      ? authoritativeHistory
      : polledHistory;

  const [selectedChip, setSelectedChip] = useState<number>(50);
  // Staged bets in user's betting UI
  const [currentBets, setCurrentBets] = useState<RouletteBet[]>([]);
  const [betHistoryStack, setBetHistoryStack] = useState<RouletteBet[][]>([]);
  const [previousBets, setPreviousBets] = useState<RouletteBet[]>([]);
  // Confirmed/locked bets sent to server for the current round
  const [lockedBets, setLockedBets] = useState<RouletteBet[]>([]);
  const [isSubmittingBet, setIsSubmittingBet] = useState<boolean>(false);

  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [showFairnessModal, setShowFairnessModal] = useState<boolean>(false);
  const [gameAvailability, setGameAvailability] = useState<'checking' | 'active' | 'unavailable'>('checking');

  // Live timer ticker for smooth seconds countdown
  const [timeLeftSec, setTimeLeftSec] = useState<number>(14);
  const [myWinResult, setMyWinResult] = useState<{ totalPayout: number; netProfit: number } | null>(null);
  const [lastSettledNumber, setLastSettledNumber] = useState<number | null>(null);
  const [serverMyBets, setServerMyBets] = useState<any[]>([]);

  const lastProcessedRoundIdRef = useRef<string | null>(null);
  const lastSettledResultIdRef = useRef<string | null>(null);

  // Initialize lastSettledNumber from history on mount
  useEffect(() => {
    if (authoritativeRound && lastSettledNumber === null && rouletteHistory.length > 0) {
      setLastSettledNumber(rouletteHistory[0].number);
    }
  }, [authoritativeRound, rouletteHistory, lastSettledNumber]);

  const handleSpinComplete = (landedNum: number) => {
    setLastSettledNumber(landedNum);
  };

  // Sync Roulette availability, myBets, and history on mount, round transitions, and as a safety check
  useEffect(() => {
    let mounted = true;
    let latestRequestId = 0;
    const refreshAvailability = async () => {
      const requestId = ++latestRequestId;
      try {
        const data: any = await RouletteApi.getState();
        // A slow older poll must never overwrite a newer round snapshot.
        if (!mounted || requestId !== latestRequestId) return;
        const ready = data?.status === 'ACTIVE' && Boolean(data?.round) && data?.gameStateUnavailable !== true;
        if (ready) {
          setAuthoritativeRound(data.round);
          setAuthoritativeHistory(Array.isArray(data.history) ? data.history.map((item: any) => ({
            number: item.result?.number ?? item.number,
            color: item.result?.color ?? item.color,
            roundNumber: item.roundNumber,
            timestamp: item.timestamp,
          })) : []);
          if (Array.isArray(data.myBets)) {
            setServerMyBets(data.myBets);
            const syncedLocked: RouletteBet[] = data.myBets.map((b: any) => ({
              id: b.id,
              type: b.type,
              numbers: Array.isArray(b.numbers) ? b.numbers : [],
              amount: Number(b.amount) || 0,
            }));
            setLockedBets(syncedLocked);
          }
        } else {
          setAuthoritativeRound(null);
          setAuthoritativeHistory([]);
          setServerMyBets([]);
        }
        setGameAvailability(ready ? 'active' : 'unavailable');
      } catch {
        if (mounted && requestId === latestRequestId) setGameAvailability('unavailable');
      }
    };

    void refreshAvailability();
    const interval = window.setInterval(() => void refreshAvailability(), 3500);
    return () => {
      mounted = false;
      window.clearInterval(interval);
    };
  }, [polledRound?.id, polledRound?.status, user?.id]);

  // Update timer countdown every 200ms based on server-aligned round phase endsAt timestamp
  useEffect(() => {
    const interval = setInterval(() => {
      const now = getServerNow();
      if (rouletteRound.status === 'BETTING') {
        const diff = Math.max(0, Math.ceil((rouletteRound.bettingEndsAt - now) / 1000));
        setTimeLeftSec(diff);
      } else if (rouletteRound.status === 'SPINNING' && rouletteRound.spinEndsAt) {
        const diff = Math.max(0, Math.ceil((rouletteRound.spinEndsAt - now) / 1000));
        setTimeLeftSec(diff);
      } else {
        setTimeLeftSec(0);
      }
    }, 200);

    return () => clearInterval(interval);
  }, [rouletteRound.status, rouletteRound.bettingEndsAt, rouletteRound.spinEndsAt, getServerNow]);

  // Handle round transitions, authoritative result announcement & automatic reset
  useEffect(() => {
    // When round changes to BETTING, clear locked bets and stage fresh round
    if (rouletteRound.id !== lastProcessedRoundIdRef.current) {
      lastProcessedRoundIdRef.current = rouletteRound.id;
      if (rouletteRound.status === 'BETTING') {
        setLockedBets([]);
        setCurrentBets([]);
        setBetHistoryStack([]);
        setMyWinResult(null);
        void refreshWallet();
      }
    }

    // Populate win banner & refresh wallet once when authoritative backend RESULT arrives
    if (
      rouletteRound.status === 'RESULT' &&
      rouletteRound.id &&
      lastSettledResultIdRef.current !== rouletteRound.id
    ) {
      lastSettledResultIdRef.current = rouletteRound.id;
      const winNum = rouletteRound.winningNumber;
      if (winNum !== null && winNum !== undefined) {
        setLastSettledNumber(winNum);
        const settledSource = serverMyBets.length > 0 ? serverMyBets : lockedBets;
        if (settledSource.length > 0) {
          let totalWin = 0;
          let totalBet = 0;
          for (const b of settledSource) {
            const amt = Number(b.amount) || 0;
            totalBet += amt;
            if (b.payout !== undefined) {
              totalWin += Number(b.payout) || 0;
            } else if (checkBetWinLocal({ type: b.type, numbers: b.numbers || [] }, winNum)) {
              totalWin += amt * getMultiplierLocal(b.type);
            }
          }
          if (totalBet > 0) emitGameResultPopup({ game: 'Roulette', kind: totalWin > 0 ? 'win' : 'loss' });
          if (totalWin > 0) {
            setMyWinResult({ totalPayout: totalWin, netProfit: totalWin - totalBet });
            rouletteAudio.playWinFanfare();
          } else {
            setMyWinResult({ totalPayout: 0, netProfit: -totalBet });
          }
        }
      }
      void refreshWallet();
    }
  }, [rouletteRound.id, rouletteRound.status, rouletteRound.winningNumber, lockedBets, serverMyBets, refreshWallet]);

  // Round outcomes and settlement are read from the backend state poll above.

  const toggleSound = () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    rouletteAudio.enabled = next;
  };

  const stagedBetTotal = currentBets.reduce((acc, b) => acc + b.amount, 0);
  const lockedBetTotal = lockedBets.reduce((acc, b) => acc + b.amount, 0);

  // Local multiplier table
  const getMultiplierLocal = (type: string): number => {
    switch (type) {
      case 'straight': return 36;
      case 'split': return 18;
      case 'street': return 12;
      case 'corner': return 9;
      case 'line': return 6;
      default: return 0;
    }
  };

  // Local bet win evaluator
  const checkBetWinLocal = (bet: { type: string; numbers: number[] }, num: number): boolean => {
    if (num === 0) {
      return bet.numbers.includes(0);
    }
    switch (bet.type) {
      case 'straight':
      case 'split':
      case 'street':
      case 'corner':
      case 'line':
        return bet.numbers.includes(num);
      default:
        return false;
    }
  };

  // Place or adjust a bet in the staging pool
  const placeBet = (type: string, numbers: number[]) => {
    if (rouletteRound.status !== 'BETTING') {
      setErrorMessage('Bets are closed! Wheel is spinning. Next round starts shortly.');
      setTimeout(() => setErrorMessage(null), 3000);
      return;
    }

    const currentBalance = wallet ? toPaise(wallet.balance) : 0n;
    if (toPaise(stagedBetTotal + selectedChip) > currentBalance) {
      setErrorMessage(`Insufficient token balance! (Available: ${formatINR(wallet?.balance ?? '0')})`);
      setTimeout(() => setErrorMessage(null), 3000);
      return;
    }

    rouletteAudio.playChipSound();
    setBetHistoryStack((prev) => [...prev, [...currentBets]]);

    setCurrentBets((prev) => {
      const existingIdx = prev.findIndex(
        (b) => b.type === type && JSON.stringify(b.numbers) === JSON.stringify(numbers)
      );

      if (existingIdx >= 0) {
        const updated = [...prev];
        updated[existingIdx] = {
          ...updated[existingIdx],
          amount: updated[existingIdx].amount + selectedChip,
        };
        return updated;
      } else {
        const newBet: RouletteBet = {
          id: `bet-${type}-${Date.now()}-${Math.random().toString(36).substring(2, 5)}`,
          type,
          numbers,
          amount: selectedChip,
        };
        return [...prev, newBet];
      }
    });
  };

  // Clear staged bets
  const clearBets = () => {
    if (rouletteRound.status !== 'BETTING' || currentBets.length === 0) return;
    setBetHistoryStack((prev) => [...prev, [...currentBets]]);
    setCurrentBets([]);
  };

  // Undo last staged bet
  const undoLastBet = () => {
    if (rouletteRound.status !== 'BETTING' || betHistoryStack.length === 0) return;
    const last = betHistoryStack[betHistoryStack.length - 1];
    setBetHistoryStack((prev) => prev.slice(0, -1));
    setCurrentBets(last);
  };

  // Double current staged bets (2x)
  const doubleBets = () => {
    if (rouletteRound.status !== 'BETTING' || currentBets.length === 0) return;
    const currentBalance = wallet ? toPaise(wallet.balance) : 0n;
    if (toPaise(stagedBetTotal * 2) > currentBalance) {
      setErrorMessage('Insufficient balance to double bets');
      setTimeout(() => setErrorMessage(null), 3000);
      return;
    }
    setBetHistoryStack((prev) => [...prev, [...currentBets]]);
    setCurrentBets((prev) =>
      prev.map((b) => ({
        ...b,
        amount: b.amount * 2,
      }))
    );
  };

  // Rebet previous spin's bets
  const rebetPrevious = () => {
    if (rouletteRound.status !== 'BETTING' || previousBets.length === 0) return;
    const prevTotal = previousBets.reduce((a, b) => a + b.amount, 0);
    const currentBalance = wallet ? toPaise(wallet.balance) : 0n;
    if (toPaise(prevTotal) > currentBalance) {
      setErrorMessage('Insufficient balance to rebet previous stake');
      setTimeout(() => setErrorMessage(null), 3000);
      return;
    }
    setBetHistoryStack((prev) => [...prev, [...currentBets]]);
    setCurrentBets([...previousBets]);
  };

  // Authoritatively lock in staged bets to the server round
  const handleLockInBets = async () => {
    if (rouletteRound.status !== 'BETTING') {
      setErrorMessage('Betting closed for this round!');
      setTimeout(() => setErrorMessage(null), 3000);
      return;
    }
    if (currentBets.length === 0) {
      setErrorMessage('Place chips on the table first!');
      setTimeout(() => setErrorMessage(null), 3000);
      return;
    }
    if (!user || user.role !== UserRole.PLAYER) {
      setErrorMessage('Only Player accounts can place bets');
      setTimeout(() => setErrorMessage(null), 3000);
      return;
    }

    setIsSubmittingBet(true);
    setErrorMessage(null);

    try {
      const payload = {
        bets: currentBets.map((b) => ({
          type: b.type,
          numbers: b.numbers,
          amount: b.amount.toString(),
        })),
      };

      const res: any = await RouletteApi.placeBet(payload, rouletteRound.id, user.id);
      if (res && res.success) {
        rouletteAudio.playChipSound();
        setPreviousBets([...lockedBets, ...currentBets]);
        setLockedBets((prev) => [...prev, ...currentBets]);
        setCurrentBets([]);
        setBetHistoryStack([]);
        setSuccessMessage(`Locked ${res.betCount} bet(s) totaling ₹${res.totalBet} for Round #${rouletteRound.roundNumber}!`);
        setTimeout(() => setSuccessMessage(null), 3500);
        await refreshWallet();
      }
    } catch (err: any) {
      setErrorMessage(err.message || 'Error locking in bets');
      setTimeout(() => setErrorMessage(null), 4000);
    } finally {
      setIsSubmittingBet(false);
    }
  };

  const getNumberBetAmount = (num: number) => {
    let sum = 0;
    const all = [...lockedBets, ...currentBets];
    for (const b of all) {
      if (b.type === 'straight' && b.numbers.includes(num)) {
        sum += b.amount;
      }
    }
    return sum;
  };

  // Highlight winning cells ONLY after settlement (RESULT), never spoil during SPINNING
  const isWinningNumber = (num: number) => {
    if (rouletteRound.status !== 'RESULT') return false;
    return (rouletteRound.winningNumber ?? lastSettledNumber) === num;
  };

  const activeDisplayNum =
    rouletteRound.status === 'RESULT'
      ? (rouletteRound.winningNumber ?? lastSettledNumber ?? (rouletteHistory[0]?.number ?? null))
      : null;

  const winningColor =
    activeDisplayNum !== null && activeDisplayNum !== undefined
      ? activeDisplayNum === 0
        ? 'green'
        : RED_SET.has(activeDisplayNum)
        ? 'red'
        : 'black'
      : null;

  // A pending state request is normal during initial connection. Do not label the game
  // unavailable until the authoritative API has actually failed or reported it inactive.
  if (gameAvailability === 'checking') {
    return (
      <div
        className="min-h-[60vh] w-full flex items-center justify-center px-4 py-8 text-zinc-100"
        role="status"
        aria-live="polite"
      >
        <div className="w-full max-w-md rounded-2xl border border-zinc-700 bg-zinc-900 p-6 text-center shadow-xl">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-amber-500/40 bg-amber-500/10 text-amber-300">
            <ShieldCheck size={26} className="animate-pulse" />
          </div>
          <h2 className="text-xl font-bold text-white">Connecting to Roulette...</h2>
          <p className="mt-2 text-sm leading-6 text-zinc-300">
            Loading the live round and syncing with the game server.
          </p>
          <div className="mx-auto mt-5 h-5 w-5 animate-spin rounded-full border-2 border-zinc-600 border-t-amber-400" />
        </div>
      </div>
    );
  }

  if (gameAvailability === 'unavailable') {
    return (
      <div className="min-h-[60vh] w-full flex items-center justify-center px-4 py-8 text-zinc-100">
        <div className="w-full max-w-md rounded-2xl border border-zinc-700 bg-zinc-900 p-6 text-center shadow-xl">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-amber-500/40 bg-amber-500/10 text-amber-300">
            <ShieldCheck size={26} />
          </div>
          <h2 className="text-xl font-bold text-white">Roulette is temporarily unavailable</h2>
          <p className="mt-2 text-sm leading-6 text-zinc-300">
            The game server could not provide an active round. Please try again shortly.
          </p>
          <button
            type="button"
            onClick={onBackToLobby}
            className="mt-5 rounded-lg border border-zinc-600 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-800"
          >
            Back to games
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full px-2 py-1.5 space-y-1.5 text-zinc-100 pb-12 select-none">
      {/* 1. TOP STATUS BAR: Back Navigation, Round Badge, Recent History */}
      <div className="flex items-center justify-between gap-1.5 bg-zinc-900/90 border border-zinc-800/80 rounded-xl px-2.5 py-1.5">
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onBackToLobby}
            className="p-1.5 rounded-lg bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 hover:text-white border border-zinc-700/60 transition active:scale-95"
            title="Back to Lobby"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
          </button>
          <div className="flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-800/80 border border-zinc-700/60 shadow-sm">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
            <span className="text-[10px] font-mono font-bold text-amber-300">
              #{rouletteRound.roundNumber}
            </span>
          </div>
        </div>

        {/* Scrollable Recent Roulette Numbers Bar (Exact match with settled ball pocket) */}
        <div className="flex-1 flex items-center gap-1.5 overflow-x-auto scrollbar-none py-0.5 px-1 justify-center">
          <span className="text-[9px] font-mono font-bold text-amber-400/90 uppercase tracking-wider shrink-0 hidden sm:inline">
            History:
          </span>
          {rouletteHistory.slice(0, 9).map((h, i) => {
            const isLatest = i === 0;
            return (
              <div key={i} className="relative shrink-0 flex items-center justify-center">
                <span
                  className={`w-6 h-6 flex items-center justify-center rounded-full text-[10px] font-mono font-bold border shrink-0 leading-none shadow-sm transition-all ${
                    isLatest
                      ? 'ring-2 ring-yellow-400 scale-105 shadow-md shadow-yellow-500/40 z-10 font-black'
                      : 'opacity-90'
                  } ${
                    h.number === 0
                      ? 'bg-emerald-600 text-white border-emerald-400 shadow-emerald-500/20'
                      : h.color === 'red'
                      ? 'bg-red-600 text-white border-red-500 shadow-red-500/20'
                      : 'bg-zinc-800 text-zinc-200 border-zinc-600'
                  }`}
                  title={isLatest ? `Ball Landed on #${h.number} (${h.color.toUpperCase()}) - Latest Result` : `Pocket #${h.number}`}
                >
                  {h.number}
                </span>
                {isLatest && (
                  <span className="absolute -top-1 -right-0.5 w-2 h-2 rounded-full bg-yellow-400 animate-ping pointer-events-none" />
                )}
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={toggleSound}
            className="p-1.5 text-zinc-400 hover:text-amber-300 transition rounded-lg hover:bg-zinc-800"
            title={soundEnabled ? 'Mute Sound' : 'Enable Sound'}
          >
            {soundEnabled ? <Volume2 className="w-4 h-4 text-amber-400" /> : <VolumeX className="w-4 h-4 text-zinc-500" />}
          </button>
          <button
            onClick={() => setShowFairnessModal(true)}
            className="p-1.5 text-zinc-400 hover:text-emerald-300 transition rounded-lg hover:bg-zinc-800"
            title="Provably Fair RNG"
          >
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
          </button>
        </div>
      </div>

      {/* 2. COMPACT COUNTDOWN (CHINADHI COUNTDOWN) */}
      <div className="flex items-center justify-between bg-zinc-900/90 border border-zinc-800/80 rounded-xl px-2.5 py-1.5 shadow-sm">
        <div className="flex items-center gap-2">
          {rouletteRound.status === 'BETTING' && (
            <div className="flex items-center gap-1.5 text-emerald-400">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping"></span>
              <span className="text-[11px] font-bold uppercase tracking-wider">Place Your Bets</span>
            </div>
          )}
          {rouletteRound.status === 'SPINNING' && (
            <div className="flex items-center gap-1.5 text-amber-300">
              <Flame className="w-3.5 h-3.5 animate-spin text-amber-400" />
              <span className="text-[11px] font-bold uppercase tracking-wider">Wheel Spinning</span>
            </div>
          )}
          {rouletteRound.status === 'RESULT' && (
            <div className="flex items-center gap-1.5 text-yellow-300">
              <Sparkles className="w-3.5 h-3.5 text-yellow-400 animate-pulse" />
              <span className="text-[11px] font-bold uppercase tracking-wider">
                Winning: #{rouletteRound.winningNumber ?? activeDisplayNum} ({winningColor?.toUpperCase()})
              </span>
            </div>
          )}
        </div>

        {/* Small Countdown Timer Badge */}
        <div className="flex items-center gap-1.5">
          <Timer className="w-3.5 h-3.5 text-zinc-400" />
          {rouletteRound.status === 'BETTING' && (
            <span className="font-mono text-xs font-black text-emerald-400 bg-emerald-950/60 px-2 py-0.5 rounded border border-emerald-600/40">
              {timeLeftSec}s
            </span>
          )}
          {rouletteRound.status === 'SPINNING' && (
            <span className="font-mono text-xs font-black text-amber-300 bg-amber-950/60 px-2 py-0.5 rounded border border-amber-600/40">
              {timeLeftSec}s
            </span>
          )}
          {rouletteRound.status === 'RESULT' && (
            <span className="font-mono text-[10px] font-bold text-zinc-400 bg-zinc-800/80 px-2 py-0.5 rounded border border-zinc-700/50">
              Next round...
            </span>
          )}
        </div>
      </div>

      {/* 3. COMPACT PERSONAL WIN / LOSS RESULT POPUP */}
      {rouletteRound.status === 'RESULT' && myWinResult && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-24 left-1/2 z-50 w-[min(88vw,320px)] -translate-x-1/2 rounded-xl border px-3 py-2 text-center shadow-2xl backdrop-blur-md animate-in fade-in slide-in-from-bottom-2 ${
            myWinResult.totalPayout > 0
              ? 'border-emerald-400/60 bg-emerald-950/95'
              : 'border-red-400/60 bg-red-950/95'
          }`}
        >
          <div className={`flex items-center justify-center gap-1.5 text-xs font-black tracking-wide ${
            myWinResult.totalPayout > 0 ? 'text-emerald-300' : 'text-red-300'
          }`}>
            {myWinResult.totalPayout > 0
              ? <Sparkles className="h-4 w-4 text-yellow-300" />
              : <AlertCircle className="h-4 w-4 text-red-300" />}
            <span>
              {myWinResult.totalPayout > 0
                ? `YOU WON ${formatINR(myWinResult.totalPayout)}!`
                : `YOU LOST ${formatINR(Math.max(0, -myWinResult.netProfit))}`}
            </span>
          </div>
          <div className="mt-0.5 text-[10px] font-medium text-zinc-200">
            {myWinResult.totalPayout > 0
              ? `+${formatINR(myWinResult.netProfit)} net profit`
              : 'Better luck next round'}
          </div>
        </div>
      )}

      {/* Alerts */}
      {errorMessage && (
        <div className="flex items-center gap-2 p-2 rounded-lg bg-red-950/80 border border-red-800/60 text-red-200 text-xs">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
          <span>{errorMessage}</span>
        </div>
      )}
      {successMessage && (
        <div className="flex items-center gap-2 p-2 rounded-lg bg-emerald-950/80 border border-emerald-800/60 text-emerald-200 text-xs">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
          <span>{successMessage}</span>
        </div>
      )}

      {/* 4. 3D ROULETTE WHEEL COMPONENT */}
      <div className="w-full flex flex-col items-center justify-center py-1">
        <RouletteWheel
          isSpinning={rouletteRound.status === 'SPINNING'}
          targetNumber={
            rouletteRound.status === 'SPINNING'
              ? (rouletteRound.winningNumber ?? 0)
              : (lastSettledNumber ?? rouletteRound.winningNumber ?? (rouletteHistory[0]?.number ?? 0))
          }
          spinEndsAt={rouletteRound.status === 'SPINNING' ? rouletteRound.spinEndsAt : null}
          spinDuration={9500}
          getServerNow={getServerNow}
          size={255}
          onSpinComplete={handleSpinComplete}
        />

        {/* Quick Spin Action & Synced Pocket Status */}
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
          {rouletteRound.status === 'SPINNING' ? (
            <div className="flex items-center gap-1.5 px-3 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[11px] font-mono font-bold animate-pulse">
              <Flame className="w-3.5 h-3.5 animate-spin text-amber-400" />
              <span>WHEEL SPINNING • SERVER RESULT PENDING</span>
            </div>
          ) : null}

          {/* Landed pocket indicator showing exact same number as History */}
          {lastSettledNumber !== null && rouletteRound.status !== 'SPINNING' && (
            <div className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-zinc-900/90 border border-amber-500/30 text-[11px] shadow-sm">
              <span className="text-zinc-400 text-[10px]">Ball Pocket:</span>
              <span
                className={`w-4 h-4 rounded-full flex items-center justify-center font-mono font-black text-[9px] text-white shadow-sm ${
                  lastSettledNumber === 0
                    ? 'bg-emerald-600'
                    : RED_SET.has(lastSettledNumber)
                    ? 'bg-red-600'
                    : 'bg-zinc-800 border border-zinc-600'
                }`}
              >
                {lastSettledNumber}
              </span>
              <span className="font-mono font-bold text-yellow-400 text-[11px]">
                {lastSettledNumber === 0
                  ? '0 GREEN'
                  : `${lastSettledNumber} (${RED_SET.has(lastSettledNumber) ? 'RED' : 'BLACK'})`}
              </span>
              <span className="text-emerald-400 font-semibold text-[10px] flex items-center gap-0.5">
                <CheckCircle2 className="w-3 h-3" />
                <span>In History</span>
              </span>
            </div>
          )}
        </div>
      </div>

      {/* 5. BETTING BOARD / TABLE GRID */}
      <div className="w-full bg-emerald-950/40 border border-emerald-900/60 rounded-xl p-2 shadow-inner">
          {/* A. ZERO POCKET */}
          <div className="mb-1">
            <button
              onClick={() => placeBet('straight', [0])}
              className={`w-full py-2 rounded-lg font-mono font-black text-sm border transition relative active:scale-95 flex items-center justify-center gap-1.5 ${
                isWinningNumber(0)
                  ? 'bg-emerald-400 text-black border-yellow-400 ring-2 ring-yellow-400 shadow-lg'
                  : 'bg-emerald-700/80 hover:bg-emerald-600 text-white border-emerald-500/80 shadow-sm'
              }`}
            >
              <span>0 (GREEN)</span>
              {getNumberBetAmount(0) > 0 && (
                <span className="bg-amber-400 text-black font-mono font-bold text-[10px] px-1.5 py-0.2 rounded-full shadow">
                  ₹{getNumberBetAmount(0)}
                </span>
              )}
            </button>
          </div>

          {/* B. MAIN 3x12 NUMBERS GRID */}
          <div className="grid grid-cols-12 gap-1">
            {/* Row 3 (3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 33, 36) */}
            {[3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 33, 36].map((num) => {
              const isRed = RED_SET.has(num);
              const betAmt = getNumberBetAmount(num);
              const isWinner = isWinningNumber(num);
              return (
                <button
                  key={num}
                  onClick={() => placeBet('straight', [num])}
                  className={`h-9 rounded font-mono font-bold text-[11px] border flex flex-col items-center justify-center relative active:scale-90 transition ${
                    isWinner
                      ? 'bg-yellow-400 text-black border-yellow-300 ring-2 ring-yellow-300 shadow-lg font-black'
                      : isRed
                      ? 'bg-red-700/90 hover:bg-red-600 text-white border-red-500/70'
                      : 'bg-zinc-900/90 hover:bg-zinc-800 text-zinc-200 border-zinc-700/70'
                  }`}
                >
                  <span>{num}</span>
                  {betAmt > 0 && (
                    <span className="absolute -top-1 -right-1 bg-amber-400 text-black text-[8px] font-mono font-black px-1 rounded-full shadow border border-amber-600">
                      {betAmt >= 1000 ? `${(betAmt / 1000).toFixed(0)}k` : betAmt}
                    </span>
                  )}
                </button>
              );
            })}

            {/* Row 2 (2, 5, 8, 11, 14, 17, 20, 23, 26, 29, 32, 35) */}
            {[2, 5, 8, 11, 14, 17, 20, 23, 26, 29, 32, 35].map((num) => {
              const isRed = RED_SET.has(num);
              const betAmt = getNumberBetAmount(num);
              const isWinner = isWinningNumber(num);
              return (
                <button
                  key={num}
                  onClick={() => placeBet('straight', [num])}
                  className={`h-9 rounded font-mono font-bold text-[11px] border flex flex-col items-center justify-center relative active:scale-90 transition ${
                    isWinner
                      ? 'bg-yellow-400 text-black border-yellow-300 ring-2 ring-yellow-300 shadow-lg font-black'
                      : isRed
                      ? 'bg-red-700/90 hover:bg-red-600 text-white border-red-500/70'
                      : 'bg-zinc-900/90 hover:bg-zinc-800 text-zinc-200 border-zinc-700/70'
                  }`}
                >
                  <span>{num}</span>
                  {betAmt > 0 && (
                    <span className="absolute -top-1 -right-1 bg-amber-400 text-black text-[8px] font-mono font-black px-1 rounded-full shadow border border-amber-600">
                      {betAmt >= 1000 ? `${(betAmt / 1000).toFixed(0)}k` : betAmt}
                    </span>
                  )}
                </button>
              );
            })}

            {/* Row 1 (1, 4, 7, 10, 13, 16, 19, 22, 25, 28, 31, 34) */}
            {[1, 4, 7, 10, 13, 16, 19, 22, 25, 28, 31, 34].map((num) => {
              const isRed = RED_SET.has(num);
              const betAmt = getNumberBetAmount(num);
              const isWinner = isWinningNumber(num);
              return (
                <button
                  key={num}
                  onClick={() => placeBet('straight', [num])}
                  className={`h-9 rounded font-mono font-bold text-[11px] border flex flex-col items-center justify-center relative active:scale-90 transition ${
                    isWinner
                      ? 'bg-yellow-400 text-black border-yellow-300 ring-2 ring-yellow-300 shadow-lg font-black'
                      : isRed
                      ? 'bg-red-700/90 hover:bg-red-600 text-white border-red-500/70'
                      : 'bg-zinc-900/90 hover:bg-zinc-800 text-zinc-200 border-zinc-700/70'
                  }`}
                >
                  <span>{num}</span>
                  {betAmt > 0 && (
                    <span className="absolute -top-1 -right-1 bg-amber-400 text-black text-[8px] font-mono font-black px-1 rounded-full shadow border border-amber-600">
                      {betAmt >= 1000 ? `${(betAmt / 1000).toFixed(0)}k` : betAmt}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

      {/* 6. CHIP VALUE SELECTOR BAR */}
      <div className="flex items-center justify-between gap-1 bg-zinc-900/80 p-1.5 rounded-xl border border-zinc-800">
        <div className="flex items-center gap-1 text-[10px] text-zinc-400 font-medium px-1">
          <Coins className="w-3.5 h-3.5 text-amber-400" />
          <span>Chip:</span>
        </div>
        <div className="flex-1 flex items-center justify-around gap-1 overflow-x-auto scrollbar-none py-0.5">
          {CHIP_VALUES.map((val) => {
            const isSelected = selectedChip === val;
            return (
              <button
                key={val}
                onClick={() => {
                  setSelectedChip(val);
                  rouletteAudio.playChipSound();
                }}
                className={`w-9 h-9 rounded-full font-mono font-black text-[10px] flex items-center justify-center transition shrink-0 active:scale-95 border-2 shadow-md ${
                  isSelected
                    ? 'ring-2 ring-amber-400 scale-105 border-yellow-300'
                    : 'opacity-80 hover:opacity-100 border-zinc-700'
                } ${
                  val === 10
                    ? 'bg-blue-600 text-white'
                    : val === 50
                    ? 'bg-red-600 text-white'
                    : val === 100
                    ? 'bg-emerald-600 text-white'
                    : val === 500
                    ? 'bg-purple-600 text-white'
                    : val === 1000
                    ? 'bg-amber-600 text-white'
                    : 'bg-zinc-800 text-amber-300'
                }`}
              >
                {val >= 1000 ? `${val / 1000}k` : val}
              </button>
            );
          })}
        </div>
      </div>

      {/* 8. ACTION CONTROLS & LOCK IN BET BUTTON */}
      <div className="space-y-1.5">
        {/* Quick Utilities (Undo, Clear, Double, Rebet) */}
        <div className="grid grid-cols-4 gap-1">
          <button
            onClick={undoLastBet}
            disabled={rouletteRound.status !== 'BETTING' || betHistoryStack.length === 0}
            className="py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 disabled:opacity-30 text-zinc-300 text-[10px] font-semibold border border-zinc-800 transition active:scale-95"
          >
            Undo
          </button>
          <button
            onClick={clearBets}
            disabled={rouletteRound.status !== 'BETTING' || currentBets.length === 0}
            className="py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 disabled:opacity-30 text-zinc-300 text-[10px] font-semibold border border-zinc-800 transition active:scale-95"
          >
            Clear
          </button>
          <button
            onClick={doubleBets}
            disabled={rouletteRound.status !== 'BETTING' || currentBets.length === 0}
            className="py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 disabled:opacity-30 text-zinc-300 text-[10px] font-semibold border border-zinc-800 transition active:scale-95"
          >
            2x Double
          </button>
          <button
            onClick={rebetPrevious}
            disabled={rouletteRound.status !== 'BETTING' || previousBets.length === 0}
            className="py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 disabled:opacity-30 text-zinc-300 text-[10px] font-semibold border border-zinc-800 transition active:scale-95"
          >
            Rebet
          </button>
        </div>

        {/* Lock In / Place Bet Button */}
        {rouletteRound.status === 'BETTING' ? (
          <button
            onClick={handleLockInBets}
            disabled={isSubmittingBet || currentBets.length === 0}
            className="w-full py-3 rounded-xl font-black text-sm bg-gradient-to-r from-emerald-500 via-teal-500 to-emerald-600 hover:from-emerald-400 hover:to-teal-500 text-black shadow-lg shadow-emerald-500/20 active:scale-98 transition flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {isSubmittingBet ? (
              <span className="animate-pulse">Locking In Bets...</span>
            ) : currentBets.length > 0 ? (
              <>
                <Coins className="w-4 h-4 text-black" />
                <span>CONFIRM & LOCK IN BET ({formatINR(stagedBetTotal)})</span>
              </>
            ) : lockedBets.length > 0 ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-black" />
                <span>BETS LOCKED ({formatINR(lockedBetTotal)}) • PLACE MORE OR WAIT</span>
              </>
            ) : (
              <span>SELECT CHIPS & TAP BOARD TO BET</span>
            )}
          </button>
        ) : rouletteRound.status === 'SPINNING' ? (
          <div className="w-full py-3 rounded-xl font-black text-sm bg-zinc-900 border border-amber-500/40 text-amber-300 shadow-md text-center flex items-center justify-center gap-2">
            <Flame className="w-4 h-4 text-amber-400 animate-spin" />
            <span>WHEEL IS SPINNING • NO MORE BETS ({timeLeftSec}s)</span>
          </div>
        ) : (
          <div className="w-full py-3 rounded-xl font-black text-sm bg-zinc-900 border border-yellow-500/40 text-yellow-300 shadow-md text-center flex items-center justify-center gap-2">
            <Sparkles className="w-4 h-4 text-yellow-400 animate-pulse" />
            <span>ROUND SETTLED • NEXT ROUND IN A FEW SECONDS...</span>
          </div>
        )}

        {/* Active Bet Summary Bar */}
        <div className="flex items-center justify-between px-2 py-1 bg-zinc-950/60 rounded-lg border border-zinc-800/80 text-[10px] text-zinc-400">
          <span>Staged: <strong className="text-zinc-200 font-mono">₹{stagedBetTotal}</strong></span>
          <span>Locked in Round: <strong className="text-emerald-400 font-mono">₹{lockedBetTotal}</strong></span>
          <span>Wallet: <strong className="text-amber-400 font-mono">{formatINR(wallet?.balance ?? '0')}</strong></span>
        </div>
      </div>

      {/* 9. PROVABLY FAIR VERIFICATION MODAL */}
      {showFairnessModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl w-full max-w-sm p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-emerald-400 font-bold text-sm">
                <ShieldCheck className="w-4 h-4" />
                <span>Provably Fair European Roulette</span>
              </div>
              <button
                onClick={() => setShowFairnessModal(false)}
                className="text-zinc-500 hover:text-zinc-200 p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2 text-xs text-zinc-300 leading-relaxed">
              <p>
                Every European Roulette round is generated server-authoritatively using Node.js Cryptographically Secure Pseudo-Random Number Generation (CSPRNG):
              </p>
              <div className="p-2.5 rounded-lg bg-zinc-950 font-mono text-[11px] text-zinc-400 space-y-1 border border-zinc-800">
                <div>Current Round: #{rouletteRound.roundNumber}</div>
                <div>Outcome: server-seeded CSPRNG result</div>
                <div>Pocket Range: 0 to 36 (European 37-pocket)</div>
                <div>House Edge: 2.70% (Single Zero)</div>
              </div>
              <p className="text-[11px] text-zinc-400">
                All players receive the same persisted round phase and winning pocket from the backend; wallet settlement is server-owned.
              </p>
            </div>
            <button
              onClick={() => setShowFairnessModal(false)}
              className="w-full py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-semibold transition"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
