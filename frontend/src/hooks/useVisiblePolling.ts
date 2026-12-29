import { useEffect, useRef } from 'react';

/**
 * Poll only while the app is visible. A slow request cannot overlap the next
 * scheduled poll, and returning to the app triggers one fresh snapshot.
 */
export function useVisiblePolling(
  callback: () => void | Promise<void>,
  intervalMs: number,
  enabled = true,
): void {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  useEffect(() => {
    if (!enabled) return;

    let running = false;
    const run = () => {
      if (document.visibilityState !== 'visible' || running) return;
      running = true;
      void Promise.resolve(callbackRef.current())
        .catch(() => undefined)
        .finally(() => {
          running = false;
        });
    };

    const timer = window.setInterval(run, intervalMs);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') run();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [enabled, intervalMs]);
}
