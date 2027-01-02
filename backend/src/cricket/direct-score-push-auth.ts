import { createHmac, timingSafeEqual } from 'node:crypto';

export const DIRECT_SCORE_MAX_CLOCK_SKEW_SECONDS = 300;
export const DIRECT_SCORE_MAX_BODY_BYTES = 64 * 1024;

/** Verify the exact uncompressed JSON bytes after Express has inflated gzip. */
export function verifyDirectScorePushSignature(
  rawBody: unknown,
  timestamp: string,
  signature: string,
  secret: string,
  nowMs = Date.now(),
): boolean {
  if (!secret || !Buffer.isBuffer(rawBody) || rawBody.length === 0 ||
      rawBody.length > DIRECT_SCORE_MAX_BODY_BYTES) return false;
  if (!/^\\d{10}$/.test(timestamp) || !/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;
  const seconds = Number(timestamp);
  if (!Number.isSafeInteger(seconds) ||
      Math.abs(Math.floor(nowMs / 1000) - seconds) > DIRECT_SCORE_MAX_CLOCK_SKEW_SECONDS) return false;
  const expected = createHmac('sha256', secret)
    .update(timestamp, 'ascii').update('.', 'ascii').update(rawBody).digest();
  const supplied = Buffer.from(signature.slice(7), 'hex');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
