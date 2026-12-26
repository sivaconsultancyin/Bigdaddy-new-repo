import { ApiClient } from '../../api/client';

export const AviatorApi = {
  async getState() {
    return ApiClient.request('/games/aviator/state');
  },

  async getMyBets() {
    return ApiClient.request<{ bets: any[] }>('/games/aviator/my-bets');
  },

  async placeBet(
    payload: { amount: string; autoCashoutMultiplier?: number | null },
    idempotencyKey?: string,
  ) {
    const user = ApiClient.requireCurrentUser();
    const operation = `aviator-bet:${user.id}:${JSON.stringify({
      amount: String(payload.amount),
      autoCashoutMultiplier: payload.autoCashoutMultiplier ?? null,
    })}`;
    const key = idempotencyKey ?? await ApiClient.pendingKey(operation, 'AVIATOR_BET');
    const result = await ApiClient.request('/games/aviator/bet', {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify({
        amount: String(payload.amount),
        autoCashoutMultiplier: payload.autoCashoutMultiplier ?? null,
      }),
    });
    if (!idempotencyKey) ApiClient.clearPendingKey(operation);
    return result;
  },

  async cashoutBet(payload: { betId: string }) {
    return ApiClient.request('/games/aviator/cashout', {
      method: 'POST',
      body: JSON.stringify({ betId: payload.betId }),
    });
  },

  async cancelBet(payload: { betId: string }) {
    return ApiClient.request('/games/aviator/cancel', {
      method: 'POST',
      body: JSON.stringify({ betId: payload.betId }),
    });
  },
};
