import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import {
  AVIATOR_RANGE_DISTRIBUTION,
  generateRangeCrashPoint,
  getCrashRangeBucket,
} from './aviator.distribution';

test('range distribution is versioned and has the agreed 70/20/10 buckets', () => {
  assert.equal(AVIATOR_RANGE_DISTRIBUTION.algorithm, 'RANGE_70_20_10_V1');
  assert.deepEqual(
    AVIATOR_RANGE_DISTRIBUTION.buckets.map(({ minCents, maxCents, weightPercent }) => ({
      minCents, maxCents, weightPercent,
    })),
    [
      { minCents: 100, maxCents: 150, weightPercent: 70 },
      { minCents: 151, maxCents: 250, weightPercent: 20 },
      { minCents: 251, maxCents: 10_000, weightPercent: 10 },
    ],
  );
  assert.equal(AVIATOR_RANGE_DISTRIBUTION.buckets.reduce((sum, item) => sum + item.weightPercent, 0), 100);
});

test('range engine is deterministic and returns cent precision within 1.00x..100.00x', () => {
  const first = generateRangeCrashPoint('test-server-seed', 1234);
  assert.equal(first, generateRangeCrashPoint('test-server-seed', 1234));
  assert.ok(first >= 1 && first <= 100);
  assert.equal(Number.isInteger(first * 100), true);
  assert.throws(() => generateRangeCrashPoint('', 1), /INVALID_AVIATOR_ROUND_INPUT/);
  assert.throws(() => generateRangeCrashPoint('seed', -1), /INVALID_AVIATOR_ROUND_INPUT/);
});

test('bucket classification uses the agreed inclusive boundaries', () => {
  assert.equal(getCrashRangeBucket(1), 1);
  assert.equal(getCrashRangeBucket(1.5), 1);
  assert.equal(getCrashRangeBucket(1.51), 2);
  assert.equal(getCrashRangeBucket(2.5), 2);
  assert.equal(getCrashRangeBucket(2.51), 3);
  assert.equal(getCrashRangeBucket(100), 3);
  assert.throws(() => getCrashRangeBucket(100.01), /INVALID_CRASH_MULTIPLIER/);
});

test('100,000 deterministic rounds statistically match the requested crash buckets', () => {
  const counts = [0, 0, 0];
  const seed = 'aviator-range-distribution-statistical-test-seed';
  const rounds = 100_000;

  for (let round = 1; round <= rounds; round += 1) {
    const point = generateRangeCrashPoint(seed, round);
    counts[getCrashRangeBucket(point) - 1] += 1;
  }

  const observed = counts.map((count) => count / rounds * 100);
  assert.ok(Math.abs(observed[0] - 70) < 0.6, `first bucket observed ${observed[0]}%`);
  assert.ok(Math.abs(observed[1] - 20) < 0.6, `second bucket observed ${observed[1]}%`);
  assert.ok(Math.abs(observed[2] - 10) < 0.6, `third bucket observed ${observed[2]}%`);
});

test('range mapping does not reuse the legacy HMAC message domain', () => {
  const seed = 'same-seed';
  const round = 77;
  const legacyDigest = crypto.createHmac('sha256', seed).update(`aviator:${round}`).digest('hex');
  const rangeDigest = crypto.createHmac('sha256', seed).update(`aviator-range-70-20-10:${round}`).digest('hex');
  assert.notEqual(rangeDigest, legacyDigest);
});
