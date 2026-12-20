import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const route = await readFile(resolve(process.cwd(), 'backend/src/exchange/exchange.routes.ts'), 'utf8');
const server = await readFile(resolve(process.cwd(), 'server.ts'), 'utf8');
const websocket = await readFile(resolve(process.cwd(), 'backend/src/services/realtime-ws.service.ts'), 'utf8');
const cricket = await readFile(resolve(process.cwd(), 'backend/src/cricket/cricket.routes.ts'), 'utf8');
const playerUi = await readFile(resolve(process.cwd(), 'frontend/src/components/player/CricketVirtualTokenBetting.tsx'), 'utf8');
const ownerUi = await readFile(resolve(process.cwd(), 'frontend/src/components/owner/ExchangeControlPanel.tsx'), 'utf8');
const ownerPage = await readFile(resolve(process.cwd(), 'frontend/src/pages/OwnerDashboard.tsx'), 'utf8');

test('player order identity comes from verified JWT and all wallet mutations use RPCs', () => {
  const placement = route.slice(route.indexOf("exchangeRouter.post('/markets/:marketId/orders'"), route.indexOf("exchangeRouter.delete('/orders/:orderId'"));
  assert.ok(placement.includes('requireRole(UserRole.PLAYER)'));
  assert.ok(placement.includes('p_user_id: req.user!.id'));
  assert.ok(!placement.includes('req.body?.userId'));
  assert.ok(placement.includes('rpc/exchange_place_order'));
  const cancellation = route.slice(route.indexOf("exchangeRouter.delete('/orders/:orderId'"), route.indexOf("exchangeRouter.patch('/markets/:marketId/status'"));
  assert.ok(cancellation.includes('p_actor_user_id: req.user!.id'));
  assert.ok(cancellation.includes('rpc/exchange_cancel_order'));
});

test('market controls, settlement and liquidity-provider approvals are Owner-only', () => {
  for (const routeStart of [
    "exchangeRouter.patch('/markets/:marketId/status'",
    "exchangeRouter.post('/markets/:marketId/settle'",
    "exchangeRouter.get('/providers'",
    "exchangeRouter.post('/providers'",
    "exchangeRouter.put('/providers/:userId/markets/:marketId'",
  ]) {
    const index = route.indexOf(routeStart);
    assert.notEqual(index, -1, `missing ${routeStart}`);
    assert.ok(route.slice(index, index + 220).includes('requireRole(UserRole.OWNER)'));
  }
});

test('order-book and replay endpoints expose market state and durable sequence cursors', () => {
  assert.ok(route.includes("exchangeRouter.get('/markets/:marketId/book'"));
  assert.ok(route.includes("exchangeRouter.get('/markets/:marketId/events'"));
  assert.ok(route.includes('afterSequence'));
  assert.ok(route.includes('exchange_events?select=sequence,event_type,payload,created_at'));
});

test('WebSocket market subscriptions are scoped and score-derived fair odds are published separately', () => {
  assert.ok(websocket.includes("message?.type === 'exchange:subscribe'"));
  assert.ok(websocket.includes('socket.subscribedMarketId === marketId'));
  assert.ok(websocket.includes('export function broadcastExchangeEvent'));
  assert.ok(cricket.includes('rpc/exchange_update_fair_odds'));
  assert.ok(cricket.includes('rpc/exchange_configure_market'));
  assert.ok(cricket.includes('rpc/exchange_settle_market'));
  assert.ok(cricket.includes('MATCH_ODDS_USE_HYBRID_EXCHANGE_ENGINE'));
  assert.ok(cricket.includes('fairOddsA:generated.backA'));
  assert.ok(cricket.includes('scoreSnapshot:snapshot'));
});

test('Cricket player Match Odds use the exchange book, matched fills, and unmatched cancellation', () => {
  assert.ok(playerUi.includes('/exchange/markets?sport=CRICKET&eventId='));
  assert.ok(playerUi.includes("type:'exchange:subscribe'"));
  assert.ok(playerUi.includes("'/exchange/orders/'"));
  assert.ok(playerUi.includes('Cancel unmatched'));
  assert.ok(playerUi.includes('matched_odds'));
  assert.ok(cricket.includes('MATCH_ODDS_USE_HYBRID_EXCHANGE_ENGINE'));
});

test('Owner dashboard exposes provider approval, market limits, and market monitoring', () => {
  assert.ok(ownerPage.includes('<ExchangeControlPanel users={users} />'));
  assert.ok(ownerUi.includes('/exchange/providers'));
  assert.ok(ownerUi.includes('/markets/'));
  assert.ok(ownerUi.includes('Save / Approve Provider'));
  assert.ok(ownerUi.includes('Save Market Limit'));
});

test('exchange routes are mounted without changing the existing cricket route prefix', () => {
  assert.ok(server.includes("app.use('/api/cricket', cricketRouter)"));
  assert.ok(server.includes("app.use('/api/exchange', exchangeRouter)"));
});
