import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getBlacff07Config, requestBlacff07 } from './blacff07-cricket-provider';

test('outbound Cricket API provider is always disabled in push-only mode', () => {
  assert.deepEqual(getBlacff07Config({}), { enabled: false, baseUrl: '' });
  assert.deepEqual(getBlacff07Config({
    CRICKET_BLACFF07_PROVIDER_ENABLED: 'true',
    CRICKET_BLACFF07_API_BASE_URL: 'https://example.test',
  }), { enabled: false, baseUrl: '' });
});

test('every outbound Cricket API request fails closed without invoking fetch', async () => {
  let fetchCalls = 0;
  const fakeFetch: typeof fetch = async () => {
    fetchCalls += 1;
    return new Response('{}', { status: 200 });
  };
  await assert.rejects(
    requestBlacff07('live-matches', undefined, {
      config: { enabled: true, baseUrl: 'https://example.test' },
      fetchImpl: fakeFetch,
    }),
    /CRICKET_PROVIDER_PULL_DISABLED/,
  );
  assert.equal(fetchCalls, 0);
});
