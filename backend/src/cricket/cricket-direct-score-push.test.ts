import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { verifyDirectScorePushSignature } from './direct-score-push-auth';

const secret = 'test-direct-score-secret';
const nowMs = 1_800_000_000_000;
const timestamp = String(Math.floor(nowMs / 1000));
const body = Buffer.from(JSON.stringify({
  match_id: 'match-1', event_type: 'live_score', score: '42/1 (5.2 ov)',
  run_rate: 7.87, wicket_rate: 0.18, strike_rate: 143.2, win_probability: 0.61,
}));
function signature(raw = body, time = timestamp): string {
  return 'sha256=' + createHmac('sha256', secret).update(time, 'ascii').update('.', 'ascii').update(raw).digest('hex');
}

test('accepts a valid timestamped HMAC over the exact decompressed request body', () => {
  assert.equal(verifyDirectScorePushSignature(body, timestamp, signature(), secret, nowMs), true);
});

test('rejects a changed body or signature', () => {
  assert.equal(verifyDirectScorePushSignature(Buffer.from(body.toString() + ' '), timestamp, signature(), secret, nowMs), false);
  assert.equal(verifyDirectScorePushSignature(body, timestamp, 'sha256=' + '0'.repeat(64), secret, nowMs), false);
});

test('rejects expired timestamps, missing secrets and invalid body sizes', () => {
  const expired = String(Number(timestamp) - 301);
  assert.equal(verifyDirectScorePushSignature(body, expired, signature(body, expired), secret, nowMs), false);
  assert.equal(verifyDirectScorePushSignature(body, timestamp, signature(), '', nowMs), false);
  assert.equal(verifyDirectScorePushSignature(Buffer.alloc(64 * 1024 + 1), timestamp, signature(), secret, nowMs), false);
});
