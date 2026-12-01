import React, { useEffect, useState } from 'react';
import { Coins, RefreshCw, ArrowDownToLine, CheckCircle } from 'lucide-react';
import { ApiClient } from '../../api/client';

type ReferralPoolSummary = {
  poolBalance: string;
  reservedBalance: string;
  waitingCommissionTotal: string;
  fundedCommissionTotal: string;
  paidCommissionTotal: string;
  eligiblePlayers?: Array<{
    playerId: string;
    username: string;
    commissionBalance: string;
    readyCommissionCount: number;
  }>;
};

export const ReferralPoolPanel: React.FC = () => {
  const [summary,setSummary] = useState<ReferralPoolSummary | null>(null);
  const [amount,setAmount] = useState('');
  const [loading,setLoading] = useState(true);
  const [submitting,setSubmitting] = useState(false);
  const [paying,setPaying] = useState(false);
  const [notice,setNotice] = useState<string | null>(null);

  const refresh = async () => {
    setLoading(true);
    try {
      setSummary(await ApiClient.getReferralPoolSummary());
    } catch (error:any) {
      setNotice(error?.message || 'Referral Pool could not be loaded.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void refresh(); }, []);

  const handleAddFunds = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setNotice(null);
    try {
      await ApiClient.allocateReferralPool(amount);
      setAmount('');
      setNotice('Funds added to Referral Pool. Waiting commissions were processed where funded.');
      await refresh();
    } catch (error:any) {
      setNotice(error?.message || 'Referral Pool funding failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmPayout = async () => {
    const amount = Number(summary?.fundedCommissionTotal || 0);
    if (amount <= 0) { setNotice('No funded commission is ready for payout.'); return; }
    if (!window.confirm(`Confirm payout of ₹${money(summary?.fundedCommissionTotal)} to eligible Player main wallets? This cannot be undone.`)) return;
    setPaying(true); setNotice(null);
    try {
      const result:any = await ApiClient.confirmReferralPayout();
      setNotice(`Payout confirmed. ${result?.playersPaid ?? 0} Player(s) paid.`);
      await refresh();
    } catch (error:any) { setNotice(error?.message || 'Referral payout failed.'); }
    finally { setPaying(false); }
  };

  const money = (value?: string) => {
    const parsed = Number(value || 0);
    return Number.isFinite(parsed) ? parsed.toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2}) : '0.00';
  };

  return (
    <section className="bg-zinc-950 rounded-2xl border border-amber-500/30 p-3 shadow-xl space-y-3">
      <div className="flex items-center justify-between pb-2 border-b border-zinc-800/80">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center border border-amber-500/30">
            <Coins className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-xs font-black text-amber-200 uppercase tracking-wider">Referral Pool</h2>
            <span className="text-[9px] text-zinc-500">Owner funded · Separate from Game Pools</span>
          </div>
        </div>
        <button type="button" onClick={() => void refresh()} className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400" title="Refresh Referral Pool">
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="rounded-xl bg-zinc-900/80 border border-zinc-800 p-3">
        <span className="text-[9px] text-zinc-500 uppercase font-bold block">Available Referral Pool</span>
        <div className="text-2xl font-black font-mono text-amber-300">₹{loading ? '...' : money(summary?.poolBalance)}</div>
      </div>

      <div className="rounded-xl bg-zinc-900/80 border border-zinc-800 p-2 flex justify-between">
        <span className="text-[9px] text-zinc-500">Reserved for confirmed player payouts</span>
        <strong className="text-sm font-mono text-emerald-300">₹{money(summary?.reservedBalance)}</strong>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-xl bg-zinc-900/70 border border-zinc-800 p-2">
          <span className="text-[9px] text-zinc-500 block">Waiting for pool funds</span>
          <strong className="text-sm font-mono text-rose-300">₹{money(summary?.waitingCommissionTotal)}</strong>
        </div>
        <div className="rounded-xl bg-zinc-900/70 border border-zinc-800 p-2">
          <span className="text-[9px] text-zinc-500 block">Ready for payout</span>
          <strong className="text-sm font-mono text-emerald-300">₹{money(summary?.fundedCommissionTotal)}</strong>
        </div>
        <div className="col-span-2 rounded-xl bg-zinc-900/70 border border-zinc-800 p-2 flex justify-between">
          <span className="text-[9px] text-zinc-500">Total paid to players</span>
          <strong className="text-sm font-mono text-zinc-200">₹{money(summary?.paidCommissionTotal)}</strong>
        </div>
      </div>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-bold uppercase text-zinc-400">Players eligible for payout</span>
          <strong className="text-xs text-emerald-300">{summary?.eligiblePlayers?.length ?? 0}</strong>
        </div>
        {summary?.eligiblePlayers?.length ? (
          <div className="space-y-2">
            {summary.eligiblePlayers.map((player) => (
              <div key={player.playerId} className="flex items-center justify-between gap-3 border-t border-zinc-800 pt-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-bold text-zinc-200">{player.username || player.playerId}</p>
                  <p className="text-[9px] text-zinc-500">{player.readyCommissionCount} settled bet commission(s)</p>
                </div>
                <strong className="shrink-0 font-mono text-sm text-emerald-300">₹{money(player.commissionBalance)}</strong>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[10px] text-zinc-500">No Player commission balances are ready yet.</p>
        )}
      </div>

      <form onSubmit={handleAddFunds} className="space-y-2">
        <label className="text-[10px] text-zinc-400 font-bold uppercase block">Add funds from Owner Treasury</label>
        <input
          type="number" min="0.01" step="0.01" required value={amount}
          onChange={(event) => setAmount(event.target.value)}
          placeholder="Enter amount (₹)"
          className="w-full bg-zinc-900 border border-zinc-700 rounded-xl px-3 py-2 text-sm text-zinc-100 font-mono"
        />
        <button type="submit" disabled={submitting || !amount || Number(amount)<=0}
          className="w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 font-black text-xs disabled:opacity-50 flex items-center justify-center gap-2">
          <ArrowDownToLine className="w-4 h-4" />
          {submitting ? 'Adding funds...' : 'Add to Referral Pool'}
        </button>
      </form>

      <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-2">
        <div>
          <span className="block text-[10px] font-bold uppercase text-zinc-400">Ready to transfer to Player wallets</span>
          <strong className="text-xl font-mono text-emerald-300">₹{money(summary?.fundedCommissionTotal)}</strong>
        </div>
        <p className="text-[10px] text-zinc-400">Review the amount, then confirm. Nothing is transferred automatically.</p>
        <button type="button" onClick={() => void handleConfirmPayout()}
          disabled={loading || paying || Number(summary?.fundedCommissionTotal || 0) <= 0}
          className="w-full rounded-xl bg-emerald-500 px-3 py-3 text-xs font-black text-zinc-950 disabled:opacity-50 flex items-center justify-center gap-2">
          <CheckCircle className="h-4 w-4" />{paying ? 'Processing payout...' : 'Confirm Payout to Player Wallets'}
        </button>
      </div>

      {notice && <p className="text-[10px] text-zinc-300 bg-zinc-900 border border-zinc-800 rounded-lg p-2">{notice}</p>}
      <p className="text-[9px] text-zinc-500">Commission is 2% of each referred Player's settled WIN/LOSS bet. Funded commission moves to the Player's main wallet only after Owner confirms payout. Cancelled bets do not earn commission.</p>
    </section>
  );
};
