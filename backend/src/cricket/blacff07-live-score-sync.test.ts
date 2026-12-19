import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeBlacff07LiveScore } from './blacff07-live-score-sync';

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

test('excludes Test matches from the player-facing limited-overs live feed', () => {
  assert.equal(normalizeBlacff07LiveScore({
    id: 148030, status: 'Live', match_format: 'Test', teams: ['England', 'South Africa'],
  }, { data: { current_score: '88/2' } }), null);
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
