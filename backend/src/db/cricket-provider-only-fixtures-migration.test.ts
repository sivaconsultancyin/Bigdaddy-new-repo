import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261220150000_cricket_provider_only_fixtures.sql'), 'utf8');
const pushMigration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261229110000_sports_push_only_rpc_reads.sql'), 'utf8');
const routes = await readFile(resolve(process.cwd(), 'backend/src/cricket/cricket.routes.ts'), 'utf8');
const format = await readFile(resolve(process.cwd(), 'backend/src/cricket/cricket-format.ts'), 'utf8');
const liveSync = await readFile(resolve(process.cwd(), 'backend/src/cricket/blacff07-live-score-sync.ts'), 'utf8');
const realtime = await readFile(resolve(process.cwd(), 'backend/src/services/realtime-ws.service.ts'), 'utf8');
const playerUi = await readFile(resolve(process.cwd(), 'frontend/src/components/player/CricketLiveScores.tsx'), 'utf8');
const adminUi = await readFile(resolve(process.cwd(), 'frontend/src/components/owner/CricketAdminPanel.tsx'), 'utf8');

test('provider-only fixture migration preserves unrelated and historical fixture rows', () => {
  assert.ok(migration.includes('DROP CONSTRAINT IF EXISTS cricket_fixtures_format_check'));
  assert.ok(migration.includes('ADD COLUMN IF NOT EXISTS external_match_id TEXT'));
  assert.doesNotMatch(migration, /\\bDELETE\\s+FROM\\s+public\\.cricket_fixtures\\b/i);
  assert.doesNotMatch(migration, /\\bTRUNCATE\\s+TABLE\\s+public\\.cricket_fixtures\\b/i);
});

test('admin fixture endpoints read only the transient provider-push cache', () => {
  assert.ok(routes.includes("source: 'provider_push_cache'"));
  assert.ok(routes.includes('getCricketFixtures()'));
  assert.ok(!routes.includes("supabaseRequest<any[]>('GET'"));
  assert.ok(!routes.includes('requestBlacff07('));
  assert.ok(!routes.includes('format=neq.TEST'));
  assert.ok(!routes.includes("String(row.format || '').toUpperCase() !== 'TEST'"));
});

test('admin feed preserves Test and unfamiliar provider formats for display', () => {
  // Format normalization now lives in the dedicated helper, not the routes file.
  assert.ok(format.includes("return 'TEST'"));
  assert.ok(format.includes('return raw || null'));
});

test('provider match ID is reused as BigDaddy match ID for every API-fed match', () => {
  assert.ok(migration.includes('ADD COLUMN IF NOT EXISTS external_match_id TEXT'));
  assert.ok(migration.includes('cricket_matches_provider_external_id_uidx'));
  assert.ok(routes.includes("const id = fixtureKey.slice('blacff07-'.length)"));
  assert.ok(routes.includes("id, source_name: 'blacff07/cricket-api', external_match_id: id"));
  assert.ok(routes.includes("const id = String(req.params.matchId)"));
  assert.ok(routes.includes("external_match_id: id"));
  assert.ok(!routes.includes('feed-' + 'blacff07-'));
  assert.ok(liveSync.includes('matchId: String(row.external_match_id)'));
  assert.ok(!routes.includes('cricket_provider_live_scores'));
  assert.ok(!liveSync.includes('cricket_provider_live_scores'));
  assert.ok(!liveSync.includes('cricket_provider_live_score_snapshots'));
  assert.ok(!liveSync.includes("'feed-blacff07-' + String(row.external_match_id)"));
});

test('live scores are delivered to player and admin using the provider match ID', () => {
  assert.ok(realtime.includes('matchId: String(row.external_match_id)'));
  assert.ok(!realtime.includes("'feed-blacff07-' + String(row.external_match_id)"));
  assert.ok(playerUi.includes('match.id !== String(score.matchId)'));
  assert.ok(adminUi.includes("type:'subscribe',game:'cricket'"));
  assert.ok(adminUi.includes('String(s.matchId)===String(item.matchId'));
});

test('provider fixtures enter the player and admin feeds only through signed pushes', () => {
  assert.ok(routes.includes('playerWindowHours: 24'));
  assert.ok(routes.includes("source: 'provider_push_cache'"));
  assert.ok(!routes.includes('autoPublishPlayerWindowFixtures'));
  assert.ok(!routes.includes('syncCricketProviderLiveMatches'));
  assert.ok(adminUi.includes('Provider Upcoming Matches'));
  assert.ok(!adminUi.includes('Create Selected Match'));
  assert.ok(!adminUi.includes('createCricketMatchFromFeed'));
});

test('Cricket Admin uses the complete provider feed without manual fixture selection', () => {
  assert.ok(adminUi.includes('ApiClient.getCricketAdminFeed()'));
  assert.ok(!adminUi.includes('createCricketMatchFromFeed'));
  assert.ok(!adminUi.includes('selectedFeedKey'));
  assert.ok(adminUi.includes('window.setInterval(()=>{void refresh()'));
  assert.ok(adminUi.includes('Provider API matches only'));
});

test('player refreshes the match catalog while live score updates remain WebSocket-driven', () => {
  assert.ok(playerUi.includes("message?.type !== 'cricket:live_scores'"));
  assert.ok(!playerUi.includes('previous.runs'));
  assert.ok(playerUi.includes('setMatches(Array.isArray(data.matches) ? data.matches : [])'));
});

const transientScoreMigration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261224120000_cricket_scores_transient_only.sql'), 'utf8');

test('cricket score persistence is disabled while market and bet tables remain intact', () => {
  assert.ok(transientScoreMigration.includes('DELETE FROM public.cricket_provider_live_scores'));
  assert.ok(transientScoreMigration.includes('DELETE FROM public.cricket_provider_live_score_snapshots'));
  assert.ok(transientScoreMigration.includes('DELETE FROM public.cricket_deliveries'));
  assert.ok(transientScoreMigration.includes('DELETE FROM public.cricket_data_score_snapshots'));
  assert.ok(transientScoreMigration.includes('DELETE FROM public.cricket_data_deliveries'));
  assert.ok(transientScoreMigration.includes('DELETE FROM public.cricket_data_innings'));
  assert.ok(transientScoreMigration.includes('DELETE FROM public.cricket_data_player_match_stats'));
  assert.ok(transientScoreMigration.includes("UPDATE public.cricket_data_matches SET winner=NULL,result=NULL,raw_payload='{}'::jsonb"));
  assert.ok(transientScoreMigration.includes("UPDATE public.cricket_data_import_records SET raw_payload='{}'::jsonb"));
  assert.ok(transientScoreMigration.includes('DROP TRIGGER IF EXISTS trg_cricket_archive_live_match'));
  assert.ok(transientScoreMigration.includes('DROP TRIGGER IF EXISTS trg_cricket_archive_live_delivery'));
  assert.ok(transientScoreMigration.includes('CRICKET_SCORE_PERSISTENCE_DISABLED'));
  assert.ok(transientScoreMigration.includes('REVOKE ALL ON FUNCTION public.cricket_import_historical_match'));
  assert.ok(transientScoreMigration.includes("probability_a=CASE WHEN p_market_type='MATCH_ODDS' THEN v_probability"));
  assert.ok(transientScoreMigration.includes("'probabilityA',v_probability"));
  assert.ok(transientScoreMigration.includes("odds_source='AUTO_MODEL'"));
  assert.ok(transientScoreMigration.includes('score_snapshot=NULL'));
  assert.ok(transientScoreMigration.includes('p_live_score_snapshot jsonb'));
  assert.ok(transientScoreMigration.includes('CRICKET_LIVE_SCORE_UNAVAILABLE'));
  assert.ok(transientScoreMigration.includes('REVOKE ALL ON FUNCTION public.cricket_place_virtual_token_bet(text,text,text,text,numeric,text,text)'));
  assert.ok(transientScoreMigration.includes('REVOKE ALL ON FUNCTION public.cricket_place_virtual_token_bet(text,text,text,text,numeric,text,text,jsonb)'));
  assert.ok(routes.includes('getCricketLiveScoreSnapshot()'));
  assert.ok(!routes.includes("supabaseRequest<any[]>('GET'"));
  assert.ok(!pushMigration.includes('cricket_provider_live_scores'));
  assert.ok(routes.includes('p_live_score_snapshot:liveScoreSnapshot'));
  assert.equal((transientScoreMigration.match(/END; \$function\$;/g) || []).length, 3);
  assert.doesNotMatch(transientScoreMigration, /END \$function\$;/);
  assert.ok(!transientScoreMigration.includes('DELETE FROM public.cricket_virtual_bets'));
  assert.ok(!transientScoreMigration.includes('DELETE FROM public.cricket_bets'));
  assert.ok(!transientScoreMigration.includes('DELETE FROM public.wallet_transactions'));
  assert.ok(!transientScoreMigration.includes('DELETE FROM public.ledger_entries'));
});
