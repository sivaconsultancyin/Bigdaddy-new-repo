import { applyTwoWayMargin, DEFAULT_MARKET_MARGIN_BPS } from './odds-engine';

export async function persistProviderMatchMarket(
  matchId: string,
  probabilityA: number,
  generated: { backA: number; backB: number },
  persist: (path: string, body: Record<string, unknown>) => Promise<unknown>,
): Promise<void> {
  const [backA, backB] = applyTwoWayMargin(generated.backA, generated.backB, DEFAULT_MARKET_MARGIN_BPS);
  await persist('rpc/cricket_set_auto_market', {
    p_match_id: String(matchId),
    p_probability_a: probabilityA,
    p_back_odds_a: backA,
    p_lay_odds_a: Math.min(1000, backA + 0.02),
    p_back_odds_b: backB,
    p_lay_odds_b: Math.min(1000, backB + 0.02),
    p_betting_open: true,
  });
}

export async function ensureProviderMarketCreated<T>(
  currentMarkets: T[] | null | undefined,
  bootstrap: () => Promise<void>,
  reload: () => Promise<T[]>,
): Promise<T[]> {
  if (Array.isArray(currentMarkets) && currentMarkets.length > 0) return currentMarkets;
  await bootstrap();
  return reload();
}

export function buildPlayerMarketResponse<TMatch, TMarket, TPricing>(
  match: TMatch,
  markets: TMarket[] | null | undefined,
  pricing: TPricing[] | null | undefined,
): { match: TMatch; market: TMarket | null; pricing: TPricing[] } {
  return {
    match,
    market: Array.isArray(markets) ? markets[0] ?? null : null,
    pricing: Array.isArray(pricing) ? pricing : [],
  };
}
