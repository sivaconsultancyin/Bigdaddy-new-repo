import { formatINR } from '../../../../shared/src/utils/money';
import React, { useEffect, useMemo, useState } from 'react';
import { AviatorBet, BetStatus } from '../../../../shared/src/types';
import { useAuth } from '../../context/AuthContext';
import { AviatorApi } from './aviator.api';

interface AviatorBetsListProps {
  bets: AviatorBet[];
  roundId?: string;
  status?: 'WAITING' | 'RUNNING' | 'CRASHED' | 'SETTLED';
  currentMultiplier?: number;
}

interface SimulatedPlayerBet {
  id: string;
  username: string;
  betAmount: number;
  targetMultiplier: number;
}

const SIM_NAMES = [
  'Vikram_99',
  'Aarav_K',
  'Neha_S',
  'Rohan77',
  'Priya_X',
  'Karthik_M',
  'Sana_07',
  'Arjun_V',
  'Deepak_R',
  'Ananya_P',
  'Siddhu_88',
  'Kabir_21',
];

const SIM_AMOUNTS = [50, 100, 200, 250, 500, 1000, 1500, 2000, 3000, 5000];
const SIM_TARGETS = [1.24, 1.45, 1.72, 2.15, 2.68, 3.4, 4.85, 6.2, 9.5, 14.2];

function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export const AviatorBetsList: React.FC<AviatorBetsListProps> = ({
  bets,
  roundId = 'default',
  status = 'WAITING',
  currentMultiplier = 1.0,
}) => {
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState<'all' | 'my'>('all');
  const [myBets, setMyBets] = useState<AviatorBet[]>([]);
  const [loadingMyBets, setLoadingMyBets] = useState(false);

  useEffect(() => {
    if (activeTab !== 'my' || !user) return;
    let mounted = true;
    setLoadingMyBets(true);
    AviatorApi.getMyBets()
      .then((res) => {
        if (mounted && Array.isArray(res?.bets)) {
          setMyBets(res.bets);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setLoadingMyBets(false);
      });
    return () => {
      mounted = false;
    };
  }, [activeTab, status, bets.length, user]);

  // Deterministic per-round simulated players so rows stay stable within a round
  const simulatedPlayers = useMemo<SimulatedPlayerBet[]>(() => {
    if (import.meta.env.PROD) return [];
    let seed = hashSeed(roundId || 'round-init');
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const count = 8;
    const picked = new Set<number>();
    const list: SimulatedPlayerBet[] = [];
    for (let i = 0; i < count; i++) {
      let nameIdx = Math.floor(nextRand() * SIM_NAMES.length);
      while (picked.has(nameIdx)) {
        nameIdx = (nameIdx + 1) % SIM_NAMES.length;
      }
      picked.add(nameIdx);
      const amtIdx = Math.floor(nextRand() * SIM_AMOUNTS.length);
      const tgtIdx = Math.floor(nextRand() * SIM_TARGETS.length);
      list.push({
        id: `sim-${roundId}-${i}`,
        username: SIM_NAMES[nameIdx],
        betAmount: SIM_AMOUNTS[amtIdx],
        targetMultiplier: SIM_TARGETS[tgtIdx],
      });
    }
    return list;
  }, [roundId]);

  const isCrashState = status === 'CRASHED' || status === 'SETTLED';
  const totalCount = bets.length + simulatedPlayers.length;

  return (
    <div className="relative z-10 bg-zinc-900/90 border border-zinc-800/90 rounded-[14px] p-2.5 shadow-md flex flex-col">
      {/* Bottom Tabs: All Bets | My Bet */}
      <div className="flex items-center justify-center mb-2">
        <div className="inline-flex items-center bg-zinc-950 border border-zinc-800 rounded-full p-0.5">
          <button
            type="button"
            onClick={() => setActiveTab('all')}
            className={`px-4 py-1 rounded-full text-[11px] font-bold whitespace-nowrap shrink-0 transition-all duration-200 ${
              activeTab === 'all'
                ? 'bg-zinc-800 text-white shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            All Bets ({totalCount})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('my')}
            className={`px-4 py-1 rounded-full text-[11px] font-bold whitespace-nowrap shrink-0 transition-all duration-200 ${
              activeTab === 'my'
                ? 'bg-zinc-800 text-white shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            My Bet
          </button>
        </div>
      </div>

      {/* Column Headers */}
      <div className="grid grid-cols-5 gap-1 px-2 py-1 text-[9px] font-semibold uppercase tracking-wider text-zinc-500 border-b border-zinc-800/80">
        <span>Player</span>
        <span className="text-right">Bet</span>
        <span className="text-right">Multiplier</span>
        <span className="text-right">Win</span>
        <span className="text-right">Status</span>
      </div>

      {/* Rows */}
      <div className="max-h-[240px] overflow-y-auto mt-1 space-y-1 pr-0.5 scrollbar-thin">
        {activeTab === 'all' ? (
          <>
            {/* Real authenticated player bets for current round */}
            {bets.map((bet, index) => {
              const isWon = bet.status === BetStatus.WON;
              const isLost = bet.status === BetStatus.LOST;
              const isMine = user?.id === bet.userId;

              return (
                <div
                  key={bet.id ?? `${roundId}:${bet.username}:${bet.betAmount}:${index}`}
                  className={`grid grid-cols-5 gap-1 items-center px-2 py-1.5 rounded-lg text-[11px] border ${
                    isWon
                      ? 'bg-emerald-950/35 border-emerald-500/35 text-emerald-200'
                      : isMine
                      ? 'bg-zinc-800/70 border-zinc-700 text-white'
                      : 'bg-zinc-950/60 border-zinc-800/70 text-zinc-300'
                  }`}
                >
                  <span className="font-semibold truncate">{bet.username}</span>
                  <span className="text-right font-mono text-zinc-300">
                    {formatINR(bet.betAmount)}
                  </span>
                  <span className="text-right font-mono font-bold">
                    {isWon && bet.cashedOutMultiplier ? (
                      <span className="text-emerald-400">{bet.cashedOutMultiplier.toFixed(2)}x</span>
                    ) : <span className="text-zinc-500">-</span>}
                  </span>
                  <span className="text-right font-mono font-semibold text-emerald-300">
                    {isWon ? formatINR(bet.winAmount || '0') : isLost ? formatINR('0') : '-'}
                  </span>
                  <span className={`text-right text-[9px] font-black uppercase ${
                    isWon ? 'text-emerald-400' : isLost ? 'text-rose-400' : bet.status === BetStatus.CANCELLED ? 'text-zinc-500' : 'text-amber-300'
                  }`}>
                    {isWon ? 'WON' : isLost ? 'LOST' : bet.status === BetStatus.CANCELLED ? 'CANCELLED' : 'ACTIVE'}
                  </span>
                </div>
              );
            })}

            {/* Simulated co-players */}
            {simulatedPlayers.map((p) => {
              const cashedOut =
                (status === 'RUNNING' || isCrashState) &&
                currentMultiplier >= p.targetMultiplier;

              return (
                <div
                  key={p.id}
                  className={`grid grid-cols-5 gap-1 items-center px-2 py-1.5 rounded-lg text-[11px] border ${
                    cashedOut
                      ? 'bg-emerald-950/25 border-emerald-500/25 text-emerald-200'
                      : 'bg-zinc-950/50 border-zinc-800/60 text-zinc-300'
                  }`}
                >
                  <span className="font-medium truncate text-zinc-300">{p.username}</span>
                  <span className="text-right font-mono text-zinc-300">
                    {formatINR(p.betAmount)}
                  </span>
                  <span className="text-right font-mono font-bold">
                    {cashedOut ? <span className="text-purple-300">{p.targetMultiplier.toFixed(2)}x</span> : <span className="text-zinc-500">-</span>}
                  </span>
                  <span className="text-right font-mono text-emerald-300">
                    {cashedOut ? formatINR(p.betAmount * p.targetMultiplier) : isCrashState ? formatINR('0') : '-'}
                  </span>
                  <span className={`text-right text-[9px] font-black uppercase ${cashedOut ? 'text-emerald-400' : isCrashState ? 'text-rose-400' : 'text-amber-300'}`}>
                    {cashedOut ? 'WON' : isCrashState ? 'LOST' : 'ACTIVE'}
                  </span>
                </div>
              );
            })}
          </>
        ) : loadingMyBets && myBets.length === 0 ? (
          <div className="text-center py-4 text-[11px] text-zinc-500">
            Loading your bets...
          </div>
        ) : myBets.length === 0 ? (
          <div className="text-center py-4 text-[11px] text-zinc-500">
            No personal bets placed yet
          </div>
        ) : (
          myBets.map((bet) => {
            const isWon = bet.status === BetStatus.WON;
            const isLost = bet.status === BetStatus.LOST;

            return (
              <div
                key={bet.id}
                className={`grid grid-cols-5 gap-1 items-center px-2 py-1.5 rounded-lg text-[11px] border ${
                  isWon
                    ? 'bg-emerald-950/35 border-emerald-500/35 text-emerald-200'
                    : isLost
                    ? 'bg-zinc-950/50 border-zinc-800/70 text-zinc-400'
                    : 'bg-zinc-950/70 border-zinc-800 text-zinc-200'
                }`}
              >
                <span className="text-zinc-400 font-mono text-[10px]">
                  {new Date(bet.createdAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
                <span className="text-right font-mono font-bold text-zinc-200">
                  {formatINR(bet.betAmount)}
                </span>
                <span className="text-right font-mono font-bold">
                  {isWon && bet.cashedOutMultiplier ? <span className="text-emerald-400">{bet.cashedOutMultiplier.toFixed(2)}x</span> : <span className="text-zinc-500">-</span>}
                </span>
                <span className="text-right font-mono font-semibold text-emerald-300">
                  {isWon ? formatINR(bet.winAmount || '0') : isLost ? formatINR('0') : '-'}
                </span>
                <span className={`text-right text-[9px] font-black uppercase ${isWon ? 'text-emerald-400' : isLost ? 'text-rose-400' : 'text-amber-300'}`}>
                  {isWon ? 'WON' : isLost ? 'LOST' : 'ACTIVE'}
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

