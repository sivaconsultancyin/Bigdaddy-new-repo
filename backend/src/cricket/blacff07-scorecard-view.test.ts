import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCachedFullScorecardResponse, buildCachedLiveScoreResponse } from './blacff07-scorecard-view';

test('cached live response stays compact while full scorecard retains every innings row', () => {
  const snapshot = {
    matchId: '165981',
    status: 'COMPLETED',
    runs: 225,
    wickets: 4,
    overs: '47.2',
    runRate: 4.75,
    target: 222,
    currentInnings: 2,
    battingTeam: 'Karnataka',
    bowlingTeam: 'Kerala',
    scoreText: '225/4 (47.2 Ov)',
    scorecardAvailable: true,
    inningsScores: [
      {
        innings_number: 1, batting_team: 'Kerala', runs: 221, wickets: 10, overs: '48.4',
        batting: Array.from({ length: 11 }, (_, i) => ({ name: 'Kerala batter ' + i })),
        bowling: Array.from({ length: 6 }, (_, i) => ({ name: 'Karnataka bowler ' + i })),
        extras_detail: { wides: 6, leg_byes: 1 },
        fall_of_wickets: [{ batter: 'Kerala batter 0', wicket: 1, score: 19, overs: 2.5 }],
      },
      {
        innings_number: 2, batting_team: 'Karnataka', runs: 225, wickets: 4, overs: '47.2',
        batting: Array.from({ length: 11 }, (_, i) => ({ name: 'Karnataka batter ' + i })),
        bowling: Array.from({ length: 6 }, (_, i) => ({ name: 'Kerala bowler ' + i })),
        extras_detail: { wides: 3, leg_byes: 2 },
        fall_of_wickets: [{ batter: 'Karnataka batter 0', wicket: 1, score: 26, overs: 9.2 }],
      },
    ],
  };

  const live = buildCachedLiveScoreResponse(snapshot);
  const full = buildCachedFullScorecardResponse(snapshot);
  assert.equal(live.data.current_score.team, 'Karnataka');
  assert.equal(live.data.current_score.display, '225/4 (47.2 Ov)');
  assert.equal(live.data.overs, '47.2');
  assert.equal(live.data.batting.length, 2);
  assert.equal(live.data.bowling.length, 2);
  assert.equal(live.data.innings, undefined);
  assert.equal(full.data.innings.length, 2);
  assert.equal(full.data.innings[1].batting.length, 11);
  assert.equal(full.data.innings[1].bowling.length, 6);
  assert.equal(full.data.innings[1].extras_detail.leg_byes, 2);
  assert.equal(full.data.innings[1].fall_of_wickets[0].batter, 'Karnataka batter 0');
  assert.equal(full.data.scorecard_available, true);
});


test('compact two-player cache entries are not advertised as complete scorecards', () => {
  const live = buildCachedLiveScoreResponse({
    matchId: 'compact-1',
    status: 'LIVE',
    runs: 88,
    wickets: 2,
    overs: '10.4',
    currentInnings: 1,
    battingTeam: 'England',
    inningsScores: [{
      innings_number: 1,
      batting: [{ name: 'Batter 1' }, { name: 'Batter 2' }],
      bowling: [{ name: 'Bowler 1' }, { name: 'Bowler 2' }],
      fall_of_wickets: [],
    }],
  });
  assert.equal(live.data.scorecard_available, false);
});


test('retains a quiet scorecard but marks its live status stale after three minutes', () => {
  const stale = buildCachedLiveScoreResponse({
    matchId: 'stale-1',
    status: 'LIVE',
    updatedAt: new Date(Date.now() - 240_000).toISOString(),
    runs: 44,
    wickets: 1,
    overs: '8.2',
    currentInnings: 1,
    inningsScores: [{
      innings_number: 1,
      batting: Array.from({ length: 6 }, (_, i) => ({ name: 'Batter ' + i })),
      bowling: [{ name: 'Bowler' }],
      fall_of_wickets: [],
    }],
  });
  assert.equal(stale.data.status, 'UNKNOWN');
  assert.equal(stale.data.score_stale, true);
  assert.equal(stale.data.scorecard_available, true);
  assert.equal(stale.data.current_score.runs, 44);
});

test('cached live and scorecard responses expose probability graph data', () => {
  const winProbability = {
    status: 'estimated',
    model: 'limited_overs_chase_v1',
    probabilities: { India: 64.5, Australia: 35.5 },
    confidence: 'low',
  };
  const ballByBall = [{ event_id: '2:10:1', innings: 2, over: 10, ball: 1, runs: 80, wickets: 2 }];
  const probabilityTimeline = [{
    event_id: '2:10:1', over: 10, ball: 1,
    probabilities: { India: 64.5, Australia: 35.5 }, status: 'estimated',
  }];
  const snapshot = {
    matchId: 'prob-1',
    status: 'LIVE',
    runs: 80,
    wickets: 2,
    overs: '10.1',
    battingTeam: 'India',
    raw_payload: { predictions: { match_format: 'T20', win_probability: winProbability, ball_by_ball: ballByBall, probability_timeline: probabilityTimeline } },
    inningsScores: [{ innings_number: 2, batting_team: 'India', bowling_team: 'Australia', runs: 80, wickets: 2, overs: '10.1', batting: [], bowling: [] }],
  };
  const live = buildCachedLiveScoreResponse(snapshot);
  const full = buildCachedFullScorecardResponse(snapshot);
  assert.deepEqual(live.data.win_probability, winProbability);
  assert.deepEqual(live.data.ball_by_ball, ballByBall);
  assert.deepEqual(live.data.probability_timeline, probabilityTimeline);
  assert.equal(full.data.match_format, 'T20');
  assert.deepEqual(full.data.probability_timeline, probabilityTimeline);
});

test('does not label a LIVE scorecard current when its provider timestamp is missing or invalid', () => {
  for (const updatedAt of [undefined, null, 'not-a-timestamp', new Date(Date.now() + 10 * 60_000).toISOString()]) {
    const response = buildCachedLiveScoreResponse({
      matchId: 'missing-time-' + String(updatedAt),
      status: 'LIVE',
      updatedAt,
      last_synced_at: new Date().toISOString(),
      runs: 31,
      wickets: 1,
    });
    assert.equal(response.data.status, 'UNKNOWN');
    assert.equal(response.data.score_stale, true);
    assert.equal(response.data.current_score.runs, 31);
  }
});
