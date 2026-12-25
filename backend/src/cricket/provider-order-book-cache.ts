/**
 * Short-lived in-process cache for the live exchange order-book inputs used by
 * cricket odds. Order placement/cancellation invalidates the matching market
 * immediately; the TTL also bounds staleness across multiple backend workers.
 */
type CacheEntry<T> = { expiresAt: number; value: T };
const TTL_MS = 3_000;
const MAX_ENTRIES = 500;
const cache = new Map<string, CacheEntry<any>>();
const inFlight = new Map<string, Promise<any>>();

export async function getProviderOrderBookQuotes<T>(
  marketId: string,
  load: () => Promise<T>,
): Promise<T> {
  const key = String(marketId);
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) {
    cache.delete(key);
    cache.set(key, cached);
    return cached.value as T;
  }
  const pending = inFlight.get(key);
  if (pending) return pending as Promise<T>;

  const request = load().then((value) => {
    cache.delete(key);
    cache.set(key, { value, expiresAt: Date.now() + TTL_MS });
    while (cache.size > MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return value;
  }).finally(() => {
    if (inFlight.get(key) === request) inFlight.delete(key);
  });
  inFlight.set(key, request);
  return request;
}

export function invalidateProviderOrderBookQuotes(marketId: string): void {
  const key = String(marketId);
  cache.delete(key);
  // Do not cancel an in-flight read; its result is bounded by the 3s TTL.
}

export function clearProviderOrderBookQuotesForTests(): void {
  cache.clear();
  inFlight.clear();
}
