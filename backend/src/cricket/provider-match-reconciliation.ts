export async function hasCricketMarketActivity(
  baseUrl: string,
  apiKey: string,
  matchId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const id = encodeURIComponent(String(matchId));
  const headers = { apikey: apiKey, Authorization: 'Bearer ' + apiKey, Accept: 'application/json' };
  const paths = [
    '/rest/v1/cricket_betting_markets?select=match_id&match_id=eq.' + id + '&limit=1',
    '/rest/v1/cricket_virtual_bets?select=id&match_id=eq.' + id + '&limit=1',
    '/rest/v1/exchange_markets?select=id&sport=eq.CRICKET&event_id=eq.' + id + '&limit=1',
  ];
  const responses = await Promise.all(paths.map(path => fetchImpl(baseUrl + path, {
    headers,
    signal: AbortSignal.timeout(10000),
  })));
  const rows = await Promise.all(responses.map(async response => {
    if (!response.ok) throw new Error('CRICKET_MARKET_ACTIVITY_LOOKUP_HTTP_' + response.status);
    return response.json() as Promise<unknown[]>;
  }));
  return rows.some(items => Array.isArray(items) && items.length > 0);
}
