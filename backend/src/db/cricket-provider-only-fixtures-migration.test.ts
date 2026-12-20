import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261220150000_cricket_provider_only_fixtures.sql'), 'utf8');
const routes = await readFile(resolve(process.cwd(), 'backend/src/cricket/cricket.routes.ts'), 'utf8');
const liveSync = await readFile(resolve(process.cwd(), 'backend/src/cricket/blacff07-live-score-sync.ts'), 'utf8');

test('cleanup removes seeded/manual fixtures and preserves API provider fixtures', () => {
  assert.ok(migration.includes('DROP CONSTRAINT IF EXISTS cricket_fixtures_format_check'));
  assert.match(migration, /DELETE FROM public\.cricket_fixtures[\s\S]*source_name IS DISTINCT FROM 'blacff07\/cricket-api'/);
});

test('admin fixture endpoints only read API-imported scheduled fixtures', () => {
  assert.ok(routes.includes('source_name=eq.blacff07%2Fcricket-api'));
  assert.ok(!routes.includes('format=neq.TEST'));
  assert.ok(routes.includes("!['T20','ODI','LEAGUE'].includes(format)"));
  assert.ok(!routes.includes("String(row.format || '').toUpperCase() !== 'TEST'"));
});

test('admin feed preserves Test and unfamiliar provider formats for display', () => {
  assert.ok(routes.includes("return 'TEST'"));
  assert.ok(routes.includes('return raw || null'));
  assert.ok(!routes.includes('format || /\\bTEST\\b/i'));
});


test('provider match ID is reused as BigDaddy match ID for every API-fed match', () => {
  assert.ok(migration.includes('ADD COLUMN IF NOT EXISTS external_match_id TEXT'));
  assert.ok(migration.includes('cricket_matches_provider_external_id_uidx'));
  assert.ok(routes.includes("const id = fixtureKey.slice('blacff07-'.length)"));
  assert.ok(routes.includes("id, source_name:'blacff07/cricket-api', external_match_id:externalId"));
  assert.ok(routes.includes("const id = String(live.external_match_id)"));
  assert.ok(!routes.includes('feed-' + 'blacff07-'));
  assert.ok(liveSync.includes('const matchId = String(row.external_match_id)'));
  assert.ok(!liveSync.includes("'feed-blacff07-' + String(row.external_match_id)"));
});
