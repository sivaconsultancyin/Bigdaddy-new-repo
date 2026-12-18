import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migration = await readFile(
  resolve(process.cwd(), 'supabase/migrations/20261218130000_cricket_net_exposure_engine.sql'),
  'utf8',
);

type Bet = { selection: 'A' | 'B'; side: 'BACK' | 'LAY'; stake: number; odds: number };

function outcomeProfit(bets: Bet[], outcome: 'A' | 'B'): number {
  return Number(bets.reduce((sum, bet) => {
    const liability = Math.round(bet.stake * (bet.odds - 1) * 100) / 100;
    const selectedWins = bet.selection === outcome;
    const profit = bet.side === 'BACK'
      ? (selectedWins ? liability : -bet.stake)
      : (selectedWins ? -liability : bet.stake);
    return sum + profit;
  }, 0).toFixed(2));
}

function requiredReserve(bets: Bet[]): number {
  return Math.max(0, -Math.min(outcomeProfit(bets, 'A'), outcomeProfit(bets, 'B')));
}

test('net exposure offsets opposing Back and Lay positions in one market', () => {
  const portfolio: Bet[] = [
    { selection: 'A', side: 'BACK', stake: 2000, odds: 1.23 },
    { selection: 'A', side: 'LAY', stake: 1200, odds: 1.15 },
    { selection: 'A', side: 'LAY', stake: 1000, odds: 1.15 },
  ];
  assert.equal(outcomeProfit(portfolio, 'A'), 130);
  assert.equal(outcomeProfit(portfolio, 'B'), 200);
  assert.equal(requiredReserve(portfolio), 0);
});

test('unhedged Back and Lay bets reserve only their worst-case loss', () => {
  assert.equal(requiredReserve([{ selection: 'A', side: 'BACK', stake: 2000, odds: 1.23 }]), 2000);
  assert.equal(requiredReserve([{ selection: 'A', side: 'LAY', stake: 1200, odds: 1.15 }]), 180);
});

test('database placement is idempotent, market-scoped, and serialized', () => {
  assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS public.cricket_bet_exposure'));
  assert.ok(migration.includes('PRIMARY KEY (user_id, match_id, market_type)'));
  assert.ok(migration.includes("current_setting('app.cricket_market_type',TRUE)"));
  assert.ok(migration.includes("PERFORM pg_advisory_xact_lock(hashtextextended('CRICKET_BET:'||p_idempotency_key,0))"));
  assert.ok(migration.includes('GREATEST(0,round(-LEAST(v_pl_a,v_pl_b),2))'));
  const adapter = migration.slice(migration.indexOf('-- Market-aware adapter'), migration.indexOf('-- Aggregate settlement'));
  assert.ok(adapter.indexOf("hashtextextended('CRICKET_BET:'||p_idempotency_key,0)") <
    adapter.indexOf('FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE'));
  assert.ok(adapter.indexOf('FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE') <
    adapter.indexOf('FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE'));
});

test('rollout preserves legacy open bets and protects the shared escrow', () => {
  assert.ok(migration.includes('LOCK TABLE public.cricket_matches IN EXCLUSIVE MODE'));
  assert.ok(migration.includes('LOCK TABLE public.cricket_betting_markets IN EXCLUSIVE MODE'));
  assert.ok(migration.includes('LOCK TABLE public.cricket_virtual_bets IN EXCLUSIVE MODE'));
  assert.ok(migration.includes('CRICKET_ESCROW_RECONCILIATION_BLOCKED_BY_OTHER_OPEN_OBLIGATIONS'));
  assert.ok(migration.includes('CRICKET_NET_EXPOSURE_ENGINE_REQUIRED'));
  assert.ok(migration.includes('CRICKET_NET_EXPOSURE_SETTLEMENT_REQUIRED'));
  assert.ok(migration.includes("set_config('app.cricket_net_exposure','enabled',TRUE)"));
  assert.ok(migration.includes("set_config('app.cricket_net_settlement','enabled',TRUE)"));
  assert.ok(migration.includes('BET_ESCROW_RECONCILIATION'));
  assert.ok(migration.includes('ENABLE ROW LEVEL SECURITY'));
  assert.ok(migration.includes('ORDER BY w.id FOR UPDATE'));
  assert.ok(migration.includes('CRICKET_PORTFOLIO_VOID_'));
  assert.ok(migration.includes('CRICKET_NET_REBASE_RELEASE_'));
  assert.ok(migration.includes("'new_net_exposure'"));
  assert.ok(migration.includes('DO UPDATE SET reserved_amount=EXCLUDED.reserved_amount'));
});

test('settlement pays or collects portfolio net P/L and protects against under-reservation', () => {
  assert.ok(migration.includes('CRICKET_EXPOSURE_RESERVE_SHORTFALL'));
  assert.ok(migration.includes("'CRICKET_PORTFOLIO_PROFIT_'"));
  assert.ok(migration.includes("'CRICKET_PORTFOLIO_LOSS_'"));
  assert.ok(migration.includes("SELECT public.cricket_settle_virtual_token_bets(p_match_id,'MATCH_ODDS',p_outcome,p_actor_id)"));
  assert.ok(migration.includes("status='REFUNDED'"));
  assert.ok(migration.includes("status='WON'"));
  assert.ok(migration.includes("status='LOST'"));
  assert.ok(migration.includes("settlementMode','NET_EXPOSURE'"));
});
