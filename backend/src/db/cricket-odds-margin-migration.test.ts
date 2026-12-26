import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {test} from 'node:test';

const migration=await readFile(resolve(process.cwd(),'supabase/migrations/20261219010000_cricket_odds_margin_engine.sql'),'utf8');
const scoreMigration=await readFile(resolve(process.cwd(),'supabase/migrations/20261219010001_cricket_score_driven_odds.sql'),'utf8');
const routes=await readFile(resolve(process.cwd(),'backend/src/cricket/cricket.routes.ts'),'utf8');

test('Cricket odds margin persists fair/effective prices and audit history',()=>{
 assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS public.cricket_market_pricing'));
 assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS public.cricket_market_pricing_audit'));
 assert.ok(migration.includes('margin_bps BETWEEN 0 AND 1000'));
 assert.ok(migration.includes('ENABLE ROW LEVEL SECURITY'));
 assert.ok(migration.includes('cricket_set_manual_market_priced'));
 assert.ok(migration.includes('cricket_set_fancy_market_v2_priced'));
 assert.ok(migration.includes('INSERT INTO public.cricket_market_pricing_audit'));
 assert.ok(migration.includes('pricing_mode'));
 assert.ok(migration.includes('score_snapshot JSONB'));
 assert.ok(scoreMigration.includes('cricket_set_score_driven_market_priced'));
 assert.ok(scoreMigration.includes("'SCORE_DRIVEN',p_score_snapshot"));
 assert.ok(scoreMigration.includes('cricket_market_pricing_audit'));
 assert.ok(scoreMigration.includes('p_score_snapshot JSONB'));
});

test('manual score correction endpoint is retired in provider-only mode',()=>{
 const undoStart=routes.indexOf("cricketRouter.post('/matches/:matchId/undo-last-delivery'");
 assert.ok(undoStart>=0);
 const undoHandler=routes.slice(undoStart);
 assert.ok(undoHandler.includes("res.status(410)"));
 assert.ok(undoHandler.includes('MANUAL_CRICKET_SCORING_DISABLED'));
 assert.ok(!undoHandler.includes('refreshScoreDrivenMarketOdds'));
});
