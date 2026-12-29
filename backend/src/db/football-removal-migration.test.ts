import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261229140000_remove_football_game.sql'), 'utf8');
const server = await readFile(resolve(process.cwd(), 'server.ts'), 'utf8');
const app = await readFile(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
const exchange = await readFile(resolve(process.cwd(), 'backend/src/exchange/exchange.routes.ts'), 'utf8');

test('Removed sport is absent from application routes and player/admin UI', () => {
  assert.doesNotMatch(server, /footballRouter|\/api\/football/);
  assert.doesNotMatch(app, /FootballLiveScores|FootballAdminPanel|FOOTBALL_ADMIN|activeTab === 'football'/);
  assert.match(exchange, /sport !== 'CRICKET'/);
});

test('cleanup void-refunds open stakes and removes Football-only data', () => {
  assert.ok(migration.includes("football_settle_bets(v_match.id, 'VOID', NULL)"));
  assert.ok(migration.includes("FOOTBALL_CLEANUP_CANNOT_REFUND_OPEN_BETS"));
  assert.ok(migration.includes("EXISTS (SELECT 1 FROM public.football_bets WHERE status = 'OPEN')"));
  assert.ok(migration.includes('public.exchange_settle_market('));
  assert.ok(migration.includes("WHERE sport = 'FOOTBALL'"));
  assert.ok(migration.includes('DROP TABLE IF EXISTS public.football_bets'));
  assert.ok(migration.includes('DROP TABLE IF EXISTS public.football_betting_markets'));
  assert.ok(migration.includes('DROP TABLE IF EXISTS public.football_matches'));
  assert.ok(migration.includes("SET role = 'DISABLED'"));
});

test('wallet ledger and financial audit history are preserved', () => {
  assert.ok(migration.includes('public.exchange_settlements'));
  assert.ok(migration.includes('public.exchange_audit_logs'));
  assert.doesNotMatch(migration, /DELETE FROM public\.(wallet_transactions|ledger_entries|audit_logs)/i);
  assert.doesNotMatch(migration, /TRUNCATE\s+(TABLE\s+)?public\.(wallet_transactions|ledger_entries|audit_logs)/i);
});
