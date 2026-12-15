import { useEffect } from 'react';

export type RealtimeGameKey = 'aviator' | 'roulette' | 'dice' | 'dragon_tiger' | 'andar_bahar';

/** Announces which game screen is currently mounted so the shared socket subscribes only to it. */
export function useActiveRealtimeGame(game: RealtimeGameKey): void {
  useEffect(() => {
    const emit = (active: boolean) => window.dispatchEvent(
      new CustomEvent('bigdaddy:active-realtime-game', { detail: { game, active } }),
    );
    emit(true);
    return () => emit(false);
  }, [game]);
}
