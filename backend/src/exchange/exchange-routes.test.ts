import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const route = await readFile(resolve(process.cwd(), 'backend/src/exchange/exchange.routes.ts'), 'utf8');
const cricket = await readFile(resolve(process.cwd(), 'backend/src/cricket/cricket.routes.ts'), 'utf8');
const playerUi = await readFile(resolve(process.cwd(), 'frontend/src/components/player/CricketVirtualTokenBetting.tsx'), 'utf8');
const ownerUi = await readFile(resolve(process.cwd(), 'frontend/src/components/owner/ExchangeControlPanel.tsx'), 'utf8');
const ownerPage = await readFile(resolve(process.cwd(), 'frontend/src/pages/OwnerDashboard.tsx'), 'utf8');
const server = await readFile(resolve(process.cwd(), 'server.ts'), 'utf8');
const realtime = await readFile(resolve(process.cwd(), 'backend/src/services/realtime-ws.service.ts'), 'utf8');
const sportsMigration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261229110000_sports_push_only_rpc_reads.sql'), 'utf8');

test('API converts rupee inputs to integer paise and returns paise values as rupees', () => {
  assert.ok(route.includes('function toPaise(value: string): bigint { return BigInt(value); }'));
  assert.ok(route.includes('function rupeesToPaise(value: string): string'));
  assert.ok(route.includes('p_stake: stake'));
  assert.ok(route.includes('matched_stake:fromPaise(toPaise(String(order.matched_stake)))'));
});

test('order book exposes opposite-side executable quotes and price-time order levels', () => {
  assert.ok(route.includes("exchangeRouter.get('/markets/:marketId/book'"));
  assert.ok(route.includes('bestBack: lay[0] || null, bestLay: back[0] || null'));
  assert.ok(route.includes("p_resource: 'book'"));
  assert.ok(route.includes("p_resource: 'events'"));
  assert.ok(route.includes("p_resource: 'order_history'"));
  assert.ok(!route.includes("supabaseRequest<any[]>('GET'"));
  assert.ok(route.includes('EXCHANGE_DATABASE_GET_DISABLED'));
  assert.ok(route.includes(".filter(x => x.side === 'LAY')\n        .sort((a,b) => Number(b.odds)-Number(a.odds))"));
  assert.ok(route.includes("p_resource: 'events'"));
  assert.ok(route.includes("p_resource: 'order_history'"));
  assert.ok(!route.includes('select=status,outcome&id=eq.'));
  assert.ok(route.includes('payload:publicExchangePayload(event.payload)'));
});

test('exchange order, cancel, provider, and settlement routes are authenticated and idempotent', () => {
  assert.ok(route.includes("exchangeRouter.post('/markets/:marketId/orders'"));
  assert.ok(route.includes('rpc/exchange_place_order'));
  assert.ok(route.includes("CRICKET_EXCHANGE_ENGINE_MIGRATION_IN_PROGRESS"));
  assert.ok(route.indexOf("CRICKET_EXCHANGE_ENGINE_MIGRATION_IN_PROGRESS") < route.indexOf("rpc/exchange_place_order"));
  assert.ok(route.includes('Idempotency-Key'));
  assert.ok(route.includes("exchangeRouter.delete('/orders/:orderId'"));
  assert.ok(route.includes('rpc/exchange_cancel_order'));
  assert.ok(route.includes('rpc/exchange_upsert_provider'));
  assert.ok(route.includes('rpc/exchange_upsert_provider_limit'));
  assert.ok(route.includes('rpc/exchange_settle_market'));
  assert.ok(route.includes('EXCHANGE_EVENT_CLOSED'));
  assert.ok(route.includes("exchangeRouter.post('/internal/cricket/liquidity/reserve'"));
  assert.ok(route.includes("exchangeRouter.post('/internal/cricket/liquidity/release'"));
  assert.ok(route.includes("exchangeRouter.post('/internal/cricket/player-order/reserve'"));
  assert.ok(route.includes("exchangeRouter.post('/internal/cricket/player-order/release'"));
  assert.ok(route.includes('rpc/cricket_exchange_reserve_player_order'));
  assert.ok(route.includes('rpc/cricket_exchange_release_player_order'));
  assert.ok(route.includes('CRICKET_API_SHARED_SECRET'));
  assert.ok(route.includes('X-Cricket-Api-Signature'));
  assert.ok(route.includes('timingSafeEqual'));
  assert.ok(route.includes('rpc/cricket_exchange_reserve_provider_liquidity'));
  assert.ok(route.includes('rpc/cricket_exchange_reserve_any_provider_liquidity'));
  assert.ok(route.includes('rpc/cricket_exchange_release_provider_liquidity'));
});

test('Cricket Match Odds uses the exchange while legacy non-Match-Odds markets remain intact', () => {
  assert.ok(cricket.includes('rpc/exchange_configure_market'));
  assert.ok(cricket.includes('setProviderMarketOdds'));
  assert.ok(cricket.includes('listProviderMarketOdds'));
  assert.ok(!cricket.includes('rpc/exchange_update_fair_odds'));
  assert.ok(!cricket.includes('rpc/cricket_set_score_driven_market_priced'));
  assert.ok(cricket.includes('rpc/exchange_settle_market'));
  assert.ok(cricket.includes('submitCricketBetIntent'));
  assert.ok(cricket.includes('playerUserId:req.user!.id'));
  assert.ok(cricket.includes('CRICKET_EXCHANGE_ACCEPTANCE_NOT_COMMITTED'));
  assert.ok(playerUi.includes('/exchange/markets?sport=CRICKET&eventId='));
  assert.ok(playerUi.includes("type:'exchange:subscribe'"));
  assert.ok(playerUi.includes('Limit Odds'));
  assert.ok(playerUi.includes('Cancel unmatched'));
  assert.ok(playerUi.includes('matched_odds'));
  assert.ok(playerUi.includes('Place Exchange Order'));
  assert.ok(playerUi.includes('quote(indicative.backB??market?.back_odds_b)'));
  assert.ok(playerUi.includes('quote(indicative.layB??market?.lay_odds_b)'));
  assert.ok(playerUi.includes('const cachedMatchOdds=(market?.providerPricing||[]).find'));
  assert.ok(playerUi.includes('quote(indicative.backA??market?.back_odds_a)'));
  assert.ok(playerUi.includes('quote(indicative.layA??market?.lay_odds_a)'));
  assert.ok(!playerUi.includes('const fallback=(v:number)=>Number.isFinite(v)&&v>=1.01?v:2;'));
  assert.ok(!playerUi.includes('fallback(fairA)'));
  assert.ok(!playerUi.includes('fallback(fairB)'));
  assert.ok(cricket.includes("p_market_type:marketType,p_outcome:outcome,p_actor_id:req.user!.id"));
  assert.ok(cricket.includes('rpc/cricket_settle_virtual_token_bets'));
  assert.ok(cricket.includes('rpc/exchange_settle_market'));
  assert.ok(cricket.includes('exchangeSettlement'));
});

test('Owner dashboard exposes provider approval, market limits, and monitoring', () => {
  assert.ok(ownerPage.includes('<ExchangeControlPanel users={users} />'));
  assert.ok(ownerUi.includes('/exchange/providers'));
  assert.ok(ownerUi.includes('/markets/'));
  assert.ok(ownerUi.includes('Save / Approve Provider'));
  assert.ok(ownerUi.includes('Save Market Limit'));
});

test('server mounts exchange API and WebSocket broadcasts market-scoped events', () => {
  assert.ok(server.includes("app.use('/api/exchange', exchangeRouter)"));
  assert.ok(realtime.includes('broadcastExchangeEvent'));
  assert.ok(realtime.includes("message?.type === 'exchange:subscribe'"));
});

test('provider odds update market freshness through an upsert RPC without resuming existing suspended markets', () => {
  assert.ok(cricket.includes("rpc/exchange_upsert_sport_market"));
  assert.ok(cricket.includes("p_enabled:true"));
  assert.ok(sportsMigration.includes('ON CONFLICT (sport,event_id,market_type) DO UPDATE'));
  assert.ok(sportsMigration.includes('event_status=EXCLUDED.event_status'));
  assert.ok(sportsMigration.includes('last_score_at=EXCLUDED.last_score_at'));
  assert.ok(!/DO UPDATE\s+SET[\s\S]{0,180}status=EXCLUDED.status/i.test(sportsMigration));
});

test('generated Bookmaker odds are returned by the backend and consumed by the player card', () => {
  assert.ok(cricket.includes('pricing: listProviderMarketOdds(id)'));
  assert.ok(playerUi.includes("providerPricing:Array.isArray(m.pricing)?m.pricing:[]"));
  assert.ok(playerUi.includes("marketType).toUpperCase()==='BOOKMAKER'"));
  assert.ok(playerUi.includes('generated?.backA??get(\'back\',\'a\')'));
});

test('player market response is the transient local cache source of generated Match Odds', () => {
  assert.ok(playerUi.includes('cachedMatchOdds?.effectiveOdds||exchangeMarket?.effective_odds'));
  assert.ok(cricket.includes("source: 'transient_backend_cache'"));
  assert.ok(cricket.includes('processCricketProviderPush'));
  assert.ok(cricket.includes('getCricketLiveScoreSnapshot()'));
  assert.ok(route.includes('EXCHANGE_DATABASE_GET_DISABLED'));
  assert.ok(sportsMigration.includes('CREATE OR REPLACE FUNCTION public.exchange_read('));
});