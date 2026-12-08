import React, { useEffect, useRef, useState } from 'react';

type GameResultPopupDetail = { game: string; kind: 'win' | 'loss' };
const RESULT_EVENT = 'bigdaddy:game-result';

export function emitGameResultPopup(detail: GameResultPopupDetail) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<GameResultPopupDetail>(RESULT_EVENT, { detail }));
  }
}

export const GameResultPopup: React.FC = () => {
  const [notice, setNotice] = useState<(GameResultPopupDetail & { id: number }) | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sequenceRef = useRef(0);

  useEffect(() => {
    const onResult = (event: Event) => {
      const detail = (event as CustomEvent<GameResultPopupDetail>).detail;
      if (!detail || (detail.kind !== 'win' && detail.kind !== 'loss')) return;
      if (timerRef.current) clearTimeout(timerRef.current);
      setNotice({ ...detail, id: ++sequenceRef.current });
      timerRef.current = setTimeout(() => setNotice(null), 3000);
    };
    window.addEventListener(RESULT_EVENT, onResult);
    return () => {
      window.removeEventListener(RESULT_EVENT, onResult);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  if (!notice) return null;
  const isWin = notice.kind === 'win';
  return (
    <>
      <style>{`@keyframes bigdaddy-result-slide {
        0% { opacity: 0; transform: translate(-50%, -145%); }
        12% { opacity: 1; transform: translate(-50%, 0); }
        82% { opacity: 1; transform: translate(-50%, 0); }
        100% { opacity: 0; transform: translate(-50%, -145%); }
      }`}</style>
      <div
        key={notice.id}
        role="status"
        aria-live="polite"
        className={`pointer-events-none fixed left-1/2 z-[100] flex w-[min(86vw,290px)] items-center gap-2 rounded-xl border px-3 py-2 shadow-2xl backdrop-blur-xl ${isWin ? 'border-emerald-400/60 bg-emerald-950/95 text-emerald-100' : 'border-rose-400/60 bg-rose-950/95 text-rose-100'}`}
        style={{ top: 'max(12px, env(safe-area-inset-top))', animation: 'bigdaddy-result-slide 3s cubic-bezier(.22,.8,.3,1) forwards' }}
      >
        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-black ${isWin ? 'bg-emerald-400/20 text-emerald-300' : 'bg-rose-400/20 text-rose-300'}`}>
          {isWin ? '✓' : '×'}
        </span>
        <span className="min-w-0 flex-1">
          <span className={`block text-[11px] font-black uppercase tracking-[0.16em] ${isWin ? 'text-emerald-300' : 'text-rose-300'}`}>
            {isWin ? 'You Won!' : 'You Lost'}
          </span>
          <span className="block truncate text-[10px] font-semibold text-white/80">{notice.game}</span>
        </span>
      </div>
    </>
  );
};
