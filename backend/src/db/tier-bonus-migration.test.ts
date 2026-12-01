import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const migrationPath = path.resolve('supabase/migrations/20261201150000_tier_weekend_bonus_pool.sql');
const sql = fs.readFileSync(migrationPath, 'utf8');

test('Tier bonus migration defines the agreed lifetime deposit thresholds and bonuses', () => {
  for (const threshold of ['0','5000','10000','20000','40000','80000','160000','320000','640000','1280000','2000000']) {
    assert.match(sql, new RegExp('\\b' + threshold + '\\b'));
  }
  for (const bonus of ['50','100','200','300','500','750','1000','1500','2000','3000']) {
    assert.match(sql, new RegExp('\\b' + bonus + '\\b'));
  }
  assert.match(sql, /requester_role='PLAYER' AND status='APPROVED'/);
});

test('Tier bonus payouts are weekly unique, Owner-only, and protected against insufficient funds', () => {
  assert.match(sql, /UNIQUE \(payout_week, player_user_id\)/);
  assert.match(sql, /WHERE id=p_owner_id AND role='OWNER'/);
  assert.match(sql, /INSUFFICIENT_TIER_BONUS_POOL/);
  assert.match(sql, /TIER_WEEKEND_BONUS:/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
});

test('Tier bonus funding and distribution write wallet transactions and double-entry ledger rows', () => {
  assert.match(sql, /TIER_BONUS_POOL_ALLOCATION/);
  assert.match(sql, /TIER_WEEKEND_BONUS/);
  assert.match(sql, /INSERT INTO public\.wallet_transactions/);
  assert.match(sql, /INSERT INTO public\.ledger_entries/);
  assert.match(sql, /wallet-system-tier-bonus-pool/);
});

test('Tier bonus pool preview excludes players already paid in the current IST week', () => {
  assert.match(sql, /v_week DATE := date_trunc\('week', timezone\('Asia\/Kolkata',NOW\(\)\)\)::date/);
  assert.match(sql, /d\.payout_week=v_week AND d\.player_user_id=tiered\.id/);
});


test('Sunday distribution includes all eligible players and reports the correct player total', () => {
  assert.match(sql, /COALESCE\(SUM\(player_count\) FILTER \(WHERE tier>=1\),0\)::INTEGER/);
  assert.match(sql, /EXTRACT\(ISODOW FROM timezone\('Asia\/Kolkata',NOW\(\)\)\)=7/);
  assert.match(sql, /TIER_BONUS_PAYOUT_SUNDAY_ONLY/);
  assert.match(sql, /'isPayoutDay'/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.tier_bonus_weekly_payouts/);
  assert.match(sql, /'payoutCompleted',v_payout_completed/);
  assert.match(sql, /INSERT INTO public\.tier_bonus_weekly_payouts/);
});

test('Weekly tier payout is based on each player current lifetime deposit tier, not registration weekday', () => {
  assert.match(sql, /FROM public\.users u[\s\S]*?LEFT JOIN public\.token_requests tr ON tr\.requester_id=u\.id/);
  assert.match(sql, /tr\.requester_role='PLAYER' AND tr\.status='APPROVED'/);
  assert.doesNotMatch(sql, /date_part\('dow',[^)]*created_at/i);
  assert.match(sql, /UNIQUE \(payout_week, player_user_id\)/);
});


test('Registration starts at Tier 1 without bonus; first successful deposit moves to paid Tier 2', () => {
  assert.match(sql, /v_tier INTEGER := 1/);
  assert.match(sql, /ARRAY\[0,5000,10000,20000,40000,80000,160000,320000,640000,1280000,2000000\]/);
  assert.match(sql, /ARRAY\[0,50,100,200,300,500,750,1000,1500,2000,3000\]/);
  assert.match(sql, /CHECK \(tier BETWEEN 2 AND 11\)/);
  assert.match(sql, /WHEN 2 THEN 50 WHEN 3 THEN 100/);
});


test('Registered players remain visible in Tier 1 without deposit but are not bonus eligible', () => {
  assert.match(sql, /ELSE 1 END AS tier/);
  assert.match(sql, /FILTER \(WHERE tier>=1\)/);
  assert.match(sql, /FILTER \(WHERE tier>=2\)/);
  assert.match(sql, /IF v_tier<2 OR v_bonus=0/);
});
