import { ApiClient } from '../../api/client';
import { randomId } from '../../utils/rng';

export const TeenPattiApi = {
  async getState() {
    return ApiClient.request('/games/teen-patti/state');
  },

  async startBoot(payload: { bootAmount: number }) {
    return ApiClient.request('/games/teen-patti/boot', {
      method: 'POST',
      headers: { 'Idempotency-Key': randomId('tp-boot') },
      body: JSON.stringify({ bootAmount: payload.bootAmount }),
    });
  },

  async performAction(payload: { action: 'see' | 'chaal' | 'blind' | 'pack' | 'showdown'; amount?: number }) {
    return ApiClient.request('/games/teen-patti/action', {
      method: 'POST',
      headers: { 'Idempotency-Key': randomId('tp-action') },
      body: JSON.stringify(payload),
    });
  },
};
