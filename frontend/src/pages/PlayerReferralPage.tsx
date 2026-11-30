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

  const loadStats = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const stats = await ApiClient.getReferralStats();
      setReferralCode(stats.referralCode);
      setTotalReferrals(Number.isFinite(Number(stats.totalReferrals)) ? Number(stats.totalReferrals) : 0);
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
        {error && <p role="alert" className="mt-3 rounded-lg border border-rose-500/20 bg-rose-500/10 p-2 text-xs text-rose-300">{error}</p>}
      </section>
    </div>
  );
};
