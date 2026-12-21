import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cricketScoreEndpointForCycle, fanOutCricketLiveScores, normalizeBlacff07LiveScore } from './blacff07-live-score-sync';

test('normalizes an available live score without changing team identity', () => {
  const result = normalizeBlacff07LiveScore({
    id: 148030, status: 'Live', match_format: 'ODI', teams: ['England', 'South Africa'],
    title: 'England vs South Africa',
  }, { data: { current_score: '88/2 (10.4 Ov)', run_rate: 8.25, batting_team: 'England', bowling_team: 'South Africa', scorecard_available: true, current_innings: 1 } });
  assert.ok(result);
  assert.equal(result.external_match_id, '148030');
  assert.equal(result.score_text, '88/2 (10.4 Ov)');
  assert.equal(result.runs, 88);
  assert.equal(result.wickets, 2);
  assert.equal(result.legal_balls, 64);
  assert.equal(result.run_rate, 8.25);
  assert.equal(result.status, 'LIVE');
});
test('preserves both innings and current batting and bowling teams from the provider scorecard', () => {
  const result = normalizeBlacff07LiveScore({
    id: 99, status: 'Live', teams: ['India', 'Australia'], match_format: 'ODI',
  }, { data: {
    status: 'Live',
    current_innings: 2,
    current_score: { team: 'Australia', runs: 41, wickets: 1, overs: 6.2 },
    innings: [
      { innings_number: 1, batting_team: 'India', bowling_team: 'Australia', runs: 188, wickets: 10, overs: '49.3', legal_balls: 297, completed: true },
      { innings_number: 2, batting_team: 'Australia', bowling_team: 'India', runs: 41, wickets: 1, overs: '6.2', legal_balls: 38, target: 189, completed: false },
    ],
  } });
  assert.ok(result);
  assert.equal(result.current_innings, 2);
  assert.equal(result.batting_team, 'Australia');
  assert.equal(result.bowling_team, 'India');
  assert.equal(result.innings_scores.length, 2);
  assert.equal(result.innings_scores[0].completed, true);
  assert.equal(result.innings_scores[1].runs, 41);
  assert.equal(result.innings_scores[1].target, 189);
});


test('keeps a live match when source scorecard is not yet available', () => {
  const result = normalizeBlacff07LiveScore({
    id: 155717, status: 'Live', teams: ['India A Women', 'England A Women'],
  }, { data: { current_score: null, scorecard_available: false, scorecard_status: 'unavailable' } });
  assert.ok(result);
  assert.equal(result.status, 'LIVE');
  assert.equal(result.score_text, 'Score not available');
  assert.equal(result.runs, null);
  assert.equal(result.wickets, null);
  assert.equal(result.scorecard_available, false);
});

test('rejects TBC and incomplete live fixtures rather than fabricating teams', () => {
  assert.equal(normalizeBlacff07LiveScore({ id: 1, teams: ['TBC', 'TBC'] }, {}), null);
  assert.equal(normalizeBlacff07LiveScore({ id: 2, teams: ['India'] }, {}), null);
});

test('accepts Test and other cricket formats in the live provider feed', () => {
  const formats = ['Test', 'Test Match', 'Unofficial Test', 'First-Class', 'Four-Day', 'ODI', 'T20I', 'T20', 'T10', 'List A', 'League-Domestic'];
  for (const [index, format] of formats.entries()) {
    const result = normalizeBlacff07LiveScore({
      id: `format-${index}`, status: 'Live', match_format: format, teams: ['England', 'South Africa'],
    }, { data: { current_score: '88/2' } });
    assert.ok(result, `expected ${format} fixture to be retained`);
    assert.equal(result.format, format.toUpperCase().replaceAll(' ', '_'));
  }
});

test('maps a provider Preview score snapshot to SCHEDULED instead of UNKNOWN or LIVE', () => {
  const result = normalizeBlacff07LiveScore({
    id: 185805,
    status: 'Preview',
    match_format: 'T20I',
    teams: ['Thailand', 'Philippines'],
    tournament: 'Thailand vs Philippines, Only T20I - Preview',
  }, { data: { status: 'Unknown', current_score: null, scorecard_available: false } });
  assert.ok(result);
  assert.equal(result.status, 'SCHEDULED');
  assert.equal(result.score_text, 'Score not available');
  assert.equal(result.format, 'T20I');
});

test('falls back to fixture live status when the scorecard status is Unknown', () => {
  const result = normalizeBlacff07LiveScore({ id: 4, status: 'Live', teams: ['A', 'B'] }, { data: { status: 'Unknown', scorecard_available: false } });
  assert.equal(result?.status, 'LIVE');
});

test('does not infer a score from status text or missing source score fields', () => {
  const result = normalizeBlacff07LiveScore({ id: 3, status: 'Live', teams: ['A', 'B'] }, { data: { status: 'Live' } });
  assert.ok(result);
  assert.equal(result.runs, null);
  assert.equal(result.wickets, null);
});


test('parses structured current_score object returned by cricket-api', () => {
  const result = normalizeBlacff07LiveScore({
    id: 165821, status: 'Live', teams: ['Himachal Pradesh', 'Chhattisgarh'],
  }, { data: { current_score: { team: 'Himachal Pradesh', runs: 60, wickets: 1, overs: 11.0 }, run_rate: 5.45, scorecard_available: true } });
  assert.ok(result);
  assert.equal(result.runs, 60);
  assert.equal(result.wickets, 1);
  assert.equal(result.overs, '11');
  assert.equal(result.score_text, '60/1 (11 Ov)');
  assert.equal(result.legal_balls, 66);
});

test('recovers full women team names from compact provider live title without a teams array', () => {
  const result = normalizeBlacff07LiveScore({
    id: 161443, status: 'Live', teams: [],
    title: 'BANW BANW 46-1 (8) NZW NZW Rain stops play',
  }, { data: { current_score: '46/1 (8)', status: 'Live' } });
  assert.ok(result);
  assert.equal(result.team_a, 'Bangladesh Women');
  assert.equal(result.team_b, 'New Zealand Women');
  assert.equal(result.status, 'LIVE');
  assert.equal(result.runs, 46);
  assert.equal(result.wickets, 1);
});

test('recovers missing team array from a clear fixture title', () => {
  const result = normalizeBlacff07LiveScore({
    id: 165821, status: 'Live', teams: [], title: 'Himachal Pradesh vs Chhattisgarh, Elite Group',
  }, { data: { current_score: { runs: 60, wickets: 1, overs: 11 } } });
  assert.ok(result);
  assert.equal(result.team_a, 'Himachal Pradesh');
  assert.equal(result.team_b, 'Chhattisgarh');
});

test('uses the active innings teams when provider top-level team fields are stale', () => {
  const result = normalizeBlacff07LiveScore({
    id: 100, status: 'Live', teams: ['India', 'Australia'], match_format: 'ODI',
  }, { data: {
    current_innings: 2,
    batting_team: 'India',
    bowling_team: 'Australia',
    innings: [
      { innings_number: 1, batting_team: 'India', runs: 188, wickets: 10, overs: '49.3', completed: true },
      { innings_number: 2, batting_team: 'Australia', runs: 41, wickets: 1, overs: '6.2' },
    ],
  } });
  assert.equal(result?.batting_team, 'Australia');
  assert.equal(result?.bowling_team, 'India');
  assert.equal(result?.innings_scores[0].bowling_team, 'Australia');
  assert.equal(result?.innings_scores[1].bowling_team, 'India');
});


test('fans out the identical normalized response to UI and both DB destinations concurrently', async () => {
  const rows = [{ external_match_id: 'match-1', runs: 42, wickets: 1 }];
  const started: string[] = [];
  const result = await fanOutCricketLiveScores(rows, {
    broadcast: async received => { started.push('ui'); assert.equal(received, rows); return 3; },
    persist: async received => { started.push('provider-db'); assert.equal(received, rows); },
    syncPlayerMatches: async received => { started.push('player-db'); assert.equal(received, rows); return 1; },
  });
  assert.deepEqual(started.sort(), ['player-db', 'provider-db', 'ui']);
  assert.equal(result.uiClientsReached, 3);
  assert.equal(result.playerMatchesUpdated, 1);
  assert.deepEqual(result.failures, []);
});

test('a failed DB destination does not prevent the UI broadcast or other DB write', async () => {
  const rows = [{ external_match_id: 'match-2', runs: 18, wickets: 0 }];
  const called: string[] = [];
  const result = await fanOutCricketLiveScores(rows, {
    broadcast: async () => { called.push('ui'); return 2; },
    persist: async () => { called.push('provider-db'); throw new Error('db unavailable'); },
    syncPlayerMatches: async () => { called.push('player-db'); return 0; },
  });
  assert.deepEqual(called.sort(), ['player-db', 'provider-db', 'ui']);
  assert.equal(result.uiClientsReached, 2);
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0], /provider_score_persistence:db unavailable/);
});


test('alternates live and score endpoints on successive polling cycles', () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5].map(cricketScoreEndpointForCycle),
    ['match/live', 'match/score', 'match/live', 'match/score', 'match/live', 'match/score'],
  );
});
