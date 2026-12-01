import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261201133000_referral_first_deposit_welcome_bonus.sql'), 'utf8');

test('referral welcome bonus is exactly ₹1,000 and only after a successful first deposit of ₹1,000+', () => {
  assert.match(migration, /v_request\.status\s*<>\s*'APPROVED'/i);
  assert.match(migration, /v_request\.amount\s*<\s*1000\.00/i);
  assert.match(migration, /v_player\.referred_by\s+IS\s+NULL/i);
  assert.match(migration, /status='APPROVED'[\s\S]*id<>v_request\.id[\s\S]*created_at\s*<\s*v_request\.created_at/i);
  assert.match(migration, /DEFAULT\s+1000\.00/i);
  assert.match(migration, /registrationBonus',500\.00/i);
  assert.match(migration, /firstDepositBonus',500\.00/i);
});

test('welcome bonus is idempotent per referred player and recorded in wallet ledger', () => {
  assert.match(migration, /player_user_id\s+TEXT\s+PRIMARY\s+KEY/i);
  assert.match(migration, /REFERRAL_WELCOME_BONUS:'\|\|v_player\.id/i);
  assert.match(migration, /INSERT INTO public\.wallet_transactions/i);
  assert.match(migration, /INSERT INTO public\.ledger_entries/i);
  assert.match(migration, /pg_advisory_xact_lock/i);
});

test('welcome bonus status RPC is read-only and never credits a wallet', () => {
  const statusFunction = migration.split('CREATE OR REPLACE FUNCTION public.get_referral_welcome_bonus_status')[1] ?? '';
  assert.match(statusFunction, /RETURNS JSONB[\s\S]*?LANGUAGE plpgsql/i);
  assert.match(statusFunction, /pending',NOT v_credited/i);
  assert.doesNotMatch(statusFunction, /credit_referral_welcome_bonus\s*\(/i);
  assert.doesNotMatch(statusFunction, /UPDATE public\.wallets/i);
  assert.match(statusFunction, /ORDER BY created_at,id[\s\S]*?LIMIT 1/i);
  assert.match(statusFunction, /disqualified'[\s\S]*?first_approved_deposit_amount[\s\S]*?< 1000\.00/i);
});

test('approved deposit is persisted before the welcome bonus RPC is called', async () => {
  const route = await readFile(resolve(process.cwd(), 'backend/src/routes/tokenRequest.routes.ts'), 'utf8');
  assert.match(route, /await postgresStore\.persistTokenRequestAndWait\(result\.request\)[\s\S]*?await postgresStore\.creditReferralWelcomeBonus\(result\.request\.id\)/);
});

test('welcome bonus is funded only by the dedicated Referral Pool wallet', () => {
  assert.match(migration, /wallet-system-referral-pool/i);
  assert.match(migration, /REFERRAL_POOL_WALLET_NOT_FOUND/i);
  assert.match(migration, /INSUFFICIENT_REFERRAL_POOL_FOR_WELCOME_BONUS/i);
  assert.doesNotMatch(migration, /wallet-system-treasury/i);
});

test('pending welcome bonuses are retried when the Owner funds the Referral Pool', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.process_pending_referral_welcome_bonuses\(\)/i);
  assert.match(migration, /PERFORM public\.credit_referral_welcome_bonus\(v_request_id\)/i);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.owner_allocate_referral_pool[\s\S]*?fund_waiting_referral_commissions\(\)[\s\S]*?process_pending_referral_welcome_bonuses\(\)/i);
  assert.match(migration, /\\(earlier\\.created_at,earlier\\.id\\)\\s*<\\s*\\(first_deposit\\.created_at,first_deposit\\.id\\)/i);\n  assert.match(migration, /welcomeBonusesProcessed/i);
  assert.match(migration, /EXIT WHEN v_pool_balance < 1000\.00/i);
});
