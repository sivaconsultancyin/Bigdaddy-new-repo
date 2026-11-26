import { ApiClient } from '../../api/client';

export const AndarBaharApi = {
  async getState() {
    return ApiClient.request('/games/andar-bahar/state');
  },

  async placeBet(payload: { bets: Array<{ type: string; amount: string }> }) {
    const user = ApiClient.requireCurrentUser();
    const operation = `andar-bahar-bet:${user.id}:${JSON.stringify(payload)}`;
    const key = await ApiClient.pendingKey(operation, 'ANDAR_BAHAR_BET');
    const result = await ApiClient.request('/games/andar-bahar/bet', {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify(payload),
    });
    ApiClient.clearPendingKey(operation);
    return result;
  },
};
