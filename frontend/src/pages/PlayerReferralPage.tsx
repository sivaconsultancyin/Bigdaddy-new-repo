import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Check, Copy, Gift, RefreshCw, Share2, Users } from 'lucide-react';
import { ApiClient } from '../api/client';

interface Props { onBack: () => void; }

export const PlayerReferralPage: React.FC<Props> = ({ onBack }) => {
  const [referralCode, setReferralCode] = useState<string | null>(null);
  const [totalReferrals, setTotalReferrals] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [commission, setCommission] = useState<any>(null);
  const [welcomeBonus, setWelcomeBonus] = useState<any>(null);
  const [referrerBonus, setReferrerBonus] = useState<any>(null);

  const loadStats = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [stats, commissionStats] = await Promise.all([
        ApiClient.getReferralStats(),
        ApiClient.getReferralCommissionStats().catch(() => null),
      ]);
      setReferralCode(stats.referralCode);
      setTotalReferrals(Number.isFinite(Number(stats.totalReferrals)) ? Number(stats.totalReferrals) : 0);
      setCommission(commissionStats);
      setWelcomeBonus(stats.welcomeBonus || null);
      setReferrerBonus(stats.referrerBonus || null);
    } catch (err: any) {
      setError(err?.message || 'Could not load referral details.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadStats(); }, [loadStats]);

  const copyCode = async () => {
    if (!referralCode) return;
    try {
      await navigator.clipboard.writeText(referralCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('Clipboard access is unavailable on this device.');
    }
  };

  const shareCode = async () => {
    if (!referralCode) return;
    const shareText = `Join me on BigDaddy Games! Use my referral code: ${referralCode}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: 'BigDaddy Games Referral', text: shareText });
      } else {
        await navigator.clipboard.writeText(shareText);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') setError('Could not share the referral code.');
    }
  };

  return (
    <div className="w-full min-w-0 px-3 py-4 pb-8 space-y-4 text-zinc-100">
      <button onClick={onBack} className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-300">
        <ArrowLeft className="h-4 w-4" /> Back to Games
      </button>

      <section className="relative overflow-hidden rounded-2xl border border-amber-500/30 bg-gradient-to-br from-zinc-900 via-zinc-950 to-amber-950/40 p-4 shadow-xl">
        <div className="flex items-center gap-2 text-amber-300">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-amber-400/30 bg-amber-500/15">
            <Gift className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-black">My Referrals</h1>
            <p className="text-xs text-zinc-400">Invite friends with your referral code</p>
          </div>
        </div>

        <div className="mt-5 rounded-xl border border-amber-500/20 bg-black/30 p-3">
          <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-500">Your referral code</p>
          {loading ? (
            <p className="mt-2 text-sm text-zinc-400">Loading referral code…</p>
          ) : (
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="break-all font-mono text-xl font-black tracking-wider text-amber-200">{referralCode || 'Not available'}</span>
              <button type="button" onClick={() => void copyCode()} disabled={!referralCode} aria-label="Copy referral code" className="flex shrink-0 items-center gap-1 rounded-lg bg-amber-400 px-3 py-2 text-xs font-bold text-zinc-950 disabled:opacity-40">
                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          )}
          <button type="button" onClick={() => void shareCode()} disabled={!referralCode || loading} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2.5 text-sm font-semibold text-amber-200 disabled:opacity-40">
            <Share2 className="h-4 w-4" /> Share referral code
          </button>
        </div>
      </section>

      <section className="rounded-2xl border border-emerald-500/25 bg-zinc-900/80 p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-emerald-200">
            <Users className="h-5 w-5" />
            <h2 className="text-sm font-bold">Players joined by your code</h2>
          </div>
          <button type="button" onClick={() => void loadStats()} aria-label="Refresh referral count" className="rounded-lg border border-zinc-700 p-2 text-zinc-300">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
        <div className="mt-3 flex items-end gap-2">
          <span className="text-4xl font-black tabular-nums text-emerald-300">{loading ? '—' : totalReferrals}</span>
          <span className="pb-1 text-sm text-zinc-400">Players</span>
        </div>
        <p className="mt-2 text-xs text-zinc-500">Count updates from successful registrations using your referral code.</p>
        {welcomeBonus?.eligible && (
          <section className="rounded-2xl border border-emerald-500/30 bg-emerald-950/20 p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-emerald-200">Referral Welcome Bonus</h2>
              <span className={welcomeBonus.credited ? "text-xs font-bold text-emerald-300" : welcomeBonus.disqualified ? "text-xs font-bold text-rose-300" : "text-xs font-bold text-amber-300"}>{welcomeBonus.credited ? 'Credited' : welcomeBonus.disqualified ? 'Not eligible' : 'Pending'}</span>
            </div>
            <p className="mt-2 text-3xl font-black text-emerald-300">₹1,000</p>
            <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg bg-zinc-950/70 p-2"><span className="block text-zinc-500">Registration bonus</span><strong className="text-zinc-100">₹500</strong></div>
              <div className="rounded-lg bg-zinc-950/70 p-2"><span className="block text-zinc-500">First deposit bonus</span><strong className="text-zinc-100">₹500</strong></div>
            </div>
            <p className="mt-2 text-xs text-zinc-400">{welcomeBonus.credited ? 'Your ₹1,000 welcome bonus has been added to your wallet.' : welcomeBonus.disqualified ? ('Your first approved deposit was ₹' + Number(welcomeBonus.firstApprovedDepositAmount || 0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2}) + '. The first-deposit requirement was not met, so later deposits cannot qualify for this bonus.') : 'Make your first successful deposit of ₹1,000 or more to receive the full ₹1,000. It will not be added to your wallet before the deposit is approved.'}</p>
          </section>
        )}
        <section className="rounded-2xl border border-violet-500/25 bg-violet-950/10 p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-violet-200">Your Referral Rewards</h2>
            <span className="text-[10px] font-bold text-violet-300">₹1,000 per qualifying referral</span>
          </div>
          <p className="mt-3 text-[10px] uppercase tracking-wider text-zinc-500">Total referrer bonus credited</p>
          <p className="mt-1 text-3xl font-black font-mono text-violet-300">₹{Number(referrerBonus?.totalCredited || 0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2})}</p>
          <p className="mt-1 text-xs text-zinc-400">{Number(referrerBonus?.creditedCount || 0)} qualifying referral{Number(referrerBonus?.creditedCount || 0) === 1 ? '' : 's'} credited</p>
          <p className="mt-2 text-xs text-zinc-500">You receive ₹1,000 in your main wallet when a Player who joined with your code completes their first approved deposit of ₹1,000 or more and their welcome bonus is credited.</p>
          {Array.isArray(referrerBonus?.history) && referrerBonus.history.length > 0 && (
            <div className="mt-3 space-y-2">
              <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">Bonus history</p>
              {referrerBonus.history.map((item: any) => (
                <div key={item.referredPlayerUserId} className="flex items-center justify-between gap-3 rounded-lg bg-zinc-950/70 p-2 text-xs">
                  <span className="min-w-0 break-all text-zinc-400">Player {item.referredPlayerUserId.slice(0, 12)}</span>
                  <span className="shrink-0 font-mono font-bold text-emerald-300">+₹{Number(item.amount || 0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2})}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-amber-500/25 bg-zinc-900/80 p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-amber-200">Referral Commission</h2>
          <span className="text-[10px] font-bold text-amber-300">2% per settled bet</span>
        </div>
        <div className="mt-3">
          <p className="text-[10px] uppercase tracking-wider text-zinc-500">Pending commission balance</p>
          <p className="text-3xl font-black font-mono text-amber-300">₹{Number(commission?.commissionBalance || 0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2})}</p>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-lg bg-zinc-950/70 p-2"><span className="block text-zinc-500">Waiting for pool funds</span><strong className="font-mono text-rose-300">₹{Number(commission?.waitingPoolTotal || 0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2})}</strong></div>
          <div className="rounded-lg bg-zinc-950/70 p-2"><span className="block text-zinc-500">Total paid</span><strong className="font-mono text-emerald-300">₹{Number(commission?.totalPaid || 0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2})}</strong></div>
        </div>
        <p className="mt-2 text-[10px] text-zinc-500">Commission is credited after a referred player's bet settles as WIN or LOSS. Funded commission moves to your main wallet after Owner confirms the payout. Cancelled bets are excluded.</p>
      </section>

      {error && <p role="alert" className="mt-3 rounded-lg border border-rose-500/20 bg-rose-500/10 p-2 text-xs text-rose-300">{error}</p>}
      </section>
    </div>
  );
};
