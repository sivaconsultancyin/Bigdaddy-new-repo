import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migration = await readFile(
  resolve(process.cwd(), 'supabase/migrations/20261222200000_cricket_automatic_odds_source.sql'),
  'utf8',
);

test('score-driven pricing persists automatic source, probability and audit snapshot', () => {
  assert.ok(migration.includes("p_market_type NOT IN ('MATCH_ODDS','BOOKMAKER')"));
  assert.ok(migration.includes("v_probability:=NULLIF(p_score_snapshot->>'probabilityA','')::NUMERIC"));
  assert.ok(migration.includes("odds_source='AUTO_MODEL'"));
  assert.ok(migration.includes("pricing_mode='SCORE_DRIVEN'"));
  assert.ok(migration.includes('INSERT INTO public.cricket_market_pricing_audit'));
  assert.ok(migration.includes('VALID_SCORE_DRIVEN_PROBABILITY_REQUIRED'));
  assert.ok(migration.includes('TO service_role'));
});
