import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migration = await readFile(
  resolve(process.cwd(), 'supabase/migrations/20261204120000_referrer_referral_bonus.sql'),
  'utf8',
);

test('referring Player receives a separate ₹1,000 bonus after the referred Player qualifies', () => {
  assert.match(migration, /amount NUMERIC\(30,2\) NOT NULL DEFAULT 1000\.00 CHECK \(amount = 1000\.00\)/i);
  assert.match(migration, /referrer_user_id TEXT NOT NULL REFERENCES public\.users/i);
  assert.match(migration, /v_request\.status <> 'APPROVED'/i);
  assert.match(migration, /v_request\.amount < 1000\.00/i);
  assert.match(migration, /referral_welcome_bonuses[\s\S]*?deposit_request_id = v_request\.id/i);
});

test('the referral bonus is credited to the referring Player wallet, never the new Player wallet', () => {
  assert.match(migration, /WHERE id = v_referred_player\.referred_by AND role = 'PLAYER'/i);
  assert.match(migration, /WHERE user_id = v_referrer\.id AND wallet_type = 'PLAYER'/i);
  assert.match(migration, /UPDATE public\.wallets[\s\S]*?balance = balance \+ 1000\.00[\s\S]*?v_referrer_wallet\.id/i);
  assert.match(migration, /'REFERRAL_BONUS:' \|\| v_referred_player\.id/i);
  assert.match(migration, /'REFERRAL_BONUS'/i);
});

test('referrer bonus uses the Referral Pool and records both wallet ledger entries', () => {
  assert.match(migration, /wallet-system-referral-pool/i);
  assert.match(migration, /INSUFFICIENT_REFERRAL_POOL_FOR_REFERRER_BONUS/i);
  assert.match(migration, /INSERT INTO public\.wallet_transactions/i);
  assert.match(migration, /INSERT INTO public\.ledger_entries/i);
  assert.match(migration, /'DEBIT'[\s\S]*?'CREDIT'/i);
});

test('bonus is once per referred Player and both bonuses are atomic', () => {
  assert.match(migration, /referred_player_user_id TEXT PRIMARY KEY/i);
  assert.match(migration, /pg_advisory_xact_lock/i);
  assert.match(migration, /AFTER INSERT ON public\.referral_welcome_bonuses/i);
  assert.match(migration, /trigger_credit_referrer_referral_bonus[\s\S]*?credit_referrer_referral_bonus\(NEW\.deposit_request_id\)/i);
});

test('previously qualified referrals retry after Referral Pool funding', () => {
  assert.match(migration, /process_pending_referrer_referral_bonuses/i);
  assert.match(migration, /referrerBonusesProcessed/i);
  assert.match(migration, /EXIT WHEN v_pool_balance < 2000\.00/i);
  assert.match(migration, /SELECT public\.process_pending_referrer_referral_bonuses\(\)/i);
});
