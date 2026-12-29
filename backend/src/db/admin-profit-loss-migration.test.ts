import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migrationPath = resolve(process.cwd(), 'supabase/migrations/20261210110000_admin_profit_loss.sql');
const migration = await readFile(migrationPath, 'utf8');

test('Admin P/L report is restricted to a valid Admin and direct Player clients', () => {
  assert.match(migration, /id\s*=\s*p_admin_id\s+AND\s+role\s*=\s*'ADMIN'/i);
  assert.match(migration, /parent_id\s*=\s*p_admin_id/i);
  assert.match(migration, /role\s*=\s*'PLAYER'/i);
});

test('Admin and client P/L uses settled stake minus payout from persisted game bets', () => {
  assert.match(migration, /FROM public\.aviator_bets/i);
  assert.match(migration, /FROM public\.game_bets/i);
  assert.match(migration, /status IN \('WON', 'LOST'\)/i);
  assert.match(migration, /settled_at IS NOT NULL/i);
  assert.match(migration, /totals\.total_bets - totals\.total_payout/i);
  assert.match(migration, /total_bets - total_payout/i);
});

test('report includes overall and client-wise figures without mutating financial records', () => {
  assert.match(migration, /'summary'/i);
  assert.match(migration, /'clients'/i);
  assert.match(migration, /'adminProfitLoss'/i);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.get_admin_profit_loss/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.get_admin_profit_loss\(TEXT\) TO service_role/i);
  assert.doesNotMatch(migration, /UPDATE public\.wallets|INSERT INTO public\.wallet_transactions|INSERT INTO public\.ledger_entries/i);
});
