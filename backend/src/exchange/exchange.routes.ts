import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { UserRole } from '../../../shared/src/types';
import { parseSupabaseHttpsConfig } from '../db/supabase-https';
import { broadcastExchangeEvent } from '../services/realtime-ws.service';
import { invalidateProviderOrderBookQuotes } from '../cricket/provider-order-book-cache';
import { getProviderMarketOdds } from '../cricket/provider-market-odds-cache';

export const exchangeRouter = Router();

function credentials() {
  const parsed = parseSupabaseHttpsConfig();
  if (!parsed.configured || !parsed.valid) throw new Error('EXCHANGE_DATABASE_NOT_CONFIGURED');
  return parsed.credentials;
}

async function supabaseRequest<T>(method: 'GET'|'POST'|'PATCH', path: string, body?: unknown, prefer?: string): Promise<T> {
  const config = credentials();
  const response = await fetch(`${config.url}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: config.apiKey,
      Authorization: `Bearer ${config.apiKey}`,
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });
  const raw = await response.text();
  let data: any = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
  if (!response.ok) {
    const error = new Error(data?.message || data?.error || `EXCHANGE_STORAGE_HTTP_${response.status}`);
    (error as any).status = response.status;
    (error as any).code = data?.code;
    throw error;
  }
  return data as T;
}

async function supabaseRequestAll<T>(path: string, pageSize = 1000, maxRows = 100000): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; offset < maxRows; offset += pageSize) {
    const page = await supabaseRequest<T[]>('GET', `${path}&limit=${pageSize}&offset=${offset}`);
    rows.push(...(page || []));
    if (!page || page.length < pageSize) return rows;
  }
  throw new Error('EXCHANGE_ORDER_BOOK_RESULT_LIMIT_EXCEEDED');
}

function decimalInput(value: unknown, max: string, min: string): string | null {
  const raw = String(value ?? '').trim();
  if (!/^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,2})?$/.test(raw)) return null;
  const [whole, fraction = ''] = raw.split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (cents < BigInt(min) || cents > BigInt(max)) return null;
  return `${whole}.${fraction.padEnd(2, '0')}`;
}
function toPaise(value: string): bigint { return BigInt(value); }
function rupeesToPaise(value: string): string {
  const [whole,fraction='']=value.split('.');
  return (BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'))).toString();
}
function toOddsCents(value: string): bigint {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}
function fromPaise(value: bigint): string {
  return `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`;
}
function publicExchangePayload(value: any): any {
  if (Array.isArray(value)) return value.map(publicExchangePayload);
  if (!value || typeof value !== 'object') return value;
  const privateKeys = new Set(['userId','user_id','backUserId','back_user_id','layUserId','lay_user_id','actorId','actor_id','providerUserId','provider_user_id','exchange_user_id']);
  return Object.fromEntries(Object.entries(value).filter(([key]) => !privateKeys.has(key))
    .map(([key, child]) => [key, publicExchangePayload(child)]));
}

function publicError(error: any, fallback: string) {
  const code = String(error?.message || error?.code || fallback);
  const known = /^(EXCHANGE_|INVALID_|INSUFFICIENT_|MAIN_WALLET_|BET_ESCROW_|IDEMPOTENCY_)/.test(code);
  return { status: Number(error?.status) >= 400 && Number(error?.status) < 500 ? Number(error.status) : known ? 400 : 503,
    body: { error: code || fallback } };
}

exchangeRouter.get('/markets', authenticateJWT, async (req, res) => {
  try {
    const filters = [
      'select=id,sport,event_id,market_type,selection_a,selection_b,status,enabled,event_status,sequence,max_order_stake,max_market_liability,fair_probability_a,fair_odds_a,fair_odds_b,fair_odds_updated_at,last_score_at,updated_at',
      'order=updated_at.desc', 'limit=200',
    ];
    const sport = String(req.query.sport || '').trim().toUpperCase();
    const eventId = String(req.query.eventId || '').trim();
    if (sport) {
      if (!['CRICKET','FOOTBALL'].includes(sport)) return res.status(400).json({ error: 'INVALID_EXCHANGE_SPORT' });
      filters.push('sport=eq.' + sport);
    }
    if (eventId) filters.push('event_id=eq.' + encodeURIComponent(eventId));
    const markets = await supabaseRequest<any[]>('GET', 'exchange_markets?' + filters.join('&'));
    return res.json({ markets: (markets || []).map((m:any)=>{
      const providerOdds=m.sport==='CRICKET'
        ?getProviderMarketOdds(String(m.event_id),'MATCH_ODDS'):null;
      return {...m,
        max_order_stake:fromPaise(toPaise(String(m.max_order_stake))),
        max_market_liability:fromPaise(toPaise(String(m.max_market_liability))),
        ...(providerOdds?{
          fair_probability_a:providerOdds.probabilityA,
          fair_odds_a:providerOdds.effectiveOdds.backA,
          fair_odds_b:providerOdds.effectiveOdds.backB,
          fair_odds_updated_at:providerOdds.updatedAt,
          pricing_source:providerOdds.source,
          effective_odds:providerOdds.effectiveOdds,
        }:{})
      };
    }) });
  } catch (error: any) {
    const mapped = publicError(error, 'EXCHANGE_MARKETS_UNAVAILABLE');
    return res.status(mapped.status).json(mapped.body);
  }
});

exchangeRouter.post('/markets', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  const sport = String(req.body?.sport || '').trim().toUpperCase();
  const eventId = String(req.body?.eventId || '').trim();
  const marketType = String(req.body?.marketType || 'MATCH_ODDS').trim().toUpperCase();
  const selectionA = String(req.body?.selectionA || '').trim();
  const selectionB = String(req.body?.selectionB || '').trim();
  const maxOrderStake = decimalInput(req.body?.maxOrderStake ?? '100000', '1000000000', '1');
  const maxMarketLiability = decimalInput(req.body?.maxMarketLiability ?? '500000', '10000000000', '1');
  if (!['CRICKET','FOOTBALL'].includes(sport) || !eventId || eventId.length > 160 ||
      !marketType || marketType.length > 80 || !selectionA || !selectionB || selectionA === selectionB ||
      selectionA.length > 120 || selectionB.length > 120 || !maxOrderStake || !maxMarketLiability) {
    return res.status(400).json({ error: 'INVALID_EXCHANGE_MARKET' });
  }
  try {
    const lookup = await supabaseRequest<any[]>('GET',
      `exchange_markets?select=id,sport,event_id,market_type,status&sport=eq.${sport}&event_id=eq.${encodeURIComponent(eventId)}&market_type=eq.${encodeURIComponent(marketType)}&limit=1`);
    const current = lookup?.[0];
    const row = {
      ...(current ? {} : { id: randomUUID() }),
      sport, event_id: eventId, market_type: marketType, selection_a: selectionA, selection_b: selectionB,
      max_order_stake: rupeesToPaise(maxOrderStake), max_market_liability: rupeesToPaise(maxMarketLiability), created_by: req.user!.id,
      ...(current ? {} : { status: 'SUSPENDED' }),
      updated_at: new Date().toISOString(),
    };
    const saved = current
      ? await supabaseRequest<any[]>('PATCH', `exchange_markets?id=eq.${encodeURIComponent(current.id)}&select=*`, row, 'return=representation')
      : await supabaseRequest<any[]>('POST', 'exchange_markets?select=*', row, 'return=representation');
    const market = saved?.[0] || null;
    if (market) await supabaseRequest('POST','exchange_audit_logs',{market_id:market.id,actor_id:req.user!.id,
      action:current?'MARKET_UPDATED':'MARKET_CREATED',entity_type:'MARKET',entity_id:market.id,
      details:{sport,eventId,marketType,selectionA,selectionB}},'return=minimal');
    return res.status(current ? 200 : 201).json({ market });
  } catch (error: any) {
    const mapped = publicError(error, 'EXCHANGE_MARKET_CREATE_FAILED');
    return res.status(mapped.status).json(mapped.body);
  }
});

exchangeRouter.get('/markets/:marketId/book', authenticateJWT, async (req, res) => {
  try {
    const marketId = encodeURIComponent(String(req.params.marketId));
    const [marketRows, orders, matches] = await Promise.all([
      supabaseRequest<any[]>('GET', `exchange_markets?select=id,sport,event_id,market_type,selection_a,selection_b,status,enabled,event_status,sequence,fair_probability_a,fair_odds_a,fair_odds_b,fair_odds_updated_at,score_snapshot&id=eq.${marketId}&limit=1`),
      supabaseRequestAll<any>(`exchange_orders?select=id,selection,side,odds,remaining_stake,sequence,status,liquidity_source&market_id=eq.${marketId}&status=in.(OPEN,PARTIAL)&order=sequence.asc`),
      supabaseRequestAll<any>(`exchange_matches?select=stake&market_id=eq.${marketId}&order=sequence.asc`),
    ]);
    const market = marketRows?.[0];
    if (!market) return res.status(404).json({ error: 'EXCHANGE_MARKET_NOT_FOUND' });
    const providerOdds=market.sport==='CRICKET'
      ?getProviderMarketOdds(String(market.event_id),'MATCH_ODDS'):null;
    const responseMarket=providerOdds?{
      ...market,
      fair_probability_a:providerOdds.probabilityA,
      fair_odds_a:providerOdds.effectiveOdds.backA,
      fair_odds_b:providerOdds.effectiveOdds.backB,
      fair_odds_updated_at:providerOdds.updatedAt,
      pricing_source:providerOdds.source,
      effective_odds:providerOdds.effectiveOdds,
    }:market;
    const selections = [market.selection_a, market.selection_b];
    const books = selections.map(selection => {
      const grouped = new Map<string, { odds: string; side: string; stakePaise: bigint; count: number }>();
      for (const order of orders || []) {
        if (order.selection !== selection) continue;
        const odds = String(order.odds);
        const key = `${order.side}:${odds}`;
        const item = grouped.get(key) || { odds, side: order.side, stakePaise: 0n, count: 0 };
        item.stakePaise += toPaise(String(order.remaining_stake));
        item.count += 1;
        grouped.set(key, item);
      }
      const back = [...grouped.values()].filter(x => x.side === 'BACK')
        .sort((a,b) => Number(a.odds)-Number(b.odds))
        .map(x => ({ odds: x.odds, available: fromPaise(x.stakePaise), orders: x.count }));
      const lay = [...grouped.values()].filter(x => x.side === 'LAY')
        .sort((a,b) => Number(b.odds)-Number(a.odds))
        .map(x => ({ odds: x.odds, available: fromPaise(x.stakePaise), orders: x.count }));
      return { selection, bestBack: lay[0] || null, bestLay: back[0] || null, back, lay };
    });
    const matchedVolume = (matches || []).reduce((sum: bigint, row: any) => sum + toPaise(String(row.stake)), 0n);
    return res.json({ market:responseMarket, books, matchedVolume: fromPaise(matchedVolume), serverTime: new Date().toISOString() });
  } catch (error: any) {
    const mapped = publicError(error, 'EXCHANGE_ORDER_BOOK_UNAVAILABLE');
    return res.status(mapped.status).json(mapped.body);
  }
});

exchangeRouter.get('/markets/:marketId/events', authenticateJWT, async (req, res) => {
  const after = String(req.query.afterSequence ?? '0');
  if (!/^\d{1,18}$/.test(after)) return res.status(400).json({ error: 'INVALID_EXCHANGE_EVENT_CURSOR' });
  try {
    const marketId = encodeURIComponent(String(req.params.marketId));
    const events = await supabaseRequest<any[]>('GET',
      `exchange_events?select=sequence,event_type,payload,created_at&market_id=eq.${marketId}&sequence=gt.${after}&order=sequence.asc&limit=500`);
    return res.json({ events: (events || []).map((event:any)=>({...event,payload:publicExchangePayload(event.payload)})), nextSequence: events?.[events.length - 1]?.sequence ?? after });
  } catch (error: any) {
    const mapped = publicError(error, 'EXCHANGE_EVENTS_UNAVAILABLE');
    return res.status(mapped.status).json(mapped.body);
  }
});

exchangeRouter.get('/markets/:marketId/orders', authenticateJWT, async (req: AuthenticatedRequest, res) => {
  try {
    const marketId = encodeURIComponent(String(req.params.marketId));
    const [marketRows,rows,matches] = await Promise.all([
      supabaseRequest<any[]>('GET',`exchange_markets?select=status&id=eq.${marketId}&limit=1`),
      supabaseRequest<any[]>('GET',
        `exchange_orders?select=id,market_id,selection,side,odds,stake,matched_stake,remaining_stake,remaining_reserve,status,liquidity_source,sequence,created_at,updated_at&market_id=eq.${marketId}&user_id=eq.${encodeURIComponent(req.user!.id)}&order=created_at.desc&limit=200`),
      supabaseRequest<any[]>('GET',
        `exchange_matches?select=back_order_id,lay_order_id,back_user_id,lay_user_id,odds,stake,lay_liability&market_id=eq.${marketId}&or=(back_user_id.eq.${encodeURIComponent(req.user!.id)},lay_user_id.eq.${encodeURIComponent(req.user!.id)})&limit=2000`),
    ]);
    const marketStatus=String(marketRows?.[0]?.status||'');
    const stats = new Map<string,{stake:bigint;weightedOdds:bigint;layLiability:bigint}>();
    for(const match of matches||[]){
      const orderId=match.back_user_id===req.user!.id?String(match.back_order_id):String(match.lay_order_id);
      const stakePaise=toPaise(String(match.stake));
      const item=stats.get(orderId)||{stake:0n,weightedOdds:0n,layLiability:0n};
      item.stake+=stakePaise;item.weightedOdds+=toOddsCents(String(match.odds))*stakePaise;
      item.layLiability+=toPaise(String(match.lay_liability));stats.set(orderId,item);
    }
    const enriched=(rows||[]).map(order=>{
      const item=stats.get(String(order.id));
      const averageOdds=item&&item.stake>0n?(item.weightedOdds+item.stake/2n)/item.stake:toOddsCents(String(order.odds));
      return {...order,status:marketStatus==='SETTLED'?'SETTLED':order.status,
        stake:fromPaise(toPaise(String(order.stake))),matched_stake:fromPaise(toPaise(String(order.matched_stake))),
        remaining_stake:fromPaise(toPaise(String(order.remaining_stake))),remaining_reserve:fromPaise(toPaise(String(order.remaining_reserve))),
        matched_odds:`${averageOdds/100n}.${(averageOdds%100n).toString().padStart(2,'0')}`,
        matched_lay_liability:fromPaise(item?.layLiability||0n)};
    });
    return res.json({ orders: enriched, marketStatus });
  } catch (error: any) {
    const mapped = publicError(error, 'EXCHANGE_ORDER_HISTORY_UNAVAILABLE');
    return res.status(mapped.status).json(mapped.body);
  }
});

exchangeRouter.post('/markets/:marketId/orders', authenticateJWT, requireRole(UserRole.PLAYER), async (req: AuthenticatedRequest, res) => {
  const selection = String(req.body?.selection || '').trim();
  const side = String(req.body?.side || '').trim().toUpperCase();
  const odds = decimalInput(req.body?.odds, '100000', '101');
  const stake = decimalInput(req.body?.stake, '1000000000', '1');
  const idempotencyKey = String(req.get('Idempotency-Key') || '').trim();
  if (!selection || selection.length > 120 || !['BACK','LAY'].includes(side) || !odds || !stake ||
      !idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 180) {
    return res.status(400).json({ error: 'INVALID_EXCHANGE_ORDER_OR_IDEMPOTENCY_KEY' });
  }
  try {
    const result = await supabaseRequest<any>('POST', 'rpc/exchange_place_order', {
      p_market_id: String(req.params.marketId), p_user_id: req.user!.id, p_selection: selection,
      p_side: side, p_odds: odds, p_stake: stake, p_idempotency_key: idempotencyKey,
    });
    if (['EXCHANGE_SCORE_FEED_STALE','EXCHANGE_EVENT_CLOSED'].includes(String(result?.error||''))) {
      broadcastExchangeEvent(String(req.params.marketId),{type:'exchange:update',event:'MARKET_AUTO_SUSPENDED',sequence:result.marketSequence,reason:result.error,serverTime:Date.now()});
      return res.status(409).json({error:result.error});
    }
    if (!result?.order?.id) return res.status(502).json({ error: 'EXCHANGE_ORDER_PERSISTENCE_FAILED' });
    if (!result.duplicate) invalidateProviderOrderBookQuotes(String(req.params.marketId));
    if (!result.duplicate) broadcastExchangeEvent(String(req.params.marketId), {
      type: 'exchange:update', event: 'ORDER_UPDATED', sequence: result.marketSequence,
      order: { id: result.order.id, selection, side, odds, remainingStake: result.order.remaining_stake },
      matches: result.matches || [], serverTime: Date.now(),
    });
    return res.status(result.duplicate ? 200 : 201).json(result);
  } catch (error: any) {
    const mapped = publicError(error, 'EXCHANGE_ORDER_FAILED');
    return res.status(mapped.status).json(mapped.body);
  }
});

exchangeRouter.delete('/orders/:orderId', authenticateJWT, requireRole(UserRole.PLAYER), async (req: AuthenticatedRequest, res) => {
  const idempotencyKey = String(req.get('Idempotency-Key') || '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(String(req.params.orderId)) || idempotencyKey.length < 8 || idempotencyKey.length > 180) {
    return res.status(400).json({ error: 'INVALID_EXCHANGE_CANCEL_REQUEST' });
  }
  try {
    const result = await supabaseRequest<any>('POST', 'rpc/exchange_cancel_order', {
      p_order_id: String(req.params.orderId), p_actor_user_id: req.user!.id, p_idempotency_key: idempotencyKey,
    });
    if (!result?.duplicate) invalidateProviderOrderBookQuotes(String(result.order.market_id));
    if (!result?.duplicate) broadcastExchangeEvent(String(result.order.market_id), {
      type: 'exchange:update', event: 'ORDER_CANCELLED', sequence: result.marketSequence,
      orderId: result.order.id, serverTime: Date.now(),
    });
    return res.json(result);
  } catch (error: any) {
    const mapped = publicError(error, 'EXCHANGE_ORDER_CANCEL_FAILED');
    return res.status(mapped.status).json(mapped.body);
  }
});

exchangeRouter.patch('/markets/:marketId/status', authenticateJWT, requireRole(UserRole.OWNER), async (req: AuthenticatedRequest, res) => {
  const status = String(req.body?.status || '').trim().toUpperCase();
  if (!['SUSPENDED','OPEN','IN_PLAY','CLOSED'].includes(status)) return res.status(400).json({ error: 'INVALID_EXCHANGE_MARKET_STATUS' });
  try {
    const market = await supabaseRequest<any>('POST', 'rpc/exchange_set_market_status', {
      p_market_id: String(req.params.marketId), p_status: status, p_actor_id: req.user!.id,
    });
    broadcastExchangeEvent(String(req.params.marketId), {
      type: 'exchange:update', event: 'MARKET_STATUS_CHANGED', sequence: market.sequence,
      status: market.status, serverTime: Date.now(),
    });
    return res.json({ market });
  } catch (error: any) {
    const mapped = publicError(error, 'EXCHANGE_MARKET_STATUS_FAILED');
    return res.status(mapped.status).json(mapped.body);
  }
});

exchangeRouter.post('/markets/:marketId/settle', authenticateJWT, requireRole(UserRole.OWNER), async (req: AuthenticatedRequest, res) => {
  const outcome = String(req.body?.outcome || '').trim();
  const idempotencyKey = String(req.get('Idempotency-Key') || '').trim();
  if (!outcome || idempotencyKey.length < 8 || idempotencyKey.length > 180) {
    return res.status(400).json({ error: 'INVALID_EXCHANGE_SETTLEMENT_REQUEST' });
  }
  try {
    const result = await supabaseRequest<any>('POST', 'rpc/exchange_settle_market', {
      p_market_id: String(req.params.marketId), p_outcome: outcome, p_actor_id: req.user!.id,
      p_idempotency_key: idempotencyKey,
    });
    broadcastExchangeEvent(String(req.params.marketId), {
      type: 'exchange:update', event: 'MARKET_SETTLED', sequence: null,
      outcome, result, serverTime: Date.now(),
    });
    return res.json(result);
  } catch (error: any) {
    const mapped = publicError(error, 'EXCHANGE_SETTLEMENT_FAILED');
    return res.status(mapped.status).json(mapped.body);
  }
});

exchangeRouter.get('/providers', authenticateJWT, requireRole(UserRole.OWNER), async (_req, res) => {
  try {
    const rows = await supabaseRequest<any[]>('GET',
      'exchange_liquidity_providers?select=*&order=created_at.desc&limit=500');
    return res.json({ providers: (rows || []).map((p:any)=>({...p,
      max_order_stake:fromPaise(toPaise(String(p.max_order_stake))),
      max_market_liability:fromPaise(toPaise(String(p.max_market_liability))),
    })) });
  } catch (error: any) {
    const mapped = publicError(error, 'EXCHANGE_PROVIDERS_UNAVAILABLE');
    return res.status(mapped.status).json(mapped.body);
  }
});

exchangeRouter.post('/providers', authenticateJWT, requireRole(UserRole.OWNER), async (req: AuthenticatedRequest, res) => {
  const userId = String(req.body?.userId || '').trim();
  const displayName = String(req.body?.displayName || '').trim();
  const status = String(req.body?.status || 'PENDING').trim().toUpperCase();
  const maxOrderStake = decimalInput(req.body?.maxOrderStake ?? '100000', '1000000000', '1');
  const maxMarketLiability = decimalInput(req.body?.maxMarketLiability ?? '500000', '1000000000', '1');
  if (!userId || !displayName || displayName.length > 120 || !['PENDING','APPROVED','SUSPENDED','REJECTED'].includes(status) ||
      !maxOrderStake || !maxMarketLiability) return res.status(400).json({ error: 'INVALID_EXCHANGE_PROVIDER' });
  try {
    const provider = await supabaseRequest<any>('POST','rpc/exchange_upsert_provider',{
      p_user_id:userId,p_display_name:displayName,p_status:status,p_max_order_stake:rupeesToPaise(maxOrderStake),
      p_max_market_liability:rupeesToPaise(maxMarketLiability),p_actor_id:req.user!.id,
    });
    return res.status(200).json({ provider });
  } catch (error: any) {
    const mapped = publicError(error, 'EXCHANGE_PROVIDER_UPDATE_FAILED');
    return res.status(mapped.status).json(mapped.body);
  }
});

exchangeRouter.put('/providers/:userId/markets/:marketId', authenticateJWT, requireRole(UserRole.OWNER), async (req: AuthenticatedRequest, res) => {
  const maxOrderStake = decimalInput(req.body?.maxOrderStake, '1000000000', '1');
  const maxMarketLiability = decimalInput(req.body?.maxMarketLiability, '1000000000', '1');
  if (!maxOrderStake || !maxMarketLiability) return res.status(400).json({ error: 'INVALID_EXCHANGE_PROVIDER_MARKET_LIMIT' });
  try {
    const limit = await supabaseRequest<any>('POST','rpc/exchange_upsert_provider_limit',{
      p_provider_user_id:String(req.params.userId),p_market_id:String(req.params.marketId),
      p_enabled:req.body?.enabled!==false,p_max_order_stake:rupeesToPaise(maxOrderStake),
      p_max_market_liability:rupeesToPaise(maxMarketLiability),p_actor_id:req.user!.id,
    });
    return res.json({ limit });
  } catch (error: any) {
    const mapped = publicError(error, 'EXCHANGE_PROVIDER_LIMIT_UPDATE_FAILED');
    return res.status(mapped.status).json(mapped.body);
  }
});
