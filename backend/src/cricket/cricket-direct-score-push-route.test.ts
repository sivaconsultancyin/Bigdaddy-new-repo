import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { gzipSync } from 'node:zlib';
import { test } from 'node:test';
import { cricketRouter } from './cricket.routes';
import { getCricketLiveScoreSnapshot, resetCricketLiveScoreCacheForTests } from './cricket-live-score-cache';
import { resetSportsPushCacheForTests } from '../sports/sports-push-cache';

const secret = 'direct-score-route-test-secret';

function signedHeaders(body: Buffer) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = 'sha256=' + createHmac('sha256', secret)
    .update(timestamp, 'ascii').update('.', 'ascii').update(body).digest('hex');
  return {
    'content-type': 'application/json',
    'content-encoding': 'gzip',
    'x-cricket-timestamp': timestamp,
    'x-cricket-signature': signature,
  };
}

test('direct score endpoint accepts Start once, ingests compact metrics, and deduplicates unchanged score', async () => {
  const previousSecret = process.env.CRICKET_SCORE_PUSH_SECRET;
  const previousRedis = process.env.REDIS_URL;
  process.env.CRICKET_SCORE_PUSH_SECRET = secret;
  delete process.env.REDIS_URL;
  resetCricketLiveScoreCacheForTests();

  const app = express();
  app.use(express.json({
    limit: '8mb',
    verify: (req, _res, buffer) => { (req as any).rawBody = Buffer.from(buffer); },
  }));
  app.use('/api/cricket', cricketRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const endpoint = 'http://127.0.0.1:' + address.port + '/api/cricket/score-update';
  const matchId = 'direct-' + randomUUID();

  try {
    const startBody = Buffer.from(JSON.stringify({
      match_id: matchId, event_type: 'match_started', team_a: 'Team A', team_b: 'Team B',
    }));
    const started = await fetch(endpoint, {
      method: 'POST', headers: signedHeaders(startBody), body: gzipSync(startBody),
    });
    assert.equal(started.status, 202);
    // Simulate a backend process restart: fixture metadata is recoverable from the existing score cache.
    resetSportsPushCacheForTests();

    const scoreBody = Buffer.from(JSON.stringify({
      match_id: matchId, event_type: 'live_score', score: '42/1 (5.2 ov)',
      run_rate: 7.87, wicket_rate: 0.18, strike_rate: 143.2, win_probability: null,
    }));
    const first = await fetch(endpoint, {
      method: 'POST', headers: signedHeaders(scoreBody), body: gzipSync(scoreBody),
    });
    assert.equal(first.status, 202);
    const scores = await getCricketLiveScoreSnapshot();
    const saved: any = scores.find((row: any) => row.matchId === matchId);
    assert.ok(saved);
    assert.equal(saved.runs, 42);
    assert.equal(saved.wickets, 1);
    assert.equal(saved.runRate, 7.87);
    assert.equal(saved.wicketRate, 0.18);
    assert.equal(saved.strikeRate, 143.2);

    const secondInningsBody = Buffer.from(JSON.stringify({
      match_id: matchId, event_type: 'live_score', score: '2/0 (0.4 ov)',
      run_rate: 3, wicket_rate: 0, strike_rate: 50, win_probability: null,
    }));
    const secondInnings = await fetch(endpoint, {
      method: 'POST', headers: signedHeaders(secondInningsBody), body: gzipSync(secondInningsBody),
    });
    assert.equal(secondInnings.status, 202);
    const afterInningsChange = await getCricketLiveScoreSnapshot();
    const secondInningsSaved: any = afterInningsChange.find((row: any) => row.matchId === matchId);
    assert.equal(secondInningsSaved.currentInnings, 2);
    assert.equal(secondInningsSaved.runs, 2);

    const duplicate = await fetch(endpoint, {
      method: 'POST', headers: signedHeaders(secondInningsBody), body: gzipSync(secondInningsBody),
    });
    assert.equal(duplicate.status, 202);
    const duplicateBody = await duplicate.json() as any;
    assert.equal(duplicateBody.duplicate, true);

    const badSignature = await fetch(endpoint, {
      method: 'POST',
      headers: { ...signedHeaders(secondInningsBody), 'x-cricket-signature': 'sha256=' + '0'.repeat(64) },
      body: gzipSync(secondInningsBody),
    });
    assert.equal(badSignature.status, 401);
  } finally {
    server.close();
    await once(server, 'close');
    resetCricketLiveScoreCacheForTests();
    if (previousSecret === undefined) delete process.env.CRICKET_SCORE_PUSH_SECRET;
    else process.env.CRICKET_SCORE_PUSH_SECRET = previousSecret;
    if (previousRedis === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousRedis;
  }
});
