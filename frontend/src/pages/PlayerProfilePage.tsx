import React from 'react';
import { ArrowLeft, LogOut, UserRound, Wallet } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { formatINR } from '../../../shared/src/utils/money';

interface Props { onBack: () => void; }

export const PlayerProfilePage: React.FC<Props> = ({ onBack }) => {
  const { user, wallet, logout } = useAuth();
  const balance = formatINR(wallet?.balance ?? '0');
  const created = user?.createdAt ? new Date(user.createdAt).toLocaleDateString() : '—';

  return (
    <div className="w-full min-w-0 px-3 py-4 pb-8 space-y-4 text-zinc-100">
      <button onClick={onBack} className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-300"><ArrowLeft className="h-4 w-4" /> Back to Games</button>
      <section className="rounded-2xl border border-amber-500/30 bg-zinc-900/70 p-4">
        <div className="flex items-center gap-3"><div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-300"><UserRound className="h-6 w-6" /></div><div className="min-w-0"><h1 className="text-lg font-bold text-amber-200">My Profile</h1><p className="truncate text-sm text-zinc-400">{user?.username || 'Player'}</p></div></div>
        <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Info label="Player name" value={user?.username || '—'} />
          <Info label="Username" value={user?.username || '—'} />
          <Info label="Player ID" value={user?.id || '—'} />
          <Info label="Email" value={user?.email || '—'} />
          <Info label="Account role" value={user?.role || '—'} />
          <Info label="Registered" value={created} />
          <Info label="Session status" value="Signed in" />
        </div>
      </section>
      <section className="rounded-2xl border border-amber-500/20 bg-zinc-900/70 p-4">
        <div className="flex items-center gap-2 text-amber-200"><Wallet className="h-5 w-5" /><h2 className="font-semibold">Wallet Balance</h2></div>
        <p className="mt-2 text-2xl font-black tabular-nums text-amber-300">{balance}</p>
      </section>
      <button onClick={logout} className="flex w-full items-center justify-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 font-semibold text-rose-300"><LogOut className="h-4 w-4" /> Logout</button>
    </div>
  );
};

const Info: React.FC<{ label: string; value: string }> = ({ label, value }) => <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3"><p className="text-[10px] uppercase tracking-wide text-zinc-500">{label}</p><p className="mt-1 break-all text-sm text-zinc-200">{value}</p></div>;
