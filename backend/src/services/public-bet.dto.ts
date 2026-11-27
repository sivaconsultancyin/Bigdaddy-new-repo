/** Public live-bet projection. Never serialize engine bet objects directly. */
export type PublicBetInput = object;

const PUBLIC_BET_FIELDS = ['username', 'type', 'numbers', 'amount', 'betAmount'] as const;

/**
 * Only fields required by the public live-bet UI cross this boundary.
 * In particular, userId, payout data, idempotency keys and arbitrary metadata
 * are deliberately excluded. Authenticated my-bets routes keep their own DTOs.
 */
export function toPublicBet<T extends PublicBetInput>(bet: T): Partial<T> {
  const source = bet as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  for (const field of PUBLIC_BET_FIELDS) {
    const value = source[field];
    if (field === 'numbers' && Array.isArray(value)) {
      output.numbers = value.filter((item) => Number.isInteger(item) && Number(item) >= 0 && Number(item) <= 36);
    } else if (typeof value === 'string' && value.length <= 128) {
      output[field] = value;
    }
  }
  return output as Partial<T>;
}

export function toPublicBets<T extends PublicBetInput>(bets: readonly T[]): Array<Partial<T>> {
  return bets.map(toPublicBet);
}
