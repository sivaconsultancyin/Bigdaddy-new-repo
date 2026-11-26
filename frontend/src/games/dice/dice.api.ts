import { ApiClient } from '../../api/client';

export const DiceApi = {
  async getState(userId?: string) {
    const user = ApiClient.getCurrentSessionUser();
    const targetUserId = userId || user?.id;
    const data = await ApiClient.request('/games/dice/state');
    const allBets = Array.isArray(data?.allBets) ? data.allBets : [];
    return {
      ...data,
      myBets: targetUserId ? allBets.filter((b: any) => b.userId === targetUserId) : [],
    };
  },

  async roll(payload: {
    mode?: 'numbers' | 'slider';
    bets?: Array<{ type: string; amount: string }>;
    betAmount?: string;
    target?: number;
    condition?: 'over' | 'under';
    customClientSeed?: string;
  }) {
    const user = ApiClient.requireCurrentUser();
    const operation = `dice-roll:${user.id}:${JSON.stringify(payload)}`;
    const key = await ApiClient.pendingKey(operation, 'DICE_ROLL');
    const result = await ApiClient.request('/games/dice/roll', {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify(payload),
    });
    ApiClient.clearPendingKey(operation);
    return result;
  },

  async placeBet(
    payload: { bets: Array<{ type: string; amount: string }> },
    idempotencyKey?: string,
  ) {
    const user = ApiClient.requireCurrentUser();
    const operation = `dice-bet:${user.id}:${JSON.stringify(payload)}`;
    const key = idempotencyKey ?? await ApiClient.pendingKey(operation, 'DICE_BET');
    const result = await ApiClient.request('/games/dice/bet', {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify(payload),
    });
    if (!idempotencyKey) ApiClient.clearPendingKey(operation);
    return result;
  },

  async verifyRoll(payload: { serverSeed: string }) {
    return ApiClient.request('/games/dice/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
