import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migration = await readFile(
  resolve(process.cwd(), 'supabase/migrations/20261221090000_hybrid_exchange_engine.sql'),
  'utf8',
);

test('exchange tables use paise precision, matched-fill accounting, and durable event cursors', () => {
  assert.ok(migration.includes('remaining_reserve numeric(30,2)'));
  assert.ok(migration.includes('matched_stake numeric(30,2)'));
  assert.ok(migration.includes('lay_liability numeric(30,2)'));
  assert.ok(migration.includes('UNIQUE (user_id,idempotency_key)'));
  assert.ok(migration.includes('exchange_orders_book_idx'));
  assert.ok(migration.includes('exchange_events_market_cursor_idx'));
  assert.ok(migration.includes('sequence bigint NOT NULL DEFAULT 0'));
  assert.ok(migration.includes("event_status text NOT NULL DEFAULT 'SCHEDULED'"));
  assert.ok(migration.includes('matched_stake=matched_stake+v_fill'));
  assert.equal(migration.split('AS $$').length-1,migration.split('END $$;').length-1,'SQL function dollar quotes must be balanced');
});

test('all exposed exchange tables enable RLS and deny direct public access', () => {
  for (const table of [
    'exchange_markets','exchange_liquidity_providers','exchange_provider_limits','exchange_orders',
    'exchange_matches','exchange_events','exchange_settlements','exchange_audit_logs',
  ]) {
    assert.ok(migration.includes(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`), `RLS missing for ${table}`);
  }
  assert.ok(migration.includes('FROM PUBLIC,anon,authenticated'));
  assert.ok(migration.includes('TO service_role'));
  assert.ok(migration.includes('REVOKE ALL ON FUNCTION public.exchange_place_order'));
  assert.ok(migration.includes('REVOKE ALL ON FUNCTION public.exchange_settle_market'));
  assert.ok(migration.includes('REVOKE ALL ON FUNCTION public.exchange_upsert_provider'));
  assert.ok(migration.includes('GRANT SELECT,INSERT ON public.exchange_events'));
});

test('order matching is serialized, price-time prioritized, and prevents self matching', () => {
  assert.ok(migration.includes("pg_advisory_xact_lock(hashtextextended('EXCHANGE_ORDER:'||p_user_id||':'||p_idempotency_key,0))"));
  assert.ok(migration.includes('FROM public.exchange_markets WHERE id=p_market_id FOR UPDATE'));
  assert.ok(migration.includes('AND user_id<>p_user_id'));
  assert.ok(migration.includes("CASE WHEN p_side='BACK' THEN odds END ASC"));
  assert.ok(migration.includes("CASE WHEN p_side='LAY' THEN odds END DESC"));
  assert.ok(migration.includes('sequence ASC'));
  assert.ok(migration.includes('IF p_odds>v_resting.odds THEN CONTINUE'));
  assert.ok(migration.includes('IF v_resting.odds>p_odds THEN CONTINUE'));
  assert.ok(migration.includes('remaining_stake=remaining_stake-v_fill'));
  assert.ok(migration.includes('paise rounding would leave its remainder under-reserved'));
});

test('player and approved-provider reserves use the existing Main Wallet and shared escrow atomically', () => {
  assert.ok(migration.includes("wallet_type='PLAYER'"));
  assert.ok(migration.includes("id='wallet-system-escrow'"));
  assert.ok(migration.includes('public.execute_wallet_transfer('));
  assert.ok(migration.includes("'EXCHANGE_LOCK_'||v_incoming.id::text"));
  assert.ok(migration.includes("'EXCHANGE_PRICE_IMPROVEMENT_'||v_match_id::text"));
  assert.ok(migration.includes("IF FOUND AND v_provider.status='APPROVED'"));
  assert.ok(migration.includes('EXCHANGE_PROVIDER_MARKET_NOT_ENABLED'));
  assert.ok(migration.includes('EXCHANGE_PROVIDER_LIABILITY_LIMIT_EXCEEDED'));
  assert.ok(migration.includes('EXCHANGE_PROVIDER_MAIN_WALLET_REQUIRED'));
});

test('cancel, void, and settlement return unmatched reserves and pay matched counterparties once', () => {
  assert.ok(migration.includes('EXCHANGE_CANCEL_'));
  assert.ok(migration.includes('EXCHANGE_SETTLE_UNMATCHED_'));
  assert.ok(migration.includes('EXCHANGE_PAYOUT_BACK_'));
  assert.ok(migration.includes('EXCHANGE_PAYOUT_LAY_'));
  assert.ok(migration.includes('EXCHANGE_VOID_BACK_'));
  assert.ok(migration.includes('EXCHANGE_VOID_LAY_'));
  assert.ok(migration.includes('EXCHANGE_SETTLEMENT_IDEMPOTENCY_CONFLICT'));
  assert.ok(migration.includes("status='SETTLED'"));
  assert.ok(migration.includes("status='VOID'"));
});

test('score-derived fair odds remain separate from executable prices and stale feeds fail closed', () => {
  assert.ok(migration.includes('fair_probability_a'));
  assert.ok(migration.includes('fair_odds_a'));
  assert.ok(migration.includes('fair_odds_b'));
  assert.ok(migration.includes('score_snapshot jsonb'));
  assert.ok(migration.includes('exchange_update_fair_odds'));
  assert.ok(migration.includes('MARKET_SUSPENDED_STALE_SCORE'));
  assert.ok(migration.includes('MARKET_SUSPENDED_EVENT_CLOSED'));
  assert.ok(migration.includes('EXCHANGE_EVENT_CLOSED'));
  assert.ok(migration.includes('EXCHANGE_SCORE_FEED_STALE'));
  assert.ok(migration.includes('interval \'20 seconds\''));
  assert.ok(migration.includes('exchange_configure_market'));
  assert.ok(migration.includes("event_status IN ('LIVE','INNINGS_BREAK')"));
});

test('provider approval and per-market risk-limit changes are audited in the database', () => {
  assert.ok(migration.includes('exchange_upsert_provider'));
  assert.ok(migration.includes('exchange_upsert_provider_limit'));
  assert.ok(migration.includes('LIQUIDITY_PROVIDER_UPDATED'));
  assert.ok(migration.includes('LIQUIDITY_PROVIDER_MARKET_LIMIT_UPDATED'));
  assert.ok(migration.includes('MARKET_CONFIGURED'));
});
