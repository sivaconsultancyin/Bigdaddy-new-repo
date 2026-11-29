import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { AviatorApi } from './aviator.api';
import { AviatorBet, BetStatus } from '../../../../shared/src/types';
import confetti from 'canvas-confetti';
import { Sparkles, AlertCircle, Zap } from 'lucide-react';
import { formatINR, fromPaise, multiplyRupeesByBps, toPaise } from '../../../../shared/src/utils/money';

interface AviatorBetPanelProps {
  panelIndex: number;
  defaultAmount?: string;
  roundId?: string;
  status: 'WAITING' | 'RUNNING' | 'CRASHED' | 'SETTLED';
  currentMultiplier: number;
  activeBet: AviatorBet | null;
  onBetPlaced: (bet: AviatorBet) => void;
  onBetCashedOut: (bet: AviatorBet) => void;
  onBetCancelled: (betId: string) => void;
}

const QUICK_AMOUNTS = [10, 20, 50, 100];
const QUICK_MULTIPLIERS = [1.2, 1.5, 2.0, 3.0, 5.0];

export const AviatorBetPanel: React.FC<AviatorBetPanelProps> = ({
  panelIndex,
  defaultAmount = '100',
  roundId,
  status,
  currentMultiplier,
  activeBet,
  onBetPlaced,
  onBetCashedOut,
  onBetCancelled,
}) => {
  const { wallet, refreshWallet } = useAuth();
  const [betAmount, setBetAmount] = useState(defaultAmount);
  const [mode, setMode] = useState<'bet' | 'auto'>('bet');
  const [autoCashoutInput, setAutoCashoutInput] = useState('2.00');
  const [autoBetNextRound, setAutoBetNextRound] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingBetRequest = useRef<{ signature: string; key: string } | null>(null);
  const autoPlacedRoundRef = useRef<string | null>(null);

  let parsedAmountPaise = 0n;
  try {
    parsedAmountPaise = toPaise(betAmount || '0');
  } catch {
    parsedAmountPaise = 0n;
  }
  const isAmountValid = parsedAmountPaise >= 1000n && parsedAmountPaise <= 10000000n;
  const normalizedBetAmount = isAmountValid ? fromPaise(parsedAmountPaise) : '0.00';
  const parsedAmountNum = Number(normalizedBetAmount);

  const parsedAutoCashout = Number.parseFloat(autoCashoutInput || '0');
  const isAutoCashoutValid =
    mode === 'bet' ||
    (Number.isFinite(parsedAutoCashout) && parsedAutoCashout >= 1.01 && parsedAutoCashout <= 1000);

  let hasInsufficientBalance = false;
  if (wallet?.balance && /^\d+$/.test(wallet.balance) && isAmountValid) {
    try {
      hasInsufficientBalance = BigInt(parsedAmountNum) > BigInt(wallet.balance);
    } catch {
      hasInsufficientBalance = false;
    }
  }

  const handlePlaceBet = async () => {
    if (!isAmountValid) {
      setError('Bet amount must be between 10 and 100,000 chips');
      return;
    }
    if (!isAutoCashoutValid) {
      setError('Auto cashout must be between 1.01x and 1000x');
      return;
    }
    if (hasInsufficientBalance) {
      setError(`Insufficient balance (available ${formatINR(wallet?.balance || '0')})`);
      return;
    }

    setError(null);
    setLoading(true);

    try {
      const autoCashoutMultiplier =
        mode === 'auto' ? Number(parsedAutoCashout.toFixed(2)) : null;
      const signature = `${roundId ?? 'cur'}:${normalizedBetAmount}:${autoCashoutMultiplier ?? 'bet'}`;

      if (!pendingBetRequest.current || pendingBetRequest.current.signature !== signature) {
        pendingBetRequest.current = { signature, key: 'aviator-bet-' + crypto.randomUUID() };
      }
      const requestKey = pendingBetRequest.current.key;
      const res = await AviatorApi.placeBet(
        {
          amount: normalizedBetAmount,
          autoCashoutMultiplier,
        },
        requestKey,
      );

      pendingBetRequest.current = null;
      onBetPlaced(res.bet);
      void refreshWallet().catch(() => undefined);
    } catch (err: any) {
      setAutoBetNextRound(false);
      setError(err.message || 'Failed to place bet');
    } finally {
      setLoading(false);
    }
  };

  const handleCancelBet = async () => {
    if (!activeBet) return;
    setError(null);
    setLoading(true);

    try {
      await AviatorApi.cancelBet({ betId: activeBet.id });
      pendingBetRequest.current = null;
      onBetCancelled(activeBet.id);
      void refreshWallet().catch(() => undefined);
    } catch (err: any) {
      setError(err.message || 'Failed to cancel bet');
    } finally {
      setLoading(false);
    }
  };

  // Optional hands-free Auto-Bet when enabled in Auto mode
  useEffect(() => {
    if (
      mode !== 'auto' ||
      !autoBetNextRound ||
      status !== 'WAITING' ||
      !roundId ||
      activeBet ||
      loading ||
      !isAmountValid ||
      !isAutoCashoutValid ||
      hasInsufficientBalance
    ) {
      return;
    }

    if (autoPlacedRoundRef.current === roundId) {
      return;
    }

    const timer = window.setTimeout(() => {
      autoPlacedRoundRef.current = roundId;
      void handlePlaceBet();
    }, 350);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    mode,
    autoBetNextRound,
    status,
    roundId,
    activeBet,
    loading,
    isAmountValid,
    isAutoCashoutValid,
    hasInsufficientBalance,
  ]);

  const handleCashout = async () => {
    if (!activeBet) return;
    setError(null);
    setLoading(true);

    try {
      const res = await AviatorApi.cashoutBet({
        betId: activeBet.id,
      });

      const result = res?.result;
      if (!result || result.betId !== activeBet.id || result.status !== BetStatus.WON) {
        throw new Error('Cashout response was incomplete. Refresh the game state before retrying.');
      }

      const settledBet: AviatorBet = {
        ...activeBet,
        status: BetStatus.WON,
        winAmount: String(result.payoutAmount ?? activeBet.winAmount ?? '0'),
        cashedOutMultiplier:
          result.cashoutMultiplier != null
            ? Number(result.cashoutMultiplier)
            : currentMultiplier,
      };
      onBetCashedOut(settledBet);
      void refreshWallet().catch(() => undefined);

      confetti({
        particleCount: 40,
        spread: 45,
        origin: { y: 0.8 },
      });
    } catch (err: any) {
      setError(err.message || 'Cashout failed');
    } finally {
      setLoading(false);
    }
  };

  const liveWinnings = activeBet
    ? formatINR(multiplyRupeesByBps(activeBet.betAmount, BigInt(Math.max(0, Math.round(currentMultiplier * 100)))))
    : formatINR('0');

  const adjustBet = (delta: number) => {
    const nextPaise = parsedAmountPaise + BigInt(delta) * 100n;
    const clampedPaise = nextPaise < 1000n ? 1000n : nextPaise > 10000000n ? 10000000n : nextPaise;
    setBetAmount(fromPaise(clampedPaise));
    setError(null);
  };

  const isPending = !!activeBet && activeBet.status === BetStatus.PENDING;

  return (
    <div
      data-testid={`aviator-bet-panel-${panelIndex}`}
      className="bg-zinc-900/95 border border-zinc-800/90 rounded-[14px] p-2.5 shadow-md space-y-2 transition-colors duration-200"
    >
      {/* Top Bar: Bet | Auto Segmented Tabs */}
      <div className="flex items-center justify-center">
        <div className="inline-flex items-center bg-zinc-950 border border-zinc-800 rounded-full p-0.5">
          <button
            type="button"
            disabled={isPending}
            onClick={() => {
              setMode('bet');
              setAutoBetNextRound(false);
            }}
            className={`px-4 py-1 rounded-full text-[11px] font-bold whitespace-nowrap shrink-0 transition-all duration-200 ${
              mode === 'bet'
                ? 'bg-zinc-800 text-white shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            } disabled:opacity-60`}
          >
            Bet
          </button>
          <button
            type="button"
            disabled={isPending}
            onClick={() => setMode('auto')}
            className={`px-4 py-1 rounded-full text-[11px] font-bold whitespace-nowrap shrink-0 transition-all duration-200 ${
              mode === 'auto'
                ? 'bg-zinc-800 text-white shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            } disabled:opacity-60`}
          >
            Auto
          </button>
        </div>
      </div>

      {/* Main Split Controls: Left (Amount Input + Quick Chips) | Right (Large Action Button) */}
      <div className="flex items-stretch gap-2.5">
        {/* Left Controls */}
        <div className="w-[48%] shrink-0 flex flex-col justify-between gap-2">
          {/* Amount Input with - and + */}
          <div className="flex items-center bg-zinc-950 border border-zinc-800 rounded-full px-1 py-0.5">
            <button
              type="button"
              onClick={() => adjustBet(-10)}
              disabled={isPending}
              aria-label={`Decrease panel ${panelIndex} bet`}
              className="w-7 h-7 rounded-full bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-bold text-sm flex items-center justify-center transition-all duration-150 active:scale-95 disabled:opacity-40 shrink-0"
            >
              -
            </button>
            <input
              type="number"
              min="10"
              max="100000"
              step="0.01"
              disabled={isPending}
              value={betAmount}
              onChange={(e) => {
                setBetAmount(e.target.value);
                setError(null);
              }}
              aria-label={`Panel ${panelIndex} bet amount`}
              className="w-full min-w-0 bg-transparent text-white font-mono tabular-nums text-sm font-bold focus:outline-none text-center"
            />
            <button
              type="button"
              onClick={() => adjustBet(10)}
              disabled={isPending}
              aria-label={`Increase panel ${panelIndex} bet`}
              className="w-7 h-7 rounded-full bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-bold text-sm flex items-center justify-center transition-all duration-150 active:scale-95 disabled:opacity-40 shrink-0"
            >
              +
            </button>
          </div>

          {/* Quick Chips: 10, 20, 50, 100 */}
          <div className="grid grid-cols-4 gap-1.5">
            {QUICK_AMOUNTS.map((amt) => (
              <button
                key={amt}
                type="button"
                disabled={isPending}
                onClick={() => {
                  setBetAmount(String(amt));
                  setError(null);
                }}
                className={`h-7 rounded-full text-[11px] font-mono tabular-nums font-bold border transition-all duration-150 active:scale-95 disabled:opacity-40 ${
                  parsedAmountPaise === BigInt(amt) * 100n
                    ? 'bg-zinc-700 border-zinc-500 text-white'
                    : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:bg-zinc-800'
                }`}
              >
                {amt}
              </button>
            ))}
          </div>
        </div>

        {/* Right Large Action Button */}
        <div className="flex-1 min-w-0 flex">
          {/* State 1: While flying with an active bet -> Orange (#d07206) CASH OUT with live winnings */}
          {isPending && status === 'RUNNING' && (
            <button
              type="button"
              onClick={handleCashout}
              disabled={loading}
              aria-live="polite"
              className="w-full min-h-[68px] rounded-[12px] bg-[#d07206] hover:bg-[#e5800a] border border-orange-300/50 text-white shadow-[0_0_18px_rgba(208,114,6,0.48),inset_0_1px_0_rgba(255,255,255,0.22)] transition-all duration-200 active:scale-[0.98] flex flex-col items-center justify-center px-3 disabled:opacity-80"
            >
              <span className="text-sm font-black uppercase tracking-wide leading-tight whitespace-nowrap">
                {loading ? 'CASHING OUT...' : 'CASH OUT'}
              </span>
              <span className="text-sm font-mono tabular-nums font-bold leading-tight mt-0.5 whitespace-nowrap">
                {loading ? 'CONFIRMING' : liveWinnings}
              </span>
            </button>
          )}

          {/* State 2: After betting during waiting -> Grey-green CANCEL */}
          {isPending && status === 'WAITING' && (
            <button
              type="button"
              onClick={handleCancelBet}
              disabled={loading}
              className="w-full min-h-[68px] rounded-[12px] bg-[#364437] hover:bg-[#415342] border border-emerald-400/30 text-zinc-100 shadow-[0_0_14px_rgba(52,211,153,0.16),inset_0_1px_0_rgba(255,255,255,0.12)] transition-all duration-200 active:scale-[0.98] flex flex-col items-center justify-center px-3 disabled:opacity-70"
            >
              <span className="text-sm font-black uppercase tracking-wide leading-tight whitespace-nowrap">
                {loading ? 'CANCELLING...' : 'CANCEL'}
              </span>
              <span className="text-xs font-mono tabular-nums text-emerald-200/85 mt-0.5 whitespace-nowrap">
                {formatINR(activeBet.betAmount)}
              </span>
            </button>
          )}

          {/* State 3: Active Bet Crashed */}
          {isPending && (status === 'CRASHED' || status === 'SETTLED') && (
            <div className="w-full min-h-[68px] rounded-[12px] flex flex-col items-center justify-center bg-rose-950/55 border border-rose-500/45 shadow-[0_0_14px_rgba(244,63,94,0.22)] text-rose-200 font-bold text-xs px-3 text-center transition-all duration-200">
              <span className="uppercase tracking-wide font-black">CRASHED</span>
              <span className="text-xs font-mono tabular-nums opacity-85 mt-0.5">
                -{formatINR(activeBet.betAmount)}
              </span>
            </div>
          )}

          {/* State 4: Cashed Out Won */}
          {activeBet && activeBet.status === BetStatus.WON && (
            <div className="w-full min-h-[68px] rounded-[12px] flex flex-col items-center justify-center bg-emerald-950/55 border border-emerald-400/50 shadow-[0_0_16px_rgba(16,185,129,0.25)] text-emerald-200 font-bold text-xs px-3 text-center transition-all duration-200">
              <span className="flex items-center gap-1 uppercase tracking-wide font-black">
                <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                WON
              </span>
              <span className="text-xs font-mono tabular-nums font-bold text-emerald-200 mt-0.5">
                +{formatINR(activeBet.winAmount || '0')} ({activeBet.cashedOutMultiplier?.toFixed(2)}x)
              </span>
            </div>
          )}

          {/* State 5: No Active Bet -> Green (#28a909) BET with amount below */}
          {!isPending && activeBet?.status !== BetStatus.WON && (
            <button
              type="button"
              onClick={handlePlaceBet}
              disabled={
                status !== 'WAITING' ||
                loading ||
                !isAmountValid ||
                !isAutoCashoutValid ||
                hasInsufficientBalance
              }
              className={`w-full min-h-[68px] rounded-[12px] transition-all duration-200 flex flex-col items-center justify-center px-3 ${
                hasInsufficientBalance
                  ? 'bg-rose-950/60 text-rose-300 border border-rose-500/40 cursor-not-allowed'
                  : status === 'WAITING' && isAmountValid && isAutoCashoutValid
                  ? 'bg-[#28a909] hover:bg-[#2ec20b] border border-green-300/45 text-white shadow-[0_0_16px_rgba(40,169,9,0.45),inset_0_1px_0_rgba(255,255,255,0.22)] active:scale-[0.98]'
                  : 'bg-[#28a909]/35 text-white/60 cursor-not-allowed border border-[#28a909]/30'
              }`}
            >
              <span className="text-sm font-black uppercase tracking-wide leading-tight whitespace-nowrap">
                {loading
                  ? 'PLACING...'
                  : hasInsufficientBalance
                  ? 'LOW BALANCE'
                  : 'BET'}
              </span>
              <span className="text-xs font-mono tabular-nums font-bold opacity-95 mt-0.5 whitespace-nowrap">
                {isAmountValid ? formatINR(normalizedBetAmount) : formatINR('0')}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Auto Cashout Controls (when Auto tab is selected) */}
      {mode === 'auto' && !isPending && (
        <div className="bg-zinc-950/90 border border-zinc-800 rounded-[12px] p-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 flex-1 min-w-0">
              <Zap className="w-3 h-3 text-amber-400 shrink-0" />
              <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 shrink-0">
                Auto Cashout
              </span>
              <div className="relative flex items-center flex-1 max-w-[84px]">
                <input
                  type="number"
                  step="0.1"
                  min="1.01"
                  max="1000"
                  value={autoCashoutInput}
                  onChange={(e) => setAutoCashoutInput(e.target.value)}
                  className="w-full bg-zinc-900 border border-zinc-700 focus:border-amber-400 rounded-md h-6 px-1.5 pr-4 text-zinc-100 font-mono tabular-nums text-[11px] font-bold focus:outline-none text-right"
                />
                <span className="absolute right-1.5 text-[10px] font-mono font-bold text-amber-400">
                  x
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setAutoBetNextRound((v) => !v)}
              className={`px-2 py-1 rounded-md text-[10px] font-black uppercase tracking-wider border transition-all duration-150 shrink-0 whitespace-nowrap ${
                autoBetNextRound
                  ? 'bg-[#28a909]/25 border-[#28a909]/60 text-green-300'
                  : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {autoBetNextRound ? 'Auto-Bet ON' : 'Auto-Bet'}
            </button>
          </div>

          <div className="flex items-center gap-1 flex-wrap">
            {QUICK_MULTIPLIERS.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setAutoCashoutInput(m.toFixed(2))}
                className={`text-[10px] font-mono tabular-nums font-bold px-2 py-0.5 rounded border transition-all duration-150 ${
                  Math.abs(parsedAutoCashout - m) < 0.001
                    ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {m.toFixed(1)}x
              </button>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div className="p-1.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 text-[10px] flex items-center gap-1">
          <AlertCircle className="w-3 h-3 shrink-0" />
          <span className="truncate">{error}</span>
        </div>
      )}
    </div>
  );
};

