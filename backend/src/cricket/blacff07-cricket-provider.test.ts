import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getBlacff07Config, requestBlacff07 } from './blacff07-cricket-provider';

test('provider configuration remains available for signed push status', () => {
  assert.deepEqual(getBlacff07Config({}), { enabled: false, baseUrl: '' });
  assert.equal(getBlacff07Config({ CRICKET_BLACFF07_API_BASE_URL: 'https://example.test' }).enabled, false);
  assert.equal(getBlacff07Config({
    CRICKET_BLACFF07_PROVIDER_ENABLED: 'true',
    CRICKET_BLACFF07_API_BASE_URL: 'https://example.test/',
  }).baseUrl, 'https://example.test');
});

test('all legacy provider pull calls fail closed without invoking fetch', async () => {
  let requests = 0;
  const fakeFetch: typeof fetch = async () => {
    requests += 1;
    throw new Error('fetch must not be called');
  };
  await assert.rejects(
    requestBlacff07('live-matches', undefined, {
      config: { enabled: true, baseUrl: 'https://example.test' },
      fetchImpl: fakeFetch,
    }),
    /CRICKET_PROVIDER_PULL_DISABLED/,
  );
  await assert.rejects(
    requestBlacff07('match/result', '151657', {
      config: { enabled: true, baseUrl: 'https://example.test' },
      fetchImpl: fakeFetch,
    }),
    /CRICKET_PROVIDER_PULL_DISABLED/,
  );
  assert.equal(requests, 0);
});
