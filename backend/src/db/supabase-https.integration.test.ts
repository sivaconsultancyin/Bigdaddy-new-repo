import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSupabaseHttpsConfig, SupabaseHttpsStore } from './supabase-https';

const originalFetch = globalThis.fetch;
const originalUrl = process.env.SUPABASE_URL;
const originalKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

const roundRow = {
  id: 'round-http-1',
  game_id: 'game-roulette',
  engine_key: 'ROULETTE',
  round_number: 42,
  status: 'WAITING',
  state: { betting_open: true },
  starts_at: null,
  betting_closes_at: '2026-11-28T10:00:00.000Z',
  ends_at: null,
  updated_at: '2026-11-28T09:59:00.000Z',
};

const walletRow = {
  id: 'wallet-player-http-1',
  user_id: 'player-http-1',
  wallet_type: 'PLAYER',
  game_id: null,
  balance: '75',
  reserved_balance: '0',
  created_at: '2026-11-28T09:00:00.000Z',
  updated_at: '2026-11-28T09:59:10.000Z',
};

const betRow = {
  id: 'bet-http-1',
  game_id: 'game-roulette',
  round_id: 'round-http-1',
  user_id: 'player-http-1',
  source_wallet_id: 'wallet-player-http-1',
  escrow_wallet_id: 'wallet-escrow',
  amount: '25',
  status: 'PENDING',
  bet_data: { selection: 'red' },
  payout: '0',
  idempotency_key: 'http-bet-key-1',
  created_at: '2026-11-28T09:59:10.000Z',
  settled_at: null,
};

async function withMockedSupabase(
  handler: (store: SupabaseHttpsStore, requests: Array<{ url: string; method: string; headers: Headers; body: any }>) => Promise<void>,
  respond?: (url: URL, method: string, body: any) => { status?: number; payload?: unknown }
): Promise<void> {
  process.env.SUPABASE_URL = 'https://supabase-test.invalid';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only-service-role-key';
  const requests: Array<{ url: string; method: string; headers: Headers; body: any }> = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input.toString() : input.url);
    const method = init?.method || 'GET';
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    requests.push({ url: url.toString(), method, headers, body });

    const response = respond?.(url, method, body) ?? (() => {
      if (url.pathname.endsWith('/users')) return { payload: [] };
      if (url.pathname.endsWith('/wallets')) return { payload: [walletRow] };
      if (url.pathname.endsWith('/game_rounds')) return { payload: [roundRow] };
      if (url.pathname.endsWith('/game_bets')) return { payload: [betRow] };
      if (url.pathname.endsWith('/persist_game_round_fenced')) return { payload: null };
      if (url.pathname.endsWith('/place_game_bet_atomic')) return { payload: { duplicate: false, bet: { id: 'bet-http-1' } } };
      if (url.pathname.endsWith('/place_game_bets_atomic')) return { payload: [{ duplicate: false, bet: { id: 'bet-http-1' } }] };
      if (url.pathname.endsWith('/settle_game_bet_atomic')) return { payload: { duplicate: false, settlement: { id: 'settlement-http-1' } } };
      if (url.pathname.endsWith('/acquire_game_worker_lease')) return { payload: 11 };
      if (url.pathname.endsWith('/release_game_worker_lease')) return { payload: true };
      return { status: 404, payload: { code: 'PGRST404', message: 'unexpected test route' } };
    })();

    return new Response(response.payload === null ? '' : JSON.stringify(response.payload), {
      status: response.status ?? 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const store = new SupabaseHttpsStore();
  try {
    assert.equal(await store.connectAndVerifySchema(), true, store.getLastError() || 'Supabase adapter failed to initialize');
    await handler(store, requests);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalUrl;
    if (originalKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = originalKey;
    await store.flushAndClose();
  }
}

test('Supabase HTTPS adapter authenticates and maps durable round and bet reads', async () => {
  await withMockedSupabase(async (store, requests) => {
    const round = await store.fetchLatestGameRound('game-roulette');
    assert.equal(round?.id, 'round-http-1');
    assert.equal(round?.roundNumber, 42);
    assert.equal(round?.state.betting_open, true);

    const bets = await store.fetchDurableGameBets('round-http-1');
    assert.equal(bets.length, 1);
    assert.equal(bets[0].id, 'bet-http-1');
    assert.equal(bets[0].amount, '25');
    assert.equal(bets[0].betData.selection, 'red');

    assert.ok(requests.every((request) => request.headers.get('apikey') === 'test-only-service-role-key'));
    assert.ok(requests.every((request) => request.headers.get('authorization') === 'Bearer test-only-service-role-key'));
    assert.ok(requests.every((request) => request.url.startsWith('https://supabase-test.invalid/rest/v1/')));
  });
});

test('Supabase HTTPS readiness probe reuses successful users-table checks for five minutes', async () => {
  await withMockedSupabase(async (_store, requests) => {
    const originalNow = Date.now;
    let now = originalNow() + 10 * 60_000;
    const countProbeReads = () => requests.filter((request) =>
      new URL(request.url).pathname.endsWith('/users') && request.method === 'GET'
    ).length;
    const before = countProbeReads();
    try {
      Date.now = () => now;
      await _store.checkConnection();
      const afterFirstProbe = countProbeReads();
      assert.equal(afterFirstProbe, before + 1);
      now += 2 * 60_000;
      await _store.checkConnection();
      assert.equal(countProbeReads(), afterFirstProbe, 'successful connectivity result should be reused before 5 minutes');
      now += 4 * 60_000;
      await _store.checkConnection();
      assert.equal(countProbeReads(), afterFirstProbe + 1, 'connectivity probe should refresh after 5 minutes');
    } finally {
      Date.now = originalNow;
    }
  });
});

test('Supabase HTTPS adapter reads the latest authoritative wallet balance by id', async () => {
  await withMockedSupabase(async (store, requests) => {
    const wallet = await store.fetchWalletById('wallet-player-http-1');
    assert.equal(wallet?.id, 'wallet-player-http-1');
    assert.equal(wallet?.userId, 'player-http-1');
    assert.equal(wallet?.balance, '75');
    assert.equal(wallet?.reservedBalance, '0');
    const request = requests.find((item) => new URL(item.url).pathname.endsWith('/wallets'));
    assert.ok(request);
    assert.match(request!.url, /id=eq\.wallet-player-http-1/);
    assert.equal(request!.method, 'GET');
  });
});

test('Supabase HTTPS wallet reads are briefly cached and invalidated after a durable bet', async () => {
  await withMockedSupabase(async (store, requests) => {
    const first = await store.fetchWalletById('wallet-player-http-1');
    const second = await store.fetchWalletById('wallet-player-http-1');
    assert.equal(first?.balance, '75');
    assert.equal(second?.balance, '75');
    const walletReadsBeforeBet = requests.filter((request) =>
      new URL(request.url).pathname.endsWith('/wallets') && request.method === 'GET'
    ).length;
    assert.equal(walletReadsBeforeBet, 1, 'same-wallet reads inside the cache window should share one GET');

    await store.placeDurableGameBet({
      id: 'bet-cache-invalidation',
      gameId: 'game-roulette',
      roundId: 'round-http-1',
      userId: 'player-http-1',
      sourceWalletId: 'wallet-player-http-1',
      escrowWalletId: 'wallet-escrow',
      amount: '10',
      idempotencyKey: 'bet-cache-invalidation-key',
      betData: { selection: 'red' },
      workerId: 'worker-http',
      fencingToken: 11,
    });
    await store.fetchWalletById('wallet-player-http-1');
    const walletReadsAfterBet = requests.filter((request) =>
      new URL(request.url).pathname.endsWith('/wallets') && request.method === 'GET'
    ).length;
    assert.equal(walletReadsAfterBet, 2, 'a committed bet must invalidate the displayed wallet balance');
  });
});

test('Supabase HTTPS adapter sends fenced round, atomic bet, batch, settlement and lease RPC payloads', async () => {
  await withMockedSupabase(async (store, requests) => {
    const worker = { workerId: 'worker-http', fencingToken: 11 };
    await store.persistGameRound({
      id: 'round-http-1', gameId: 'game-roulette', engineKey: 'ROULETTE', roundNumber: 42,
      status: 'WAITING', state: { betting_open: true },
    }, worker.workerId, worker.fencingToken);

    const bet = {
      id: 'bet-http-1', gameId: 'game-roulette', roundId: 'round-http-1', userId: 'player-http-1',
      sourceWalletId: 'wallet-player-http-1', escrowWalletId: 'wallet-escrow', amount: '25',
      idempotencyKey: 'http-bet-key-1', betData: { selection: 'red' },
      workerId: worker.workerId, fencingToken: worker.fencingToken,
    };
    await store.placeDurableGameBet(bet);
    const batch = await store.placeDurableGameBets([bet]);
    assert.equal(batch.length, 1);
    await store.settleDurableGameBet({
      id: 'settlement-http-1', betId: bet.id, idempotencyKey: 'http-settle-key-1',
      outcome: 'WON', payout: '50', resultData: { winningNumber: 7 },
      workerId: worker.workerId, fencingToken: worker.fencingToken,
    });
    assert.equal(await store.acquireGameWorkerLease('game-roulette', worker.workerId, 15), 11);
    assert.equal(await store.releaseGameWorkerLease('game-roulette', worker.workerId), true);

    const rpc = requests.filter((request) => request.url.includes('/rpc/'));
    assert.deepEqual(rpc.map((request) => new URL(request.url).pathname.split('/').pop()), [
      'persist_game_round_fenced', 'place_game_bet_atomic', 'place_game_bets_atomic',
      'settle_game_bet_atomic', 'acquire_game_worker_lease', 'release_game_worker_lease',
    ]);
    assert.equal(rpc[0].body.p_worker_id, worker.workerId);
    assert.equal(rpc[0].body.p_fencing_token, 11);
    assert.equal(rpc[1].body.p_idempotency_key, bet.idempotencyKey);
    assert.equal(rpc[2].body.p_bets[0].idempotencyKey, bet.idempotencyKey);
    assert.equal(rpc[3].body.p_payout, '50');
  });
});

test('Supabase HTTPS adapter rejects invalid bet batches before making a request', async () => {
  await withMockedSupabase(async (store, requests) => {
    const before = requests.length;
    await assert.rejects(store.placeDurableGameBets([]), /INVALID_GAME_BET_BATCH/);
    await assert.rejects(store.placeDurableGameBets(Array.from({ length: 101 }, (_, index) => ({
      id: String(index), gameId: 'game-roulette', roundId: 'round-http-1', userId: 'player-http-1',
      sourceWalletId: 'wallet-player-http-1', escrowWalletId: 'wallet-escrow', amount: '1',
      idempotencyKey: String(index), betData: {}, workerId: 'worker-http', fencingToken: 11,
    }))), /INVALID_GAME_BET_BATCH/);
    assert.equal(requests.length, before);
  });
});

test('Supabase HTTPS adapter surfaces PostgREST RPC errors instead of hiding failed atomic writes', async () => {
  await withMockedSupabase(async (store) => {
    await assert.rejects(store.placeDurableGameBet({
      id: 'bet-fail', gameId: 'game-roulette', roundId: 'round-http-1', userId: 'player-http-1',
      sourceWalletId: 'wallet-player-http-1', escrowWalletId: 'wallet-escrow', amount: '999',
      idempotencyKey: 'http-insufficient-funds', betData: {},
      workerId: 'worker-http', fencingToken: 11,
    }), /INSUFFICIENT_FUNDS/);
  }, (url) => {
    if (url.pathname.endsWith('/place_game_bet_atomic')) {
      return { status: 400, payload: { code: 'P0001', message: 'INSUFFICIENT_FUNDS' } };
    }
    return undefined as any;
  });
});


test('Supabase HTTPS health checks coalesce concurrent probes and reuse a short success cache', async () => {
  await withMockedSupabase(async (store, requests) => {
    const countUsersChecks = () => requests.filter((request) =>
      new URL(request.url).pathname.endsWith('/users')
    ).length;

    // connectAndVerifySchema performs the initial probe.
    assert.equal(countUsersChecks(), 1);

    const [first, second] = await Promise.all([
      store.checkConnection(),
      store.checkConnection(),
    ]);
    assert.equal(first, true);
    assert.equal(second, true);
    assert.equal(countUsersChecks(), 2);

    // A subsequent health request within the cache window must not hit Supabase again.
    assert.equal(await store.checkConnection(), true);
    assert.equal(countUsersChecks(), 2);
  });
});

test('Supabase HTTPS adapter caches Aviator config, coalesces reads, and refreshes after admin updates', async () => {
  await withMockedSupabase(async (store, requests) => {
    const configReads = () => requests.filter((request) =>
      new URL(request.url).pathname.endsWith('/aviator_engine_config')
    ).length;
    const configRow = {
      active_engine: 'HMAC_V1',
      updated_by: null,
      updated_by_username: null,
      updated_at: '2026-12-29T00:00:00.000Z',
    };

    const [first, concurrent] = await Promise.all([
      store.getAviatorEngineConfig(),
      store.getAviatorEngineConfig(),
    ]);
    assert.equal(first.activeEngine, 'HMAC_V1');
    assert.equal(concurrent.activeEngine, 'HMAC_V1');
    assert.equal(configReads(), 1);

    await store.getAviatorEngineConfig();
    assert.equal(configReads(), 1, 'cached config should avoid another Supabase GET');

    const updated = await store.setAviatorEngineConfig('NONE', 'owner-1', 'owner');
    assert.equal(updated.activeEngine, 'NONE');
    const refreshed = await store.getAviatorEngineConfig();
    assert.equal(refreshed.activeEngine, 'NONE');
    assert.equal(configReads(), 1, 'successful admin update should refresh the cache without another GET');

    const updateRequest = requests.find((request) =>
      new URL(request.url).pathname.endsWith('/rpc/set_aviator_engine_config')
    );
    assert.ok(updateRequest);
    assert.equal(updateRequest!.method, 'POST');
  }, (url) => {
    if (url.pathname.endsWith('/aviator_engine_config')) {
      return { payload: [{
        active_engine: 'HMAC_V1',
        updated_by: null,
        updated_by_username: null,
        updated_at: '2026-12-29T00:00:00.000Z',
      }] };
    }
    if (url.pathname.endsWith('/set_aviator_engine_config')) {
      return { payload: {
        activeEngine: 'NONE',
        updatedBy: 'owner-1',
        updatedByUsername: 'owner',
        updatedAt: '2026-12-29T00:01:00.000Z',
      } };
    }
    return undefined as any;
  });
});

test('Supabase HTTPS credentials reject anon and generic keys for privileged server access', () => {
  const names = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SECRET_KEY', 'SUPABASE_KEY', 'SUPABASE_ANON_KEY'] as const;
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  try {
    process.env.SUPABASE_URL = 'https://supabase-test.invalid';
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SECRET_KEY;
    process.env.SUPABASE_KEY = 'publishable-looking-generic-key';
    process.env.SUPABASE_ANON_KEY = 'anon-looking-key';
    const rejected = parseSupabaseHttpsConfig();
    assert.equal(rejected.configured, true);
    assert.equal(rejected.valid, false);
    if (rejected.valid || !rejected.configured) assert.fail('anon/generic keys must not configure privileged HTTPS access');
    assert.match(rejected.error, /server-only SUPABASE_SECRET_KEY/);

    delete process.env.SUPABASE_KEY;
    delete process.env.SUPABASE_ANON_KEY;
    process.env.SUPABASE_SECRET_KEY = 'server-only-secret-key';
    const secretAccepted = parseSupabaseHttpsConfig();
    assert.equal(secretAccepted.configured && secretAccepted.valid, true);

    delete process.env.SUPABASE_SECRET_KEY;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
    const serviceRoleAccepted = parseSupabaseHttpsConfig();
    assert.equal(serviceRoleAccepted.configured && serviceRoleAccepted.valid, true);
  } finally {
    for (const name of names) {
      const value = saved[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('Supabase HTTPS Aviator history is scoped by authenticated user id and maps stored bets', async () => {
  await withMockedSupabase(async (store, requests) => {
    const history = await store.fetchPlayerGameHistory('player-testply', '', 'aviator', 100, 'TestPly');
    assert.equal(history.length, 1);
    assert.equal(history[0].id, 'aviator-bet-1');
    assert.equal(history[0].roundNumber, 321);
    const request = requests.find((item) => new URL(item.url).pathname.endsWith('/aviator_bets'));
    assert.ok(request);
    const url = new URL(request!.url);
    assert.equal(url.searchParams.get('user_id'), 'eq.player-testply');
    assert.equal(url.searchParams.has('or'), false);
    assert.equal(request!.method, 'GET');
  }, (url) => {
    if (url.pathname.endsWith('/aviator_bets')) {
      return { payload: [{
        id: 'aviator-bet-1', round_id: 'aviator-round-1', round_number: 321,
        bet_amount: '25', auto_cashout_multiplier: null, cashed_out_multiplier: 2.5,
        win_amount: '62.5', status: 'WON', created_at: '2027-01-01T01:00:00.000Z',
        settled_at: '2027-01-01T01:00:05.000Z',
      }] };
    }
    return undefined as any;
  });
});

