import { formatINR } from '../../../../shared/src/utils/money';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { useGameState } from '../../context/GameStateContext';
import { useAuth } from '../../context/AuthContext';
import { AviatorCanvas } from './AviatorCanvas';
import { AviatorBetPanel } from './AviatorBetPanel';
import { AviatorBetsList } from './AviatorBetsList';
import { AviatorBet, BetStatus } from '../../../../shared/src/types';
import { AviatorApi } from './aviator.api';
import confetti from 'canvas-confetti';
import { aviatorAudio } from './AviatorAudio';
import {
  ShieldCheck,
  ArrowLeft,
  X,
  CheckCircle2,
  AlertTriangle,
  Volume2,
  VolumeX,
} from 'lucide-react';

interface AviatorGameProps {
  onBackToLobby?: () => void;
}

interface BetResultNotice {
  id: string;
  kind: 'win' | 'loss';
  amount: string;
  roundId: string;
}

export const AviatorGame: React.FC<AviatorGameProps> = ({ onBackToLobby }) => {
  const { multiplier, roundState, recentHistory, lastEvent, getServerNow } = useGameState();
  const { user, refreshWallet } = useAuth();
  const [bets, setBets] = useState<AviatorBet[]>([]);
  const [bet1, setBet1] = useState<AviatorBet | null>(null);
  const [bet2, setBet2] = useState<AviatorBet | null>(null);
  const [showFairnessModal, setShowFairnessModal] = useState(false);
  const [resultNotice, setResultNotice] = useState<BetResultNotice | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const crashSoundRoundRef = useRef<string | null>(null);
  const seenLossRoundsRef = useRef<Set<string>>(new Set());
  const seenWinBetIdsRef = useRef<Set<string>>(new Set());
  const hydratedKeyRef = useRef<string | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showResultNotice = useCallback((notice: BetResultNotice) => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    setResultNotice(notice);
    noticeTimerRef.current = setTimeout(() => setResultNotice(null), 3500);
  }, []);

  // Keep engine audio synchronized with the authoritative round lifecycle.
  useEffect(() => {
    if (roundState.status === 'RUNNING') {
      aviatorAudio.startFlight();
    } else {
      aviatorAudio.stopFlight();
    }
    if (['CRASHED', 'SETTLED'].includes(roundState.status) && roundState.id && crashSoundRoundRef.current !== roundState.id) {
      crashSoundRoundRef.current = roundState.id;
      aviatorAudio.playCrash();
    }
  }, [roundState.status, roundState.id]);

  useEffect(() => {
    aviatorAudio.updateFlight(multiplier);
  }, [multiplier]);

  useEffect(() => () => aviatorAudio.stopFlight(), []);

  // Fetch initial round bets
  useEffect(() => {
    AviatorApi.getState()
      .then((data) => {
        if (Array.isArray(data?.bets)) setBets(data.bets);
      })
      .catch(() => {});
  }, []);

  // Sync round bets, hydrate existing player bets after refresh/rejoin, & propagate auto-cashout wins/losses
  useEffect(() => {
    if (lastEvent?.event !== 'production:crash_state' || !Array.isArray(lastEvent.data?.bets)) {
      return;
    }

    const incomingBets = lastEvent.data.bets as AviatorBet[];
    setBets(incomingBets);

    const activeUserId = user?.id;
    const activeRoundId = roundState.id;
    const userRoundBets = activeUserId && activeRoundId
      ? incomingBets.filter((b) => b.userId === activeUserId && b.roundId === activeRoundId)
      : [];

    const syncLocalBet = (prev: AviatorBet | null): AviatorBet | null => {
      if (!prev) return null;
      // The public WebSocket feed intentionally redacts bet IDs and private fields.
      // Never clear the authenticated player's local bet when it is absent from that feed.
      const latest = incomingBets.find((b) => b.id === prev.id);
      if (!latest) return prev;

      if (
        prev.status === BetStatus.PENDING &&
        latest.status === BetStatus.WON &&
        !seenWinBetIdsRef.current.has(latest.id)
      ) {
        seenWinBetIdsRef.current.add(latest.id);
        aviatorAudio.playCashout();
        void refreshWallet().catch(() => undefined);
        showResultNotice({
          id: `win-${latest.id}`,
          kind: 'win',
          amount: formatINR(latest.winAmount || '0'),
          roundId: latest.roundId,
        });
        confetti({
          particleCount: 35,
          spread: 45,
          origin: { y: 0.8 },
        });
      }

      if (
        latest.status !== prev.status ||
        latest.winAmount !== prev.winAmount ||
        latest.cashedOutMultiplier !== prev.cashedOutMultiplier
      ) {
        return latest;
      }
      return prev;
    };

    const hydrationKey = activeUserId && activeRoundId ? `${activeRoundId}:${activeUserId}` : null;
    if (hydrationKey && hydratedKeyRef.current !== hydrationKey) {
      hydratedKeyRef.current = hydrationKey;
      if (userRoundBets.length > 0) {
        setBet1((prev) => prev ?? userRoundBets[0] ?? null);
        setBet2((prev) => prev ?? userRoundBets[1] ?? null);
        return;
      }
    }

    setBet1(syncLocalBet);
    setBet2(syncLocalBet);
  }, [lastEvent, refreshWallet, showResultNotice, user?.id, roundState.id]);

  useEffect(() => () => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
  }, []);

  // A pending personal bet at an authoritative crash is a loss.
  useEffect(() => {
    if (!['CRASHED', 'SETTLED'].includes(roundState.status) || !roundState.id) return;
    if (seenLossRoundsRef.current.has(roundState.id)) return;

    const latestBetsById = new Map(bets.map((b) => [b.id, b]));
    const lostBets = [bet1, bet2]
      .map((b) => (b ? latestBetsById.get(b.id) ?? b : null))
      .filter((bet): bet is AviatorBet => !!bet && (bet.status === BetStatus.PENDING || bet.status === BetStatus.LOST));

    if (lostBets.length === 0) return;

    seenLossRoundsRef.current.add(roundState.id);
    aviatorAudio.playLoss();
    const totalLost = lostBets.reduce((sum, bet) => sum + Math.max(0, Number(bet.betAmount) || 0), 0);
    showResultNotice({
      id: `loss-${roundState.id}`,
      kind: 'loss',
      amount: formatINR(totalLost),
      roundId: roundState.id,
    });
  }, [roundState.status, roundState.id, bet1, bet2, bets, showResultNotice]);

  // Clear stale local bet state whenever the authoritative round ID changes.
  useEffect(() => {
    setBet1((current) => (current && current.roundId === roundState.id ? current : null));
    setBet2((current) => (current && current.roundId === roundState.id ? current : null));
  }, [roundState.id]);

  const handleBetPlaced = (bet: AviatorBet, panel: 1 | 2) => {
    aviatorAudio.playBetPlaced();
    if (panel === 1) setBet1(bet);
    else setBet2(bet);
    setBets((prev) => [
      bet,
      ...prev.filter((existing) =>
        bet.publicBetId
          ? existing.publicBetId !== bet.publicBetId
          : existing.id !== bet.id,
      ),
    ]);
  };

  const handleBetCashedOut = (bet: AviatorBet, panel: 1 | 2) => {
    if (panel === 1) setBet1(bet);
    else setBet2(bet);
    setBets((prev) => prev.map((b) => (b.id === bet.id ? bet : b)));

    if (bet.status === BetStatus.WON && !seenWinBetIdsRef.current.has(bet.id)) {
      seenWinBetIdsRef.current.add(bet.id);
      aviatorAudio.playCashout();
      showResultNotice({
        id: `win-${bet.id}`,
        kind: 'win',
        amount: formatINR(bet.winAmount || '0'),
        roundId: roundState.id || '',
      });
    }
  };

  const handleBetCancelled = (betId: string, panel: 1 | 2) => {
    if (panel === 1) setBet1(null);
    else setBet2(null);
    setBets((prev) => prev.filter((b) => b.id !== betId));
  };

  // Blue below 2x, Purple 2x-10x, Pink/Magenta 10x and above
  const getMultiplierPillColor = (val: number) => {
    if (val >= 10.0) return 'bg-pink-500/20 text-pink-400 border-pink-500/40';
    if (val >= 2.0) return 'bg-purple-500/20 text-purple-400 border-purple-500/40';
    return 'bg-blue-500/20 text-blue-400 border-blue-500/40';
  };

  const ambientTier =
    roundState.status !== 'RUNNING'
      ? 'idle'
      : multiplier >= 10.0
      ? 'pink'
      : multiplier >= 2.0
      ? 'purple'
      : 'blue';

  return (
    <div className="w-full px-2.5 py-2 space-y-2.5 text-zinc-100 pb-6 relative" onPointerDown={() => aviatorAudio.unlock()}>
      {/* Left & Right Screen Edge Ambient Glows (smooth transitions across blue / purple / pink) */}
      <div
        aria-hidden="true"
        className={`pointer-events-none fixed inset-y-0 left-0 w-10 sm:w-24 bg-gradient-to-r from-blue-500/25 via-blue-500/10 to-transparent transition-opacity duration-500 ease-out z-20 ${
          ambientTier === 'blue' ? 'opacity-100' : 'opacity-0'
        }`}
      />
      <div
        aria-hidden="true"
        className={`pointer-events-none fixed inset-y-0 left-0 w-12 sm:w-28 bg-gradient-to-r from-purple-500/30 via-purple-500/12 to-transparent transition-opacity duration-500 ease-out z-20 ${
          ambientTier === 'purple' ? 'opacity-100' : 'opacity-0'
        }`}
      />
      <div
        aria-hidden="true"
        className={`pointer-events-none fixed inset-y-0 right-0 w-12 sm:w-28 bg-gradient-to-l from-purple-500/30 via-purple-500/12 to-transparent transition-opacity duration-500 ease-out z-20 ${
          ambientTier === 'purple' ? 'opacity-100' : 'opacity-0'
        }`}
      />
      <div
        aria-hidden="true"
        className={`pointer-events-none fixed inset-y-0 left-0 w-14 sm:w-32 bg-gradient-to-r from-pink-500/35 via-pink-500/15 to-transparent transition-opacity duration-500 ease-out z-20 ${
          ambientTier === 'pink' ? 'opacity-100' : 'opacity-0'
        }`}
      />
      <div
        aria-hidden="true"
        className={`pointer-events-none fixed inset-y-0 right-0 w-14 sm:w-32 bg-gradient-to-l from-pink-500/35 via-pink-500/15 to-transparent transition-opacity duration-500 ease-out z-20 ${
          ambientTier === 'pink' ? 'opacity-100' : 'opacity-0'
        }`}
      />

      {/* Compact result popup */}
      {resultNotice && (
        <div
          key={resultNotice.id}
          role="status"
          aria-live="polite"
          className={`absolute top-12 left-1/2 -translate-x-1/2 z-40 w-[min(84%,320px)] rounded-xl border px-3 py-2.5 shadow-2xl backdrop-blur-md animate-fadeIn ${
            resultNotice.kind === 'win'
              ? 'bg-emerald-950/95 border-emerald-400/60 text-emerald-100 shadow-emerald-950/50'
              : 'bg-rose-950/95 border-rose-400/60 text-rose-100 shadow-rose-950/50'
          }`}
        >
          <div className="flex items-center gap-2">
            <div
              className={`w-8 h-8 shrink-0 rounded-full flex items-center justify-center ${
                resultNotice.kind === 'win' ? 'bg-emerald-400/15' : 'bg-rose-400/15'
              }`}
            >
              {resultNotice.kind === 'win' ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-300" />
              ) : (
                <AlertTriangle className="w-5 h-5 text-rose-300" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div
                className={`text-xs font-black uppercase tracking-wider ${
                  resultNotice.kind === 'win' ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                {resultNotice.kind === 'win' ? 'You Won!' : 'Bet Lost'}
              </div>
              <div className="text-sm font-bold tabular-nums">
                {resultNotice.kind === 'win' ? '+' : '−'}
                {resultNotice.amount} chips
              </div>
            </div>
            <button
              type="button"
              onClick={() => setResultNotice(null)}
              aria-label="Close result popup"
              className="shrink-0 rounded-md p-1 text-zinc-300 hover:bg-white/10"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* History Strip: rounded pills sliding in from the left */}
      <div className="relative z-10 flex items-center justify-between gap-1.5 bg-zinc-900/90 border border-zinc-800/90 rounded-[12px] px-2 py-1.5">
        {onBackToLobby && (
          <button
            onClick={onBackToLobby}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[11px] font-semibold transition-all duration-150 active:scale-95 shrink-0 whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Lobby</span>
          </button>
        )}

        <div className="flex-1 flex items-center gap-1.5 overflow-x-auto scrollbar-none py-0.5 px-0.5">
          <AnimatePresence initial={false}>
            {recentHistory.slice(0, 12).map((h) => (
              <motion.span
                key={`${h.roundNumber}-${h.crashMultiplier}`}
                layout
                initial={{ opacity: 0, x: -22, scale: 0.85 }}
                animate={{ opacity: 1, x: 0, scale: 1 }}
                exit={{ opacity: 0, scale: 0.85 }}
                transition={{ type: 'spring', stiffness: 420, damping: 28 }}
                className={`text-[11px] font-mono tabular-nums font-bold px-2.5 py-0.5 rounded-full border shrink-0 leading-tight whitespace-nowrap ${getMultiplierPillColor(h.crashMultiplier)}`}
              >
                {h.crashMultiplier.toFixed(2)}x
              </motion.span>
            ))}
          </AnimatePresence>
        </div>

        <button
          type="button"
          onClick={() => {
            const nextEnabled = !soundEnabled;
            setSoundEnabled(nextEnabled);
            aviatorAudio.setEnabled(nextEnabled);
          }}
          className="p-1.5 text-zinc-400 hover:text-amber-300 transition-colors rounded-lg hover:bg-zinc-800/60 shrink-0"
          title={soundEnabled ? 'Mute game sounds' : 'Enable game sounds'}
          aria-label={soundEnabled ? 'Mute game sounds' : 'Enable game sounds'}
        >
          {soundEnabled ? <Volume2 className="w-4 h-4 text-amber-300" /> : <VolumeX className="w-4 h-4 text-zinc-500" />}
        </button>
        <button
          onClick={() => setShowFairnessModal(true)}
          className="p-1.5 text-zinc-400 hover:text-amber-300 transition-colors rounded-lg hover:bg-zinc-800/60 shrink-0"
          title="Provably Fair"
        >
          <ShieldCheck className="w-4 h-4 text-emerald-400" />
        </button>
      </div>

      {/* Game Canvas + Small Grey Round ID */}
      <div className="relative z-10 w-full space-y-1.5">
        <AviatorCanvas
          status={roundState.status}
          multiplier={multiplier}
          waitingEndsAt={roundState.waitingEndsAt}
          getServerNow={getServerNow}
        />
        <div className="px-1 text-[11px] text-zinc-500 font-mono truncate">
          Round Id: {roundState.id || '00000000-0000-0000-0000-000000000000'}
        </div>
      </div>

      {/* Independent Bet Panels 1 (default 1000) and 2 (default 100) */}
      <div className="relative z-10 grid grid-cols-1 gap-2.5 w-full">
        <AviatorBetPanel
          panelIndex={1}
          defaultAmount="1000"
          roundId={roundState.id}
          status={roundState.status}
          currentMultiplier={multiplier}
          activeBet={bet1}
          onBetPlaced={(b) => handleBetPlaced(b, 1)}
          onBetCashedOut={(b) => handleBetCashedOut(b, 1)}
          onBetCancelled={(betId) => handleBetCancelled(betId, 1)}
        />

        <AviatorBetPanel
          panelIndex={2}
          defaultAmount="100"
          roundId={roundState.id}
          status={roundState.status}
          currentMultiplier={multiplier}
          activeBet={bet2}
          onBetPlaced={(b) => handleBetPlaced(b, 2)}
          onBetCashedOut={(b) => handleBetCashedOut(b, 2)}
          onBetCancelled={(betId) => handleBetCancelled(betId, 2)}
        />
      </div>

      {/* Bottom Tabs: All Bets | My Bet */}
      <AviatorBetsList
        bets={bets}
        roundId={roundState.id}
        status={roundState.status}
        currentMultiplier={multiplier}
      />

      {showFairnessModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3">
          <div className="bg-zinc-950 border border-amber-500/30 w-full max-w-[360px] rounded-2xl p-3.5 shadow-2xl relative text-zinc-100">
            <button
              onClick={() => setShowFairnessModal(false)}
              className="absolute top-2.5 right-2.5 text-zinc-400 hover:text-zinc-100 p-1"
            >
              <X className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-1.5 mb-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <h4 className="font-bold text-xs text-amber-300 font-serif">Provably Fair & Game Pool</h4>
            </div>
            <p className="text-[11px] text-zinc-300 leading-relaxed mb-2.5">
              Aviator engine uses cryptographic SHA-256 HMAC seeds generated before flight launch.
              Complies strictly with 97% Return to Player (RTP) curves.
            </p>
            <div className="bg-zinc-900 rounded-lg p-2 text-[10px] text-zinc-400 space-y-1 border border-zinc-800 font-mono break-all">
              <div>• Round ID: {roundState.id || 'Active'}</div>
              {roundState.serverSeedHash && (
                <div>• Seed Hash: {roundState.serverSeedHash}</div>
              )}
              {roundState.serverSeed && (
                <div className="text-emerald-300">• Revealed Seed: {roundState.serverSeed}</div>
              )}
              <div>• Dedicated Pool: Aviator Isolated Pool</div>
              <div>• Settlement: Stakes held in Escrow; net winnings paid by Pool</div>
            </div>
            <div className="mt-2.5 text-right">
              <button
                onClick={() => setShowFairnessModal(false)}
                className="px-3.5 py-1 rounded-lg text-xs font-bold bg-amber-500 text-zinc-950 transition active:scale-95"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

