import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getBlacff07Config, requestBlacff07 } from './blacff07-cricket-provider';

test('provider stays disabled unless both explicit enable flag and base URL are configured', () => {
  assert.deepEqual(getBlacff07Config({}), { enabled: false, baseUrl: '' });
  assert.equal(getBlacff07Config({ CRICKET_BLACFF07_API_BASE_URL: 'https://example.test' }).enabled, false);
  assert.equal(getBlacff07Config({ CRICKET_BLACFF07_PROVIDER_ENABLED: 'true' }).enabled, false);
  assert.equal(getBlacff07Config({
    CRICKET_BLACFF07_PROVIDER_ENABLED: 'true',
    CRICKET_BLACFF07_API_BASE_URL: 'https://example.test/',
  }).baseUrl, 'https://example.test');
});

test('rejects insecure remote provider URLs and invalid match IDs', async () => {
  assert.equal(getBlacff07Config({
    CRICKET_BLACFF07_PROVIDER_ENABLED: 'true',
    CRICKET_BLACFF07_API_BASE_URL: 'http://example.test',
  }).enabled, false);
  await assert.rejects(
    requestBlacff07('score', '../admin', { config: { enabled: true, baseUrl: 'https://example.test' } }),
    /CRICKET_PROVIDER_INVALID_MATCH_ID/,
  );
});

test('calls only the documented upstream endpoint and returns JSON', async () => {
  let requested = '';
  const fakeFetch: typeof fetch = async (input) => {
    requested = String(input);
    return new Response(JSON.stringify({ success: true, matches: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const data = await requestBlacff07('live-matches', undefined, {
    config: { enabled: true, baseUrl: 'https://example.test' },
    fetchImpl: fakeFetch,
  });
  assert.equal(requested, 'https://example.test/live-matches');
  assert.deepEqual(data, { success: true, matches: [] });
});

test('supports paginated upcoming fixtures without requiring a match ID', async () => {
  let requested = '';
  const fakeFetch: typeof fetch = async (input) => {
    requested = String(input);
    return new Response(JSON.stringify({ success: true, data: { matches: [] } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
  const data = await requestBlacff07('upcoming-matches', undefined, {
    config: { enabled: true, baseUrl: 'https://example.test' },
    fetchImpl: fakeFetch, query: { page: '2', per_page: '20' },
  });
  assert.equal(requested, 'https://example.test/upcoming-matches?page=2&per_page=20');
  assert.deepEqual(data, { success: true, data: { matches: [] } });
});

test('requests the documented per-match live score endpoint using a path ID', async () => {
  let requested = '';
  const fakeFetch: typeof fetch = async (input) => {
    requested = String(input);
    return new Response(JSON.stringify({ success: true, data: { current_score: '88/2 (10.4)' } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
  const data = await requestBlacff07('match/live', '151635', {
    config: { enabled: true, baseUrl: 'https://example.test' }, fetchImpl: fakeFetch,
  });
  assert.equal(requested, 'https://example.test/matches/151635/live');
  assert.deepEqual(data, { success: true, data: { current_score: '88/2 (10.4)' } });
});

test('rejects invalid IDs for path-based live score endpoints', async () => {
  await assert.rejects(
    requestBlacff07('match/live', '../admin', { config: { enabled: true, baseUrl: 'https://example.test' } }),
    /CRICKET_PROVIDER_INVALID_MATCH_ID/,
  );
});

test('rejects non-JSON and unsuccessful upstream responses', async () => {
  const htmlFetch: typeof fetch = async () => new Response('<html/>', {
    status: 200, headers: { 'content-type': 'text/html' },
  });
  await assert.rejects(
    requestBlacff07('live-matches', undefined, {
      config: { enabled: true, baseUrl: 'https://example.test' }, fetchImpl: htmlFetch,
    }),
    /CRICKET_BLACFF07_INVALID_CONTENT_TYPE/,
  );
  const errorFetch: typeof fetch = async () => new Response('upstream error', { status: 503 });
  await assert.rejects(
    requestBlacff07('live-matches', undefined, {
      config: { enabled: true, baseUrl: 'https://example.test' }, fetchImpl: errorFetch, retryAttempts: 1,
    }),
    /CRICKET_BLACFF07_UPSTREAM_HTTP_503/,
  );
});


test('retries transient 502 responses and returns the next successful provider response', async () => {
  let calls = 0;
  const retryFetch: typeof fetch = async () => {
    calls += 1;
    if (calls < 2) return new Response('gateway unavailable', { status: 502 });
    return new Response(JSON.stringify({ success: true, matches: [{ id: 1 }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
  const data = await requestBlacff07('live-matches', undefined, {
    config: { enabled: true, baseUrl: 'https://example.test' },
    fetchImpl: retryFetch,
  });
  assert.equal(calls, 2);
  assert.deepEqual(data, { success: true, matches: [{ id: 1 }] });
});


test('requests the dedicated per-match full scorecard endpoint using a path ID', async () => {
  let requested = '';
  const fakeFetch: typeof fetch = async (input) => {
    requested = String(input);
    return new Response(JSON.stringify({ success: true, data: { innings: [] } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
  const data = await requestBlacff07('match/score', '165981', {
    config: { enabled: true, baseUrl: 'https://example.test' }, fetchImpl: fakeFetch,
  });
  assert.equal(requested, 'https://example.test/matches/165981/score');
  assert.deepEqual(data, { success: true, data: { innings: [] } });
});


test('retries transient fixture-page 503 responses long enough for a concurrent cache refresh', async () => {
  let calls = 0;
  const retryFetch: typeof fetch = async () => {
    calls += 1;
    if (calls < 5) return new Response(JSON.stringify({ error: 'REFRESH_IN_PROGRESS' }), {
      status: 503, headers: { 'content-type': 'application/json' },
    });
    return new Response(JSON.stringify({ success: true, data: { matches: [] } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
  const data = await requestBlacff07('upcoming-matches', undefined, {
    config: { enabled: true, baseUrl: 'https://example.test' },
    fetchImpl: retryFetch, retryBaseDelayMs: 0,
  });
  assert.equal(calls, 5);
  assert.deepEqual(data, { success: true, data: { matches: [] } });
});

test('requests final-result lookup independently of live scorecard access', async () => {
  let requested = '';
  const fakeFetch: typeof fetch = async (input) => {
    requested = String(input);
    return new Response(JSON.stringify({ success: true, data: { status: 'India won by 30 runs' } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
  const data = await requestBlacff07('match/result', '151657', {
    config: { enabled: true, baseUrl: 'https://example.test' }, fetchImpl: fakeFetch,
  });
  assert.equal(requested, 'https://example.test/matches/151657/result');
  assert.deepEqual(data, { success: true, data: { status: 'India won by 30 runs' } });
});
