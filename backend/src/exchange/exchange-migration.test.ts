import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261221090000_hybrid_exchange_engine.sql'), 'utf8');
const liquidityMigration = await readFile(resolve(process.cwd(), 'supabase/migrations/20270101110000_cricket_exchange_provider_liquidity_reservations.sql'), 'utf8');
const autoProviderMigration = await readFile(resolve(process.cwd(), 'supabase/migrations/20270101120000_cricket_exchange_auto_provider_reservation.sql'), 'utf8');
const playerCollateralMigration = await readFile(resolve(process.cwd(), 'supabase/migrations/20270101130000_cricket_exchange_player_collateral_reservations.sql'), 'utf8');

test('exchange stores integer paise and tracks matched fills with balanced SQL functions', () => {
  assert.ok(migration.includes('remaining_reserve numeric(30,0)'));
  assert.ok(migration.includes('matched_stake numeric(30,0)'));
  assert.ok(migration.includes('lay_liability numeric(30,0)'));
  assert.ok(migration.includes('v_stake_paise:=round(p_stake*100,0)'));
  assert.ok(migration.includes('v_amount numeric(30,0)'));
  assert.ok(migration.includes('v_lay_liability:=ceil(v_fill*(v_execution_odds-1))'));
  assert.ok(migration.includes('EXCHANGE_STAKE_TOO_SMALL_FOR_LAY_ODDS'));
  assert.ok(migration.includes('DEFAULT 10000000'));
  assert.ok(migration.includes('DEFAULT 50000000'));
  assert.ok(migration.includes('UNIQUE (user_id,idempotency_key)'));
  assert.ok(migration.includes('exchange_orders_book_idx'));
  assert.ok(migration.includes('exchange_events_market_cursor_idx'));
  assert.ok(migration.includes('matched_stake=matched_stake+v_fill'));
  assert.equal(migration.split('AS $$').length-1,migration.split('END $$;').length-1,'SQL function dollar quotes must be balanced');
});

test('all exchange tables enable RLS and deny direct public access', () => {
  for (const table of ['exchange_markets','exchange_liquidity_providers','exchange_provider_limits','exchange_orders','exchange_matches','exchange_events','exchange_settlements','exchange_audit_logs']) {
    assert.ok(migration.includes(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`), `RLS missing for ${table}`);
  }
  assert.ok(migration.includes('FROM PUBLIC,anon,authenticated'));
  assert.ok(migration.includes('TO service_role'));
  assert.ok(migration.includes('REVOKE ALL ON FUNCTION public.exchange_place_order'));
  assert.ok(migration.includes('REVOKE ALL ON FUNCTION public.exchange_settle_market'));
  assert.ok(migration.includes('REVOKE ALL ON FUNCTION public.exchange_upsert_provider'));
  assert.ok(migration.includes('GRANT SELECT,INSERT ON public.exchange_events'));
});

test('order matching is serialized and uses incoming-side price priority with FIFO', () => {
  assert.ok(migration.includes("pg_advisory_xact_lock(hashtextextended('EXCHANGE_ORDER:'||p_user_id||':'||p_idempotency_key,0))"));
  assert.ok(migration.includes('FROM public.exchange_markets WHERE id=p_market_id FOR UPDATE'));
  assert.ok(migration.includes('AND user_id<>p_user_id'));
  assert.ok(migration.includes("CASE WHEN p_side='BACK' THEN odds END DESC"));
  assert.ok(migration.includes("CASE WHEN p_side='LAY' THEN odds END ASC"));
  assert.ok(migration.includes('sequence ASC'));
  assert.ok(migration.includes('IF p_odds>v_resting.odds THEN CONTINUE'));
  assert.ok(migration.includes('IF v_resting.odds>p_odds THEN CONTINUE'));
  assert.ok(migration.includes('remaining_stake=remaining_stake-v_fill'));
  assert.ok(migration.includes('paise rounding would leave its remainder under-reserved'));
});

test('Main Wallet and shared escrow transfers use integer paise atomically', () => {
  assert.ok(migration.includes("wallet_type='PLAYER'"));
  assert.ok(migration.includes("id='wallet-system-escrow'"));
  assert.ok(migration.includes('public.execute_wallet_transfer('));
  assert.ok(migration.includes("'EXCHANGE_LOCK_'||v_incoming.id::text"));
  assert.ok(migration.includes("'EXCHANGE_PRICE_IMPROVEMENT_'||v_match_id::text"));
  assert.ok(migration.includes("IF FOUND AND v_provider.status='APPROVED'"));
  assert.ok(migration.includes('EXCHANGE_PROVIDER_MARKET_NOT_ENABLED'));
  assert.ok(migration.includes('EXCHANGE_PROVIDER_LIABILITY_LIMIT_EXCEEDED'));
  assert.ok(migration.includes('IF v_stake_paise>v_limit_order THEN RAISE EXCEPTION'));
  assert.ok(migration.includes('SUM(CASE WHEN lay_user_id=p_user_id THEN lay_liability ELSE stake END)'));
  assert.ok(!migration.includes('IF p_stake>v_limit_order THEN RAISE EXCEPTION'));
  assert.ok(migration.includes('EXCHANGE_PROVIDER_MAIN_WALLET_REQUIRED'));
});

test('cancel, void, and settlement return unmatched reserves and pay matched counterparties once', () => {
  for (const key of ['EXCHANGE_CANCEL_','EXCHANGE_SETTLE_UNMATCHED_','EXCHANGE_PAYOUT_BACK_','EXCHANGE_PAYOUT_LAY_','EXCHANGE_VOID_BACK_','EXCHANGE_VOID_LAY_','EXCHANGE_SETTLEMENT_IDEMPOTENCY_CONFLICT']) assert.ok(migration.includes(key));
  assert.ok(migration.includes('WHERE market_id=p_market_id;'));
  assert.ok(migration.includes('WHERE idempotency_key=p_idempotency_key;'));
  assert.ok(migration.includes("status='SETTLED'"));
  assert.ok(migration.includes("status='VOID'"));
});

test('fair odds are separate from executable prices and stale or terminal matches fail closed', () => {
  for (const key of ['fair_probability_a','fair_odds_a','fair_odds_b','score_snapshot jsonb',"event_status text NOT NULL DEFAULT 'SCHEDULED'",'exchange_update_fair_odds','MARKET_SUSPENDED_STALE_SCORE','MARKET_SUSPENDED_EVENT_CLOSED','EXCHANGE_SCORE_FEED_STALE','EXCHANGE_EVENT_CLOSED',"interval '20 seconds'",'exchange_configure_market']) assert.ok(migration.includes(key));
});

test('provider approval and per-market risk-limit changes are audited', () => {
  for (const key of ['exchange_upsert_provider','exchange_upsert_provider_limit','LIQUIDITY_PROVIDER_UPDATED','LIQUIDITY_PROVIDER_MARKET_LIMIT_UPDATED','MARKET_CONFIGURED']) assert.ok(migration.includes(key));
});


test('Cricket API provider collateral is reserved atomically from existing approved BigDaddy wallets', () => {
  for (const key of [
    'cricket_exchange_liquidity_reservations',
    'cricket_exchange_liquidity_movements',
    "v_provider.status<>'APPROVED'",
    "v_market.sport<>'CRICKET'",
    'exchange_provider_limits',
    'v_reserved+p_amount_paise>v_max_liability',
    'p_order_stake_paise>v_max_order',
    'order_stake_paise IS DISTINCT FROM p_order_stake_paise',
    "wallet_type='PLAYER'",
    "id='wallet-system-escrow'",
    'public.execute_wallet_transfer(',
    'CRICKET_LIQUIDITY_IDEMPOTENCY_CONFLICT',
    'CRICKET_LIQUIDITY_INSUFFICIENT_PROVIDER_FUNDS',
    'CRICKET_LIQUIDITY_LIMIT_EXCEEDED',
    'pg_advisory_xact_lock',
    'FOR UPDATE',
    'cricket_exchange_release_provider_liquidity',
    'CRICKET_LIQUIDITY_RELEASE_IDEMPOTENCY_CONFLICT',
    'CRICKET_LIQUIDITY_RELEASE_EXCEEDS_RESERVE',
    'GRANT EXECUTE ON FUNCTION public.cricket_exchange_reserve_provider_liquidity(text,text,numeric,numeric,text) TO service_role',
    'ENABLE ROW LEVEL SECURITY',
    'FROM PUBLIC,anon,authenticated',
    'TO service_role',
  ]) assert.ok(liquidityMigration.includes(key), `missing provider liquidity safety contract: ${key}`);
  assert.ok(!liquidityMigration.includes('CREATE TABLE IF NOT EXISTS public.cricket_provider_wallets'));
  assert.ok(!liquidityMigration.includes('CREATE TABLE IF NOT EXISTS public.cricket_exchange_wallets'));
});


test('Cricket API can reserve from an eligible approved provider without receiving provider wallet identities', () => {
  for (const key of [
    'cricket_exchange_reserve_any_provider_liquidity',
    'Serialize the reservation key globally',
    "CRICKET_LIQUIDITY_RESERVATION_KEY:'||p_reservation_key",
    'Resolve retries before filtering on remaining capacity',
    'WHERE reservation_key=p_reservation_key',
    'v_existing_provider',
    "p.status='APPROVED'",
    'exchange_provider_limits',
    "w.wallet_type='PLAYER'",
    'w.balance>=p_amount_paise',
    'cricket_exchange_liquidity_reservations',
    'public.cricket_exchange_reserve_provider_liquidity(',
    "jsonb_build_object('providerUserId',v_candidate.user_id)",
    'EXCEPTION WHEN OTHERS',
    'REVOKE ALL ON FUNCTION public.cricket_exchange_reserve_any_provider_liquidity',
    'TO service_role',
  ]) assert.ok(autoProviderMigration.includes(key), 'missing automatic provider reservation guard: ' + key);
  assert.ok(!autoProviderMigration.includes('CREATE TABLE'));
});


test('player Main Wallet reserve and release are atomic, idempotent and service-only', () => {
  for (const key of [
    'cricket_exchange_player_reservations',
    'cricket_exchange_player_movements',
    'cricket_exchange_reserve_player_order',
    'cricket_exchange_release_player_order',
    'public.execute_wallet_transfer(',
    "'BET_ESCROW_LOCK'",
    "'BET_ESCROW_REFUND'",
    'CRICKET_PLAYER_RESERVATION_IDEMPOTENCY_CONFLICT',
    'CRICKET_PLAYER_RELEASE_IDEMPOTENCY_CONFLICT',
    "wallet_type='PLAYER'",
    "id='wallet-system-escrow'",
    'REVOKE ALL ON FUNCTION public.cricket_exchange_reserve_player_order',
    'REVOKE ALL ON FUNCTION public.cricket_exchange_release_player_order',
    'TO service_role',
  ]) assert.ok(playerCollateralMigration.includes(key), 'missing player collateral guard: ' + key);
  assert.ok(playerCollateralMigration.includes('ENABLE ROW LEVEL SECURITY'));
});
