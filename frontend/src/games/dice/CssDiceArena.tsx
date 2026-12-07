import React, { useEffect, useState } from 'react';
import { Sparkles, Trophy, Dice5 } from 'lucide-react';

export interface LuckyNumberPalette {
  name: string;
  faceGradient: string;
  faceBorder: string;
  auraBg: string;
  ringColor: string;
  tileAccent: string;
  numeralText: string;
  historyBadge: string;
}

export const LUCKY_NUMBER_PALETTES: Record<number, LuckyNumberPalette> = {
  1: {
    name: 'Ruby',
    faceGradient: 'bg-gradient-to-br from-rose-400 via-red-600 to-rose-900',
    faceBorder: 'border-rose-200',
    auraBg: 'bg-rose-500/25',
    ringColor: 'border-rose-400',
    tileAccent: 'bg-rose-950/35 border-rose-500/35 hover:border-rose-400/70',
    numeralText: 'text-rose-300',
    historyBadge: 'bg-gradient-to-br from-rose-500 to-red-700 text-white border-rose-300/60',
  },
  2: {
    name: 'Cyan',
    faceGradient: 'bg-gradient-to-br from-cyan-300 via-sky-500 to-blue-800',
    faceBorder: 'border-cyan-200',
    auraBg: 'bg-cyan-500/25',
    ringColor: 'border-cyan-300',
    tileAccent: 'bg-cyan-950/35 border-cyan-500/35 hover:border-cyan-400/70',
    numeralText: 'text-cyan-300',
    historyBadge: 'bg-gradient-to-br from-cyan-500 to-blue-700 text-white border-cyan-300/60',
  },
  3: {
    name: 'Emerald',
    faceGradient: 'bg-gradient-to-br from-emerald-300 via-emerald-500 to-teal-800',
    faceBorder: 'border-emerald-200',
    auraBg: 'bg-emerald-500/25',
    ringColor: 'border-emerald-300',
    tileAccent: 'bg-emerald-950/35 border-emerald-500/35 hover:border-emerald-400/70',
    numeralText: 'text-emerald-300',
    historyBadge: 'bg-gradient-to-br from-emerald-500 to-teal-700 text-white border-emerald-300/60',
  },
  4: {
    name: 'Violet',
    faceGradient: 'bg-gradient-to-br from-violet-400 via-purple-600 to-indigo-900',
    faceBorder: 'border-violet-200',
    auraBg: 'bg-violet-500/25',
    ringColor: 'border-violet-300',
    tileAccent: 'bg-violet-950/35 border-violet-500/35 hover:border-violet-400/70',
    numeralText: 'text-violet-300',
    historyBadge: 'bg-gradient-to-br from-violet-500 to-indigo-700 text-white border-violet-300/60',
  },
  5: {
    name: 'Tangerine',
    faceGradient: 'bg-gradient-to-br from-amber-300 via-orange-500 to-red-700',
    faceBorder: 'border-amber-200',
    auraBg: 'bg-orange-500/25',
    ringColor: 'border-orange-300',
    tileAccent: 'bg-orange-950/35 border-orange-500/35 hover:border-orange-400/70',
    numeralText: 'text-orange-300',
    historyBadge: 'bg-gradient-to-br from-amber-500 to-orange-700 text-white border-amber-300/60',
  },
  6: {
    name: 'Magenta',
    faceGradient: 'bg-gradient-to-br from-fuchsia-400 via-pink-600 to-rose-800',
    faceBorder: 'border-fuchsia-200',
    auraBg: 'bg-fuchsia-500/25',
    ringColor: 'border-fuchsia-300',
    tileAccent: 'bg-fuchsia-950/35 border-fuchsia-500/35 hover:border-fuchsia-400/70',
    numeralText: 'text-fuchsia-300',
    historyBadge: 'bg-gradient-to-br from-fuchsia-500 to-pink-700 text-white border-fuchsia-300/60',
  },
  7: {
    name: 'Gold',
    faceGradient: 'bg-gradient-to-br from-yellow-300 via-amber-500 to-orange-700',
    faceBorder: 'border-yellow-200',
    auraBg: 'bg-amber-400/30',
    ringColor: 'border-yellow-300',
    tileAccent: 'bg-amber-950/35 border-amber-500/35 hover:border-amber-400/70',
    numeralText: 'text-amber-300',
    historyBadge: 'bg-gradient-to-br from-yellow-400 to-amber-600 text-zinc-950 border-yellow-200/80',
  },
  8: {
    name: 'Sapphire',
    faceGradient: 'bg-gradient-to-br from-blue-400 via-indigo-600 to-blue-950',
    faceBorder: 'border-blue-200',
    auraBg: 'bg-blue-500/25',
    ringColor: 'border-blue-300',
    tileAccent: 'bg-blue-950/35 border-blue-500/35 hover:border-blue-400/70',
    numeralText: 'text-blue-300',
    historyBadge: 'bg-gradient-to-br from-blue-500 to-indigo-800 text-white border-blue-300/60',
  },
  9: {
    name: 'Lime',
    faceGradient: 'bg-gradient-to-br from-lime-300 via-emerald-500 to-green-800',
    faceBorder: 'border-lime-200',
    auraBg: 'bg-lime-500/25',
    ringColor: 'border-lime-300',
    tileAccent: 'bg-lime-950/35 border-lime-500/35 hover:border-lime-400/70',
    numeralText: 'text-lime-300',
    historyBadge: 'bg-gradient-to-br from-lime-500 to-emerald-700 text-zinc-950 border-lime-200/70',
  },
  10: {
    name: 'Prism',
    faceGradient: 'bg-gradient-to-br from-pink-500 via-amber-400 to-cyan-500',
    faceBorder: 'border-amber-200',
    auraBg: 'bg-pink-500/25',
    ringColor: 'border-amber-300',
    tileAccent: 'bg-pink-950/35 border-pink-500/35 hover:border-pink-400/70',
    numeralText: 'text-pink-300',
    historyBadge: 'bg-gradient-to-br from-pink-500 via-amber-400 to-cyan-500 text-zinc-950 border-amber-200/80',
  },
};

const ROLL_PRISM_PALETTES = [
  'bg-gradient-to-br from-rose-500 via-red-600 to-rose-900 border-rose-200',
  'bg-gradient-to-br from-cyan-400 via-sky-500 to-blue-800 border-cyan-200',
  'bg-gradient-to-br from-emerald-400 via-green-500 to-teal-800 border-emerald-200',
  'bg-gradient-to-br from-violet-400 via-purple-600 to-indigo-900 border-violet-200',
  'bg-gradient-to-br from-amber-300 via-orange-500 to-red-700 border-amber-200',
  'bg-gradient-to-br from-fuchsia-400 via-pink-600 to-rose-800 border-fuchsia-200',
];

const PIP_LAYOUTS: Record<number, number[]> = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

const PipGrid: React.FC<{ count: 1 | 2 | 3 | 4 | 5 | 6 }> = ({ count }) => {
  const active = PIP_LAYOUTS[count];
  return (
    <div className="grid grid-cols-3 grid-rows-3 gap-1.5 w-12 h-12">
      {Array.from({ length: 9 }).map((_, idx) => (
        <div key={idx} className="flex items-center justify-center">
          {active.includes(idx) && (
            <span className="w-2.5 h-2.5 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.45)] ring-1 ring-white/40" />
          )}
        </div>
      ))}
    </div>
  );
};

interface CssDiceArenaProps {
  isRolling: boolean;
  rollValue: number | null; // Authoritative server result: 1 to 10
  won: boolean | null;
  status: 'BETTING' | 'ROLLING' | 'RESULT';
}

/**
 * Lucky 10 uses one authoritative server number (1..10).
 * Never synthesize or leak the winning number during BETTING or ROLLING:
 * only display the authoritative server number once status reaches RESULT.
 */
export const CssDiceArena: React.FC<CssDiceArenaProps> = ({
  isRolling,
  rollValue,
  won,
  status,
}) => {
  const [prismIdx, setPrismIdx] = useState(0);

  // Purely decorative color shift while rolling; zero knowledge of server result
  useEffect(() => {
    if (!isRolling) {
      setPrismIdx(0);
      return;
    }
    const timer = window.setInterval(() => {
      setPrismIdx((prev) => (prev + 1) % ROLL_PRISM_PALETTES.length);
    }, 150);
    return () => window.clearInterval(timer);
  }, [isRolling]);

  const hasAuthoritativeResult =
    status === 'RESULT' &&
    Number.isInteger(rollValue) &&
    rollValue !== null &&
    rollValue >= 1 &&
    rollValue <= 10;

  const resultPalette = hasAuthoritativeResult && rollValue ? LUCKY_NUMBER_PALETTES[rollValue] : null;

  const frontFaceClass = hasAuthoritativeResult && resultPalette
    ? `${resultPalette.faceGradient} ${won ? 'border-emerald-300 ring-2 ring-emerald-400/70' : resultPalette.faceBorder}`
    : isRolling
    ? ROLL_PRISM_PALETTES[prismIdx]
    : 'bg-gradient-to-br from-indigo-500 via-purple-600 to-rose-600 border-amber-300/90';

  const auraClass = hasAuthoritativeResult && resultPalette
    ? resultPalette.auraBg
    : isRolling
    ? 'bg-gradient-to-r from-rose-500/30 via-amber-400/30 to-cyan-500/30'
    : 'bg-indigo-500/20';

  const cubeMotionClass = isRolling
    ? 'lucky10-die-tumble'
    : hasAuthoritativeResult
    ? 'lucky10-die-land'
    : 'lucky10-die-showcase';

  const shadowMotionClass = isRolling ? 'lucky10-shadow-bounce' : 'lucky10-shadow-idle';

  return (
    <style>{`
        @keyframes lucky10-die-smooth-roll {
          0% { transform: rotateX(0deg) rotateY(0deg) rotateZ(0deg) translateY(0); }
          25% { transform: rotateX(190deg) rotateY(150deg) rotateZ(45deg) translateY(-18px); }
          50% { transform: rotateX(380deg) rotateY(330deg) rotateZ(90deg) translateY(-4px); }
          75% { transform: rotateX(560deg) rotateY(510deg) rotateZ(135deg) translateY(-20px); }
          100% { transform: rotateX(720deg) rotateY(690deg) rotateZ(180deg) translateY(0); }
        }
        @keyframes lucky10-die-smooth-land {
          0% { transform: rotateX(0deg) rotateY(0deg) scale(1.04); }
          55% { transform: rotateX(360deg) rotateY(270deg) scale(0.94); }
          78% { transform: rotateX(350deg) rotateY(355deg) scale(1.025); }
          100% { transform: rotateX(360deg) rotateY(360deg) scale(1); }
        }
        @keyframes lucky10-die-smooth-idle {
          0%, 100% { transform: rotateX(-7deg) rotateY(-10deg) translateY(0); }
          50% { transform: rotateX(7deg) rotateY(10deg) translateY(-5px); }
        }
        @media (prefers-reduced-motion: reduce) {
          .lucky10-die-cube { animation-duration: 2.5s !important; }
        }
      `}</style>
      <div className="w-full relative overflow-hidden rounded-2xl border border-amber-500/30 bg-gradient-to-b from-zinc-950 via-zinc-900 to-black p-4 sm:p-5 shadow-2xl flex flex-col items-center justify-center min-h-[205px]">
      {/* Colourful Ambient Stage Halo */}
      <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
        <div className={`w-64 h-40 rounded-full blur-2xl transition-colors duration-300 ${auraClass}`} />
        <div className="absolute w-56 h-28 rounded-full border border-dashed border-amber-400/25" />
      </div>

      {/* Rising Colourful Sparks during ROLLING */}
      {isRolling && (
        <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
          <span className="lucky10-spark absolute -translate-x-16 translate-y-2 w-2 h-2 rounded-full bg-cyan-400" />
          <span
            className="lucky10-spark absolute translate-x-16 translate-y-4 w-2 h-2 rounded-full bg-rose-400"
            style={{ animationDelay: '0.25s' }}
          />
          <span
            className="lucky10-spark absolute -translate-x-10 -translate-y-4 w-2 h-2 rounded-full bg-amber-300"
            style={{ animationDelay: '0.5s' }}
          />
          <span
            className="lucky10-spark absolute translate-x-12 -translate-y-2 w-2 h-2 rounded-full bg-emerald-400"
            style={{ animationDelay: '0.7s' }}
          />
        </div>
      )}

      {/* Celebratory Expanding Shockwave Ring on Landing */}
      {hasAuthoritativeResult && resultPalette && (
        <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
          <div
            key={`ring-${rollValue}`}
            className={`lucky10-impact-ring w-28 h-28 rounded-full border-2 ${
              won ? 'border-emerald-400' : resultPalette.ringColor
            }`}
          />
        </div>
      )}

      {/* 3D Colourful Dice Cube + Dynamic Floor Shadow */}
      <div className="relative z-10 flex flex-col items-center justify-center pt-2 pb-1">
        <div className="lucky10-perspective flex items-center justify-center py-2">
          <div
            key={hasAuthoritativeResult ? `land-${rollValue}` : isRolling ? 'rolling' : 'idle'}
            className={`lucky10-die-cube ${cubeMotionClass}`}
            style={{
              animation: isRolling
                ? 'lucky10-die-smooth-roll 1.15s cubic-bezier(0.45, 0.05, 0.55, 0.95) infinite'
                : hasAuthoritativeResult
                ? 'lucky10-die-smooth-land 900ms cubic-bezier(0.16, 1, 0.3, 1) both'
                : 'lucky10-die-smooth-idle 5s ease-in-out infinite',
              transformStyle: 'preserve-3d',
              willChange: isRolling ? 'transform' : 'auto',
            }}
            role="img"
            aria-label={
              hasAuthoritativeResult
                ? `Server result number ${rollValue}`
                : status === 'ROLLING'
                ? 'Dice rolling; result hidden'
                : 'Dice ready; waiting for server result'
            }
          >
            {/* Front Face (Authoritative Reveal / Ready / Rolling Prism) */}
            <div
              className={`lucky10-die-face lucky10-face-front border-2 flex items-center justify-center relative overflow-hidden ${frontFaceClass}`}
            >
              {/* Corner Decorative Pips */}
              <span className="absolute top-2 left-2 w-2 h-2 rounded-full bg-white/70" />
              <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-white/70" />
              <span className="absolute bottom-2 left-2 w-2 h-2 rounded-full bg-white/70" />
              <span className="absolute bottom-2 right-2 w-2 h-2 rounded-full bg-white/70" />

              {/* Specular Sheen */}
              <span className="absolute -top-6 -left-6 w-16 h-16 rounded-full bg-white/20 blur-sm pointer-events-none" />

              <span className="font-mono text-[42px] font-black leading-none text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.55)] tabular-nums">
                {hasAuthoritativeResult ? rollValue : '?'}
              </span>
            </div>

            {/* Back Face: Cobalt Sapphire with 6 Pips */}
            <div className="lucky10-die-face lucky10-face-back border-2 border-blue-200/80 bg-gradient-to-br from-blue-400 via-indigo-600 to-blue-900 flex items-center justify-center">
              <PipGrid count={6} />
            </div>

            {/* Right Face: Emerald Jade with 3 Pips */}
            <div className="lucky10-die-face lucky10-face-right border-2 border-emerald-200/80 bg-gradient-to-br from-emerald-300 via-emerald-500 to-teal-800 flex items-center justify-center">
              <PipGrid count={3} />
            </div>

            {/* Left Face: Solar Tangerine with 4 Pips */}
            <div className="lucky10-die-face lucky10-face-left border-2 border-amber-200/80 bg-gradient-to-br from-amber-300 via-orange-500 to-red-700 flex items-center justify-center">
              <PipGrid count={4} />
            </div>

            {/* Top Face: Royal Violet with 2 Pips */}
            <div className="lucky10-die-face lucky10-face-top border-2 border-violet-200/80 bg-gradient-to-br from-violet-400 via-purple-600 to-indigo-900 flex items-center justify-center">
              <PipGrid count={2} />
            </div>

            {/* Bottom Face: Hot Magenta with 5 Pips */}
            <div className="lucky10-die-face lucky10-face-bottom border-2 border-fuchsia-200/80 bg-gradient-to-br from-fuchsia-400 via-pink-600 to-rose-800 flex items-center justify-center">
              <PipGrid count={5} />
            </div>
          </div>
        </div>

        {/* Dynamic Table Shadow */}
        <div
          className={`mt-2 w-24 h-3 rounded-full bg-black/80 blur-sm ${shadowMotionClass}`}
          aria-hidden="true"
        />
      </div>

      {/* Round Phase Readout */}
      <div className="relative z-10 mt-2 flex flex-col items-center">
        {status === 'ROLLING' && (
          <div className="flex items-center gap-2 px-3 py-1 rounded-xl bg-amber-500/20 border border-amber-500/50 text-amber-200 text-xs font-bold shadow-lg">
            <Sparkles className="w-3.5 h-3.5 animate-spin text-amber-300 shrink-0" aria-hidden="true" />
            <span className="whitespace-nowrap">ROLLING DICE (డైస్ రోల్ అవుతోంది)...</span>
          </div>
        )}

        {status === 'RESULT' && hasAuthoritativeResult && (
          <div
            className={`flex items-center gap-2 px-4 py-1.5 rounded-2xl border shadow-xl transition-transform duration-200 ${
              won
                ? 'bg-gradient-to-r from-emerald-950 via-emerald-900 to-zinc-950 border-emerald-400 text-emerald-200 shadow-[0_0_24px_rgba(16,185,129,0.45)]'
                : 'bg-gradient-to-r from-zinc-900 via-zinc-900 to-zinc-950 border-amber-400/70 text-amber-200 shadow-[0_0_18px_rgba(245,158,11,0.3)]'
            }`}
          >
            <Trophy className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
            <div className="flex items-center gap-1.5 font-mono tabular-nums">
              <span className="text-xs uppercase font-sans font-bold text-zinc-300">Result:</span>
              <span className="text-lg font-black text-amber-300">#{rollValue}</span>
            </div>
            {won && (
              <span className="ml-1 text-[11px] font-black uppercase text-emerald-300 whitespace-nowrap">
                · YOU WON!
              </span>
            )}
          </div>
        )}

        {status === 'RESULT' && !hasAuthoritativeResult && (
          <div className="px-3 py-1 rounded-xl bg-red-950/60 border border-red-500/50 text-red-300 text-xs font-semibold">
            Server result unavailable — please wait for sync
          </div>
        )}

        {status === 'BETTING' && (
          <div className="flex items-center gap-1.5 px-3 py-1 rounded-xl bg-zinc-900/90 border border-zinc-800 text-zinc-300 text-xs font-semibold">
            <Dice5 className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
            <span className="text-emerald-400 font-bold whitespace-nowrap">READY TO ROLL</span>
            <span className="text-zinc-500" aria-hidden="true">·</span>
            <span className="text-zinc-400 text-[11px] whitespace-nowrap">నంబర్లు 1-10 ఎంచుకోండి</span>
          </div>
        )}
      </div>
    </div>
  );
};
