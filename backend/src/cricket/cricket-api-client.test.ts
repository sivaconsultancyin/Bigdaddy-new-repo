import { createHmac } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { submitCricketBetIntent, verifyCricketWebhook } from './cricket-api-client';

test('signs and sends a single bet-intent POST with idempotency', async () => {
  const secret = 'shared-test-secret';
  let calls = 0;
  let lastInit: RequestInit | undefined;
  const fetchMock = async (_url: URL, init: RequestInit) => {
    calls += 1;
    lastInit = init;
    const body = String(init.body);
    const headers = init.headers as Record<string, string>;
    const timestamp = String(headers['x-bigdaddy-timestamp']);
    assert.equal(headers['x-bigdaddy-signature'],
      'sha256=' + createHmac('sha256', secret).update(timestamp + '.' + body).digest('hex'));
    assert.equal(headers['idempotency-key'], 'player-1-bet-1');
    return new Response(JSON.stringify({
      accepted: true, decisionId: 'decision-1', matchId: 'm-1', quoteVersion: 4,
    }), { status: 200 });
  };
  const result = await submitCricketBetIntent('https://cricket.example', secret, {
    eventId: 'evt-1', playerUserId: 'player-1', matchId: 'm-1', marketId: 'market-1', selectionId: 'team-a',
    side: 'BACK', stakePaise: 10000, displayedOdds: 1.9, quoteVersion: 4,
    idempotencyKey: 'player-1-bet-1',
  }, fetchMock as unknown as typeof fetch);
  assert.equal(result.accepted, true);
  assert.equal(calls, 1);
  assert.equal(lastInit?.method, 'POST');
});

test('rejects invalid stake before making a network request', async () => {
  let calls = 0;
  const fetchMock = async () => { calls += 1; return new Response('{}'); };
  await assert.rejects(
    submitCricketBetIntent('https://cricket.example', 's', {
      eventId: 'e', playerUserId: 'player-1', matchId: 'm', marketId: 'x', selectionId: 'a', side: 'BACK',
      stakePaise: 0, displayedOdds: 2, quoteVersion: 1, idempotencyKey: 'k',
    }, fetchMock as unknown as typeof fetch),
    /INVALID_CRICKET_BET_INTENT/,
  );
  assert.equal(calls, 0);
});

test('verifies signed push event and rejects stale or tampered event', () => {
  const body = '{"event_id":"e-1"}';
  const timestamp = '1700000000';
  const secret = 's';
  const signature = 'sha256=' + createHmac('sha256', secret).update(timestamp + '.' + body).digest('hex');
  assert.equal(verifyCricketWebhook(body, timestamp, signature, secret, 1700000000), true);
  assert.equal(verifyCricketWebhook(body + 'x', timestamp, signature, secret, 1700000000), false);
  assert.equal(verifyCricketWebhook(body, timestamp, signature, secret, 1700000400), false);
});

test('rejects incomplete intent and missing shared secret before network request', async () => {
  let calls = 0;
  const fetchMock = async () => { calls += 1; return new Response('{}'); };
  const valid = {
    eventId: 'e', playerUserId: 'player-1', matchId: 'm', marketId: 'x', selectionId: 'a', side: 'BACK' as const,
    stakePaise: 10000, displayedOdds: 2, quoteVersion: 1, idempotencyKey: 'key-12345678',
  };
  await assert.rejects(
    submitCricketBetIntent('https://cricket.example', '', valid, fetchMock as unknown as typeof fetch),
    /INVALID_CRICKET_BET_INTENT/,
  );
  await assert.rejects(
    submitCricketBetIntent('https://cricket.example', 'secret', { ...valid, marketId: '' }, fetchMock as unknown as typeof fetch),
    /INVALID_CRICKET_BET_INTENT/,
  );
  assert.equal(calls, 0);
});
