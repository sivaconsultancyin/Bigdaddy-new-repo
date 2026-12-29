import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getCricketLiveScoreSnapshot,
  resetCricketLiveScoreCacheForTests,
  setCricketLiveScoreSnapshot,
} from './cricket-live-score-cache';

test('cricket live score snapshot is retained in memory for WebSocket subscribers', async () => {
  const previousRedisUrl = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  resetCricketLiveScoreCacheForTests();
  const scores = [{ matchId: 'test-match-1', runs: 42, wickets: 1, scoreText: '42/1' }];
  try {
    await setCricketLiveScoreSnapshot(scores);
    assert.deepEqual(await getCricketLiveScoreSnapshot(), scores);
  } finally {
    resetCricketLiveScoreCacheForTests();
    if (previousRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousRedisUrl;
  }
});


test('empty live score snapshots are cached to avoid repeated fallback reads', async () => {
  const previousRedisUrl = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  resetCricketLiveScoreCacheForTests();
  try {
    await setCricketLiveScoreSnapshot([]);
    assert.deepEqual(await getCricketLiveScoreSnapshot(), []);
  } finally {
    resetCricketLiveScoreCacheForTests();
    if (previousRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousRedisUrl;
  }
});

test('incremental provider updates preserve other matches and replace only the updated match', async () => {
  const previousRedisUrl = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  resetCricketLiveScoreCacheForTests();
  try {
    await setCricketLiveScoreSnapshot([
      { matchId: 'match-a', status: 'LIVE', runs: 42, wickets: 1, overs: '5.0', scoreText: '42/1' },
      { matchId: 'match-b', status: 'LIVE', runs: 80, wickets: 2, overs: '10.0', scoreText: '80/2' },
    ] as any);
    await setCricketLiveScoreSnapshot([
      { matchId: 'match-a', status: 'LIVE', runs: 51, wickets: 1, overs: '6.0', scoreText: '51/1' },
    ] as any);
    const snapshot = await getCricketLiveScoreSnapshot();
    assert.equal(snapshot.length, 2);
    assert.equal(snapshot.find((row) => row.matchId === 'match-a')?.runs, 51);
    assert.equal(snapshot.find((row) => row.matchId === 'match-b')?.runs, 80);
  } finally {
    resetCricketLiveScoreCacheForTests();
    if (previousRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousRedisUrl;
  }
});

test('empty or partial provider updates do not erase last known-good score fields', async () => {
  const previousRedisUrl = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  resetCricketLiveScoreCacheForTests();
  try {
    await setCricketLiveScoreSnapshot([
      { matchId: 'match-a', status: 'LIVE', runs: 51, wickets: 1, overs: '6.0', scoreText: '51/1', inningsScores: [{ inningsNumber: 1, runs: 51 }] },
    ] as any);
    await setCricketLiveScoreSnapshot([]);
    await setCricketLiveScoreSnapshot([
      { matchId: 'match-a', status: 'LIVE', runs: 58, wickets: null, overs: null, scoreText: '', inningsScores: [] },
    ] as any);
    const snapshot = await getCricketLiveScoreSnapshot();
    assert.equal(snapshot.length, 1);
    assert.equal(snapshot[0].runs, 58);
    assert.equal(snapshot[0].wickets, 1);
    assert.equal(snapshot[0].overs, '6.0');
    assert.equal(snapshot[0].scoreText, '51/1');
    assert.deepEqual(snapshot[0].inningsScores, [{ inningsNumber: 1, runs: 51 }]);
  } finally {
    resetCricketLiveScoreCacheForTests();
    if (previousRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousRedisUrl;
  }
});

test('full batting and bowling scorecard is retained in cache and on partial updates', async () => {
  const previousRedisUrl = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  resetCricketLiveScoreCacheForTests();
  const scorecard = [{
    innings_number: 1,
    batting_team: 'India',
    runs: 120,
    wickets: 2,
    overs: '15.0',
    batting: [{ name: 'Batter One', runs: 55, balls: 34, fours: 6, sixes: 2, strike_rate: 161.76 }],
    bowling: [{ name: 'Bowler One', overs: '3.0', maidens: 0, runs: 21, wickets: 1, economy: 7 }],
    extras: 5,
    extras_detail: { wides: 2, no_balls: 1, byes: 2, total: 5 },
    fall_of_wickets: [{ wicket: 1, score: 70, over: '9.2', player: 'Batter Two' }],
  }];
  try {
    await setCricketLiveScoreSnapshot([{ matchId: 'scorecard-match', inningsScores: scorecard, scorecard: scorecard, scorecardAvailable: true }]);
    await setCricketLiveScoreSnapshot([{ matchId: 'scorecard-match', runs: 125, inningsScores: [], scorecard: [] }]);
    const snapshot = await getCricketLiveScoreSnapshot();
    assert.deepEqual(snapshot[0].inningsScores, scorecard);
    assert.deepEqual(snapshot[0].scorecard, scorecard);
    assert.equal(snapshot[0].scorecardAvailable, true);
    assert.equal((snapshot[0].inningsScores as any[])[0].batting[0].name, 'Batter One');
    assert.equal((snapshot[0].inningsScores as any[])[0].bowling[0].name, 'Bowler One');
    assert.equal((snapshot[0].inningsScores as any[])[0].fall_of_wickets[0].score, 70);
  } finally {
    resetCricketLiveScoreCacheForTests();
    if (previousRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousRedisUrl;
  }
});

test('captures and retains the first innings total across the second-innings transition', async () => {
  const previousRedisUrl = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  resetCricketLiveScoreCacheForTests();
  try {
    const updatedAt = new Date().toISOString();
    await setCricketLiveScoreSnapshot([{
      matchId: 'innings-transition', status: 'LIVE', currentInnings: 1,
      runs: 188, wickets: 10, updatedAt,
    }]);
    await setCricketLiveScoreSnapshot([{
      matchId: 'innings-transition', status: 'LIVE', currentInnings: 2,
      runs: 41, wickets: 1, updatedAt,
    }]);
    await setCricketLiveScoreSnapshot([{
      matchId: 'innings-transition', status: 'LIVE', currentInnings: 2,
      runs: 55, wickets: 2, updatedAt,
    }]);
    const snapshot = await getCricketLiveScoreSnapshot();
    assert.equal(snapshot[0].runs, 55);
    assert.equal(snapshot[0].firstInningsRuns, 188);
  } finally {
    resetCricketLiveScoreCacheForTests();
    if (previousRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousRedisUrl;
  }
});

test('stale LIVE cache entries retain the score but downgrade status to UNKNOWN', async () => {
  const previousRedisUrl = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  resetCricketLiveScoreCacheForTests();
  try {
    await setCricketLiveScoreSnapshot([{
      matchId: 'stale-match',
      status: 'LIVE',
      runs: 144,
      wickets: 3,
      scoreText: '144/3',
      updatedAt: new Date(Date.now() - 4 * 60 * 1000).toISOString(),
    }]);
    const snapshot = await getCricketLiveScoreSnapshot();
    assert.equal(snapshot[0].status, 'UNKNOWN');
    assert.equal(snapshot[0].runs, 144);
    assert.equal(snapshot[0].scoreText, '144/3');
  } finally {
    resetCricketLiveScoreCacheForTests();
    if (previousRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousRedisUrl;
  }
});

test('LIVE cache entries without a provider timestamp are downgraded to UNKNOWN', async () => {
  const previousRedisUrl = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  resetCricketLiveScoreCacheForTests();
  try {
    await setCricketLiveScoreSnapshot([{ matchId: 'missing-time', status: 'LIVE', runs: 25, wickets: 1 }]);
    const snapshot = await getCricketLiveScoreSnapshot();
    assert.equal(snapshot[0].status, 'UNKNOWN');
    assert.equal(snapshot[0].runs, 25);
  } finally {
    resetCricketLiveScoreCacheForTests();
    if (previousRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousRedisUrl;
  }
});

test('a LIVE update without a timestamp cannot inherit an earlier fresh timestamp', async () => {
  const previousRedisUrl = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  resetCricketLiveScoreCacheForTests();
  try {
    await setCricketLiveScoreSnapshot([{
      matchId: 'missing-time-update', status: 'LIVE', runs: 20, wickets: 0,
      updatedAt: new Date().toISOString(),
    }]);
    await setCricketLiveScoreSnapshot([{
      matchId: 'missing-time-update', status: 'LIVE', runs: 25, wickets: 1,
      updatedAt: null, last_synced_at: new Date().toISOString(),
    }] as any);
    const snapshot = await getCricketLiveScoreSnapshot();
    assert.equal(snapshot[0].status, 'UNKNOWN');
    assert.equal(snapshot[0].runs, 25);
  } finally {
    resetCricketLiveScoreCacheForTests();
    if (previousRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousRedisUrl;
  }
});
