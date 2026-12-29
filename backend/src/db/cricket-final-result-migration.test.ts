import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261225120000_cricket_final_result_metadata.sql'), 'utf8');
const routes = await readFile(resolve(process.cwd(), 'backend/src/cricket/cricket.routes.ts'), 'utf8');
const liveSync = await readFile(resolve(process.cwd(), 'backend/src/cricket/blacff07-live-score-sync.ts'), 'utf8');
const transientMigration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261224120000_cricket_scores_transient_only.sql'), 'utf8');

test('official cricket final result has dedicated terminal-only metadata columns', () => {
  assert.ok(migration.includes('ADD COLUMN IF NOT EXISTS winner_team TEXT'));
  assert.ok(migration.includes('ADD COLUMN IF NOT EXISTS provider_result TEXT'));
  assert.ok(migration.includes('ADD COLUMN IF NOT EXISTS final_score JSONB'));
  assert.ok(migration.includes('ADD COLUMN IF NOT EXISTS result_confirmed_at TIMESTAMPTZ'));
});

test('provider final result is persisted once and then used for settlement', () => {
  assert.ok(routes.includes('if (!match.result_confirmed_at)'));
  assert.ok(routes.includes('winner_team: resolution.kind === \'WINNER\' ? resolution.winner : null'));
  assert.ok(routes.includes('final_score: providerFinalScoreSnapshot(row)'));
  assert.ok(routes.includes('result_confirmed_at: new Date().toISOString()'));
  assert.ok(routes.includes('resolveProviderMatchSettlement(row)'));
});

test('live score snapshots remain transient and are never written to Supabase', () => {
  assert.ok(liveSync.includes('setCricketLiveScoreSnapshot'));
  assert.ok(liveSync.includes('broadcastCricketLiveScores'));
  assert.ok(liveSync.includes('Scores are transient only'));
  assert.doesNotMatch(liveSync, /rest\/v1\/cricket_matches.*(?:runs|wickets|innings_scores)/s);
  assert.ok(transientMigration.includes('CRICKET_SCORE_PERSISTENCE_DISABLED'));
  assert.ok(routes.includes("['LIVE', 'INNINGS_BREAK', 'COMPLETED', 'CANCELLED']"));
});
