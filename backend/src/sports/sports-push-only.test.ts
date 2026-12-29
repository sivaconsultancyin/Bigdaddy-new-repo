import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const cricket = await readFile(resolve(process.cwd(), 'backend/src/cricket/cricket.routes.ts'), 'utf8');
const cricketProvider = await readFile(resolve(process.cwd(), 'backend/src/cricket/blacff07-cricket-provider.ts'), 'utf8');
const cricketFixtureSync = await readFile(resolve(process.cwd(), 'backend/src/cricket/blacff07-fixture-sync.ts'), 'utf8');
const cricketScoreSync = await readFile(resolve(process.cwd(), 'backend/src/cricket/blacff07-live-score-sync.ts'), 'utf8');
const cricketWebhook = await readFile(resolve(process.cwd(), 'backend/src/cricket/blacff07-cricket.routes.ts'), 'utf8');
const football = await readFile(resolve(process.cwd(), 'backend/src/football/football.routes.ts'), 'utf8');
const exchange = await readFile(resolve(process.cwd(), 'backend/src/exchange/exchange.routes.ts'), 'utf8');
const server = await readFile(resolve(process.cwd(), 'server.ts'), 'utf8');
const migration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261229110000_sports_push_only_rpc_reads.sql'), 'utf8');

test('Cricket backend has no provider pull call sites or database REST GET calls', () => {
  assert.doesNotMatch(cricket, /supabaseRequest[^\n]*\(['"]GET['"]/);
  assert.doesNotMatch(cricket, /requestBlacff07\(/);
  assert.ok(cricketProvider.includes("throw new Error('CRICKET_PROVIDER_PULL_DISABLED')"));
  assert.ok(cricketWebhook.includes("blacff07CricketRouter.post('/webhook'"));
  assert.ok(cricketWebhook.includes('processCricketProviderPush'));
  assert.doesNotMatch(cricketFixtureSync, /fetch\\(|requestBlacff07|parseSupabaseHttpsConfig/);
  assert.doesNotMatch(cricketScoreSync, /fetch\\(|requestBlacff07|syncBlacff07LiveScores/);
});

test('Football backend accepts signed provider pushes and performs no database REST GET calls', () => {
  assert.doesNotMatch(football, /supabase[^\n]*\(['"]GET['"]/);
  assert.ok(football.includes("footballRouter.post('/webhook'"));
  assert.ok(football.includes('FOOTBALL_PROVIDER_WEBHOOK_SECRET'));
});

test('Exchange read views use POST RPCs rather than database GET requests', () => {
  assert.doesNotMatch(exchange, /supabaseRequest[^\n]*\(['"]GET['"]/);
  assert.ok(exchange.includes('EXCHANGE_DATABASE_GET_DISABLED'));
  assert.ok(exchange.includes("p_resource: 'markets'"));
  assert.ok(exchange.includes("p_resource: 'book'"));
  assert.ok(exchange.includes("p_resource: 'events'"));
  assert.ok(exchange.includes("p_resource: 'order_history'"));
  assert.ok(exchange.includes("p_resource: 'providers'"));
  assert.ok(migration.includes('CREATE OR REPLACE FUNCTION public.exchange_read('));
  assert.ok(migration.includes('CREATE OR REPLACE FUNCTION public.cricket_get_provider_settlement_context('));
});

test('server starts sports feeds in push-only mode without polling workers', () => {
  assert.ok(server.includes('push-only ingestion enabled; provider polling disabled'));
  assert.doesNotMatch(server, /syncCricketScheduledMatchesNearStart|syncCricketOpenBetProviderResults|syncCricketProviderLiveMatches/);
});
