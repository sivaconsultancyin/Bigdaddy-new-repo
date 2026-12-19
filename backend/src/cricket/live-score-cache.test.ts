import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getProviderLiveScores, publishProviderLiveScores } from './live-score-cache';

test('publishes provider scores to an independent in-memory player snapshot', () => {
  publishProviderLiveScores([{
    external_match_id: 'test-123', status: 'LIVE', runs: 88, wickets: 2, overs: '10.4',
    legal_balls: 64, run_rate: 8.25, target: null, current_innings: 1,
    score_text: '88/2 (10.4 Ov)', batting_team: 'A', bowling_team: 'B',
    scorecard_available: true,
  }]);
  const score = getProviderLiveScores().find(row => row.matchId === 'feed-blacff07-test-123');
  assert.ok(score);
  assert.equal(score.runs, 88);
  assert.equal(score.wickets, 2);
  assert.equal(score.legalBalls, 64);
  assert.equal(score.battingTeam, 'A');
  assert.equal(score.status, 'LIVE');
  assert.ok(score.updatedAt);
});

test('returns defensive copies of cached scores', () => {
  const rows = getProviderLiveScores();
  const score = rows.find(row => row.matchId === 'feed-blacff07-test-123');
  assert.ok(score);
  score.runs = 999;
  assert.equal(getProviderLiveScores().find(row => row.matchId === 'feed-blacff07-test-123')?.runs, 88);
});
