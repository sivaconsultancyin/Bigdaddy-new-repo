import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildProviderLiveMatchLookupPath, buildProviderLiveMatchMetadataRows } from './provider-live-match-publication';

test('publishes fresh live provider fixtures as metadata without score fields', () => {
  const rows = buildProviderLiveMatchMetadataRows([{
    matchId: 'live-123', status: 'LIVE', teamA: 'India', teamB: 'Australia',
    matchFormat: 'ODI', tournament: 'International', matchDate: '2026-12-26',
    venue: 'Bengaluru', runs: 120, wickets: 2, scoreText: '120/2', inningsScores: [{ runs: 120 }],
  }], '2026-12-26');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'live-123');
  assert.equal(rows[0].status, 'LIVE');
  assert.equal(rows[0].format, 'ODI');
  assert.equal(rows[0].overs_limit, 50);
  assert.equal('runs' in rows[0], false);
  assert.equal('scoreText' in rows[0], false);
  assert.equal('inningsScores' in rows[0], false);
});

test('keeps innings-break state and publishes Test and softball while rejecting invalid fixtures', () => {
  const rows = buildProviderLiveMatchMetadataRows([
    { matchId: 'break-1', status: 'INNINGS_BREAK', teamA: 'India', teamB: 'Australia', matchFormat: 'T20' },
    { matchId: 'test-1', status: 'LIVE', teamA: 'A', teamB: 'B', matchFormat: 'First Class' },
    { matchId: 'soft-1', status: 'LIVE', teamA: 'A', teamB: 'B', matchFormat: 'Softball', tournament: 'Softball league' },
    { matchId: 'bad-1', status: 'LIVE', teamA: 'A', teamB: 'A', matchFormat: 'T20' },
    { matchId: 'stale-1', status: 'UNKNOWN', teamA: 'A', teamB: 'B', matchFormat: 'T20' },
    { matchId: 'unsupported-1', status: 'LIVE', teamA: 'A', teamB: 'B', matchFormat: 'HUNDRED_BALL' },
  ], '2026-12-26');
  assert.equal(rows.length, 4);
  assert.ok(rows.some(row => row.id === 'unsupported-1'), 'Hundred Ball provider matches must remain visible');
  assert.equal(rows[0].id, 'break-1');
  assert.equal(rows[0].status, 'INNINGS_BREAK');
  assert.equal(rows.find(row => row.id === 'test-1')?.format, 'TEST');
  assert.equal(rows.find(row => row.id === 'soft-1')?.format, 'SOFTBALL');
});


test('canonical live-match lookup includes shared IDs regardless of source_name', () => {
  const path = buildProviderLiveMatchLookupPath(['179371', 'admin-match_2', '179371', '../invalid']);
  assert.equal(path, 'cricket_matches?select=id,status,tournament,format,overs_limit,team_a,team_b,match_date,updated_at&id=in.(179371,admin-match_2)&limit=200');
  assert.equal(path.includes('source_name='), false);
  assert.throws(() => buildProviderLiveMatchLookupPath(['../invalid']), /PROVIDER_LIVE_MATCH_IDS_REQUIRED/);
});
