import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migrationPath = resolve(process.cwd(), 'supabase/migrations/20261201120000_referral_commission_pool.sql');
const migration = await readFile(migrationPath, 'utf8');

test('referral commission is exactly 2% and idempotent per settled bet', () => {
  assert.match(migration, /v_amount\s*:=\s*round\(p_bet_amount\s*\*\s*0\.02,\s*2\)/i);
  assert.match(migration, /UNIQUE\s*\(source_game,\s*bet_id\)/i);
  assert.match(migration, /ON CONFLICT\s*\(source_game,\s*bet_id\)\s*DO NOTHING/i);
});

test('generic games award commission only for settled WIN or LOSS outcomes', () => {
  assert.match(migration, /IF NEW\.outcome NOT IN \('WON','LOST'\) THEN RETURN NEW; END IF;/i);
  assert.match(migration, /v_bet\.status NOT IN \('WON','LOST'\)/i);
  assert.match(migration, /AFTER INSERT ON public\.game_settlements/i);
});

test('Aviator awards commission only on a PENDING to WIN or LOSS transition', () => {
  assert.match(migration, /OLD\.status='PENDING' AND NEW\.status IN \('WON','LOST'\)/i);
  assert.match(migration, /AFTER UPDATE OF status ON public\.aviator_bets/i);
});

test('Owner payout is explicit, role-checked and does not use a scheduler', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.owner_confirm_referral_payout/i);
  assert.match(migration, /WHERE id=p_owner_id AND role='OWNER'/i);
  assert.match(migration, /transfer_referral_commissions_to_main_wallet\(\)/i);
  assert.doesNotMatch(migration, /pg_cron|cron\.schedule|00:00 IST/i);
});

test('Owner summary includes each Player with a funded commission balance', () => {
  assert.match(migration, /'eligiblePlayers',COALESCE\(/i);
  assert.match(migration, /'playerId',u\.id/i);
  assert.match(migration, /'commissionBalance',a\.balance/i);
  assert.match(migration, /WHERE a\.balance>0/i);
});
