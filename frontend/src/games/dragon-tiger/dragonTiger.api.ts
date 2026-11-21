import { ApiClient } from '../../api/client';

export type DragonTigerBetPayload = {
  bets: Array<{ type: string; amount: string }>;
};

export function buildDragonTigerBetOperation(
  userId: string,
  payload: DragonTigerBetPayload,
): string {
  const user = String(userId ?? '').trim();
  if (!user || !Array.isArray(payload?.bets) || payload.bets.length === 0) {
    throw new Error('DRAGON_TIGER_BET_INTENT_REQUIRED');
  }
  const canonicalPayload = {
    bets: payload.bets.map((bet) => ({
      type: String(bet.type ?? '').trim().toLowerCase(),
      amount: String(bet.amount ?? '').trim(),
    })),
  };
  return `dragon-tiger-bet:${user}:${JSON.stringify(canonicalPayload)}`;
}

export const DragonTigerApi = {
  async getState() {
    return ApiClient.request('/games/dragon-tiger/state');
  },

  async placeBet(payload: DragonTigerBetPayload, userId: string) {
    const user = ApiClient.getCurrentSessionUser();
    const effectiveUserId = userId || user?.id;
    if (!effectiveUserId) {
      throw new Error('Authentication required. Please sign in.');
    }
    const operation = buildDragonTigerBetOperation(effectiveUserId, payload);
    const idempotencyKey = await ApiClient.pendingKey(operation, 'DRAGON_TIGER_BET');
    try {
      return await ApiClient.request('/games/dragon-tiger/bet', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({
          bets: payload.bets.map((b) => ({
            type: String(b.type).toLowerCase(),
            amount: String(b.amount),
          })),
        }),
      });
    } finally {
      ApiClient.clearPendingKey(operation);
    }
  },
};
