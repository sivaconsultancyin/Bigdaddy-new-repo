import React, { useEffect, useState } from 'react';
import { ApiClient } from '../../api/client';
import { KeyRound, Plus, RefreshCw, ShieldCheck } from 'lucide-react';

type CricketAdmin = { id: string; username: string; isActive?: boolean; createdAt: string };

export const CricketAdminManagement: React.FC = () => {
  const [admins, setAdmins] = useState<CricketAdmin[]>([]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [passwords, setPasswords] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const load = async () => {
    const data = await ApiClient.getCricketAdmins();
    setAdmins(data.admins || []);
  };

  useEffect(() => { void load().catch((error: any) => setMessage(error.message || 'Could not load Cricket Admins')); }, []);

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setMessage('');
    try {
      await ApiClient.createCricketAdmin({ username: username.trim(), password });
      setUsername(''); setPassword('');
      await load();
      setMessage('Cricket Admin account created successfully.');
    } catch (error: any) {
      setMessage(error.message || 'Could not create Cricket Admin');
    } finally { setBusy(false); }
  };

  const changePassword = async (id: string) => {
    const nextPassword = passwords[id] || '';
    if (nextPassword.length < 8) { setMessage('New password must contain at least 8 characters.'); return; }
    setBusy(true); setMessage('');
    try {
      await ApiClient.updateCricketAdminPassword(id, nextPassword);
      setPasswords(current => ({ ...current, [id]: '' }));
      setMessage('Cricket Admin password updated.');
    } catch (error: any) {
      setMessage(error.message || 'Password update failed');
    } finally { setBusy(false); }
  };

  return (
    <section className="rounded-2xl border border-amber-500/30 bg-zinc-950 p-3.5 shadow-xl space-y-3">
      <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-amber-300" />
          <div><h2 className="text-sm font-black text-amber-200">Cricket Admin Management</h2><p className="text-[10px] text-zinc-500">Create separate login accounts and reset passwords</p></div>
        </div>
        <button type="button" onClick={() => void load()} className="rounded-lg border border-zinc-700 p-2 text-zinc-300"><RefreshCw className="h-4 w-4" /></button>
      </div>
      <form onSubmit={create} className="grid grid-cols-1 gap-2">
        <input className="w-full rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-100" placeholder="New Cricket Admin username" autoComplete="off" value={username} onChange={event => setUsername(event.target.value)} minLength={3} maxLength={30} required />
        <input className="w-full rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-100" placeholder="Initial password (minimum 8 characters)" type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} minLength={8} maxLength={128} required />
        <button type="submit" disabled={busy} className="rounded-xl bg-amber-500 px-3 py-2.5 text-xs font-black text-zinc-950 disabled:opacity-50"><Plus className="mr-1 inline h-3.5 w-3.5" /> Create Cricket Admin</button>
      </form>
      <div className="space-y-2">
        {admins.length === 0 ? <p className="py-3 text-center text-xs text-zinc-500">No Cricket Admin accounts created yet.</p> : admins.map(admin => (
          <div key={admin.id} className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2"><span className="text-xs font-bold text-zinc-100">{admin.username}</span><span className="text-[9px] text-emerald-300">Separate login</span></div>
            <div className="flex gap-2">
              <input className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100" type="password" autoComplete="new-password" placeholder="Set new password" value={passwords[admin.id] || ''} onChange={event => setPasswords(current => ({ ...current, [admin.id]: event.target.value }))} />
              <button type="button" disabled={busy} onClick={() => void changePassword(admin.id)} className="shrink-0 rounded-lg border border-amber-500/40 px-2.5 py-2 text-[10px] font-bold text-amber-300 disabled:opacity-50"><KeyRound className="mr-1 inline h-3 w-3" /> Update</button>
            </div>
          </div>
        ))}
      </div>
      {message && <p role="status" className="rounded-lg bg-zinc-900 p-2 text-[10px] text-zinc-300">{message}</p>}
      <p className="text-[9px] leading-relaxed text-zinc-500">Cricket Admin accounts have no wallet. Passwords are stored as secure hashes; the Owner can reset them at any time.</p>
    </section>
  );
};
