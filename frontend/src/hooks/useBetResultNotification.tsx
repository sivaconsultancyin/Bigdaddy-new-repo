import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';

export type BetResult = { id: number; success: boolean } | null;

/** Shows one authoritative bet result and speaks it once from the bet action callback. */
export function useBetResultNotification() {
  const [result, setResult] = useState<BetResult>(null);
  const timerRef = useRef<number | null>(null);

  const notifyResult = useCallback((success: boolean) => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    setResult({ id: Date.now(), success });
    timerRef.current = window.setTimeout(() => {
      setResult(null);
      timerRef.current = null;
    }, 3200);

    if (typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined') {
      window.speechSynthesis.cancel();
      const speech = new SpeechSynthesisUtterance(success ? 'Bet Successful' : 'Bet Failed');
      speech.lang = 'en-IN';
      speech.rate = 0.95;
      window.speechSynthesis.speak(speech);
    }
  }, []);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  return { betResult: result, notifyBetResult: notifyResult };
}

export const BetResultNotification: React.FC<{ result: BetResult }> = ({ result }) => (
  <AnimatePresence>
    {result && (
      <motion.div
        key={result.id}
        initial={{ y: -90, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: -90, opacity: 0 }}
        transition={{ type: 'spring', stiffness: 420, damping: 32 }}
        role="status"
        aria-live="assertive"
        className="pointer-events-none fixed inset-x-0 top-0 z-[200] flex justify-center px-3 pt-[max(12px,env(safe-area-inset-top))]"
      >
        <div className={'flex w-full max-w-[420px] items-center gap-3 rounded-2xl border px-4 py-3 shadow-2xl ' + (result.success
          ? 'border-emerald-300/60 bg-emerald-950 text-emerald-100'
          : 'border-rose-300/60 bg-rose-950 text-rose-100')}>
          <span className="text-3xl" aria-hidden="true">{result.success ? '🎉' : '😔'}</span>
          <div className="min-w-0">
            <p className="text-sm font-black tracking-wide">{result.success ? '✅ BET SUCCESSFUL' : '❌ BET FAILED'}</p>
            <p className="text-[11px] opacity-90">{result.success ? 'Your bet was placed successfully.' : 'Your bet could not be placed.'}</p>
          </div>
        </div>
      </motion.div>
    )}
  </AnimatePresence>
);
