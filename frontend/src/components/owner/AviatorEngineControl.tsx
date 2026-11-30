import React, { useCallback, useEffect, useState } from 'react';
import { Activity, CheckCircle, RefreshCw, Settings2 } from 'lucide-react';
import { ApiClient } from '../../api/client';

type Engine = 'HMAC_V1' | 'RANGE_70_20_10_V1' | 'NONE';

interface EngineConfig {
  activeEngine: Engine;
  updatedByUsername: string | null;
  updatedAt: string;
}

export const AviatorEngineControl: React.FC = () => {
  const [config, setConfig] = useState<EngineConfig | null>(null);
  const [currentRoundAlgorithm, setCurrentRoundAlgorithm] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await ApiClient.getAviatorEngineConfig();
      setConfig(result.config);
      setCurrentRoundAlgorithm(result.currentRoundAlgorithm);
    } catch (err: any) {
      setError(err?.message || 'Unable to load Aviator engine settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadConfig(); }, [loadConfig]);

  const selectEngine = async (engine: Engine) => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const result = await ApiClient.setAviatorEngine(engine);
      setConfig(result.config);
      setCurrentRoundAlgorithm(result.currentRoundAlgorithm);
      setNotice('Engine selection saved. It applies from the next round; the current round keeps its existing engine.');
    } catch (err: any) {
      setError(err?.message || 'Failed to switch Aviator engine.');
    } finally {
      setSaving(false);
    }
  };

  const options: { id: Engine; title: string; description: string }[] = [
    { id: 'HMAC_V1', title: 'Existing HMAC Engine', description: 'Original SHA-256 HMAC crash algorithm.' },
    { id: 'RANGE_70_20_10_V1', title: 'New 70 / 20 / 10 Engine', description: '70%: 1.00x–1.50x · 20%: 1.51x–2.50x · 10%: 2.51x–100x.' },
    { id: 'NONE', title: 'Stop New Rounds', description: 'The current round completes; no next round starts.' },
  ];

  return (
    <section className="mx-auto w-full max-w-2xl space-y-3 rounded-2xl border border-amber-500/30 bg-zinc-950 p-3.5 text-zinc-100 shadow-xl">
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800 pb-3">
        <div className="flex items-center gap-2">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-300"><Settings2 className="h-5 w-5" /></span>
          <div>
            <h2 className="text-sm font-black uppercase tracking-wide text-amber-200">Aviator Engine Control</h2>
            <p className="text-[10px] text-zinc-500">Owner-only · Only one engine can be active</p>
          </div>
        </div>
        <button type="button" onClick={() => void loadConfig()} disabled={loading || saving} aria-label="Refresh engine settings" className="rounded-lg border border-zinc-700 bg-zinc-900 p-2 text-zinc-300 disabled:opacity-50">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {loading ? <p className="py-6 text-center text-xs text-zinc-400">Loading engine settings…</p> : (
        <>
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3">
            <p className="text-[10px] uppercase text-zinc-500">Currently selected</p>
            <p className="mt-1 font-mono text-sm font-bold text-amber-300">{config?.activeEngine || 'UNAVAILABLE'}</p>
          </div>
          <div className="space-y-2">
            {options.map((option) => {
              const active = config?.activeEngine === option.id;
              return (
                <button key={option.id} type="button" disabled={saving || !config || active} onClick={() => void selectEngine(option.id)} className={`w-full rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-60 ${active ? 'border-emerald-500/50 bg-emerald-500/10' : 'border-zinc-700 bg-zinc-900 hover:border-amber-500/50'}`}>
                  <span className="flex items-center justify-between gap-2">
                    <span className={`text-xs font-bold ${active ? 'text-emerald-300' : 'text-zinc-100'}`}>{option.title}</span>
                    {active && <span className="flex items-center gap-1 text-[9px] font-bold text-emerald-300"><CheckCircle className="h-3.5 w-3.5" /> ACTIVE</span>}
                  </span>
                  <span className="mt-1 block text-[10px] leading-relaxed text-zinc-400">{option.description}</span>
                </button>
              );
            })}
          </div>
          <div className="space-y-1 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 text-[10px] text-zinc-400">
            <p>Current round algorithm: <span className="font-mono text-zinc-200">{currentRoundAlgorithm || '—'}</span></p>
            <p>Last changed by: {config?.updatedByUsername || '—'}</p>
            <p>Last updated: {config?.updatedAt ? new Date(config.updatedAt).toLocaleString() : '—'}</p>
          </div>
        </>
      )}
      {saving && <p className="text-xs text-amber-300">Saving engine selection…</p>}
      {notice && <p role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-300">{notice}</p>}
      {error && <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-300">{error}</p>}
      <div className="flex items-start gap-2 rounded-lg bg-zinc-900/60 p-2.5 text-[10px] leading-relaxed text-zinc-500">
        <Activity className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        Crash-point distribution is not the same as RTP. Engine changes never alter an already-running round.
      </div>
    </section>
  );
};
