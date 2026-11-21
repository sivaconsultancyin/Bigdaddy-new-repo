import { ApiClient } from '../../api/client';
import { randomId } from '../../utils/rng';

export type RouletteBetPayload = {
  bets: Array<{ type: string; numbers: number[]; amount: string }>;
};

export function buildRouletteBetOperation(
  userId: string,
  roundId: string,
  payload: RouletteBetPayload,
): string {
  const user = String(userId ?? '').trim();
  const round = String(roundId ?? '').trim();
  if (!user || !round || !Array.isArray(payload?.bets) || payload.bets.length === 0) {
    throw new Error('ROULETTE_BET_INTENT_REQUIRED');
  }

  const canonicalPayload = {
    bets: payload.bets.map((bet) => ({
      type: String(bet.type ?? '').trim(),
      numbers: Array.isArray(bet.numbers) ? [...bet.numbers] : [],
      amount: String(bet.amount ?? '').trim(),
    })),
  };
  return `roulette-bet:${user}:${round}:${JSON.stringify(canonicalPayload)}`;
}

export const RouletteApi = {
  async getState() {
    return ApiClient.request('/games/roulette/state');
  },

  async spin(payload: RouletteBetPayload) {
    return ApiClient.request('/games/roulette/spin', {
      method: 'POST',
      headers: { 'Idempotency-Key': randomId('roulette-spin') },
      body: JSON.stringify(payload),
    });
  },

  async placeBet(payload: RouletteBetPayload, roundId: string, userId: string) {
    const user = ApiClient.getCurrentSessionUser();
    const effectiveUserId = userId || user?.id;
    if (!effectiveUserId) {
      throw new Error('Authentication required. Please sign in.');
    }
    const operation = buildRouletteBetOperation(effectiveUserId, roundId, payload);
    const idempotencyKey = await ApiClient.pendingKey(operation, 'ROULETTE_BET');
    try {
      return await ApiClient.request('/games/roulette/bet', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(payload),
      });
    } finally {
      ApiClient.clearPendingKey(operation);
    }
  },
};
