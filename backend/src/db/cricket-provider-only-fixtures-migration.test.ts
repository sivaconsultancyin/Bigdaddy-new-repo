import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261220150000_cricket_provider_only_fixtures.sql'), 'utf8');
const routes = await readFile(resolve(process.cwd(), 'backend/src/cricket/cricket.routes.ts'), 'utf8');
const liveSync = await readFile(resolve(process.cwd(), 'backend/src/cricket/blacff07-live-score-sync.ts'), 'utf8');
const realtime = await readFile(resolve(process.cwd(), 'backend/src/services/realtime-ws.service.ts'), 'utf8');
const playerUi = await readFile(resolve(process.cwd(), 'frontend/src/components/player/CricketLiveScores.tsx'), 'utf8');
const adminUi = await readFile(resolve(process.cwd(), 'frontend/src/components/owner/CricketAdminPanel.tsx'), 'utf8');

test('provider-only fixture migration preserves unrelated and historical fixture rows', () => {
  assert.ok(migration.includes('DROP CONSTRAINT IF EXISTS cricket_fixtures_format_check'));
  assert.ok(migration.includes('ADD COLUMN IF NOT EXISTS external_match_id TEXT'));
  assert.ok(!/\\bDELETE\\s+FROM\\s+public\\.cricket_fixtures\\b/i.test(migration));
  assert.ok(!/\\bTRUNCATE\\s+TABLE\\s+public\\.cricket_fixtures\\b/i.test(migration));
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
  assert.ok(!routes.includes('format || /\\\\bTEST\\\\b/i'));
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

test('live score delivery goes from backend directly to player and admin UI using the exact API ID', () => {
  assert.ok(realtime.includes('matchId: String(row.external_match_id)'));
  assert.ok(!realtime.includes("'feed-blacff07-' + String(row.external_match_id)"));
  assert.ok(playerUi.includes('match.id !== String(score.matchId)'));
  assert.ok(!playerUi.includes('useVisiblePolling(loadMatches'));
  assert.ok(adminUi.includes("type:'subscribe',game:'cricket'"));
  assert.ok(adminUi.includes("String(s.matchId)===String(match.id)"));
});

test('player feed is auto-published only within the next 24 hours while admin sees the full API upcoming feed', () => {
  assert.ok(routes.includes('async function autoPublishPlayerWindowFixtures'));
  assert.ok(routes.includes('const end = now + 24 * 60 * 60 * 1000'));
  assert.ok(routes.includes('await autoPublishPlayerWindowFixtures()'));
  assert.ok(routes.includes('playerWindowHours: 24'));
  assert.ok(routes.includes("cricket_fixtures?select=fixture_key,tournament,category,format,team_a,team_b,match_date,start_time,venue,status&source_name=eq.blacff07%2Fcricket-api"));
  assert.ok(adminUi.includes('All API Upcoming Matches'));
  assert.ok(adminUi.includes('Player‌కు తదుపరి 24 గంటల్లోని మ్యాచ్‌లే కనిపిస్తాయి'));
  assert.ok(!adminUi.includes('Create Selected Match'));
  assert.ok(!adminUi.includes('createCricketMatchFromFeed'));
});

test('Cricket Admin no longer requires manual fixture selection and refreshes its full API feed', () => {
  assert.ok(!adminUi.includes('createCricketMatchFromFeed'));
  assert.ok(!adminUi.includes('selectedFeedKey'));
  assert.ok(adminUi.includes('All API Upcoming Matches'));
  assert.ok(adminUi.includes('window.setInterval(()=>{void refresh()'));
});

test('Player refreshes the 24-hour match catalog while live score updates remain WebSocket-driven', () => {
  assert.ok(playerUi.includes('window.setInterval(() => { void loadMatches(); }, 60000)'));
  assert.ok(playerUi.includes("message?.type !== 'cricket:live_scores'"));
  assert.ok(playerUi.includes('previous.runs'));
});
