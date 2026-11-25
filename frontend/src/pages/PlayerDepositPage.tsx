import React from 'react';
import { ArrowLeft, ArrowDownToLine } from 'lucide-react';
import { PlayerAdminPaymentCard } from '../components/common/PlayerAdminPaymentCard';

interface Props { onBack: () => void; onOpenRequest: () => void; }

export const PlayerDepositPage: React.FC<Props> = ({ onBack, onOpenRequest }) => {
  return (
    <div className="w-full min-w-0 px-3 py-4 pb-8 space-y-4 text-zinc-100">
      <button onClick={onBack} className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-300"><ArrowLeft className="h-4 w-4" /> Back to Games</button>
      <div><h1 className="text-xl font-bold text-amber-200">Deposit</h1><p className="mt-1 text-sm text-zinc-400">Submit a payment proof for admin verification.</p></div>
      <PlayerAdminPaymentCard onRequestTokens={onOpenRequest} />
      <button onClick={onOpenRequest} className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-3 font-bold text-zinc-950"><ArrowDownToLine className="h-4 w-4" /> Submit Deposit Request</button>
    </div>
  );
};
