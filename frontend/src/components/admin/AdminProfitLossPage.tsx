import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, TrendingUp, TrendingDown, Users, Wallet } from 'lucide-react';
import { ApiClient } from '../../api/client';

type AdminProfitLossSummary = {
  clientCount: number;
  settledBets: number;
  totalBetAmount: string;
  totalPayout: string;
  totalWins: number;
  totalLosses: number;
  adminProfitLoss: string;
};

type AdminClientProfitLoss = {
  clientId: string;
  username: string;
  email: string;
  joinedAt: string;
  settledBets: number;
  totalBetAmount: string;
  totalPayout: string;
  wins: number;
  losses: number;
  adminProfitLoss: string;
};

type AdminProfitLossReport = {
  summary: AdminProfitLossSummary;
  clients: AdminClientProfitLoss[];
};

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
  const negative = paise < 0n;
  const absolute = negative ? -paise : paise;
  return `${negative ? '-' : ''}₹${(absolute / 100n).toLocaleString('en-IN')}.${String(absolute % 100n).padStart(2, '0')}`;
};

const dateLabel = (value?: string) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('en-IN', { dateStyle: 'medium' });
};

export const AdminProfitLossPage: React.FC = () => {
  const [report, setReport] = useState<AdminProfitLossReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const result = await ApiClient.getAdminProfitLoss() as AdminProfitLossReport;
      setReport(result);
    } catch {
      setError('Admin P/L వివరాలు లోడ్ కాలేదు. మళ్లీ ప్రయత్నించండి.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const summary = report?.summary;
  const pl = summary?.adminProfitLoss ?? '0';
  const positive = toPaise(pl) >= 0n;

  return (
    <section className="space-y-3 rounded-2xl border border-amber-500/30 bg-zinc-950 p-3 shadow-xl">
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800 pb-2">
        <div>
          <h2 className="text-sm font-black uppercase tracking-wide text-amber-200">Admin Profit / Loss</h2>
          <p className="mt-0.5 text-[10px] text-zinc-500">మీ Clients అందరి settled game bets ఆధారంగా</p>
        </div>
        <button type="button" onClick={() => void load(true)} disabled={loading || refreshing} className="rounded-lg border border-zinc-700 p-2 text-zinc-300 disabled:opacity-50" aria-label="Refresh P/L">
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {loading ? <p className="py-6 text-center text-xs text-zinc-500">P/L లెక్కలు లోడ్ అవుతున్నాయి…</p> : error ? (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>
      ) : report && summary ? (
        <>
          <div className={`rounded-xl border p-3 ${positive ? 'border-emerald-500/30 bg-emerald-500/10' : 'border-rose-500/30 bg-rose-500/10'}`}>
            <div className="flex items-center gap-2 text-xs text-zinc-300">
              {positive ? <TrendingUp className="h-4 w-4 text-emerald-400" /> : <TrendingDown className="h-4 w-4 text-rose-400" />}
              Overall Admin P/L
            </div>
            <strong className={`mt-1 block text-2xl font-black tabular-nums ${positive ? 'text-emerald-300' : 'text-rose-300'}`}>{money(pl)}</strong>
            <p className="mt-1 text-[10px] text-zinc-500">Bet Amount − Payout · Positive = Admin profit, Negative = Admin loss</p>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-2.5">
              <div className="flex items-center gap-1.5 text-[10px] text-zinc-500"><Wallet className="h-3.5 w-3.5" /> Total Bet Amount</div>
              <strong className="mt-1 block text-sm text-zinc-100">{money(summary.totalBetAmount)}</strong>
            </div>
            <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-2.5">
              <div className="flex items-center gap-1.5 text-[10px] text-zinc-500"><Wallet className="h-3.5 w-3.5" /> Total Payout</div>
              <strong className="mt-1 block text-sm text-zinc-100">{money(summary.totalPayout)}</strong>
            </div>
            <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-2.5">
              <div className="flex items-center gap-1.5 text-[10px] text-zinc-500"><Users className="h-3.5 w-3.5" /> Total Clients</div>
              <strong className="mt-1 block text-sm text-zinc-100">{summary.clientCount}</strong>
            </div>
            <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-2.5">
              <div className="text-[10px] text-zinc-500">Settled Bets</div>
              <strong className="mt-1 block text-sm text-zinc-100">{summary.settledBets.toLocaleString('en-IN')}</strong>
              <span className="text-[10px] text-zinc-500">{summary.totalWins} wins · {summary.totalLosses} losses</span>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-zinc-200">Client-wise Admin P/L</h3>
              <span className="text-[10px] text-zinc-500">{report.clients.length} clients</span>
            </div>
            {report.clients.length === 0 ? <p className="rounded-lg border border-zinc-800 p-3 text-center text-xs text-zinc-500">Clients లేరు.</p> : report.clients.map((client) => {
              const clientPositive = toPaise(client.adminProfitLoss) >= 0n;
              return (
                <div key={client.clientId} className="rounded-xl border border-zinc-800 bg-zinc-900/80 p-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <strong className="block truncate text-xs text-zinc-100">{client.username}</strong>
                      <span className="block truncate text-[10px] text-zinc-500">{client.email}</span>
                      <span className="text-[10px] text-zinc-600">Joined {dateLabel(client.joinedAt)}</span>
                    </div>
                    <div className="shrink-0 text-right">
                      <span className="block text-[9px] text-zinc-500">Admin P/L</span>
                      <strong className={`text-sm tabular-nums ${clientPositive ? 'text-emerald-300' : 'text-rose-300'}`}>{money(client.adminProfitLoss)}</strong>
                    </div>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2 border-t border-zinc-800 pt-2 text-[10px]">
                    <span className="text-zinc-500">Bets: <b className="text-zinc-200">{money(client.totalBetAmount)}</b></span>
                    <span className="text-zinc-500">Payout: <b className="text-zinc-200">{money(client.totalPayout)}</b></span>
                    <span className="text-zinc-500">Settled: <b className="text-zinc-200">{client.settledBets}</b></span>
                    <span className="text-zinc-500">Wins / Losses: <b className="text-zinc-200">{client.wins} / {client.losses}</b></span>
                  </div>
                </div>
              );
            })}
          </div>
          <p className="text-[10px] leading-relaxed text-zinc-600">Pending / cancelled bets లెక్కల్లో లేవు. P/L = settled bet amount − settled payout. ఇది reporting మాత్రమే; wallet లేదా ledger balance కాదు.</p>
        </>
      ) : null}
    </section>
  );
};
