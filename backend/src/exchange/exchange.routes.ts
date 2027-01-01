import { Router } from 'express';
import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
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
  if (method === 'GET') throw new Error('EXCHANGE_DATABASE_GET_DISABLED');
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

function verifyCricketApiServiceRequest(req: any): boolean {
  const secret = String(process.env.CRICKET_API_SHARED_SECRET || '').trim();
  const timestamp = String(req.get('X-Cricket-Api-Timestamp') || '').trim();
  const signature = String(req.get('X-Cricket-Api-Signature') || '').trim();
  if (!secret || !/^\d+$/.test(timestamp) ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300 ||
      !/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;
  const body = JSON.stringify(req.body ?? {});
  const expected = createHmac('sha256', secret).update(timestamp + '.' + body).digest();
  const supplied = Buffer.from(signature.slice(7), 'hex');
  return supplied.length === expected.length && timingSafeEqual(expected, supplied);
}

function publicError(error: any, fallback: string) {
  const code = String(error?.message || error?.code || fallback);
  const known = /^(EXCHANGE_|CRICKET_LIQUIDITY_|INVALID_|INSUFFICIENT_|MAIN_WALLET_|BET_ESCROW_|IDEMPOTENCY_)/.test(code);
  return { status: Number(error?.status) >= 400 && Number(error?.status) < 500 ? Number(error.status) : known ? 400 : 503,
    body: { error: code || fallback } };
}

// Internal service-to-service collateral bridge. These endpoints never expose wallet balances.
exchangeRouter.post('/internal/cricket/liquidity/reserve', async (req, res) => {
  if (!verifyCricketApiServiceRequest(req)) return res.status(401).json({ error: 'INVALID_CRICKET_API_SIGNATURE' });
  const providerUserId = String(req.body?.providerUserId || '').trim();
  const marketId = String(req.body?.marketId || '').trim();
  const reservationKey = String(req.body?.reservationKey || '').trim();
  const orderStakePaise = String(req.body?.orderStakePaise ?? '');
  const amountPaise = String(req.body?.amountPaise ?? '');
  if (!marketId || !/^[A-Za-z0-9:_-]{8,180}$/.test(reservationKey) ||
      !/^\d+$/.test(orderStakePaise) || !/^\d+$/.test(amountPaise) ||
      BigInt(orderStakePaise) <= 0n || BigInt(amountPaise) <= 0n ||
      BigInt(orderStakePaise) > BigInt(Number.MAX_SAFE_INTEGER) ||
      BigInt(amountPaise) > BigInt(Number.MAX_SAFE_INTEGER) ||
      (providerUserId && providerUserId.length > 160)) {
    return res.status(400).json({ error: 'INVALID_CRICKET_LIQUIDITY_RESERVATION' });
  }
  try {
    // Provider selection stays in BigDaddy; Cricket API receives only the reservation result.
    const result = providerUserId
      ? await supabaseRequest<any>('POST', 'rpc/cricket_exchange_reserve_provider_liquidity', {
          p_provider_user_id: providerUserId, p_market_id: marketId,
          p_order_stake_paise: orderStakePaise, p_amount_paise: amountPaise,
          p_reservation_key: reservationKey,
        })
      : await supabaseRequest<any>('POST', 'rpc/cricket_exchange_reserve_any_provider_liquidity', {
          p_market_id: marketId, p_order_stake_paise: orderStakePaise,
          p_amount_paise: amountPaise, p_reservation_key: reservationKey,
        });
    return res.json(result);
  } catch (error: any) {
    const mapped = publicError(error, 'CRICKET_LIQUIDITY_RESERVATION_FAILED');
    return res.status(mapped.status).json(mapped.body);
  }
});

// Player Main Wallet collateral bridge; the signed Cricket API request supplies the authenticated BigDaddy user ID.
exchangeRouter.post('/internal/cricket/player-order/reserve', async (req, res) => {
  if (!verifyCricketApiServiceRequest(req)) return res.status(401).json({ error: 'INVALID_CRICKET_API_SIGNATURE' });
  const playerUserId = String(req.body?.playerUserId || '').trim();
  const marketId = String(req.body?.marketId || '').trim();
  const reservationKey = String(req.body?.reservationKey || '').trim();
  const orderStakePaise = String(req.body?.orderStakePaise ?? '');
  const amountPaise = String(req.body?.amountPaise ?? '');
  if (!playerUserId || playerUserId.length > 160 || !marketId ||
      !/^[A-Za-z0-9:_-]{8,180}$/.test(reservationKey) ||
      !/^\d+$/.test(orderStakePaise) || !/^\d+$/.test(amountPaise) ||
      BigInt(orderStakePaise) <= 0n || BigInt(amountPaise) <= 0n ||
      BigInt(orderStakePaise) > BigInt(Number.MAX_SAFE_INTEGER) ||
      BigInt(amountPaise) > BigInt(Number.MAX_SAFE_INTEGER)) {
    return res.status(400).json({ error: 'INVALID_CRICKET_PLAYER_RESERVATION' });
  }
  try {
    const result = await supabaseRequest<any>('POST', 'rpc/cricket_exchange_reserve_player_order', {
      p_player_user_id: playerUserId, p_market_id: marketId,
      p_order_stake_paise: orderStakePaise, p_amount_paise: amountPaise,
      p_reservation_key: reservationKey,
    });
    return res.json(result);
  } catch (error: any) {
    const mapped = publicError(error, 'CRICKET_PLAYER_RESERVATION_FAILED');
    return res.status(mapped.status).json(mapped.body);
  }
});

exchangeRouter.post('/internal/cricket/player-order/release', async (req, res) => {
  if (!verifyCricketApiServiceRequest(req)) return res.status(401).json({ error: 'INVALID_CRICKET_API_SIGNATURE' });
  const reservationId = String(req.body?.reservationId || '').trim();
  const idempotencyKey = String(req.body?.idempotencyKey || '').trim();
  const amountPaise = String(req.body?.amountPaise ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(reservationId) ||
      !/^[A-Za-z0-9:_-]{8,180}$/.test(idempotencyKey) ||
      !/^\d+$/.test(amountPaise) || BigInt(amountPaise) <= 0n ||
      BigInt(amountPaise) > BigInt(Number.MAX_SAFE_INTEGER)) {
    return res.status(400).json({ error: 'INVALID_CRICKET_PLAYER_RELEASE' });
  }
  try {
    const result = await supabaseRequest<any>('POST', 'rpc/cricket_exchange_release_player_order', {
      p_reservation_id: reservationId, p_amount_paise: amountPaise,
      p_idempotency_key: idempotencyKey,
    });
    return res.json(result);
  } catch (error: any) {
    const mapped = publicError(error, 'CRICKET_PLAYER_RELEASE_FAILED');
    return res.status(mapped.status).json(mapped.body);
  }
});

exchangeRouter.post('/internal/cricket/liquidity/release', async (req, res) => {
  if (!verifyCricketApiServiceRequest(req)) return res.status(401).json({ error: 'INVALID_CRICKET_API_SIGNATURE' });
  const reservationId = String(req.body?.reservationId || '').trim();
  const idempotencyKey = String(req.body?.idempotencyKey || '').trim();
  const amountPaise = String(req.body?.amountPaise ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(reservationId) ||
      !/^[A-Za-z0-9:_-]{8,180}$/.test(idempotencyKey) ||
      !/^\d+$/.test(amountPaise) || BigInt(amountPaise) <= 0n ||
      BigInt(amountPaise) > BigInt(Number.MAX_SAFE_INTEGER)) {
    return res.status(400).json({ error: 'INVALID_CRICKET_LIQUIDITY_RELEASE' });
  }
  try {
    const result = await supabaseRequest<any>('POST', 'rpc/cricket_exchange_release_provider_liquidity', {
      p_reservation_id: reservationId, p_amount_paise: amountPaise,
      p_idempotency_key: idempotencyKey,
    });
    return res.json(result);
  } catch (error: any) {
    const mapped = publicError(error, 'CRICKET_LIQUIDITY_RELEASE_FAILED');
    return res.status(mapped.status).json(mapped.body);
  }
});

exchangeRouter.get('/markets', authenticateJWT, async (req, res) => {
  try {
    const sport = String(req.query.sport || '').trim().toUpperCase();
    const eventId = String(req.query.eventId || '').trim();
    if (sport && sport !== 'CRICKET') return res.status(400).json({ error: 'INVALID_EXCHANGE_SPORT' });
    const markets = await supabaseRequest<any[]>('POST', 'rpc/exchange_read', {
      p_resource: 'markets', p_sport: sport || null, p_event_id: eventId || null,
    });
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
  if (sport !== 'CRICKET' || !eventId || eventId.length > 160 ||
      !marketType || marketType.length > 80 || !selectionA || !selectionB || selectionA === selectionB ||
      selectionA.length > 120 || selectionB.length > 120 || !maxOrderStake || !maxMarketLiability) {
    return res.status(400).json({ error: 'INVALID_EXCHANGE_MARKET' });
  }
  try {
    const current = await supabaseRequest<any>('POST', 'rpc/exchange_read', {
      p_resource: 'market_lookup', p_sport: sport, p_event_id: eventId,
    });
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
    const bookData = await supabaseRequest<any>('POST', 'rpc/exchange_read', {
      p_resource: 'book', p_market_id: String(req.params.marketId),
    });
    const market = bookData?.market;
    const orders = bookData?.orders || [];
    const matches = bookData?.matches || [];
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
    const events = await supabaseRequest<any[]>('POST', 'rpc/exchange_read', {
      p_resource: 'events', p_market_id: String(req.params.marketId), p_after_sequence: Number(after),
    });
    return res.json({ events: (events || []).map((event:any)=>({...event,payload:publicExchangePayload(event.payload)})), nextSequence: events?.[events.length - 1]?.sequence ?? after });
  } catch (error: any) {
    const mapped = publicError(error, 'EXCHANGE_EVENTS_UNAVAILABLE');
    return res.status(mapped.status).json(mapped.body);
  }
});

exchangeRouter.get('/markets/:marketId/orders', authenticateJWT, async (req: AuthenticatedRequest, res) => {
  try {
    const marketId = encodeURIComponent(String(req.params.marketId));
    const history = await supabaseRequest<any>('POST', 'rpc/exchange_read', {
      p_resource: 'order_history', p_market_id: String(req.params.marketId), p_user_id: String(req.user!.id),
    });
    const rows: any[] = history?.orders || [];
    const matches: any[] = history?.matches || [];
    const marketStatus=String(history?.marketStatus||'');
    const stats = new Map<string,{stake:bigint;weightedOdds:bigint;layLiability:bigint}>();
    for(const match of matches||[]){
      const orderId=match.back_user_id===req.user!.id?String(match.back_order_id):String(match.lay_order_id);
      const stakePaise=toPaise(String(match.stake));
      const item=stats.get(orderId)||{stake:0n,weightedOdds:0n,layLiability:0n};
      item.stake+=stakePaise;item.weightedOdds+=toOddsCents(String(match.odds))*stakePaise;
      item.layLiability+=toPaise(String(match.lay_liability));stats.set(orderId,item);
    }
    const enriched=rows.map((order: any)=>{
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
  // Cricket exchange execution is moving to Cricket API. Do not let the legacy
  // BigDaddy/Supabase order book accept orders while the signed reservation and
  // wallet-settlement bridge is being completed. This guard must stay before RPC.
  return res.status(409).json({ error: 'CRICKET_EXCHANGE_ENGINE_MIGRATION_IN_PROGRESS' });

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
    const rows = await supabaseRequest<any[]>('POST', 'rpc/exchange_read', {
      p_resource: 'providers',
    });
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
