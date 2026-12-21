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
