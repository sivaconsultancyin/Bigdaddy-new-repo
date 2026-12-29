/**
 * Exact INR arithmetic for game stakes, wallet balances and payouts.
 * Internal representation is paise (1 rupee = 100 paise).
 * Never use Number/Math for money calculations.
 */
export type RupeeInput = string | number | bigint;

export function toPaise(value: RupeeInput): bigint {
  if (typeof value === 'bigint') return value * 100n;
  const raw = String(value).trim();
  const match = /^([+-]?)(\d+)(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) throw new Error('INVALID_RUPEE_AMOUNT');
  const sign = match[1] === '-' ? -1n : 1n;
  const whole = BigInt(match[2]);
  const fraction = BigInt((match[3] ?? '').padEnd(2, '0'));
  return sign * (whole * 100n + fraction);
}

export function fromPaise(paise: bigint): string {
  const negative = paise < 0n;
  const absolute = negative ? -paise : paise;
  const whole = absolute / 100n;
  const fraction = (absolute % 100n).toString().padStart(2, '0');
  return (negative ? '-' : '') + whole.toString() + '.' + fraction;
}

export function addRupees(left: RupeeInput, right: RupeeInput): string {
  return fromPaise(toPaise(left) + toPaise(right));
}

export function subtractRupees(left: RupeeInput, right: RupeeInput): string {
  return fromPaise(toPaise(left) - toPaise(right));
}

/** Multiply rupees by a multiplier expressed in basis points; round half-up to paise. */
export function multiplyRupeesByBps(amount: RupeeInput, multiplierBps: bigint | number): string {
  const bps = typeof multiplierBps === 'bigint' ? multiplierBps : BigInt(multiplierBps);
  if (bps < 0n) throw new Error('INVALID_MULTIPLIER');
  const product = toPaise(amount) * bps;
  const rounded = (product + 5000n) / 10000n;
  return fromPaise(rounded);
}

/** Multiply a stake by an integer odds multiplier without losing paise. */
export function multiplyRupees(amount: RupeeInput, multiplier: bigint | number): string {
  const factor = typeof multiplier === 'bigint' ? multiplier : BigInt(multiplier);
  if (factor < 0n) throw new Error('INVALID_MULTIPLIER');
  return fromPaise(toPaise(amount) * factor);
}

export function formatINR(value: RupeeInput): string {
  const amount = fromPaise(toPaise(value));
  const negative = amount.startsWith('-');
  const unsigned = negative ? amount.slice(1) : amount;
  const [whole, fraction] = unsigned.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return '₹' + (negative ? '-' : '') + grouped + '.' + fraction;
}
