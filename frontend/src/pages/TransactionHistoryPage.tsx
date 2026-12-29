import React, { useMemo, useState } from 'react';
import { ArrowLeft, ArrowDownToLine, ArrowUpFromLine, Clock3, CheckCircle2, XCircle, RefreshCw, FileText } from 'lucide-react';
import { TokenRequest, WithdrawalRequest, TokenRequestStatus, WithdrawalRequestStatus } from '../../../shared/src/types';
import { formatINR } from '../../../shared/src/utils/money';

type Kind = 'deposit' | 'withdrawal';
type StatusFilter = 'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED';
type Entry = TokenRequest | WithdrawalRequest;

interface Props {
  initialType: Kind;
  deposits: TokenRequest[];
  withdrawals: WithdrawalRequest[];
  isStaff: boolean;
  canApproveDeposits: boolean;
  canApproveWithdrawals: boolean;
  onBack: () => void;
  onApproveDeposit: (id: string) => void;
  onRejectDeposit: (id: string) => void;
  onApproveWithdrawal: (id: string) => void;
  onRejectWithdrawal: (id: string) => void;
  onRefresh: () => void;
}

const amount = (value: unknown) => {
  try { return formatINR(String(value ?? '0')); } catch { return '₹' + String(value ?? '0'); }
};
const date = (value: unknown) => {
  if (!value) return '—';
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString('en-IN');
};
const statusTone = (status: unknown) => {
  const value = String(status ?? 'PENDING').toUpperCase();
  if (value === 'APPROVED') return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300';
  if (value === 'REJECTED') return 'border-rose-500/30 bg-rose-500/10 text-rose-300';
  return 'border-amber-500/30 bg-amber-500/10 text-amber-200';
};
const idOf = (entry: Entry) => String(entry.id);
const isStatus = (entry: Entry, status: StatusFilter) => status === 'ALL' || String(entry.status).toUpperCase() === status;

export const TransactionHistoryPage: React.FC<Props> = ({
  initialType, deposits, withdrawals, isStaff, canApproveDeposits, canApproveWithdrawals,
  onBack, onApproveDeposit, onRejectDeposit, onApproveWithdrawal, onRejectWithdrawal, onRefresh,
}) => {
  const [kind, setKind] = useState<Kind>(initialType);
  const [filter, setFilter] = useState<StatusFilter>('ALL');
  const [selected, setSelected] = useState<Entry | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const rows: Entry[] = kind === 'deposit' ? deposits : withdrawals;
  const filtered = useMemo(() => rows.filter((row) => isStatus(row, filter)), [rows, filter]);
  const pendingCount = rows.filter((row) => String(row.status).toUpperCase() === 'PENDING').length;
  const canDecide = selected && String(selected.status).toUpperCase() === 'PENDING' &&
    (kind === 'deposit' ? canApproveDeposits : canApproveWithdrawals);

  const decide = async (approved: boolean) => {
    if (!selected || !canDecide) return;
    const id = idOf(selected);
    setBusyId(id);
    try {
      if (kind === 'deposit') {
        if (approved) await onApproveDeposit(id);
        else await onRejectDeposit(id);
      } else {
        if (approved) await onApproveWithdrawal(id);
        else await onRejectWithdrawal(id);
      }
      setSelected(null);
      onRefresh();
    } finally {
      setBusyId(null);
    }
  };

  const transactionId = (entry: Entry) => String((entry as any).transactionId ?? (entry as any).transaction_id ?? entry.id ?? '—');
  const createdAt = (entry: Entry) => (entry as any).createdAt ?? (entry as any).created_at ?? (entry as any).requestedAt;
  const updatedAt = (entry: Entry) => (entry as any).updatedAt ?? (entry as any).updated_at ?? (entry as any).decidedAt;
  const decisionNote = (entry: Entry) => (entry as any).decisionNote ?? (entry as any).decision_note ?? (entry as any).rejectionReason;
  const playerName = (entry: Entry) => (entry as any).requesterUsername ?? (entry as any).username ?? 'Player';

  return (
    <div className="min-h-screen w-full min-w-0 space-y-4 bg-zinc-950 px-3 py-4 pb-24 text-zinc-100">
      <div className="flex items-center justify-between gap-2">
        <button onClick={selected ? () => setSelected(null) : onBack} className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-300">
          <ArrowLeft className="h-4 w-4" /> {selected ? 'Back to list' : 'Back'}
        </button>
        <button onClick={onRefresh} className="rounded-xl border border-zinc-800 bg-zinc-900 p-2.5 text-zinc-300" aria-label="Refresh transactions">
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>

      <header className="rounded-2xl border border-amber-500/25 bg-gradient-to-br from-zinc-900 to-zinc-950 p-4">
        <div className="flex items-center gap-2 text-amber-200"><FileText className="h-5 w-5" /><h1 className="text-lg font-black">Transaction History</h1></div>
        <p className="mt-1 text-xs text-zinc-400">{isStaff ? 'All requests assigned to your admin account.' : 'Your deposit and withdrawal requests.'}</p>
      </header>

      {!selected ? (
        <>
          <div className="grid grid-cols-2 gap-2">
            <button onClick={() => { setKind('deposit'); setFilter('ALL'); }} className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-3 text-sm font-bold ${kind === 'deposit' ? 'border-amber-400/60 bg-amber-500/15 text-amber-200' : 'border-zinc-800 bg-zinc-900 text-zinc-400'}`}>
              <ArrowDownToLine className="h-4 w-4" /> Deposits
            </button>
            <button onClick={() => { setKind('withdrawal'); setFilter('ALL'); }} className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-3 text-sm font-bold ${kind === 'withdrawal' ? 'border-rose-400/60 bg-rose-500/15 text-rose-200' : 'border-zinc-800 bg-zinc-900 text-zinc-400'}`}>
              <ArrowUpFromLine className="h-4 w-4" /> Withdrawals
            </button>
          </div>
          <div className="grid grid-cols-4 gap-1 rounded-xl border border-zinc-800 bg-zinc-900 p-1">
            {(['ALL', 'PENDING', 'APPROVED', 'REJECTED'] as StatusFilter[]).map((value) => (
              <button key={value} onClick={() => setFilter(value)} className={`rounded-lg px-1 py-2 text-[10px] font-bold ${filter === value ? 'bg-amber-500 text-zinc-950' : 'text-zinc-400'}`}>{value === 'ALL' ? 'All' : value[0] + value.slice(1).toLowerCase()}</button>
            ))}
          </div>
          <div className="flex items-center justify-between px-1 text-xs text-zinc-400">
            <span>{kind === 'deposit' ? 'Deposit requests' : 'Withdrawal requests'}</span>
            <span>{filtered.length} records · {pendingCount} pending</span>
          </div>
          {filtered.length === 0 ? (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 py-12 text-center text-sm text-zinc-500">No {filter === 'ALL' ? '' : filter.toLowerCase() + ' '}{kind} records found.</div>
          ) : filtered.map((entry) => (
            <button key={idOf(entry)} onClick={() => setSelected(entry)} className="w-full rounded-2xl border border-zinc-800 bg-zinc-900/70 p-3 text-left transition active:scale-[0.99]">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0"><p className="truncate text-sm font-bold text-zinc-100">{isStaff ? playerName(entry) : (kind === 'deposit' ? 'Deposit request' : 'Withdrawal request')}</p><p className="mt-1 text-[11px] text-zinc-500">{date(createdAt(entry))}</p></div>
                <span className={`shrink-0 rounded-full border px-2 py-1 text-[10px] font-bold ${statusTone(entry.status)}`}>{String(entry.status ?? 'PENDING').toUpperCase()}</span>
              </div>
              <div className="mt-3 flex items-center justify-between"><span className="text-[11px] text-zinc-500">Transaction · {transactionId(entry).slice(0, 18)}</span><strong className="text-base tabular-nums text-amber-200">{amount((entry as any).amount ?? (entry as any).requested_amount ?? (entry as any).token_amount)}</strong></div>
              <p className="mt-2 text-right text-[10px] font-bold text-amber-300">View full details →</p>
            </button>
          ))}
        </>
      ) : (
        <section className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
          <div className="flex items-center justify-between gap-2"><h2 className="text-base font-black text-amber-200">{kind === 'deposit' ? 'Deposit Details' : 'Withdrawal Details'}</h2><span className={`rounded-full border px-2 py-1 text-[10px] font-bold ${statusTone(selected.status)}`}>{String(selected.status).toUpperCase()}</span></div>
          <div className="rounded-xl border border-amber-500/20 bg-zinc-950 p-3"><p className="text-[10px] uppercase tracking-wider text-zinc-500">Transaction Amount</p><p className="mt-1 text-2xl font-black tabular-nums text-amber-200">{amount((selected as any).amount ?? (selected as any).requested_amount ?? (selected as any).token_amount)}</p></div>
          <dl className="space-y-0 divide-y divide-zinc-800">
            {[
              ['Transaction ID', transactionId(selected)],
              ...(isStaff ? [['Player', playerName(selected)] as [string, string]] : []),
              ['Request date', date(createdAt(selected))],
              ['Last updated', date(updatedAt(selected))],
              ['Payment method', kind === 'withdrawal' ? ((selected as any).upiId ? 'UPI ID' : (selected as any).upiNumber ? 'UPI Number' : (selected as any).qrCodeImage ? 'QR Code' : 'Not specified') : ((selected as any).paymentMethod ?? 'Manual / UPI')],
              ...(kind === 'withdrawal' ? [['UPI Number', (selected as any).upiNumber ?? '—'], ['UPI ID', (selected as any).upiId ?? '—']] as [string, string][] : []),
              ['Note', (selected as any).note ?? '—'],
              ['Admin decision note', decisionNote(selected) ?? '—'],
              ['Approved / handled by', (selected as any).approverUsername ?? (selected as any).approvedByUsername ?? '—'],
            ].map(([label, value]) => <div key={label} className="flex items-start justify-between gap-4 py-3 text-xs"><dt className="shrink-0 text-zinc-500">{label}</dt><dd className="max-w-[65%] break-all text-right font-medium text-zinc-200">{value}</dd></div>)}
          </dl>
          {canDecide && (
            <div className="grid grid-cols-2 gap-2 border-t border-zinc-800 pt-3">
              <button disabled={busyId === idOf(selected)} onClick={() => void decide(false)} className="flex items-center justify-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 py-3 text-xs font-bold text-rose-200 disabled:opacity-50"><XCircle className="h-4 w-4" /> Reject</button>
              <button disabled={busyId === idOf(selected)} onClick={() => void decide(true)} className="flex items-center justify-center gap-2 rounded-xl bg-emerald-500 py-3 text-xs font-bold text-zinc-950 disabled:opacity-50"><CheckCircle2 className="h-4 w-4" /> Approve</button>
            </div>
          )}
          {!canDecide && <p className="border-t border-zinc-800 pt-3 text-center text-[11px] text-zinc-500"><Clock3 className="mr-1 inline h-3.5 w-3.5" /> {String(selected.status).toUpperCase() === 'PENDING' ? 'Only an authorized admin can approve or reject this request.' : 'This transaction is final; no further action is available.'}</p>}
        </section>
      )}
    </div>
  );
};
