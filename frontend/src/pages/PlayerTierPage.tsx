import React, { useEffect, useState } from 'react';
import { ArrowLeft, Crown, RefreshCw } from 'lucide-react';
import { ApiClient } from '../api/client';

interface Props { onBack: () => void; }
type TierStatus = {
  tier: number; tierLabel: string; lifetimeSuccessfulDeposits: string | number;
  nextTierDepositThreshold: string | number | null; currentTierBonus: string | number;
  totalWeekendBonusPaid: string | number;
};
const tiers = [0,50,100,200,300,500,750,1000,1500,2000,3000];
const thresholds = [0,5000,10000,20000,40000,80000,160000,320000,640000,1280000,2000000];
const money = (value: unknown) => Number(value || 0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});

export const PlayerTierPage: React.FC<Props> = ({ onBack }) => {
  const [status,setStatus] = useState<TierStatus | null>(null);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState<string | null>(null);
  const refresh = async () => {
    setLoading(true); setError(null);
    try { setStatus(await ApiClient.getMyTierStatus() as TierStatus); }
    catch (err:any) { setError(err?.message || 'Tier details could not be loaded.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void refresh(); }, []);
  return (
    <main className="w-full min-w-0 space-y-4 px-3 py-4 pb-8 text-zinc-100">
      <div className="flex items-center justify-between">
        <button onClick={onBack} className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-300"><ArrowLeft className="h-4 w-4" /> Back to Games</button>
        <button onClick={() => void refresh()} aria-label="Refresh Tier" className="rounded-xl border border-zinc-800 bg-zinc-900 p-2 text-zinc-300"><RefreshCw className={`h-4 w-4 ${loading?'animate-spin':''}`} /></button>
      </div>
      <section className="rounded-2xl border border-amber-500/30 bg-gradient-to-br from-zinc-900 via-zinc-950 to-amber-950/30 p-4">
        <div className="flex items-center gap-2 text-amber-300"><Crown className="h-6 w-6" /><h1 className="text-lg font-black">My Tier Status</h1></div>
        {loading ? <p className="mt-4 text-sm text-zinc-400">Loading tier details...</p> : status ? <>
          <p className="mt-4 text-3xl font-black text-amber-300">{status.tierLabel || 'No Tier'}</p>
          <p className="mt-2 text-xs text-zinc-400">Lifetime successful deposits: <strong className="text-zinc-100">₹{money(status.lifetimeSuccessfulDeposits)}</strong></p>
          <p className="mt-1 text-xs text-zinc-400">Your weekend bonus per week: <strong className="text-emerald-300">₹{money(status.currentTierBonus)}</strong></p>
          <p className="mt-1 text-xs text-zinc-400">Weekend bonuses received: <strong className="text-zinc-100">₹{money(status.totalWeekendBonusPaid)}</strong></p>
          {status.nextTierDepositThreshold != null && <p className="mt-2 text-[10px] text-amber-200">Next tier starts at ₹{money(status.nextTierDepositThreshold)} successful deposits.</p>}
        </> : <p className="mt-4 text-xs text-rose-300">{error || 'Tier status unavailable.'}</p>}
      </section>
      <section className="rounded-2xl border border-zinc-800 bg-zinc-950 p-3">
        <h2 className="mb-3 text-xs font-black uppercase tracking-wider text-zinc-300">Tier Bonus Levels</h2>
        <div className="space-y-2">{tiers.map((bonus,index) => <div key={index} className={`flex items-center justify-between rounded-xl border px-3 py-2 ${status?.tier===index+1?'border-amber-500/40 bg-amber-500/10':'border-zinc-800 bg-zinc-900/60'}`}>
          <div><strong className="text-xs text-zinc-100">Tier {index+1}</strong><p className="text-[9px] text-zinc-500">{index === 0 ? 'Registration · first deposit required for bonus' : `Deposit ₹${thresholds[index].toLocaleString('en-IN')}+`}</p></div>
          <strong className="font-mono text-sm text-emerald-300">₹{money(bonus)}</strong>
        </div>)}</div>
        <p className="mt-3 text-[9px] text-zinc-500">Tier is based only on your own lifetime successful deposits. Failed/cancelled deposits and referrals do not count. Bonus is credited after Owner confirms the weekly distribution.</p>
      </section>
    </main>
  );
};
