import { ApiClient } from '../../api/client';
import { randomId } from '../../utils/rng';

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
    return ApiClient.request('/games/dice/roll', {
      method: 'POST',
      headers: { 'Idempotency-Key': randomId('dice-roll') },
      body: JSON.stringify(payload),
    });
  },

  async placeBet(
    payload: { bets: Array<{ type: string; amount: string }> },
    idempotencyKey = randomId('dice-bet'),
  ) {
    return ApiClient.request('/games/dice/bet', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    });
  },

  async verifyRoll(payload: { serverSeed: string }) {
    return ApiClient.request('/games/dice/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
