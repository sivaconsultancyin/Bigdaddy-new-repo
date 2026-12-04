import { createHash } from 'node:crypto';

/** Public live-bet projection. Never serialize engine bet objects directly. */
export type PublicBetInput = object;

/** Stable opaque identifier for matching public snapshots with a bet response. */
export function toPublicBetId(internalId: unknown): string | undefined {
  if (typeof internalId !== 'string' || internalId.length === 0 || internalId.length > 128) return undefined;
  return createHash('sha256').update(internalId).digest('hex');
}

const PUBLIC_BET_FIELDS = ['username', 'type', 'numbers', 'amount', 'betAmount'] as const;
const PUBLIC_BET_STATUSES = new Set(['PENDING', 'WON', 'LOST', 'CANCELLED']);

/**
 * Only fields required by the public live-bet UI cross this boundary.
 * In particular, userId, generic payout data, idempotency keys and arbitrary metadata
 * are deliberately excluded. Only validated Aviator settlement fields are exposed. Authenticated my-bets routes keep their own DTOs.
 */
export function toPublicBet<T extends PublicBetInput>(bet: T): Partial<T> & { publicBetId?: string } {
  const source = bet as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  const publicBetId = toPublicBetId(source.id);
  if (publicBetId) output.publicBetId = publicBetId;
  for (const field of PUBLIC_BET_FIELDS) {
    const value = source[field];
    if (field === 'numbers' && Array.isArray(value)) {
      output.numbers = value.filter((item) => Number.isInteger(item) && Number(item) >= 0 && Number(item) <= 36);
    } else if (typeof value === 'string' && value.length <= 128) {
      output[field] = value;
    }
  }
  // Aviator's public All Bets feed needs settlement outcome details. These are
  // explicitly allowlisted and validated; private identifiers and metadata stay redacted.
  if (typeof source.status === 'string' && PUBLIC_BET_STATUSES.has(source.status)) {
    output.status = source.status;
  }
  if (typeof source.cashedOutMultiplier === 'number' &&
      Number.isFinite(source.cashedOutMultiplier) &&
      source.cashedOutMultiplier >= 1 &&
      source.cashedOutMultiplier <= 100000) {
    output.cashedOutMultiplier = source.cashedOutMultiplier;
  }
  const winAmount = source.winAmount;
  if ((typeof winAmount === 'string' || typeof winAmount === 'number') &&
      /^\\d{1,30}(?:\\.\\d{1,2})?$/.test(String(winAmount))) {
    output.winAmount = String(winAmount);
  }
  return output as unknown as Partial<T> & { publicBetId?: string };
}

export function toPublicBets<T extends PublicBetInput>(bets: readonly T[]): Array<Partial<T> & { publicBetId?: string }> {
  return bets.map(toPublicBet);
}

/**
 * Public live-feed sockets support native clients that legitimately omit Origin.
 * Origin is a browser cross-site control, not authentication; sensitive user data
 * must remain excluded from every public snapshot regardless of this decision.
 */
export function isPublicWebSocketOriginAllowed(
  origin: string | undefined,
  hostHeader: string | undefined,
  isOriginAllowed: (origin: string, hostHeader?: string) => boolean,
): boolean {
  return !origin || isOriginAllowed(origin, hostHeader);
}

/** Keep authenticated per-player bet details scoped to the requesting player. */
export function toPlayerBets<T extends { userId?: unknown }>(bets: readonly T[], userId: string): T[] {
  return bets.filter((bet) => bet.userId === userId);
}
