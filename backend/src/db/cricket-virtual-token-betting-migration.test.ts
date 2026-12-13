import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261213190000_cricket_virtual_token_betting.sql'), 'utf8');
const routes = await readFile(resolve(process.cwd(), 'backend/src/cricket/cricket.routes.ts'), 'utf8');

test('virtual token tables are isolated from the cash wallet', () => {
  assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS public.cricket_token_accounts'));
  assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS public.cricket_token_ledger'));
  assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS public.cricket_virtual_bets'));
  assert.ok(!/wallet_accounts|wallet_transactions|wallet_balance/i.test(migration));
});

test('bet placement uses row locks and records the stake and odds snapshot', () => {
  assert.ok(migration.includes('FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE'));
  assert.ok(migration.includes('FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE'));
  assert.ok(migration.includes('FROM public.cricket_token_accounts WHERE user_id=p_user_id FOR UPDATE'));
  assert.ok(migration.includes('potential_return,idempotency_key'));
  assert.ok(migration.includes("'BET_STAKE',-p_stake"));
});

test('settlement handles wins, losses and void refunds', () => {
  for (const status of ["status='OPEN'", "status='WON'", "status='LOST'", "status='REFUNDED'"]) {
    assert.ok(migration.includes(status));
  }
  assert.ok(migration.includes("'BET_REFUND',payout"));
  assert.ok(migration.includes("p_outcome NOT IN ('A','B','VOID')"));
});

test('virtual token RPCs are restricted to service role', () => {
  for (const name of ['cricket_issue_virtual_tokens', 'cricket_set_betting_market', 'cricket_place_virtual_token_bet', 'cricket_settle_virtual_token_bets']) {
    assert.ok(migration.includes('GRANT EXECUTE ON FUNCTION public.' + name));
  }
  assert.ok(migration.includes('TO service_role'));
  assert.ok(migration.includes('ENABLE ROW LEVEL SECURITY'));
});

test('HTTP routes enforce owner-only token issuance, market controls and settlement', () => {
  assert.ok(routes.includes("'/virtual-tokens/issue', authenticateJWT, requireRole(UserRole.OWNER)"));
  assert.ok(routes.includes("'/matches/:matchId/market', authenticateJWT, requireRole(UserRole.OWNER)"));
  assert.ok(routes.includes("'/matches/:matchId/settle', authenticateJWT, requireRole(UserRole.OWNER)"));
  assert.ok(routes.includes('PLAYER_ONLY_VIRTUAL_TOKEN_BETTING'));
});
