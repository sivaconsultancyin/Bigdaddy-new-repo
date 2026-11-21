import { ApiClient } from '../../api/client';
import { randomId } from '../../utils/rng';

export const AviatorApi = {
  async getState() {
    return ApiClient.request('/games/aviator/state');
  },

  async placeBet(
    payload: { amount: string; autoCashoutMultiplier?: number | null },
    idempotencyKey?: string,
  ) {
    const key = idempotencyKey ?? randomId('aviator-bet');
    return ApiClient.request('/games/aviator/bet', {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify({
        amount: String(payload.amount),
        autoCashoutMultiplier: payload.autoCashoutMultiplier ?? null,
      }),
    });
  },

  async cashoutBet(payload: { betId: string }) {
    return ApiClient.request('/games/aviator/cashout', {
      method: 'POST',
      body: JSON.stringify({ betId: payload.betId }),
    });
  },
};
