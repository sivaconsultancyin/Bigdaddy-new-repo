export type ProviderMarketType = 'MATCH_ODDS' | 'BOOKMAKER';

export type ProviderMarketOdds = {
  matchId: string;
  marketType: ProviderMarketType;
  probabilityA: number;
  fairOdds: { backA: number; layA: number; backB: number; layB: number };
  effectiveOdds: { backA: number; layA: number; backB: number; layB: number };
  marginBps: number;
  source: 'LIQUIDITY' | 'PROVIDER_PROBABILITY' | 'SCORE_MODEL' | 'OPENING_MARKET';
  updatedAt: string;
};

const TTL_MS = 3 * 60_000;
const MAX_ENTRIES = 1_000;
const oddsByMarket = new Map<string, ProviderMarketOdds>();

function keyOf(matchId: string, marketType: ProviderMarketType): string {
  return `${String(matchId).trim()}:${marketType}`;
}

/** Process-local, bounded cache: generated odds never need a database write. */
export function setProviderMarketOdds(value: ProviderMarketOdds): void {
  if (!value.matchId || !['MATCH_ODDS', 'BOOKMAKER'].includes(value.marketType) ||
      !Number.isFinite(value.probabilityA) || value.probabilityA <= 0 || value.probabilityA >= 1 ||
      !Number.isFinite(Date.parse(value.updatedAt))) {
    throw new Error('INVALID_PROVIDER_MARKET_ODDS');
  }
  const key = keyOf(value.matchId, value.marketType);
  oddsByMarket.delete(key);
  oddsByMarket.set(key, { ...value });
  pruneProviderMarketOddsCache();
}

export function getProviderMarketOdds(
  matchId: string,
  marketType: ProviderMarketType,
  now = Date.now(),
): ProviderMarketOdds | null {
  const key = keyOf(matchId, marketType);
  const value = oddsByMarket.get(key);
  if (!value) return null;
  const updatedAt = Date.parse(value.updatedAt);
  if (!Number.isFinite(updatedAt) || now - updatedAt > TTL_MS || updatedAt > now + 2 * 60_000) {
    oddsByMarket.delete(key);
    return null;
  }
  oddsByMarket.delete(key);
  oddsByMarket.set(key, value);
  return { ...value, fairOdds: { ...value.fairOdds }, effectiveOdds: { ...value.effectiveOdds } };
}

export function listProviderMarketOdds(matchId: string, now = Date.now()): ProviderMarketOdds[] {
  const result: ProviderMarketOdds[] = [];
  for (const marketType of ['MATCH_ODDS', 'BOOKMAKER'] as const) {
    const value = getProviderMarketOdds(matchId, marketType, now);
    if (value) result.push(value);
  }
  return result;
}

function pruneProviderMarketOddsCache(now = Date.now()): void {
  for (const [key, value] of oddsByMarket) {
    const updatedAt = Date.parse(value.updatedAt);
    if (!Number.isFinite(updatedAt) || now - updatedAt > TTL_MS) oddsByMarket.delete(key);
  }
  while (oddsByMarket.size > MAX_ENTRIES) {
    const oldest = oddsByMarket.keys().next().value;
    if (oldest === undefined) break;
    oddsByMarket.delete(oldest);
  }
}

export function clearProviderMarketOddsCache(matchId?: string): void {
  if (matchId === undefined) oddsByMarket.clear();
  else {
    const prefix = `${String(matchId).trim()}:`;
    for (const key of oddsByMarket.keys()) if (key.startsWith(prefix)) oddsByMarket.delete(key);
  }
}
