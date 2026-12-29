import { useEffect } from 'react';

export type RealtimeGameKey = 'aviator' | 'roulette' | 'dice' | 'dragon_tiger' | 'andar_bahar';
let activeRealtimeGame: RealtimeGameKey | null = null;

export function getActiveRealtimeGame(): RealtimeGameKey | null {
  return activeRealtimeGame;
}

/** Announces which game screen is mounted so the shared socket subscribes only to it. */
export function useActiveRealtimeGame(game: RealtimeGameKey): void {
  useEffect(() => {
    activeRealtimeGame = game;
    window.dispatchEvent(new CustomEvent('bigdaddy:active-realtime-game', { detail: { game, active: true } }));
    return () => {
      if (activeRealtimeGame === game) activeRealtimeGame = null;
      window.dispatchEvent(new CustomEvent('bigdaddy:active-realtime-game', { detail: { game, active: false } }));
    };
  }, [game]);
}
