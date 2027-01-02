import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fanOutCricketLiveScores, isStaleProviderScoreUpdate, hasProviderScoreEvidence, isProviderScorePersistenceStatus, isSuccessfulProviderScorePayload, mergeProviderScorecardDetails, normalizeBlacff07LiveScore, normalizePlayerMatchInnings, providerCanonicalMatchMetadata, shouldRequestProviderSync } from './blacff07-live-score-sync';
import { resolveProviderMatchSettlement } from './provider-match-settlement';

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
test('automatically marks a match completed when provider status contains the winning result', () => {
  const result = normalizeBlacff07LiveScore({
    id: 165981, status: 'Live', teams: ['Karnataka', 'Kerala'], match_format: 'List A',
  }, { data: {
    status: 'Karnataka won by 6 wkts',
    current_innings: 2,
    current_score: { team: 'Karnataka', runs: 225, wickets: 4, overs: 47.2 },
  } });
  assert.ok(result);
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.raw_payload.score.data.status, 'Karnataka won by 6 wkts');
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

test('recovers both teams when compact live title repeats team codes before the score', () => {
  const result = normalizeBlacff07LiveScore({
    id: '148041',
    status: 'Live',
    teams: [],
    title: 'RSA RSA 247 ENG ENG 8-0 Day 1: Stumps - England trail by 239 runs',
  }, { data: { status: 'Live', current_score: null, scorecard_available: false } });
  assert.ok(result);
  assert.equal(result.team_a, 'South Africa');
  assert.equal(result.team_b, 'England');
  assert.equal(result.status, 'LIVE');
  assert.equal(result.runs, null);
  assert.equal(result.wickets, null);
});

test('recovers missing team array from a clear fixture title', () => {
  const result = normalizeBlacff07LiveScore({
    id: 165821, status: 'Live', teams: [], title: 'Himachal Pradesh vs Chhattisgarh, Elite Group',
  }, { data: { current_score: { runs: 60, wickets: 1, overs: 11 } } });
  assert.ok(result);
  assert.equal(result.team_a, 'Himachal Pradesh');
  assert.equal(result.team_b, 'Chhattisgarh');
});

test('updates canonical team order and format from authoritative Provider metadata', () => {
  assert.deepEqual(providerCanonicalMatchMetadata({
    team_a: 'Punjab Golden Fighters',
    team_b: 'Real Challengers Bengaluru',
    format: 'T20I',
    tournament: 'Domestic',
    match_date: '2026-12-23',
    venue: 'Bengaluru',
  }), {
    team_a: 'Punjab Golden Fighters',
    team_b: 'Real Challengers Bengaluru',
    format: 'T20',
    overs_limit: 20,
    match_date: '2026-12-23',
    venue: 'Bengaluru',
  });
  assert.deepEqual(providerCanonicalMatchMetadata({
    team_a: 'TBC', team_b: 'TBC', format: 'UNKNOWN', venue: 'To be confirmed',
  }), {});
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


test('rejects delayed cricket score events before cache or websocket fanout', () => {
  const previous = {
    matchId: 'match-order-1', status: 'LIVE', currentInnings: 1,
    runs: 48, wickets: 2, legalBalls: 42,
  };
  assert.equal(isStaleProviderScoreUpdate({
    external_match_id: 'match-order-1', status: 'LIVE', current_innings: 1,
    runs: 42, wickets: 2, legal_balls: 38,
  }, previous), true);
  assert.equal(isStaleProviderScoreUpdate({
    external_match_id: 'match-order-1', status: 'LIVE', current_innings: 2,
    runs: 1, wickets: 0, legal_balls: 1,
  }, previous), false);
});

test('uses provider sequence and source timestamps when available for cricket event ordering', () => {
  assert.equal(isStaleProviderScoreUpdate({
    external_match_id: 'sequence-1', status: 'LIVE', runs: 50, wickets: 2,
    raw_payload: { score: { data: { sequence: 7 } } },
  }, {
    matchId: 'sequence-1', status: 'LIVE', runs: 48, wickets: 2,
    raw_payload: { score: { data: { sequence: 8 } } },
  }), true);
  assert.equal(isStaleProviderScoreUpdate({
    external_match_id: 'timestamp-1', status: 'LIVE', runs: 50, wickets: 2,
    raw_payload: { score: { data: { updated_at: '2026-12-29T08:00:00.000Z' } } },
  }, {
    matchId: 'timestamp-1', status: 'LIVE', runs: 48, wickets: 2,
    raw_payload: { score: { data: { updated_at: '2026-12-29T08:00:05.000Z' } } },
  }), true);
});

test('serializes concurrent cricket score fanout and never rebroadcasts a regressed score', async () => {
  const previousRedisUrl = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  const broadcastScores: number[] = [];
  const sink = {
    broadcast: async (rows: Array<Record<string, any>>) => {
      broadcastScores.push(Number(rows[0]?.runs));
      return 1;
    },
  };
  try {
    await fanOutCricketLiveScores([{
      external_match_id: 'fanout-order-test', status: 'LIVE', current_innings: 1,
      runs: 40, wickets: 1, legal_balls: 30,
    }], sink);
    await Promise.all([
      fanOutCricketLiveScores([{
        external_match_id: 'fanout-order-test', status: 'LIVE', current_innings: 1,
        runs: 48, wickets: 1, legal_balls: 36,
      }], sink),
      fanOutCricketLiveScores([{
        external_match_id: 'fanout-order-test', status: 'LIVE', current_innings: 1,
        runs: 42, wickets: 1, legal_balls: 32,
      }], sink),
    ]);
    assert.deepEqual(broadcastScores, [40, 48]);
  } finally {
    if (previousRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousRedisUrl;
  }
});

test('fans out transient scores without any database persistence sink', async () => {
  const previousRedisUrl = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  const rows = [{ external_match_id: 'match-1', runs: 42, wickets: 1 }];
  const order: string[] = [];
  try {
    const result = await fanOutCricketLiveScores(rows, {
      broadcast: async received => { order.push('ui'); assert.equal(received[0].external_match_id, rows[0].external_match_id); assert.equal(received[0].runs, rows[0].runs); return 3; },
    });
    assert.deepEqual(order, ['ui']);
    assert.equal(result.uiClientsReached, 3);
    assert.equal(result.playerMatchesUpdated, 0);
    assert.deepEqual(result.failures, []);
  } finally {
    if (previousRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousRedisUrl;
  }
});

test('only reconciles DB-only matches when the provider returns real score or result evidence', () => {
  assert.equal(hasProviderScoreEvidence({ data: { status: 'Unknown', current_score: null } }), false);
  assert.equal(hasProviderScoreEvidence({ data: { status: 'Live', current_score: null } }), false);
  assert.equal(hasProviderScoreEvidence({ data: { status: 'Live' } }), false);
  assert.equal(hasProviderScoreEvidence({ data: { status: 'Unknown', current_score: {} } }), false);
  assert.equal(hasProviderScoreEvidence({ data: { status: 'Karnataka won by 6 wkts' } }), true);
  assert.equal(hasProviderScoreEvidence({ data: { current_score: '225/4 (47.2 Ov)' } }), true);
  assert.equal(hasProviderScoreEvidence({ data: { current_score: { runs: 225, wickets: 4, overs: 47.2 } } }), true);
  assert.equal(hasProviderScoreEvidence({ data: { current_score: { runs: 225 } } }), false);
  assert.equal(hasProviderScoreEvidence({ data: { innings: [{ innings_number: 1 }] } }), false);
  assert.equal(hasProviderScoreEvidence({ data: { innings: [{ innings_number: 1, runs: 221, wickets: 10 }] } }), true);
});
test('preserves full provider batting, bowling, extras and fall-of-wickets inside each innings', () => {
  const batting = [{ name: 'Nikin Jose', runs: 101, balls: 137, fours: 7, sixes: 2, sr: 73.72, dismissal: 'st Mohammed Azharuddeen b Sijomon Joseph' }];
  const bowling = [{ name: 'Sijomon Joseph', overs: 9, maidens: 1, runs: 53, wickets: 2, econ: 5.9 }];
  const result = normalizeBlacff07LiveScore({
    id: 165981, status: 'Completed', teams: ['Karnataka', 'Kerala'], match_format: 'List A',
  }, { data: {
    status: 'Karnataka won by 6 wkts',
    current_innings: 2,
    current_score: { team: 'Karnataka', runs: 225, wickets: 4, overs: 47.2 },
    scorecard_available: true,
    innings: [
      {
        innings_number: 1, batting_team: 'Kerala', bowling_team: 'Karnataka',
        runs: 221, wickets: 10, overs: '48.4', completed: true,
        batting: [{ name: 'Mohammed Azharuddeen', runs: 68, balls: 82, dismissal: 'lbw b Vidwath Kaverappa' }],
        bowling: [{ name: 'Prasidh Krishna', overs: 8.4, runs: 46, wickets: 3, econ: 5.3 }],
        extras_detail: { byes: 0, leg_byes: 1, no_balls: 1, penalty: 0, total: 8, wides: 6 },
        fall_of_wickets: [{ batter: 'Krishna Prasad', overs: 2.5, score: 19, wicket: 1 }],
      },
      {
        innings_number: 2, batting_team: 'Karnataka', bowling_team: 'Kerala',
        runs: 225, wickets: 4, overs: '47.2', target: 222, completed: true,
        batting, bowling, extras_detail: { byes: 0, leg_byes: 2, no_balls: 0, penalty: 0, total: 5, wides: 3 },
        fall_of_wickets: [{ batter: 'Mayank Agarwal', overs: 9.2, score: 26, wicket: 1 }],
      },
    ],
  } });
  assert.ok(result);
  assert.equal(result.innings_scores.length, 2);
  assert.equal(result.innings_scores[1].batting[0].name, 'Nikin Jose');
  assert.equal(result.innings_scores[1].bowling[0].name, 'Sijomon Joseph');
  assert.equal(result.innings_scores[1].extras_detail.leg_byes, 2);
  assert.equal(result.innings_scores[1].fall_of_wickets[0].batter, 'Mayank Agarwal');
});

test('keeps a complete scorecard when the next compact live response has only two players', () => {
  const fixture = { id: 165981, status: 'Completed', teams: ['Karnataka', 'Kerala'], match_format: 'List A' };
  const full = normalizeBlacff07LiveScore(fixture, { data: {
    status: 'Karnataka won by 6 wkts', current_innings: 2, scorecard_available: true,
    current_score: { team: 'Karnataka', runs: 225, wickets: 4, overs: 47.2 },
    innings: [{
      innings_number: 2, batting_team: 'Karnataka', bowling_team: 'Kerala',
      runs: 225, wickets: 4, overs: '47.2',
      batting: Array.from({ length: 11 }, (_, i) => ({ name: 'Batter ' + i, runs: i })),
      bowling: Array.from({ length: 6 }, (_, i) => ({ name: 'Bowler ' + i, wickets: i })),
      extras_detail: { wides: 3, total: 5 },
      fall_of_wickets: Array.from({ length: 4 }, (_, i) => ({ batter: 'Batter ' + i, wicket: i + 1 })),
    }],
  } });
  const compact = normalizeBlacff07LiveScore(fixture, { data: {
    status: 'Karnataka won by 6 wkts', current_innings: 2,
    current_score: { team: 'Karnataka', runs: 225, wickets: 4, overs: 47.2 },
    scorecard_available: false,
    batting: [{ name: 'Nikin Jose', runs: 101 }, { name: 'Mayank Agarwal', runs: 15 }],
    bowling: [{ name: 'Nikhil Muraleedharan', wickets: 0 }, { name: 'Eden Apple Tom', wickets: 1 }],
  } });
  assert.ok(full && compact);
  const merged = mergeProviderScorecardDetails(compact, {
    inningsScores: full.innings_scores,
    scorecardAvailable: true,
  });
  assert.equal(merged.innings_scores[0].batting.length, 11);
  assert.equal(merged.innings_scores[0].bowling.length, 6);
  assert.equal(merged.innings_scores[0].live_batting[0].name, 'Nikin Jose');
  assert.equal(merged.innings_scores[0].live_bowling[0].name, 'Nikhil Muraleedharan');
  assert.equal(merged.innings_scores[0].fall_of_wickets.length, 4);
  assert.equal(merged.innings_scores[0].extras_detail.wides, 3);
  assert.equal(merged.scorecard_available, true);
});


test('provider score persistence skips scheduled and unknown fixture-only states', () => {
  assert.equal(isProviderScorePersistenceStatus('LIVE'), true);
  assert.equal(isProviderScorePersistenceStatus('COMPLETED'), true);
  assert.equal(isProviderScorePersistenceStatus('CANCELLED'), true);
  assert.equal(isProviderScorePersistenceStatus('UNKNOWN'), true);
  assert.equal(isProviderScorePersistenceStatus('SCHEDULED'), false);
  assert.equal(isProviderScorePersistenceStatus('IN_PROGRESS'), false);
  assert.equal(isProviderScorePersistenceStatus('INNINGS_BREAK'), false);
});

test('player match current innings preserves all four Test innings supported by the database', () => {
  assert.equal(normalizePlayerMatchInnings(1, 2), 1);
  assert.equal(normalizePlayerMatchInnings(2, 1), 2);
  assert.equal(normalizePlayerMatchInnings(3, 1), 3);
  assert.equal(normalizePlayerMatchInnings(4, 1), 4);
  assert.equal(normalizePlayerMatchInnings(5, 1), 4);
  assert.equal(normalizePlayerMatchInnings(0, 2), 2);
  assert.equal(normalizePlayerMatchInnings(null, 0), 1);
});

test('failed provider envelopes are not accepted as score updates', () => {
  assert.equal(isSuccessfulProviderScorePayload({ success: false, code: 503 }), false);
  assert.equal(isSuccessfulProviderScorePayload({ success: true, code: 200, data: {} }), true);
  assert.equal(isSuccessfulProviderScorePayload({ code: 404, data: {} }), false);
  assert.equal(isSuccessfulProviderScorePayload({ data: {} }), true);
  assert.equal(isSuccessfulProviderScorePayload(null), false);
});

test('retains provider win probability and ball-by-ball graph payload for persistence', () => {
  const winProbability = {
    status: 'estimated', model: 'limited_overs_chase_v1',
    probabilities: { India: 61.2, Australia: 38.8 }, confidence: 'low',
  };
  const ball = { event_id: '2:12:3', innings: 2, over: 12, ball: 3, runs: 101, wickets: 2 };
  const point = { event_id: '2:12:3', over: 12, ball: 3, probabilities: winProbability.probabilities, status: 'estimated' };
  const row = normalizeBlacff07LiveScore(
    { id: 901, status: 'Live', match_format: 'T20', teams: ['India', 'Australia'] },
    { data: {
      current_innings: 2,
      current_score: { team: 'India', runs: 101, wickets: 2, overs: 12.3 },
      win_probability: winProbability,
      ball_by_ball: [ball],
      probability_timeline: [point],
    } },
  );
  assert.ok(row);
  assert.deepEqual(row.raw_payload.predictions.win_probability, winProbability);
  assert.deepEqual(row.raw_payload.predictions.ball_by_ball, [ball]);
  assert.deepEqual(row.raw_payload.predictions.probability_timeline, [point]);
});

test('merges ball-by-ball graph history by event ID without duplicating provider replay', () => {
  const row = {
    external_match_id: '902',
    raw_payload: { predictions: {
      win_probability: { status: 'estimated', probabilities: { A: 55, B: 45 } },
      ball_by_ball: [{ event_id: '2:4:1', over: 4, ball: 1 }],
      probability_timeline: [{ event_id: '2:4:1', over: 4, ball: 1, probabilities: { A: 55, B: 45 } }],
    } },
  };
  const previous = {
    innings_scores: [],
    raw_payload: { predictions: {
      ball_by_ball: [
        { event_id: '2:4:1', over: 4, ball: 1 },
        { event_id: '2:4:0', over: 4, ball: 0 },
        { text: 'FOUR', timestamp: 't1' },
        { text: 'SIX', timestamp: 't2' },
      ],
      probability_timeline: [{ event_id: '2:4:1', over: 4, ball: 1, probabilities: { A: 55, B: 45 } }],
    } },
  };
  const merged = mergeProviderScorecardDetails(row, previous);
  assert.equal(merged.raw_payload.predictions.ball_by_ball.length, 4);
  assert.equal(merged.raw_payload.predictions.probability_timeline.length, 1);
  assert.deepEqual(merged.raw_payload.predictions.win_probability, { status: 'estimated', probabilities: { A: 55, B: 45 } });
});


test('marks stale LIVE provider matches completed when both limited-overs innings are complete', () => {
  const result = normalizeBlacff07LiveScore({
    id: '167457', status: 'Live', match_format: 'League/Domestic', teams: ['Melbourne Stars', 'Adelaide Strikers'],
  }, { data: {
    status: 'Live', current_innings: 2,
    current_score: { team: 'Adelaide Strikers', runs: 152, wickets: 5, overs: 18.1 },
    innings: [
      { innings_number: 1, batting_team: 'Melbourne Stars', runs: 149, wickets: 10, overs: '19.5', completed: true },
      { innings_number: 2, batting_team: 'Adelaide Strikers', runs: 152, wickets: 5, overs: '18.1', completed: true },
    ],
  } });
  assert.equal(result?.status, 'COMPLETED');
});

test('does not infer a completed Test match from only two completed innings', () => {
  const result = normalizeBlacff07LiveScore({
    id: 'test-1', status: 'Live', match_format: 'Test', teams: ['India', 'Australia'],
  }, { data: {
    status: 'Live', current_innings: 2,
    innings: [
      { innings_number: 1, batting_team: 'India', runs: 300, wickets: 10, overs: '90.0', completed: true },
      { innings_number: 2, batting_team: 'Australia', runs: 250, wickets: 10, overs: '80.0', completed: true },
    ],
  } });
  assert.equal(result?.status, 'LIVE');
});


test('derives a missing second-innings target from the first innings score',()=>{
 const result=normalizeBlacff07LiveScore({id:'target-1',status:'Live',match_format:'T20',teams:['Team A','Team B']},{data:{status:'Live',current_innings:2,current_score:{team:'Team B',runs:40,wickets:1,overs:5.2},innings:[{innings_number:1,batting_team:'Team A',runs:150,wickets:10,overs:'19.5',completed:true},{innings_number:2,batting_team:'Team B',runs:40,wickets:1,overs:'5.2'}]}});
 assert.ok(result);
 assert.equal(result.target,151);
 assert.equal(result.batting_team,'Team B');
 assert.equal(result.bowling_team,'Team A');
});

test('corrects a Provider TEST format when the match title explicitly says T20I', () => {
  const result = normalizeBlacff07LiveScore({
    id: 185805,
    status: 'Live',
    match_format: 'TEST',
    teams: ['Thailand', 'Philippines'],
    title: 'Thailand vs Philippines',
    tournament: 'Thailand vs Philippines, 2nd T20I - Live',
  }, { data: { status: 'Complete', current_innings: 2, runs: 150, wickets: 10 } });
  assert.ok(result);
  assert.equal(result.format, 'T20');
  assert.equal(result.raw_payload.predictions.match_format, 'T20');
});


test('stale-only reconciliation does not trigger a provider-wide sync', () => {
  assert.equal(shouldRequestProviderSync({ missing: 0, mismatched: 0, databaseOnly: 0 }), false);
});

test('actionable missing, mismatched, or database-only rows trigger reconciliation sync', () => {
  assert.equal(shouldRequestProviderSync({ missing: 1, mismatched: 0, databaseOnly: 0 }), true);
  assert.equal(shouldRequestProviderSync({ missing: 0, mismatched: 1, databaseOnly: 0 }), true);
  assert.equal(shouldRequestProviderSync({ missing: 0, mismatched: 0, databaseOnly: 1 }), true);
});


test('prefers canonical Cricket API environment variables and keeps legacy Render keys compatible', async () => {
  const { getBlacff07Config } = await import('./blacff07-cricket-provider');
  const canonical = getBlacff07Config({
    CRICKET_API_BASE_URL: 'https://bigdaddy-cricket-api.onrender.com',
    CRICKET_API_PROVIDER_ENABLED: 'true',
    CRICKET_BLACFF07_API_BASE_URL: 'https://legacy.example.com',
    CRICKET_BLACFF07_PROVIDER_ENABLED: 'false',
  } as NodeJS.ProcessEnv);
  assert.deepEqual(canonical, { enabled: true, baseUrl: 'https://bigdaddy-cricket-api.onrender.com' });

  const legacy = getBlacff07Config({
    CRICKET_BLACFF07_API_BASE_URL: 'https://bigdaddy-cricket-api.onrender.com',
    CRICKET_BLACFF07_PROVIDER_ENABLED: 'true',
  } as NodeJS.ProcessEnv);
  assert.deepEqual(legacy, { enabled: true, baseUrl: 'https://bigdaddy-cricket-api.onrender.com' });
});


test('keeps generic domestic league overs cap unknown in canonical metadata', () => {
  assert.deepEqual(providerCanonicalMatchMetadata({
    team_a: 'Punjab', team_b: 'Chandigarh', format: 'League-Domestic', tournament: 'Domestic',
  }), { team_a: 'Punjab', team_b: 'Chandigarh', format: 'LEAGUE', overs_limit: 0 });
});

test('canonical metadata resolves known domestic competition formats', () => {
  assert.deepEqual(providerCanonicalMatchMetadata({
    team_a: 'Haryana', team_b: 'Punjab', format: 'League-Domestic', tournament: 'Vijay Hazare Trophy',
  }), { team_a: 'Haryana', team_b: 'Punjab', format: 'ODI', overs_limit: 50 });
});

test('normalizes the dedicated post-live final-result API response for durable final-result persistence', () => {
  const row = normalizeBlacff07LiveScore({
    id: '151657', status: 'LIVE', teams: ['India', 'Sri Lanka'], match_format: 'T20I',
  }, { success: true, code: 200, data: {
    match_id: 151657,
    title: 'India vs Sri Lanka',
    teams: ['India', 'Sri Lanka'],
    status: 'India won by 30 runs',
    result: 'India won by 30 runs',
    current_innings: 2,
    innings: [
      { innings_number: 1, batting_team: 'India', runs: 191, wickets: 8, overs: '20.0', extras: 7 },
      { innings_number: 2, batting_team: 'Sri Lanka', runs: 161, wickets: 7, overs: '20.0', extras: 5 },
    ],
    final_result_only: true,
  } });
  assert.ok(row);
  assert.equal(row.status, 'COMPLETED');
  assert.equal(row.innings_scores.length, 2);
  assert.equal(row.innings_scores[0].runs, 191);
  assert.equal(row.innings_scores[1].runs, 161);
  assert.deepEqual(resolveProviderMatchSettlement(row), {
    kind: 'WINNER', selection: 'A', winner: 'India', providerResult: 'India won by 30 runs',
  });
});

test('live score sync module exposes cache fanout only and contains no provider polling client', async () => {
  const { readFile } = await import('node:fs/promises');
  const { resolve } = await import('node:path');
  const source = await readFile(resolve(process.cwd(), 'backend/src/cricket/blacff07-live-score-sync.ts'), 'utf8');
  assert.ok(source.includes('fanOutCricketLiveScores'));
  assert.doesNotMatch(source, /requestBlacff07|fetch\(|syncBlacff07LiveScores/);
});


test('normalizes compact direct score-push rate metrics and provider win probability', () => {
  const result = normalizeBlacff07LiveScore({
    id: 'direct-1', status: 'SCHEDULED', teams: ['India', 'Australia'],
    team_a: 'India', team_b: 'Australia', title: 'India vs Australia',
  }, { data: {
    status: 'LIVE', current_score: '42/1 (5.2 ov)', run_rate: 7.87,
    wicket_rate: 0.18, strike_rate: 143.2,
    win_probability: { probabilities: { India: 0.61, Australia: 0.39 } },
  } });
  assert.ok(result);
  assert.equal(result.runs, 42);
  assert.equal(result.wickets, 1);
  assert.equal(result.overs, '5.2');
  assert.equal(result.run_rate, 7.87);
  assert.equal(result.wicket_rate, 0.18);
  assert.equal(result.strike_rate, 143.2);
  assert.deepEqual(result.raw_payload.predictions.win_probability, {
    probabilities: { India: 0.61, Australia: 0.39 },
  });
});
