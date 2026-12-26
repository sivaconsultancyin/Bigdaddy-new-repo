import crypto from 'node:crypto';

/**
 * Publicly document this as a crash-point distribution, not an RTP guarantee.
 * The 70/20/10 weights describe crash-point buckets only.
 */
export const AVIATOR_RANGE_DISTRIBUTION = {
  algorithm: 'RANGE_70_20_10_V1',
  buckets: [
    { minCents: 100, maxCents: 150, weightPercent: 70 },
    { minCents: 151, maxCents: 250, weightPercent: 20 },
    { minCents: 251, maxCents: 10_000, weightPercent: 10 },
  ],
  maxMultiplier: 100,
} as const;

const SAMPLE_SPACE = 1n << 52n;
const FIRST_BUCKET_END = (SAMPLE_SPACE * 70n) / 100n;
const SECOND_BUCKET_END = (SAMPLE_SPACE * 90n) / 100n;

/**
 * Deterministic, seed-verifiable alternative crash distribution.
 * Uses the same cryptographic HMAC construction as the existing game, but a
 * separately versioned mapping. Existing HMAC results are not changed.
 */
export function generateRangeCrashPoint(serverSeed: string, roundNumber: number): number {
  if (!serverSeed || !Number.isSafeInteger(roundNumber) || roundNumber < 0) {
    throw new Error('INVALID_AVIATOR_ROUND_INPUT');
  }

  const digest = crypto
    .createHmac('sha256', serverSeed)
    .update(`aviator-range-70-20-10:${roundNumber}`)
    .digest('hex');
  const sample = BigInt(`0x${digest.slice(0, 13)}`);

  let bucketStart: bigint;
  let bucketEnd: bigint;
  let minCents: number;
  let maxCents: number;

  if (sample < FIRST_BUCKET_END) {
    bucketStart = 0n;
    bucketEnd = FIRST_BUCKET_END;
    minCents = 100;
    maxCents = 150;
  } else if (sample < SECOND_BUCKET_END) {
    bucketStart = FIRST_BUCKET_END;
    bucketEnd = SECOND_BUCKET_END;
    minCents = 151;
    maxCents = 250;
  } else {
    bucketStart = SECOND_BUCKET_END;
    bucketEnd = SAMPLE_SPACE;
    minCents = 251;
    maxCents = 10_000;
  }

  const bucketWidth = bucketEnd - bucketStart;
  const bucketSize = BigInt(maxCents - minCents + 1);
  const offset = sample - bucketStart;
  const index = Number((offset * bucketSize) / bucketWidth);
  const safeIndex = Math.min(maxCents - minCents, Math.max(0, index));
  return (minCents + safeIndex) / 100;
}

export function getCrashRangeBucket(multiplier: number): 1 | 2 | 3 {
  if (!Number.isFinite(multiplier) || multiplier < 1 || multiplier > 100) {
    throw new Error('INVALID_CRASH_MULTIPLIER');
  }
  if (multiplier <= 1.5) return 1;
  if (multiplier <= 2.5) return 2;
  return 3;
}
