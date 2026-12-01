import React, { useEffect, useState } from 'react';
import { Coins, RefreshCw, ArrowDownToLine, CheckCircle } from 'lucide-react';
import { ApiClient } from '../../api/client';

type TierRow = { tier: number; playerCount: number; bonusPerPlayer: string | number; totalBonus: string | number };
type Summary = {
  poolBalance: string;
  eligiblePlayers: number;
  requiredForNextPayout: string;
  remainingAfterPayout: string;
  canDistribute: boolean;
  isPayoutDay: boolean;
  payoutCompleted: boolean;
  tiers: TierRow[];
  payoutWindow: string;
};

const money = (value: unknown) => {
  const parsed = Number(value || 0);
  return Number.isFinite(parsed) ? parsed.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '0.00';
};

export const TierBonusPoolPanel: React.FC = () => {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [amount, setAmount] = useState('');
  const [loading, setLoading] = useState(true);
  const [funding, setFunding] = useState(false);
  const [paying, setPaying] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = async () => {
    setLoading(true);
    try { setSummary(await ApiClient.getTierBonusPoolSummary() as Summary); }
    catch (error: any) { setNotice(error?.message || 'Tier Bonus Pool could not be loaded.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void refresh(); }, []);

  const addFunds = async (event: React.FormEvent) => {
    event.preventDefault(); setFunding(true); setNotice(null);
    try {
      await ApiClient.allocateTierBonusPool(amount);
      setAmount(''); setNotice('Funds added to Tier Bonus Pool.'); await refresh();
    } catch (error: any) { setNotice(error?.message || 'Could not fund Tier Bonus Pool.'); }
    finally { setFunding(false); }
  };

  const confirmDistribution = async () => {
    if (!summary?.canDistribute) return;
    const approved = window.confirm(
      `Confirm weekly Tier bonus distribution of ₹${money(summary.requiredForNextPayout)} to ${summary.eligiblePlayers} eligible players? This action cannot be reversed.`
    );
    if (!approved) return;
    setPaying(true); setNotice(null);
    try {
      const result: any = await ApiClient.confirmTierBonusDistribution();
      setNotice(`Distribution complete: ${result?.playersPaid ?? 0} player(s) received ₹${money(result?.totalPaid)}.`);
      await refresh();
    } catch (error: any) { setNotice(error?.message || 'Tier bonus distribution failed.'); }
    finally { setPaying(false); }
  };

  return (
    <section className="space-y-3 rounded-2xl border border-amber-500/30 bg-zinc-950 p-3 shadow-xl">
      <header className="flex items-center justify-between border-b border-zinc-800 pb-2">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/15 text-amber-300"><Coins className="h-4 w-4" /></span>
          <div><h2 className="text-xs font-black uppercase tracking-wider text-amber-200">Tier Bonus Pool</h2><p className="text-[9px] text-zinc-500">Owner funded · Separate from Referral Pool</p></div>
        </div>
        <button type="button" onClick={() => void refresh()} aria-label="Refresh Tier Bonus Pool" className="rounded-lg border border-zinc-800 bg-zinc-900 p-2 text-zinc-400"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>
      </header>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/80 p-3">
        <span className="block text-[9px] font-bold uppercase text-zinc-500">Available Pool Balance</span>
        <strong className="font-mono text-2xl text-amber-300">₹{loading ? '...' : money(summary?.poolBalance)}</strong>
      </div>

      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-2"><span className="block text-[9px] text-zinc-500">Eligible players</span><strong className="text-lg text-zinc-100">{summary?.eligiblePlayers ?? 0}</strong></div>
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-2"><span className="block text-[9px] text-zinc-500">Required payout</span><strong className="font-mono text-lg text-emerald-300">₹{money(summary?.requiredForNextPayout)}</strong></div>
      </div>

      <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
        <h3 className="text-[10px] font-bold uppercase text-zinc-400">Tier-wise payout preview</h3>
        {(summary?.tiers || []).length ? summary!.tiers.map(row => (
          <div key={row.tier} className="flex items-center justify-between border-b border-zinc-800/70 py-1.5 text-xs last:border-0">
            <span className="text-zinc-300">Tier {row.tier} · {row.playerCount} player(s)</span>
            <span className="font-mono text-zinc-100">₹{money(row.totalBonus)}</span>
          </div>
        )) : <p className="text-[10px] text-zinc-500">No players have reached a bonus tier yet.</p>}
      </div>

      <form onSubmit={addFunds} className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
        <label className="block text-[10px] font-bold uppercase text-zinc-400">Add funds from Owner Treasury (₹)</label>
        <input type="number" min="0.01" step="0.01" required value={amount} onChange={e => setAmount(e.target.value)} placeholder="Enter amount" className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm font-mono text-zinc-100" />
        <button type="submit" disabled={funding || !amount || Number(amount) <= 0} className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 py-2.5 text-xs font-black text-zinc-950 disabled:opacity-50"><ArrowDownToLine className="h-4 w-4" />{funding ? 'Adding funds...' : 'Add to Bonus Pool'}</button>
      </form>

      <div className="space-y-2 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3">
        <p className="text-[10px] text-zinc-300">Weekly distribution window: {summary?.payoutWindow || 'Sunday 00:00–23:59 IST (Owner confirms manually)'}. Nothing is paid until Owner confirms.</p>
        <p className="text-[10px] text-zinc-400">Pool balance after preview: ₹{money(summary?.remainingAfterPayout)}</p>
        <button type="button" onClick={() => void confirmDistribution()} disabled={loading || paying || !summary?.canDistribute} className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-3 py-3 text-xs font-black text-zinc-950 disabled:opacity-50"><CheckCircle className="h-4 w-4" />{paying ? 'Distributing...' : 'Confirm & Distribute Bonus'}</button>
        {!summary?.canDistribute && <p className="text-[9px] text-rose-300">{summary?.payoutCompleted ? 'Ee week bonus distribution already complete ayyindi.' : summary && !summary.isPayoutDay ? 'Sunday (IST) roju matrame distribution confirm cheyyavachu.' : 'Pool balance saripokapothe distribution allow cheyyadu.'}</p>}
      </div>
      {notice && <p role="status" className="rounded-lg border border-zinc-800 bg-zinc-900 p-2 text-[10px] text-zinc-200">{notice}</p>}
    </section>
  );
};
