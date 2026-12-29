import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migrationPath = resolve(process.cwd(), 'supabase/migrations/20261210100000_admin_client_game_activity.sql');
const migration = await readFile(migrationPath, 'utf8');

test('client game activity is restricted to the authenticated Admin direct Player relationship', () => {
  assert.match(migration, /parent_id\s*=\s*p_admin_id/i);
  assert.match(migration, /role\s*=\s*'PLAYER'/i);
  assert.match(migration, /CLIENT_NOT_MANAGED_BY_ADMIN/i);
});

test('game activity aggregates durable games and Aviator from persisted bet records', () => {
  assert.match(migration, /FROM public\.aviator_bets/i);
  assert.match(migration, /FROM public\.game_bets/i);
  assert.match(migration, /INNER JOIN public\.games/i);
  assert.match(migration, /INNER JOIN public\.game_rounds/i);
  assert.match(migration, /status IN \('WON', 'LOST'\)/i);
  assert.match(migration, /settled_at IS NOT NULL/i);
});

test('cancelled bets are excluded from totals and recent history is bounded', () => {
  assert.match(migration, /LIMIT 50/i);
  assert.match(migration, /'recentBets'/i);
  assert.match(migration, /'totalWins'/i);
  assert.match(migration, /'totalLosses'/i);
  assert.match(migration, /'netProfitLoss'/i);
});

test('reporting RPC is read-only and only executable by service_role', () => {
  assert.match(migration, /SECURITY DEFINER/i);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.get_admin_client_game_activity/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.get_admin_client_game_activity\(TEXT, TEXT\) TO service_role/i);
  assert.doesNotMatch(migration, /UPDATE public\.wallets|INSERT INTO public\.wallet_transactions|INSERT INTO public\.ledger_entries/i);
});
