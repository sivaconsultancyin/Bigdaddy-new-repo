import { ApiClient } from '../../api/client';
import { randomId } from '../../utils/rng';

export const AndarBaharApi = {
  async getState() {
    return ApiClient.request('/games/andar-bahar/state');
  },

  async placeBet(payload: { bets: Array<{ type: string; amount: string }> }) {
    return ApiClient.request('/games/andar-bahar/bet', {
      method: 'POST',
      headers: { 'Idempotency-Key': randomId('andar-bahar') },
      body: JSON.stringify(payload),
    });
  },
};
