import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {test} from 'node:test';

const migration=await readFile(resolve(process.cwd(),'supabase/migrations/20261219020000_super_smash_historical_data_engine.sql'),'utf8');

test('Super Smash season, teams and source-attributed historical data are database-backed',()=>{
 assert.ok(migration.includes("('SUPER_SMASH','Super Smash'"));
 assert.ok(migration.includes("('SUPER_SMASH_2026_27','SUPER_SMASH','2026-27')"));
 for(const team of ['Auckland Aces','Northern Brave','Central Stags','Wellington Firebirds','Canterbury Kings','Otago Volts',
   'Auckland Hearts','Central Hinds','Wellington Blaze','Canterbury Magicians','Otago Sparks']){
   assert.ok(migration.includes(team),`missing seeded Super Smash team: ${team}`);
 }
 for(const table of ['cricket_data_matches','cricket_data_innings','cricket_data_players','cricket_data_player_match_stats',
   'cricket_data_deliveries','cricket_data_score_snapshots','cricket_data_import_batches','cricket_data_import_records']){
   assert.ok(migration.includes(`CREATE TABLE IF NOT EXISTS public.${table}`),`missing table ${table}`);
 }
 assert.ok(migration.includes('source_name TEXT NOT NULL'));
 assert.ok(migration.includes('source_url TEXT NOT NULL'));
 assert.ok(migration.includes('raw_payload JSONB'));
 assert.ok(migration.includes('cricket_import_historical_match'));
});

test('historical imports are idempotent and preserve source records',()=>{
 assert.ok(migration.includes('UNIQUE (batch_id, external_match_id, payload_hash)'));
 assert.ok(migration.includes('ON CONFLICT(batch_id,external_match_id,payload_hash)'));
 assert.ok(migration.includes('ON CONFLICT (match_key) DO UPDATE'));
 assert.ok(migration.includes('HIST:'));
});

test('saved live matches, innings, score snapshots and deliveries are mirrored automatically',()=>{
 assert.ok(migration.includes('cricket_archive_live_match'));
 assert.ok(migration.includes('trg_cricket_archive_live_match'));
 assert.ok(migration.includes('cricket_archive_live_delivery'));
 assert.ok(migration.includes('trg_cricket_archive_live_delivery'));
 assert.ok(migration.includes('LIVE_DELIVERY:'));
 assert.ok(migration.includes('cricket_data_score_snapshots'));
});

test('historical import RPC and data tables are not exposed to anonymous clients',()=>{
 assert.ok(migration.includes('ENABLE ROW LEVEL SECURITY'));
 assert.ok(migration.includes('FROM PUBLIC,anon,authenticated'));
 assert.ok(migration.includes('TO service_role'));
});


test('provider live score cache is isolated, source-attributed and service-role only',()=>{
 for(const table of ['cricket_provider_live_scores','cricket_provider_live_score_snapshots']){
  assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS public.'+table));
  assert.ok(migration.includes('ALTER TABLE public.'+table+' ENABLE ROW LEVEL SECURITY'));
  assert.ok(migration.includes('FROM PUBLIC,anon,authenticated'));
 }
 assert.ok(migration.includes('ON CONFLICT(external_match_id,score_hash)'));
});
