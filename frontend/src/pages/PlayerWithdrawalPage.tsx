import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpFromLine,
  Wallet,
  Clock3,
  Phone,
  AtSign,
  QrCode,
  Upload,
  Trash2,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiClient } from '../api/client';
import { WithdrawalRequest, WithdrawalRequestStatus } from '../../../shared/src/types';

interface Props {
  onBack: () => void;
}

type PayoutMethod = 'upiNumber' | 'upiId' | 'qrCode';

const QUICK_AMOUNTS = ['100', '500', '1000', '5000'];

// Wallet balances may contain decimal rupees (e.g. "1250.50"). Convert exactly to paise.
const toPaise = (value: unknown): bigint => {
  const raw = String(value ?? '0').trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) return 0n;
  return BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0') || '0');
};

const formatRupees = (paise: bigint): string =>
  '₹' + (paise / 100n).toLocaleString('en-IN') + '.' + (paise % 100n).toString().padStart(2, '0');

export const PlayerWithdrawalPage: React.FC<Props> = ({ onBack }) => {
  const { wallet, refreshWallet } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [amount, setAmount] = useState('500');
  const [activeMethod, setActiveMethod] = useState<PayoutMethod>('upiNumber');
  const [upiNumber, setUpiNumber] = useState('');
  const [upiId, setUpiId] = useState('');
  const [qrCodeImage, setQrCodeImage] = useState<string | null>(null);
  const [note, setNote] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  const [requests, setRequests] = useState<WithdrawalRequest[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [zoomedQr, setZoomedQr] = useState<string | null>(null);

  const loadWithdrawals = async () => {
    setLoadingList(true);
    try {
      const result = await ApiClient.getWithdrawalRequests();
      setRequests(Array.isArray(result?.requests) ? result.requests : []);
    } catch {
      setRequests([]);
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    void loadWithdrawals();
  }, []);

  const availableBalancePaise = toPaise(wallet?.balance);

  const handleQrFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'];
    if (!allowedTypes.includes(file.type.toLowerCase())) {
      setFormError('Please select a PNG, JPG, WebP, or GIF QR image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setFormError('QR image size must be less than 5MB.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(result)) {
        setFormError('Unsupported image format. Please choose a PNG or JPG image.');
        return;
      }
      setQrCodeImage(result);
      setFormError(null);
    };
    reader.onerror = () => {
      setFormError('Could not read the selected QR image.');
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    const cleanAmount = amount.trim();
    if (!/^[1-9]\d{0,14}$/.test(cleanAmount)) {
      setFormError('Enter a valid positive whole token amount.');
      return;
    }
    if (BigInt(cleanAmount) * 100n > availableBalancePaise) {
      setFormError(`Insufficient balance. Available: ${formatRupees(availableBalancePaise)}.`);
      return;
    }

    const cleanNumber = upiNumber.trim();
    const cleanUpiId = upiId.trim();
    const cleanQr = qrCodeImage || '';

    if (!cleanNumber && !cleanUpiId && !cleanQr) {
      setFormError('Please provide at least one payout detail: UPI Number, UPI ID, or QR Code.');
      return;
    }

    if (cleanNumber && !/^\d{10,15}$/.test(cleanNumber)) {
      setFormError('UPI Number must be 10 to 15 digits.');
      return;
    }

    if (cleanUpiId && !/^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$/.test(cleanUpiId)) {
      setFormError('Enter a valid UPI ID (example: name@oksbi).');
      return;
    }

    setSubmitting(true);
    try {
      const res = await ApiClient.createWithdrawalRequest({
        amount: cleanAmount,
        upiNumber: cleanNumber || undefined,
        upiId: cleanUpiId || undefined,
        qrCodeImage: cleanQr || undefined,
        note: note.trim() || undefined,
      });

      setFormSuccess(
        res?.message ||
          `Withdrawal request for ${Number(cleanAmount).toLocaleString()} tokens sent to your Admin.`
      );
      setAmount('500');
      setUpiNumber('');
      setUpiId('');
      setQrCodeImage(null);
      setNote('');

      await refreshWallet();
      await loadWithdrawals();
    } catch (err: any) {
      setFormError(err?.message || 'Failed to submit withdrawal request.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="w-full min-w-0 px-3 py-4 pb-10 space-y-4 text-zinc-100">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 px-3 py-2 text-sm text-zinc-300 transition active:scale-95"
      >
        <ArrowLeft className="h-4 w-4" />
        <span>Back to Games</span>
      </button>

      <div>
        <h1 className="text-xl font-bold text-amber-200 font-serif">Withdrawals</h1>
        <p className="mt-1 text-xs text-zinc-400">
          Enter any one payout option (UPI Number, UPI ID, or QR Code) to send a withdrawal request to your Admin.
        </p>
      </div>

      {/* Current Available Wallet Balance */}
      <section className="rounded-2xl border border-amber-500/30 bg-zinc-900/75 p-4 flex items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-amber-200 text-xs font-semibold uppercase tracking-wide">
            <Wallet className="h-4 w-4 text-amber-400" />
            <span>Available Wallet Balance</span>
          </div>
          <p className="mt-1.5 text-2xl font-black tabular-nums font-mono text-amber-300">
            {formatRupees(availableBalancePaise)}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void refreshWallet();
            void loadWithdrawals();
          }}
          className="p-2 rounded-xl border border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-amber-300 transition"
          aria-label="Refresh balance and withdrawal history"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
      </section>

      {/* Withdrawal Request Form */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-4">
        <div className="flex items-center justify-between border-b border-zinc-800 pb-2.5">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 flex items-center justify-center">
              <ArrowUpFromLine className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-zinc-100">Request Withdrawal</h2>
              <p className="text-[10px] text-zinc-400">Admin verifies & settles tokens to Super Admin wallet</p>
            </div>
          </div>
        </div>

        {formError && (
          <div role="alert" className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200 flex items-start gap-2">
            <AlertCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{formError}</span>
          </div>
        )}

        {formSuccess && (
          <div role="status" className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs text-emerald-200 flex items-start gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>{formSuccess}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Amount Input */}
          <div>
            <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
              Withdrawal Amount (Tokens)
            </label>
            <input
              type="number"
              min="1"
              step="1"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="Enter tokens to withdraw"
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono font-bold text-zinc-100 focus:border-amber-500 focus:outline-none"
              required
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {QUICK_AMOUNTS.map((val) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setAmount(val)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-mono font-semibold transition ${
                    amount === val
                      ? 'border-amber-500/60 bg-amber-500/20 text-amber-300'
                      : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {Number(val).toLocaleString()}
                </button>
              ))}
              {availableBalancePaise >= 100n && (
                <button
                  type="button"
                  onClick={() => setAmount((availableBalancePaise / 100n).toString())}
                  className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs font-mono font-semibold text-rose-300 hover:bg-rose-500/20 transition"
                >
                  MAX
                </button>
              )}
            </div>
          </div>

          {/* Payout Method Tabs (UPI Number | UPI ID | QR Code) */}
          <div>
            <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
              Payout Details <span className="text-zinc-500 font-normal">(Provide any one)</span>
            </label>
            <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-zinc-950 p-1 border border-zinc-800 mb-3">
              <button
                type="button"
                onClick={() => setActiveMethod('upiNumber')}
                className={`flex items-center justify-center gap-1 rounded-lg py-2 text-[11px] font-bold transition ${
                  activeMethod === 'upiNumber'
                    ? 'bg-amber-500 text-zinc-950 shadow'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Phone className="h-3.5 w-3.5" />
                <span>UPI No.</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveMethod('upiId')}
                className={`flex items-center justify-center gap-1 rounded-lg py-2 text-[11px] font-bold transition ${
                  activeMethod === 'upiId'
                    ? 'bg-amber-500 text-zinc-950 shadow'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <AtSign className="h-3.5 w-3.5" />
                <span>UPI ID</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveMethod('qrCode')}
                className={`flex items-center justify-center gap-1 rounded-lg py-2 text-[11px] font-bold transition ${
                  activeMethod === 'qrCode'
                    ? 'bg-amber-500 text-zinc-950 shadow'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <QrCode className="h-3.5 w-3.5" />
                <span>QR Code</span>
              </button>
            </div>

            {activeMethod === 'upiNumber' && (
              <div>
                <input
                  type="tel"
                  inputMode="numeric"
                  value={upiNumber}
                  onChange={(e) => setUpiNumber(e.target.value.replace(/[^\d]/g, ''))}
                  placeholder="Enter 10-digit PhonePe / GPay / Paytm number"
                  maxLength={15}
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500 focus:outline-none"
                />
                <p className="mt-1 text-[10px] text-zinc-500">
                  Mobile number linked with your UPI app.
                </p>
              </div>
            )}

            {activeMethod === 'upiId' && (
              <div>
                <input
                  type="text"
                  value={upiId}
                  onChange={(e) => setUpiId(e.target.value)}
                  placeholder="e.g. yourname@oksbi or 9876543210@ybl"
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500 focus:outline-none"
                />
                <p className="mt-1 text-[10px] text-zinc-500">
                  Your UPI VPA handle where payout will be sent.
                </p>
              </div>
            )}

            {activeMethod === 'qrCode' && (
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={handleQrFileChange}
                  className="hidden"
                />
                {qrCodeImage ? (
                  <div className="flex items-center gap-3 rounded-xl border border-amber-500/40 bg-zinc-950 p-2.5">
                    <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-zinc-800 bg-white p-1">
                      <img
                        src={qrCodeImage}
                        alt="Uploaded payout QR preview"
                        className="h-full w-full object-contain"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-emerald-400">QR Code Attached</p>
                      <p className="text-[10px] text-zinc-400 mt-0.5">
                        Your Admin will see this QR code to process payout.
                      </p>
                      <button
                        type="button"
                        onClick={() => setQrCodeImage(null)}
                        className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-rose-400 hover:text-rose-300"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>Remove QR</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-zinc-700 bg-zinc-950/70 py-4 px-3 text-xs font-semibold text-zinc-300 hover:border-amber-500/50 transition active:scale-[0.99]"
                  >
                    <Upload className="h-4 w-4 text-amber-400" />
                    <span>Upload Your Payment QR Code Image</span>
                  </button>
                )}
              </div>
            )}

            {(upiNumber.trim() || upiId.trim() || qrCodeImage) && (
              <div className="mt-2 flex flex-wrap gap-1.5 text-[10px]">
                {upiNumber.trim() && (
                  <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-emerald-300">
                    UPI No: {upiNumber.trim()}
                  </span>
                )}
                {upiId.trim() && (
                  <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-emerald-300">
                    UPI ID: {upiId.trim()}
                  </span>
                )}
                {qrCodeImage && (
                  <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-emerald-300">
                    QR Attached
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Optional Note */}
          <div>
            <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
              Note (Optional)
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={300}
              placeholder="Account holder name or remarks"
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500 focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={submitting || availableBalancePaise <= 0n}
            className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-500 via-amber-600 to-yellow-600 hover:from-amber-400 hover:to-yellow-500 px-4 py-3 text-sm font-black text-zinc-950 shadow-lg shadow-amber-500/20 transition active:scale-[0.98] disabled:opacity-50"
          >
            <ArrowUpFromLine className="h-4 w-4" />
            <span>{submitting ? 'Submitting Withdrawal...' : 'Submit Withdrawal Request'}</span>
          </button>
        </form>
      </section>

      {/* Withdrawal Request History */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clock3 className="h-4 w-4 text-amber-300" />
            <h2 className="text-sm font-semibold text-zinc-100">Withdrawal History</h2>
          </div>
          <span className="text-[10px] font-mono text-zinc-500">{requests.length} total</span>
        </div>

        {loadingList ? (
          <p className="py-5 text-center text-xs text-zinc-400">Loading withdrawal history…</p>
        ) : requests.length === 0 ? (
          <p className="py-5 text-center text-xs text-zinc-500">No withdrawal requests submitted yet.</p>
        ) : (
          <div className="mt-3 space-y-2.5">
            {requests.map((req) => (
              <div
                key={req.id}
                className="rounded-xl border border-zinc-800 bg-zinc-950/75 p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-black font-mono tabular-nums text-amber-300">
                    {Number(req.amount).toLocaleString()} tokens
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                      req.status === WithdrawalRequestStatus.APPROVED
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : req.status === WithdrawalRequestStatus.REJECTED
                        ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                        : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    {req.status}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-300 font-mono">
                  {req.upiNumber && <span>UPI No: {req.upiNumber}</span>}
                  {req.upiId && <span>UPI ID: {req.upiId}</span>}
                  {req.qrCodeImage && (
                    <button
                      type="button"
                      onClick={() => setZoomedQr(req.qrCodeImage || null)}
                      className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-sans font-semibold text-amber-300"
                    >
                      <QrCode className="h-3 w-3" />
                      <span>View QR</span>
                    </button>
                  )}
                </div>

                {req.note && (
                  <p className="text-[11px] text-zinc-400 break-words">Note: {req.note}</p>
                )}

                <div className="flex items-center justify-between text-[10px] text-zinc-500 pt-0.5">
                  <span>
                    {req.status === WithdrawalRequestStatus.APPROVED
                      ? `Approved by ${req.approverUsername} -> ${req.superAdminUsername}`
                      : req.status === WithdrawalRequestStatus.REJECTED
                      ? `Rejected by ${req.approverUsername} (Refunded)`
                      : `Pending Admin (${req.approverUsername})`}
                  </span>
                  <span className="font-mono">{new Date(req.createdAt).toLocaleString()}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {zoomedQr && (
        <div
          onClick={() => setZoomedQr(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-[320px] rounded-2xl border border-amber-500/40 bg-zinc-950 p-4 text-center shadow-2xl"
          >
            <button
              type="button"
              onClick={() => setZoomedQr(null)}
              className="absolute right-3 top-3 rounded-lg p-1 text-zinc-400 hover:bg-zinc-900 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
            <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-amber-300">
              Withdrawal QR Code
            </h3>
            <div className="mx-auto h-56 w-56 rounded-xl bg-white p-2">
              <img src={zoomedQr} alt="Withdrawal QR Code" className="h-full w-full object-contain" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
