import React, { useEffect, useMemo, useState } from 'react';
import { ApiClient } from '../../api/client';
import { ArrowLeft, Search, Users, UserRound, CalendarDays, ArrowDownToLine, ArrowUpFromLine } from 'lucide-react';

type ClientRecord = {
  id: string;
  username?: string;
  email?: string;
  phone?: string;
  mobile?: string;
  role?: string;
  status?: string;
  isActive?: boolean;
  parentId?: string | null;
  referralCode?: string;
  createdAt?: string;
  created_at?: string;
  wallet?: { balance?: string | number };
};

type ClientRequest = {
  id: string;
  requesterId?: string;
  userId?: string;
  requesterUsername?: string;
  amount?: string | number;
  status?: string;
  createdAt?: string;
  created_at?: string;
};

type ClientGameSummary = {
  totalBets: number;
  totalBetAmount: string;
  totalPayout: string;
  totalWins: number;
  totalLosses: number;
  netProfitLoss: string;
};

type ClientGameRow = {
  gameCode: string;
  gameName: string;
  totalBets: number;
  totalBetAmount: string;
  totalPayout: string;
  wins: number;
  losses: number;
  netProfitLoss: string;
};

type ClientGameBet = {
  id: string;
  gameCode: string;
  gameName: string;
  roundNumber?: number;
  amount: string;
  payout: string;
  status: string;
  createdAt: string;
  settledAt?: string | null;
};

type ClientGameActivity = {
  summary: ClientGameSummary;
  games: ClientGameRow[];
  recentBets: ClientGameBet[];
};

interface ClientDirectoryPageProps {
  clients: ClientRecord[];
  deposits: ClientRequest[];
  withdrawals: ClientRequest[];
  onRefresh: () => void;
  onBlockPlayer: (playerId: string, isActive: boolean) => Promise<void>;
}

const toPaise = (value: unknown): bigint => {
  const raw = String(value ?? '0').trim();
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(raw)) return 0n;
  const negative = raw.startsWith('-');
  const unsigned = negative ? raw.slice(1) : raw;
  const [rupees, fraction = ''] = unsigned.split('.');
  const paise = BigInt(rupees) * 100n + BigInt((fraction + '00').slice(0, 2));
  return negative ? -paise : paise;
};

const money = (value: unknown) => {
  const paise = toPaise(value);
  const negative = paise < 0n;
  const absolute = negative ? -paise : paise;
  const rupees = absolute / 100n;
  const cents = String(absolute % 100n).padStart(2, '0');
  return `${negative ? '-' : ''}₹${rupees.toLocaleString('en-IN')}.${cents}`;
};

const dateLabel = (value?: string) => {
  if (!value) return 'Not available';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Not available' : date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
};

const isApproved = (status?: string) => String(status || '').toUpperCase() === 'APPROVED';

export const ClientDirectoryPage: React.FC<ClientDirectoryPageProps> = ({ clients, deposits, withdrawals, onRefresh, onBlockPlayer }) => {
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [gameActivity, setGameActivity] = useState<ClientGameActivity | null>(null);
  const [gameActivityLoading, setGameActivityLoading] = useState(false);
  const [gameActivityError, setGameActivityError] = useState('');
  const [statusUpdating, setStatusUpdating] = useState(false);
  const selected = clients.find((client) => client.id === selectedId) || null;

  useEffect(() => {
    let active = true;
    if (!selectedId) {
      setGameActivity(null);
      setGameActivityError('');
      setGameActivityLoading(false);
      return () => { active = false; };
    }

    setGameActivity(null);
    setGameActivityError('');
    setGameActivityLoading(true);
    ApiClient.getClientGameActivity(selectedId)
      .then((data: ClientGameActivity) => {
        if (active) setGameActivity(data);
      })
      .catch(() => {
        if (active) setGameActivityError('Game activity could not be loaded. Please refresh and try again.');
      })
      .finally(() => {
        if (active) setGameActivityLoading(false);
      });

    return () => { active = false; };
  }, [selectedId]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return clients;
    return clients.filter((client) =>
      [client.username, client.email, client.phone, client.mobile, client.id]
        .some((value) => String(value || '').toLowerCase().includes(term))
    );
  }, [clients, query]);

  const related = (items: ClientRequest[], client: ClientRecord) =>
    items.filter((item) => item.requesterId === client.id || item.userId === client.id ||
      (!item.requesterId && !item.userId && item.requesterUsername === client.username));

  if (selected) {
    const clientDeposits = related(deposits, selected);
    const clientWithdrawals = related(withdrawals, selected);
    const approvedDeposits = clientDeposits.filter((item) => isApproved(item.status));
    const approvedWithdrawals = clientWithdrawals.filter((item) => isApproved(item.status));
    const total = (items: ClientRequest[]) => { const paise = items.reduce((sum, item) => sum + toPaise(item.amount), 0n); const negative = paise < 0n; const absolute = negative ? -paise : paise; return `${negative ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`; };
    const joined = selected.createdAt || selected.created_at;
    return (
      <section className="space-y-3 text-zinc-100">
        <button onClick={() => setSelectedId(null)} className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-bold text-zinc-200">
          <ArrowLeft className="h-4 w-4" /> Back to Clients
        </button>
        <div className="rounded-2xl border border-amber-500/30 bg-zinc-950 p-4 space-y-3">
          <div className="flex items-center gap-3">
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-amber-300"><UserRound className="h-6 w-6" /></div>
            <div className="min-w-0">
              <h2 className="truncate text-base font-black text-amber-200">{selected.username || 'Client'}</h2>
              <p className="break-all text-[10px] text-zinc-500">{selected.id}</p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-3"><span className="block text-[10px] text-zinc-500">Current Wallet</span><strong className="mt-1 block text-base text-amber-300">{money(selected.wallet?.balance)}</strong></div>
            <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-3"><span className="block text-[10px] text-zinc-500">Account Status</span><strong className={`mt-1 block text-sm ${selected.isActive === false ? 'text-rose-300' : 'text-emerald-300'}`}>{selected.isActive === false ? 'BLOCKED' : 'ACTIVE'}</strong></div>
          </div>
          <div className="space-y-2 text-xs">
            <div className="flex justify-between gap-3 border-b border-zinc-800 pb-2"><span className="text-zinc-500">Email</span><span className="break-all text-right">{selected.email || 'Not available'}</span></div>
            <div className="flex justify-between gap-3 border-b border-zinc-800 pb-2"><span className="text-zinc-500">Mobile</span><span>{selected.phone || selected.mobile || 'Not available'}</span></div>
            <div className="flex justify-between gap-3 border-b border-zinc-800 pb-2"><span className="text-zinc-500">Joined</span><span className="text-right">{dateLabel(joined)}</span></div>
            <div className="flex justify-between gap-3"><span className="text-zinc-500">Referral Code</span><span>{selected.referralCode || 'Not available'}</span></div>
          </div>
          <button
            type="button"
            disabled={statusUpdating}
            onClick={async () => {
              const nextActive = selected.isActive === false;
              const action = nextActive ? 'Unblock' : 'Block';
              if (!window.confirm(`${action} player ${selected.username || selected.id}?`)) return;
              setStatusUpdating(true);
              try { await onBlockPlayer(selected.id, nextActive); }
              catch { /* The parent displays the API error notice. */ }
              finally { setStatusUpdating(false); }
            }}
            className={`w-full rounded-xl px-3 py-2.5 text-xs font-black disabled:opacity-50 ${selected.isActive === false ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30' : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'}`}
          >
            {statusUpdating ? 'Updating…' : selected.isActive === false ? 'Unblock Player' : 'Block Player'}
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-xl border border-emerald-500/20 bg-zinc-950 p-3"><div className="flex items-center gap-1 text-[10px] text-zinc-500"><ArrowDownToLine className="h-3 w-3" /> Approved Deposits</div><strong className="mt-1 block text-sm text-emerald-300">{money(total(approvedDeposits))}</strong><span className="text-[10px] text-zinc-500">{approvedDeposits.length} transactions</span></div>
          <div className="rounded-xl border border-rose-500/20 bg-zinc-950 p-3"><div className="flex items-center gap-1 text-[10px] text-zinc-500"><ArrowUpFromLine className="h-3 w-3" /> Approved Withdrawals</div><strong className="mt-1 block text-sm text-rose-300">{money(total(approvedWithdrawals))}</strong><span className="text-[10px] text-zinc-500">{approvedWithdrawals.length} transactions</span></div>
        </div>
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 space-y-2">
          <h3 className="text-xs font-black text-amber-200">Deposit / Withdrawal Records</h3>
          {[...clientDeposits.map((item) => ({ ...item, kind: 'Deposit' })), ...clientWithdrawals.map((item) => ({ ...item, kind: 'Withdrawal' }))]
            .sort((a, b) => new Date(b.createdAt || b.created_at || 0).getTime() - new Date(a.createdAt || a.created_at || 0).getTime())
            .map((item) => <div key={item.id} className="flex items-center justify-between gap-2 border-b border-zinc-800 py-2 last:border-0 text-xs"><div><strong>{item.kind}</strong><p className="text-[10px] text-zinc-500">{dateLabel(item.createdAt || item.created_at)}</p></div><div className="text-right"><strong>{money(item.amount)}</strong><p className="text-[10px] text-zinc-400">{item.status || 'Unknown'}</p></div></div>)}
          {clientDeposits.length + clientWithdrawals.length === 0 && <p className="text-xs text-zinc-500">No deposit or withdrawal records available.</p>}
        </div>
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 space-y-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-bold text-amber-200">Game Activity</h3>
            <span className="text-[10px] text-zinc-500">Settled bets only</span>
          </div>
          {gameActivityLoading ? (
            <p className="text-zinc-500">Loading verified game records…</p>
          ) : gameActivityError ? (
            <p className="text-rose-300">{gameActivityError}</p>
          ) : gameActivity ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-2">
                  <span className="text-[10px] text-zinc-500">Total Bet Amount</span>
                  <strong className="mt-1 block text-sm text-zinc-100">{money(gameActivity.summary.totalBetAmount)}</strong>
                  <span className="text-[10px] text-zinc-500">{gameActivity.summary.totalBets} settled bets</span>
                </div>
                <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-2">
                  <span className="text-[10px] text-zinc-500">Total Payout</span>
                  <strong className="mt-1 block text-sm text-zinc-100">{money(gameActivity.summary.totalPayout)}</strong>
                  <span className="text-[10px] text-zinc-500">{gameActivity.summary.totalWins} wins · {gameActivity.summary.totalLosses} losses</span>
                </div>
                <div className="col-span-2 rounded-lg border border-zinc-800 bg-zinc-900 p-2">
                  <span className="text-[10px] text-zinc-500">Net Profit / Loss (Payout − Bets)</span>
                  <strong className={`mt-1 block text-base ${toPaise(gameActivity.summary.netProfitLoss) >= 0n ? 'text-emerald-300' : 'text-rose-300'}`}>
                    {money(gameActivity.summary.netProfitLoss)}
                  </strong>
                </div>
              </div>

              <div className="space-y-2">
                <h4 className="font-bold text-zinc-300">Game-wise Summary</h4>
                {gameActivity.games.length === 0 ? (
                  <p className="text-zinc-500">No settled game bets found for this client.</p>
                ) : gameActivity.games.map((game) => (
                  <div key={game.gameCode} className="rounded-lg border border-zinc-800 bg-zinc-900 p-2">
                    <div className="flex items-center justify-between gap-2">
                      <strong className="text-zinc-100">{game.gameName}</strong>
                      <span className="text-[10px] text-zinc-500">{game.totalBets} bets</span>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2 text-[10px]">
                      <span className="text-zinc-500">Bet: <b className="text-zinc-200">{money(game.totalBetAmount)}</b></span>
                      <span className="text-zinc-500">Payout: <b className="text-zinc-200">{money(game.totalPayout)}</b></span>
                      <span className="text-zinc-500">Wins: <b className="text-emerald-300">{game.wins}</b></span>
                      <span className="text-zinc-500">Losses: <b className="text-rose-300">{game.losses}</b></span>
                    </div>
                    <div className="mt-2 flex justify-between border-t border-zinc-800 pt-2">
                      <span className="text-zinc-500">Net P/L</span>
                      <b className={toPaise(game.netProfitLoss) >= 0n ? 'text-emerald-300' : 'text-rose-300'}>{money(game.netProfitLoss)}</b>
                    </div>
                  </div>
                ))}
              </div>

              <div className="space-y-2">
                <h4 className="font-bold text-zinc-300">Recent Bets (Latest 50)</h4>
                {gameActivity.recentBets.length === 0 ? (
                  <p className="text-zinc-500">No game bet records found.</p>
                ) : gameActivity.recentBets.map((bet) => (
                  <div key={bet.id} className="flex items-center justify-between gap-2 border-b border-zinc-800 py-2 last:border-0">
                    <div className="min-w-0">
                      <strong className="block truncate text-zinc-200">{bet.gameName} · #{bet.roundNumber ?? '—'}</strong>
                      <span className="text-[10px] text-zinc-500">{dateLabel(bet.createdAt)}</span>
                    </div>
                    <div className="shrink-0 text-right">
                      <strong className="block text-zinc-200">{money(bet.amount)}</strong>
                      <span className={`text-[10px] ${bet.status === 'WON' ? 'text-emerald-300' : bet.status === 'LOST' ? 'text-rose-300' : 'text-zinc-500'}`}>
                        {bet.status} · Payout {money(bet.payout)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
              <p className="text-[10px] text-zinc-600">Cancelled bets are visible in recent history but excluded from settled totals, wins and losses. All amounts retain database precision.</p>
            </>
          ) : (
            <p className="text-zinc-500">No game activity data returned.</p>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-3 text-zinc-100">
      <div className="flex items-center justify-between">
        <div><h2 className="text-sm font-black text-amber-200">All Clients</h2><p className="text-[10px] text-zinc-500">{clients.length} registered clients</p></div>
        <button onClick={onRefresh} className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-[10px] font-bold">Refresh</button>
      </div>
      <label className="flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2"><Search className="h-4 w-4 text-zinc-500" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search name, email, mobile or ID" className="w-full bg-transparent text-xs outline-none" /></label>
      {filtered.length === 0 ? <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-6 text-center text-xs text-zinc-500">No clients found.</div> : filtered.map((client) => (
        <button key={client.id} onClick={() => setSelectedId(client.id)} className="flex w-full items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-left transition hover:border-amber-500/40">
          <div className="flex min-w-0 items-center gap-3"><div className="rounded-lg bg-amber-500/10 p-2 text-amber-300"><Users className="h-4 w-4" /></div><div className="min-w-0"><strong className="block truncate text-xs">{client.username || 'Client'}</strong><span className="block truncate text-[10px] text-zinc-500">{client.email || client.id}</span><span className="mt-1 flex items-center gap-1 text-[10px] text-zinc-500"><CalendarDays className="h-3 w-3" /> Joined: {dateLabel(client.createdAt || client.created_at)}</span></div></div>
          <div className="shrink-0 text-right"><strong className="block text-xs text-amber-300">{money(client.wallet?.balance)}</strong><span className={`text-[10px] ${client.isActive === false ? 'text-rose-300' : 'text-zinc-500'}`}>{client.isActive === false ? 'Blocked · View details ›' : 'View details ›'}</span></div>
        </button>
      ))}
    </section>
  );
};
