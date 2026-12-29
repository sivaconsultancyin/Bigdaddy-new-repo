import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, TrendingUp, TrendingDown, Trophy, UserPlus, Copy } from 'lucide-react';
import { ApiClient } from '../../api/client';

type LeaderboardPlayer = {
  playerId: string;
  username: string;
  settledBets: number;
  wins: number;
  losses: number;
  totalBetAmount: string;
  totalPayout: string;
  netProfitLoss: string;
};
type PeriodBoard = { winners: LeaderboardPlayer[]; losers: LeaderboardPlayer[] };
type LeaderboardResponse = { today: PeriodBoard; allTime: PeriodBoard };

const toPaise = (value: unknown): bigint => {
  const raw = String(value ?? '0').trim();
  const negative = raw.startsWith('-');
  const unsigned = raw.replace(/^[+-]/, '');
  if (!/^\d+(\.\d*)?$/.test(unsigned)) return 0n;
  const [rupees, fraction = ''] = unsigned.split('.');
  const paise = BigInt(rupees) * 100n + BigInt((fraction + '00').slice(0, 2));
  return negative ? -paise : paise;
};
const money = (value: unknown) => {
  const paise = toPaise(value);
  const absolute = paise < 0n ? -paise : paise;
  return `${paise < 0n ? '-' : ''}₹${(absolute / 100n).toLocaleString('en-IN')}.${String(absolute % 100n).padStart(2, '0')}`;
};

interface AdminHomePageProps { onCreatePlayer?: () => void; referralCode?: string; }

export const AdminHomePage: React.FC<AdminHomePageProps> = ({ onCreatePlayer, referralCode }) => {
  const [period, setPeriod] = useState<'today' | 'allTime'>('today');
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      setData(await ApiClient.getAdminTop10Leaderboards() as LeaderboardResponse);
    } catch {
      setError('Top 10 వివరాలు లోడ్ కాలేదు. మళ్లీ ప్రయత్నించండి.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  const board = data?.[period];

  const renderList = (title: string, players: LeaderboardPlayer[], winners: boolean) => (
    <section className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/70 p-2.5">
      <div className="flex items-center gap-2 border-b border-zinc-800 pb-2">
        {winners ? <Trophy className="h-4 w-4 text-amber-300" /> : <TrendingDown className="h-4 w-4 text-rose-300" />}
        <h3 className="text-xs font-black text-zinc-100">{title}</h3>
        <span className="ml-auto text-[10px] text-zinc-500">Top 10</span>
      </div>
      {players.length === 0 ? <p className="py-4 text-center text-[11px] text-zinc-500">ఈ period‌లో settled results లేవు.</p> :
        players.slice(0, 10).map((player, index) => (
          <article key={player.playerId} className="rounded-lg border border-zinc-800 bg-zinc-950/80 p-2">
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-start gap-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-[10px] font-black text-amber-300">{index + 1}</span>
                <div className="min-w-0">
                  <strong className="block truncate text-xs text-zinc-100">{player.username}</strong>
                  <span className="block break-all text-[9px] text-zinc-500">ID: {player.playerId}</span>
                </div>
              </div>
              <strong className={`shrink-0 text-xs tabular-nums ${winners ? 'text-emerald-300' : 'text-rose-300'}`}>{money(player.netProfitLoss)}</strong>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-1 border-t border-zinc-800 pt-2 text-[9px]">
              <span className="text-zinc-500">Settled Bets: <b className="text-zinc-200">{player.settledBets}</b></span>
              <span className="text-zinc-500">Wins / Losses: <b className="text-zinc-200">{player.wins} / {player.losses}</b></span>
              <span className="text-zinc-500">Bet: <b className="text-zinc-200">{money(player.totalBetAmount)}</b></span>
              <span className="text-zinc-500">Payout: <b className="text-zinc-200">{money(player.totalPayout)}</b></span>
            </div>
          </article>
        ))}
    </section>
  );

  return (
    <section className="space-y-3 rounded-2xl border border-amber-500/30 bg-zinc-950 p-3 shadow-xl">
      <header className="flex items-start justify-between gap-2 border-b border-zinc-800 pb-2">
        <div className="min-w-0">
          <h2 className="text-sm font-black uppercase tracking-wide text-amber-200">Admin Home</h2>
          <p className="mt-0.5 text-[10px] text-zinc-500">All 5 games · settled bets only · Player Net P/L</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="text-[10px] text-zinc-400">Your Referral ID:</span>
            <code className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-xs font-bold tracking-wider text-amber-200">{referralCode || 'Generating…'}</code>
            {referralCode ? <button type="button" onClick={() => void navigator.clipboard?.writeText(referralCode)} aria-label="Copy referral ID" className="rounded-md border border-zinc-700 p-1.5 text-zinc-300"><Copy className="h-3.5 w-3.5" /></button> : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button type="button" onClick={onCreatePlayer} className="flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-2 text-[10px] font-black text-zinc-950">
            <UserPlus className="h-3.5 w-3.5" /> Add Player
          </button>
          <button type="button" onClick={() => void load(true)} disabled={loading || refreshing} aria-label="Refresh leaderboards" className="rounded-lg border border-zinc-700 p-2 text-zinc-300 disabled:opacity-50">
            <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </header>
      <div className="grid grid-cols-2 gap-2 rounded-xl bg-zinc-900 p-1">
        <button type="button" onClick={() => setPeriod('today')} className={`rounded-lg py-2 text-xs font-bold ${period === 'today' ? 'bg-amber-500 text-zinc-950' : 'text-zinc-400'}`}>Today</button>
        <button type="button" onClick={() => setPeriod('allTime')} className={`rounded-lg py-2 text-xs font-bold ${period === 'allTime' ? 'bg-amber-500 text-zinc-950' : 'text-zinc-400'}`}>All Time</button>
      </div>
      <p className="text-[10px] text-zinc-500">{period === 'today' ? 'Today · 12:00 AM నుంచి IST ప్రకారం' : 'మొత్తం settled game history'}</p>
      {loading ? <p className="py-8 text-center text-xs text-zinc-500">Leaderboard లోడ్ అవుతోంది…</p> : error ? (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>
      ) : board ? (
        <div className="space-y-3">
          {renderList('Top 10 Winners', board.winners ?? [], true)}
          {renderList('Top 10 Losing Players', board.losers ?? [], false)}
        </div>
      ) : null}
      <p className="text-[9px] leading-relaxed text-zinc-600">Net P/L = Payout − Bet Amount. Pending, cancelled, refunded bets పరిగణనలోకి రావు. ఇది reporting మాత్రమే; wallet లేదా ledger balance కాదు.</p>
    </section>
  );
};
