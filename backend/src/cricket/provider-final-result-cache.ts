/**
 * Reuses an explicit provider final result while settlement is retried.
 * The cache is intentionally read-only here: a failed settlement must not
 * evict the provider result, so the next poll can retry without another API call.
 */
export async function retryCachedProviderFinalResult<T>(
  cache: ReadonlyMap<string, T>,
  matchId: string,
  settle: (result: T) => Promise<boolean>,
): Promise<boolean> {
  const result = cache.get(String(matchId));
  if (result === undefined || result === null) return false;
  return settle(result);
}
