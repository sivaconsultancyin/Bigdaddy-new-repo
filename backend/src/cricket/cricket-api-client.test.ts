import { createHmac } from 'node:crypto';
import { submitCricketBetIntent, verifyCricketWebhook } from './cricket-api-client';

describe('Cricket API integration contract', () => {
  it('signs and sends a single bet-intent POST with idempotency', async () => {
    const secret = 'shared-test-secret';
    const fetchMock = jest.fn(async (_url: URL, init: RequestInit) => {
      const body = String(init.body);
      const timestamp = String((init.headers as Record<string, string>)['x-bigdaddy-timestamp']);
      expect((init.headers as Record<string, string>)['x-bigdaddy-signature']).toBe(
        'sha256=' + createHmac('sha256', secret).update(timestamp + '.' + body).digest('hex'),
      );
      return new Response(JSON.stringify({
        accepted: true, decisionId: 'decision-1', matchId: 'm-1', quoteVersion: 4,
      }), { status: 200 });
    });
    const result = await submitCricketBetIntent('https://cricket.example', secret, {
      eventId: 'evt-1', matchId: 'm-1', marketId: 'market-1', selectionId: 'team-a',
      side: 'BACK', stakePaise: 10000, displayedOdds: 1.9, quoteVersion: 4,
      idempotencyKey: 'player-1-bet-1',
    }, fetchMock as unknown as typeof fetch);
    expect(result.accepted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.method).toBe('POST');
  });

  it('rejects invalid stake before making a network request', async () => {
    const fetchMock = jest.fn();
    await expect(submitCricketBetIntent('https://cricket.example', 's', {
      eventId: 'e', matchId: 'm', marketId: 'x', selectionId: 'a', side: 'BACK',
      stakePaise: 0, displayedOdds: 2, quoteVersion: 1, idempotencyKey: 'k',
    }, fetchMock as unknown as typeof fetch)).rejects.toThrow('INVALID_CRICKET_BET_INTENT');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('verifies signed push event and rejects stale or tampered event', () => {
    const body = '{"event_id":"e-1"}';
    const timestamp = '1700000000';
    const secret = 's';
    const signature = 'sha256=' + createHmac('sha256', secret).update(timestamp + '.' + body).digest('hex');
    expect(verifyCricketWebhook(body, timestamp, signature, secret, 1700000000)).toBe(true);
    expect(verifyCricketWebhook(body + 'x', timestamp, signature, secret, 1700000000)).toBe(false);
    expect(verifyCricketWebhook(body, timestamp, signature, secret, 1700000400)).toBe(false);
  });
});
