import React from 'react';
import { useAuth } from '../../context/AuthContext';
import { ShieldCheck, X, Database, Key, Server, CheckCircle2, AlertTriangle, ExternalLink } from 'lucide-react';
import { AppMode } from '../../../../shared/src/types';

interface ConfigStatusModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const ConfigStatusModal: React.FC<ConfigStatusModalProps> = ({ isOpen, onClose }) => {
  const { configInfo } = useAuth();

  if (!isOpen) return null;

  const isPreview = configInfo?.mode !== AppMode.PRODUCTION;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3">
      <div className="bg-zinc-950 border border-amber-500/30 w-full max-w-[390px] rounded-2xl p-4 shadow-2xl relative text-zinc-100 max-h-[90vh] overflow-y-auto">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 text-zinc-400 hover:text-zinc-100 p-1 rounded-lg hover:bg-zinc-900 transition"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-5">
          <div className="w-10 h-10 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center border border-amber-500/30">
            <Server className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-amber-300 font-serif">Environment & System Mode</h3>
            <p className="text-xs text-zinc-400">
              BigDaddy Casino dual-mode operational architecture
            </p>
          </div>
        </div>

        {/* Current Active Mode */}
        <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-4 mb-4">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs text-zinc-400 uppercase font-semibold">Active Mode</span>
            <span
              className={`text-xs font-bold font-mono px-2.5 py-0.5 rounded-full border ${
                isPreview
                  ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                  : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
              }`}
            >
              {isPreview ? '● Development / Preview Mode' : '● Production Mode'}
            </span>
          </div>
          <p className="text-xs text-zinc-300 leading-relaxed">
            {isPreview
              ? 'All 6 game engines execute authoritatively on the Render Express backend. Auth & double-entry wallet ledger use local fallback storage until Supabase HTTPS keys are set.'
              : 'All 6 game engines execute authoritatively on the Render Express backend, while Login/Auth and double-entry wallet ledger transfers connect over HTTPS to Supabase.'}
          </p>
        </div>

        {/* Operational Checklist */}
        <div className="space-y-2.5 mb-6 text-xs">
          <div className="flex items-center justify-between p-3 rounded-xl bg-zinc-900/50 border border-zinc-800">
            <div className="flex items-center gap-2 text-zinc-300">
              <Database className="w-4 h-4 text-amber-400" />
              <span>Auth & Wallet Ledger:</span>
            </div>
            <span className="font-mono text-zinc-300 font-semibold">
              {isPreview ? 'Local Fallback (No Supabase Keys)' : 'Supabase HTTPS'}
            </span>
          </div>

          <div className="flex items-center justify-between p-3 rounded-xl bg-zinc-900/50 border border-zinc-800">
            <div className="flex items-center gap-2 text-zinc-300">
              <Key className="w-4 h-4 text-emerald-400" />
              <span>Game Engines:</span>
            </div>
            <span className="font-mono text-amber-400 font-bold">
              Render Backend Engines (6/6)
            </span>
          </div>

          <div className="flex items-center justify-between p-3 rounded-xl bg-zinc-900/50 border border-zinc-800">
            <div className="flex items-center gap-2 text-zinc-300">
              <ShieldCheck className="w-4 h-4 text-purple-400" />
              <span>External Credentials:</span>
            </div>
            <span className="font-mono text-zinc-400">
              {isPreview ? 'Optional (Supabase URL + Key)' : 'Configured'}
            </span>
          </div>
        </div>

        {/* Deployment Notice */}
        <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-[11px] text-zinc-300 space-y-1.5 mb-6">
          <div className="flex items-center gap-1.5 font-bold text-amber-300">
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>Render + Supabase Split Architecture</span>
          </div>
          <p className="leading-relaxed text-zinc-400">
            All 6 game engines execute on the Render backend, while ONLY Login/Auth and wallet balances/ledger transfers connect over HTTPS to Supabase.
          </p>
        </div>

        <div className="flex justify-end">
          <button
            onClick={onClose}
            className="px-5 py-2 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-400 text-zinc-950 transition"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
