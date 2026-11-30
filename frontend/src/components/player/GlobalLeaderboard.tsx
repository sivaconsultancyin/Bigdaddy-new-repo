import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Trophy,
  ArrowUp,
  ArrowDown,
  Minus,
  Sparkles,
  RefreshCw,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useGameState } from '../../context/GameStateContext';
import { ApiClient } from '../../api/client';
import {
  GlobalLeaderboardResponse,
  LeaderboardEntry,
  UserRole,
} from '../../../../shared/src/types';

function formatTokens(rawAmount: string): string {
  const match = /^(-?)(\\d+)(?:\\.(\\d{1,2}))?$/.exec(String(rawAmount || '0').trim());
  if (!match) return '0.00';
  const [, sign, whole, fraction = ''] = match;
  const grouped = whole.replace(/\\B(?=(\\d{3})+(?!\\d))/g, ',');
  return `${sign}${grouped}.${fraction.padEnd(2, '0')}`;
}

const RankChangeIndicator: React.FC<{ entry: LeaderboardEntry }> = ({ entry }) => {
  if (entry.trend === 'UP' && entry.rankChange && entry.rankChange > 0) {
    return (
      <span
        className="inline-flex items-center gap-0.5 text-[11px] font-mono font-bold text-emerald-400 tabular-nums whitespace-nowrap shrink-0"
        title={
          entry.previousRank
            ? `Moved up ${entry.rankChange} from #${entry.previousRank}`
            : `Moved up ${entry.rankChange}`
        }
      >
        <ArrowUp className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span>+{entry.rankChange}</span>
      </span>
    );
  }

  if (entry.trend === 'DOWN' && entry.rankChange && entry.rankChange < 0) {
    return (
      <span
        className="inline-flex items-center gap-0.5 text-[11px] font-mono font-bold text-rose-400 tabular-nums whitespace-nowrap shrink-0"
        title={
          entry.previousRank
            ? `Dropped ${Math.abs(entry.rankChange)} from #${entry.previousRank}`
            : `Dropped ${Math.abs(entry.rankChange)}`
        }
      >
        <ArrowDown className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span>{entry.rankChange}</span>
      </span>
    );
  }

  if (entry.trend === 'NEW') {
    return (
      <span
        className="inline-flex items-center gap-0.5 text-[11px] font-mono font-bold text-amber-300 whitespace-nowrap shrink-0"
        title="Newly ranked player"
      >
        <Sparkles className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span>New</span>
      </span>
    );
  }

  return (
    <span
      className="inline-flex items-center gap-0.5 text-[11px] font-mono font-medium text-zinc-500 tabular-nums whitespace-nowrap shrink-0"
      title="Rank unchanged"
    >
      <Minus className="w-3 h-3 shrink-0" aria-hidden="true" />
      <span>0</span>
    </span>
  );
};

export const GlobalLeaderboard: React.FC = () => {
  const { user, wallet } = useAuth();
  const {
    roundState,
    rouletteRound,
    diceRound,
    dragonTigerRound,
    andarBaharRound,
  } = useGameState();

  const [data, setData] = useState<GlobalLeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isMountedRef = useRef(true);

  const isPlayer = user?.role === UserRole.PLAYER;

  const fetchLeaderboard = useCallback(
    async (manual = false) => {
      if (!isPlayer) return;
      if (manual) {
        setRefreshing(true);
      }
      try {
        const res = await ApiClient.getLeaderboard(10);
        if (!isMountedRef.current) return;
        setData(res);
        setError(null);
      } catch (err: any) {
        if (!isMountedRef.current) return;
        setError(err?.message || 'Unable to load leaderboard');
      } finally {
        if (isMountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [isPlayer]
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Initial load & periodic background sync while viewing the lobby
  useEffect(() => {
    if (!isPlayer) return;
    void fetchLeaderboard(false);
    const timer = window.setInterval(() => {
      void fetchLeaderboard(false);
    }, 15000);
    return () => window.clearInterval(timer);
  }, [fetchLeaderboard, isPlayer]);

  // Refresh whenever player's wallet balance changes or any live round settles
  const roundSettlementKey = [
    roundState.id && (roundState.status === 'CRASHED' || roundState.status === 'SETTLED')
      ? `av:${roundState.id}:${roundState.status}`
      : '',
    rouletteRound.id && rouletteRound.status === 'RESULT' ? `ro:${rouletteRound.id}` : '',
    diceRound.id && diceRound.status === 'RESULT' ? `di:${diceRound.id}` : '',
    dragonTigerRound.id && dragonTigerRound.status === 'RESULT' ? `dt:${dragonTigerRound.id}` : '',
    andarBaharRound.id && andarBaharRound.status === 'RESULT' ? `ab:${andarBaharRound.id}` : '',
  ].join('|');

  useEffect(() => {
    if (!isPlayer || !roundSettlementKey) return;
    const timer = window.setTimeout(() => {
      void fetchLeaderboard(false);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [fetchLeaderboard, isPlayer, roundSettlementKey, wallet?.balance]);

  // Strict Player-only RBAC guard
  if (!isPlayer) {
    return null;
  }

  const entries = data?.entries ?? [];
  const currentPlayerRank = data?.currentPlayerRank ?? null;
  const isCurrentUserInTopTen = Boolean(
    currentPlayerRank && entries.some((entry) => entry.userId === currentPlayerRank.userId)
  );

  return (
    <section
      aria-label="Global Leaderboard"
      className="bg-zinc-950 rounded-2xl border border-amber-500/30 p-3 shadow-xl relative overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-zinc-800/80">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center border border-amber-500/30 shrink-0">
            <Trophy className="w-4 h-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 className="text-xs font-black text-amber-200 font-serif uppercase tracking-wider leading-none truncate">
              Global Leaderboard
            </h2>
            <p className="text-[11px] text-zinc-400 mt-0.5 tabular-nums truncate">
              Top 10 players by total winnings
              {data ? ` · ${data.totalPlayers} ranked` : ''}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void fetchLeaderboard(true)}
          disabled={refreshing}
          aria-label="Refresh leaderboard"
          className="min-h-[40px] min-w-[40px] px-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 hover:text-amber-300 transition flex items-center justify-center gap-1.5 text-xs font-semibold whitespace-nowrap shrink-0 active:scale-95 disabled:opacity-60"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 shrink-0 ${refreshing ? 'animate-spin text-amber-400' : ''}`}
            aria-hidden="true"
          />
          <span className="hidden sm:inline">Refresh</span>
        </button>
      </div>

      {/* Loading Skeleton */}
      {loading && entries.length === 0 ? (
        <div className="space-y-2 py-1" aria-busy="true">
          {Array.from({ length: 5 }).map((_, idx) => (
            <div
              key={idx}
              className="h-12 rounded-xl bg-zinc-900/70 border border-zinc-800/70 animate-pulse"
            />
          ))}
        </div>
      ) : error && entries.length === 0 ? (
        <div className="rounded-xl bg-zinc-900/60 border border-zinc-800 p-4 text-center space-y-2">
          <p className="text-xs text-rose-300">{error}</p>
          <button
            type="button"
            onClick={() => void fetchLeaderboard(true)}
            className="min-h-[40px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 font-bold text-xs whitespace-nowrap transition active:scale-95"
          >
            Try Again
          </button>
        </div>
      ) : entries.length === 0 ? (
        <div className="rounded-xl bg-zinc-900/50 border border-zinc-800/80 px-4 py-6 text-center">
          <p className="text-xs font-semibold text-zinc-300">No winning payouts recorded yet</p>
          <p className="text-[11px] text-zinc-500 mt-1">
            Play any live casino round to claim the #1 spot.
          </p>
        </div>
      ) : (
        <div className="space-y-1.5">
          {/* Column Header */}
          <div className="grid grid-cols-[2rem_minmax(0,1fr)_auto_auto] sm:grid-cols-[2.25rem_minmax(0,1fr)_auto_auto] items-center gap-1.5 sm:gap-2 px-2 sm:px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            <span>Rank</span>
            <span>Player</span>
            <span className="text-right">Trend</span>
            <span className="text-right min-w-[4.5rem] sm:min-w-[5.25rem]">Winnings</span>
          </div>

          {entries.map((entry) => {
            const isTopThree = entry.rank <= 3;
            const rankBadgeStyle =
              entry.rank === 1
                ? 'bg-amber-400/20 text-amber-300 border-amber-400/50'
                : entry.rank === 2
                ? 'bg-zinc-300/15 text-zinc-200 border-zinc-400/40'
                : entry.rank === 3
                ? 'bg-orange-500/20 text-orange-300 border-orange-500/40'
                : 'bg-zinc-900 text-zinc-400 border-zinc-800';

            return (
              <div
                key={entry.userId}
                className={`grid grid-cols-[2rem_minmax(0,1fr)_auto_auto] sm:grid-cols-[2.25rem_minmax(0,1fr)_auto_auto] items-center gap-1.5 sm:gap-2 px-2 sm:px-2.5 py-2 rounded-xl border transition ${
                  entry.isCurrentUser
                    ? 'bg-amber-500/10 border-amber-500/40'
                    : 'bg-zinc-900/65 border-zinc-800/80'
                }`}
              >
                {/* Rank Position */}
                <div
                  className={`w-8 h-8 rounded-lg border flex items-center justify-center font-mono text-xs font-black tabular-nums shrink-0 ${rankBadgeStyle}`}
                >
                  {isTopThree ? `#${entry.rank}` : entry.rank}
                </div>

                {/* Player Name & Win Count */}
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`text-xs font-bold truncate ${
                        entry.isCurrentUser ? 'text-amber-200' : 'text-zinc-100'
                      }`}
                    >
                      {entry.username}
                    </span>
                    {entry.isCurrentUser && (
                      <span className="text-[10px] font-semibold text-amber-400 whitespace-nowrap shrink-0">
                        (You)
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-zinc-500 tabular-nums truncate">
                    {entry.winCount} {entry.winCount === 1 ? 'win' : 'wins'}
                    {entry.previousRank && entry.previousRank !== entry.rank
                      ? ` · prev #${entry.previousRank}`
                      : ''}
                  </div>
                </div>

                {/* Rank Change Visual Indicator */}
                <div className="flex items-center justify-end">
                  <RankChangeIndicator entry={entry} />
                </div>

                {/* Total Winnings */}
                <div className="text-right min-w-[4.5rem] sm:min-w-[5.25rem]">
                  <span className="text-xs font-mono font-black text-amber-300 tabular-nums whitespace-nowrap">
                    ₹{formatTokens(entry.totalWinnings)}
                  </span>
                </div>
              </div>
            );
          })}

          {/* Show current player's own standing if outside the Top 10 */}
          {currentPlayerRank && !isCurrentUserInTopTen && (
            <div className="pt-2 mt-2 border-t border-zinc-800/80">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 px-1 mb-1.5">
                Your Position
              </div>
              <div className="grid grid-cols-[2rem_minmax(0,1fr)_auto_auto] sm:grid-cols-[2.25rem_minmax(0,1fr)_auto_auto] items-center gap-1.5 sm:gap-2 px-2 sm:px-2.5 py-2 rounded-xl border bg-amber-500/10 border-amber-500/40">
                <div className="w-8 h-8 rounded-lg border bg-zinc-900 text-amber-300 border-amber-500/40 flex items-center justify-center font-mono text-xs font-black tabular-nums shrink-0">
                  {currentPlayerRank.rank}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-xs font-bold text-amber-200 truncate">
                      {currentPlayerRank.username}
                    </span>
                    <span className="text-[10px] font-semibold text-amber-400 whitespace-nowrap shrink-0">
                      (You)
                    </span>
                  </div>
                  <div className="text-[11px] text-zinc-400 tabular-nums truncate">
                    {currentPlayerRank.winCount}{' '}
                    {currentPlayerRank.winCount === 1 ? 'win' : 'wins'}
                  </div>
                </div>
                <div className="flex items-center justify-end">
                  <RankChangeIndicator entry={currentPlayerRank} />
                </div>
                <div className="text-right min-w-[4.5rem] sm:min-w-[5.25rem]">
                  <span className="text-xs font-mono font-black text-amber-300 tabular-nums whitespace-nowrap">
                    ₹{formatTokens(currentPlayerRank.totalWinnings)}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
