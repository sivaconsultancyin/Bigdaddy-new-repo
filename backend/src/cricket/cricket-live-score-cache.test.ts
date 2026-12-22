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
