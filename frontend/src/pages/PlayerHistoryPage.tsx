import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, RefreshCw, History, ArrowDownToLine, ArrowUpFromLine } from 'lucide-react';
import { ApiClient } from '../api/client';
import { formatINR } from '../../../shared/src/utils/money';

interface Props { onBack: () => void; }
type HistoryTab = 'deposit' | 'withdrawal';
type HistoryRow = Record<string, any>;

const tabs: Array<{ id: HistoryTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'deposit', label: 'Deposits', icon: ArrowDownToLine },
  { id: 'withdrawal', label: 'Withdrawals', icon: ArrowUpFromLine },
];

const amountText = (value: unknown) => {
  const raw = String(value ?? '0');
  try { return formatINR(raw); } catch { return `₹${raw}`; }
};
const dateText = (value: unknown) => value ? new Date(String(value)).toLocaleString() : '—';
const statusClass = (status: unknown) => {
  const value = String(status ?? 'UNKNOWN').toUpperCase();
  if (['WON', 'APPROVED', 'COMPLETED', 'SETTLED'].includes(value)) return 'text-emerald-300';
  if (['LOST', 'REJECTED', 'FAILED', 'CANCELLED'].includes(value)) return 'text-rose-300';
  return 'text-amber-300';
};

export const PlayerHistoryPage: React.FC<Props> = ({ onBack }) => {
  const [active, setActive] = useState<HistoryTab>('deposit');
  const [entries, setEntries] = useState<HistoryRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = active === 'deposit'
        ? await ApiClient.getPlayerTokenRequests()
        : await ApiClient.getPlayerWithdrawalRequests();
      setEntries(Array.isArray(result?.requests) ? result.requests : []);
    } catch (err: any) {
      setEntries([]);
      setError(err?.message || 'Could not load history. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [active]);

  useEffect(() => { void loadHistory(); }, [loadHistory]);

  const title = tabs.find((tab) => tab.id === active)?.label ?? 'History';

  return (
    <div className="w-full min-w-0 px-3 py-4 pb-10 space-y-4 text-zinc-100">
      <div className="flex items-center justify-between gap-2">
        <button onClick={onBack} className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-300"><ArrowLeft className="h-4 w-4" /> Back to Games</button>
        <button onClick={() => void loadHistory()} disabled={loading} aria-label="Refresh history" className="rounded-xl border border-zinc-700 bg-zinc-900 p-2.5 text-zinc-300 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>
      </div>
      <section className="rounded-2xl border border-amber-500/25 bg-zinc-900/70 p-4">
        <div className="flex items-center gap-2 text-amber-200"><History className="h-5 w-5" /><h1 className="text-lg font-bold">My History</h1></div>
        <p className="mt-1 text-xs text-zinc-500">Deposit and withdrawal records are shown separately.</p>
      </section>
      <div className="flex gap-2 overflow-x-auto pb-2 [scrollbar-width:thin]">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const selected = active === tab.id;
          return <button key={tab.id} onClick={() => setActive(tab.id)} aria-pressed={selected}
            className={`flex shrink-0 items-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${selected ? 'border-amber-400/60 bg-amber-500/15 text-amber-200' : 'border-zinc-800 bg-zinc-900 text-zinc-400'}`}>
            <Icon className="h-4 w-4" />{tab.label}
          </button>;
        })}
      </div>
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-3">
        <h2 className="mb-3 text-sm font-semibold text-amber-200">{title} History <span className="ml-1 text-xs font-normal text-zinc-500">({entries.length})</span></h2>
        {loading ? <p className="py-8 text-center text-sm text-zinc-400">Loading {title.toLowerCase()}…</p>
          : error ? <div role="alert" className="py-6 text-center text-sm text-rose-300">{error}</div>
          : entries.length === 0 ? <p className="py-8 text-center text-sm text-zinc-500">No {title.toLowerCase()} history found.</p>
          : <div className="space-y-2">
            {entries.map((entry, index) => {
              const id = String(entry.id ?? `${entry.createdAt ?? entry.timestamp ?? 'row'}-${index}`);
              const status = String(entry.status ?? 'PENDING');
              const description = active === 'deposit' ? (entry.note || 'Deposit request') : (entry.note || 'Withdrawal request');
              return <article key={id} className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-zinc-100">{description}</p>
                    <p className="mt-1 text-[11px] text-zinc-500">{dateText(entry.createdAt ?? entry.created_at ?? entry.timestamp)}</p>
                  </div>
                  <span className={`shrink-0 text-xs font-bold ${statusClass(status)}`}>{status}</span>
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
                  <span className="text-zinc-400">Amount <strong className="ml-1 text-zinc-100">{amountText(entry.amount ?? entry.requested_amount ?? entry.token_amount)}</strong></span>
                </div>
                {(entry.transactionId || entry.transaction_id) && <p className="mt-2 break-all text-[10px] text-zinc-600">Transaction: {entry.transactionId ?? entry.transaction_id}</p>}
              </article>;
            })}
          </div>}
      </section>
    </div>
  );
};
