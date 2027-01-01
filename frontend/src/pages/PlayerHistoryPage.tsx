import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, RefreshCw, Plane, CircleDot, Dices, Swords, Spade, Trophy, ArrowDownToLine, ArrowUpFromLine } from 'lucide-react';
import { ApiClient } from '../api/client';
import { formatINR } from '../../../shared/src/utils/money';

interface Props { onBack: () => void; }
type GameCode = 'aviator' | 'roulette' | 'dice' | 'dragon-tiger' | 'andar-bahar';
type HistoryTab = GameCode | 'cricket' | 'deposit' | 'withdrawal';
type HistoryRow = Record<string, any>;

const tabs: Array<{ id: HistoryTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'aviator', label: 'Aviator', icon: Plane },
  { id: 'roulette', label: 'Roulette', icon: CircleDot },
  { id: 'dice', label: 'Dice', icon: Dices },
  { id: 'dragon-tiger', label: 'Dragon Tiger', icon: Swords },
  { id: 'andar-bahar', label: 'Andar Bahar', icon: Spade },
  { id: 'cricket', label: 'Cricket Bets', icon: Trophy },
  { id: 'deposit', label: 'Deposit', icon: ArrowDownToLine },
  { id: 'withdrawal', label: 'Withdrawal', icon: ArrowUpFromLine },
];

const amountText = (value: unknown) => {
  const raw = String(value ?? '0');
  try { return formatINR(raw); } catch { return `₹${raw}`; }
};
const dateText = (value: unknown) => value ? new Date(String(value)).toLocaleString() : '—';
const cricketSelectionText = (entry: HistoryRow) => {
  const selection = String(entry.selection ?? '').toUpperCase();
  const market = String(entry.market_type ?? entry.marketType ?? '').toUpperCase();
  if (market.startsWith('FANCY_')) return selection === 'A' ? 'YES' : selection === 'B' ? 'NO' : selection || '—';
  if (selection === 'A') return String(entry.team_a ?? entry.teamA ?? 'Team A');
  if (selection === 'B') return String(entry.team_b ?? entry.teamB ?? 'Team B');
  return selection || '—';
};
const statusClass = (status: unknown) => {
  const value = String(status ?? 'UNKNOWN').toUpperCase();
  if (['WON', 'COMPLETED', 'SETTLED', 'APPROVED'].includes(value)) return 'text-emerald-300';
  if (['LOST', 'REJECTED', 'FAILED', 'CANCELLED'].includes(value)) return 'text-rose-300';
  if (value === 'REFUNDED') return 'text-zinc-300';
  return 'text-amber-300';
};

export const PlayerHistoryPage: React.FC<Props> = ({ onBack }) => {
  const [active, setActive] = useState<HistoryTab>('aviator');
  const [entries, setEntries] = useState<HistoryRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadHistory = useCallback(async (target: HistoryTab) => {
    setLoading(true);
    setError(null);
    try {
      let rows: HistoryRow[] = [];
      if (target === 'cricket') {
        const result = await ApiClient.getPlayerCricketBetHistory();
        rows = Array.isArray(result?.bets) ? result.bets : [];
      } else if (target === 'deposit') {
        const result = await ApiClient.getPlayerTokenRequests();
        rows = Array.isArray(result?.requests) ? result.requests : [];
      } else if (target === 'withdrawal') {
        const result = await ApiClient.getPlayerWithdrawalRequests();
        rows = Array.isArray(result?.requests) ? result.requests : [];
      } else {
        const result = await ApiClient.getPlayerGameHistory(target);
        rows = Array.isArray(result?.entries) ? result.entries : [];
      }
      setEntries(rows);
    } catch (err: any) {
      setEntries([]);
      setError(err?.message || 'Could not load history. Please try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadHistory('aviator'); }, [loadHistory]);
  const title = tabs.find((tab) => tab.id === active)?.label ?? 'Game History';

  return (
    <div className="w-full min-w-0 px-3 py-4 pb-10 space-y-4 text-zinc-100">
      <div className="flex items-center justify-between gap-2">
        <button onClick={onBack} className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-300"><ArrowLeft className="h-4 w-4" /> Back to Games</button>
        <button onClick={() => void loadHistory(active)} disabled={loading} aria-label="Refresh game history" className="rounded-xl border border-zinc-700 bg-zinc-900 p-2.5 text-zinc-300 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>
      </div>
      <h1 className="text-lg font-bold text-amber-200">Game History</h1>
      <div className="flex gap-2 overflow-x-auto pb-2 [scrollbar-width:thin]">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const selected = active === tab.id;
          return <button key={tab.id} onClick={() => { setActive(tab.id); void loadHistory(tab.id); }} aria-pressed={selected}
            className={`flex shrink-0 items-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${selected ? 'border-amber-400/60 bg-amber-500/15 text-amber-200' : 'border-zinc-800 bg-zinc-900 text-zinc-400'}`}>
            <Icon className="h-4 w-4" />{tab.label}
          </button>;
        })}
      </div>
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-3">
        <h2 className="mb-3 text-sm font-semibold text-amber-200">{title} <span className="ml-1 text-xs font-normal text-zinc-500">({entries.length})</span></h2>
        {loading ? <p className="py-8 text-center text-sm text-zinc-400">Loading {title.toLowerCase()}…</p>
          : error ? <div role="alert" className="py-6 text-center text-sm text-rose-300">{error}</div>
          : entries.length === 0 ? <p className="py-8 text-center text-sm text-zinc-500">No {title.toLowerCase()} found.</p>
          : <div className="space-y-2">
            {entries.map((entry, index) => {
              const id = String(entry.id ?? entry.roundId ?? `${entry.createdAt ?? entry.created_at ?? 'row'}-${index}`);
              const status = String(entry.status ?? entry.result ?? 'UNKNOWN');
              const isCricket = active === 'cricket';
              const isFinance = active === 'deposit' || active === 'withdrawal';
              const match = [entry.team_a ?? entry.teamA, entry.team_b ?? entry.teamB].filter(Boolean).join(' vs ');
              const description = isCricket
                ? (match || `Match ${entry.match_id ?? entry.matchId ?? ''}`)
                : isFinance
                  ? (active === 'deposit' ? 'Deposit request' : 'Withdrawal request')
                  : (entry.gameName ?? entry.game_name ?? entry.gameCode ?? title);
              const createdAt = entry.createdAt ?? entry.created_at ?? entry.requestedAt ?? entry.requested_at ?? entry.timestamp;
              return <article key={id} className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-zinc-100">{description}</p>
                    <p className="mt-1 text-[11px] text-zinc-500">{dateText(createdAt)}</p>
                  </div>
                  <span className={`shrink-0 text-xs font-bold ${statusClass(status)}`}>{status}</span>
                </div>
                {isCricket ? <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                  <span className="text-zinc-400">Market <strong className="block text-zinc-100">{entry.market_type ?? entry.marketType ?? '—'}</strong></span>
                  <span className="text-zinc-400">Selection / Side <strong className="block text-zinc-100">{cricketSelectionText(entry)} / {entry.bet_side ?? entry.side ?? 'BACK'}</strong></span>
                  <span className="text-zinc-400">Odds <strong className="block text-zinc-100">{entry.odds ?? '—'}</strong></span>
                  <span className="text-zinc-400">Stake <strong className="block text-zinc-100">{amountText(entry.stake ?? entry.amount)}</strong></span>
                  <span className="text-zinc-400">Potential return <strong className="block text-zinc-100">{amountText(entry.potential_return ?? entry.potentialReturn)}</strong></span>
                </div> : isFinance ? <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-400">
                  <span>Amount <strong className="text-zinc-100">{amountText(entry.amount)}</strong></span>
                  {entry.note ? <span className="w-full">Note <strong className="text-zinc-100">{entry.note}</strong></span> : null}
                </div> : <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-400">
                  <span>Stake <strong className="text-zinc-100">{amountText(entry.stake ?? entry.betAmount ?? entry.bet_amount ?? entry.amount)}</strong></span>
                  <span>Return <strong className="text-zinc-100">{amountText(entry.payout ?? entry.potentialReturn ?? entry.winAmount ?? entry.win_amount)}</strong></span>
                  {active === 'aviator' ? <>
                    <span>Round <strong className="text-zinc-100">#{entry.roundNumber ?? entry.round_number ?? '—'}</strong></span>
                    <span>Cashout <strong className="text-zinc-100">{entry.cashedOutMultiplier ?? entry.cashed_out_multiplier ?? '—'}x</strong></span>
                    <span>Auto cashout <strong className="text-zinc-100">{entry.autoCashoutMultiplier ?? entry.auto_cashout_multiplier ?? '—'}x</strong></span>
                  </> : null}
                </div>}
              </article>;
            })}
          </div>}
      </section>
    </div>
  );
};
