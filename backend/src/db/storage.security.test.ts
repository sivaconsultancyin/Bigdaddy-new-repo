import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { UserRole } from '../../../shared/src/types';
import { db, StorageEngine } from './storage';
import { postgresStore } from './postgres';
import { SupabaseHttpsStore } from './supabase-https';

test('Owner user listing never returns password hashes', () => {
  const owner = db.getAllUsers().find((user) => user.role === UserRole.OWNER);
  assert.ok(owner, 'development genesis state should include an Owner fixture');

  const users = db.getAuthorizedUsers(owner.id);
  assert.ok(users.length > 0, 'Owner should receive the authorized user list');

  for (const user of users) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(user, 'passwordHash'),
      false,
      'passwordHash must never be serialized to the user-management API',
    );
  }
});

test('production configuration fails closed when persistent database is missing', () => {
  const script = `
    import { assertValidConfiguration } from './backend/src/config/index.ts';
    assertValidConfiguration();
  `;
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', script],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        APP_MODE: 'production',
        JWT_SECRET: 'test-only-jwt-secret-with-at-least-32-chars',
        DATABASE_URL: '',
        SUPABASE_DB_URL: '',
        SUPABASE_DATABASE_URL: '',
        SUPABASE_URL: '',
        SUPABASE_SERVICE_ROLE_KEY: '',
      },
    },
  );

  assert.notEqual(result.status, 0, 'production must not start without a persistent database');
  assert.match(
    `${result.stdout}\n${result.stderr}`,
    /PRODUCTION_CONFIGURATION_ERROR: A persistent Supabase\/PostgreSQL database connection is required/,
  );
});

test('production bootstrap creates only the configured Owner and clean genesis ledger', () => {
  const script = `
    import { db } from './backend/src/db/storage.ts';
    if (db.getAllUsers().length !== 0) {
      throw new Error('Production storage must not load development demo accounts');
    }
    db['initializeProductionGenesis']({
      username: 'first_owner',
      email: 'owner@example.test',
      password: 'StrongOwnerPassword123!',
    });
    const users = db.getAllUsers();
    if (users.length !== 1 || users[0].username !== 'first_owner' || users[0].role !== 'OWNER') {
      throw new Error('Production bootstrap must create exactly the configured Owner');
    }
    if (users.some((user) => Object.prototype.hasOwnProperty.call(user, 'passwordHash'))) {
      throw new Error('Password hashes must never be exposed by user listing');
    }
    db.validateTokenSupplyInvariant();
  `;
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', script],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        APP_MODE: 'production',
        DATA_DIR: '',
        DATABASE_URL: '',
        SUPABASE_DB_URL: '',
        SUPABASE_DATABASE_URL: '',
        SUPABASE_URL: '',
        SUPABASE_SERVICE_ROLE_KEY: '',
      },
    },
  );

  assert.equal(result.status, 0, `production bootstrap should succeed: ${result.stdout}\\n${result.stderr}`);
});


test('production bootstrap recovery preserves the existing Owner and seeds missing genesis rows', async () => {
  const env = { nodeEnv: process.env.NODE_ENV, appMode: process.env.APP_MODE };
  const originals = {
    isConfigured: postgresStore.isConfigured,
    connectAndEnsureSchema: postgresStore.connectAndEnsureSchema,
    isHttpsMode: postgresStore.isHttpsMode,
    loadSnapshot: postgresStore.loadSnapshot,
    seedInitialState: postgresStore.seedInitialState,
  };
  const existingOwner = {
    id: 'user-owner-existing',
    username: 'persisted_owner',
    email: 'persisted@example.test',
    passwordHash: '$2a$12$existing-hash-must-not-change',
    role: UserRole.OWNER,
    parentId: null,
    createdAt: '2026-11-27T00:00:00.000Z',
    updatedAt: '2026-11-27T00:00:00.000Z',
  };
  const partialSnapshot = {
    users: [existingOwner], wallets: [], transactions: [], ledger: [],
    tokenRequests: [], withdrawalRequests: [], referralCodes: [], games: [], auditLogs: [],
  };
  let seeded: any;

  try {
    process.env.NODE_ENV = 'production';
    process.env.APP_MODE = 'production';
    (postgresStore as any).isConfigured = () => true;
    (postgresStore as any).connectAndEnsureSchema = async () => true;
    (postgresStore as any).isHttpsMode = () => true;
    (postgresStore as any).loadSnapshot = async () => structuredClone(partialSnapshot);
    (postgresStore as any).seedInitialState = async (snapshot: any) => { seeded = snapshot; };

    const engine = new StorageEngine();
    await engine.init();

    assert.ok(seeded, 'the safe partial bootstrap should be completed');
    assert.equal(seeded.users.length, 1);
    assert.equal(seeded.users[0].id, existingOwner.id);
    assert.equal(seeded.users[0].username, existingOwner.username);
    assert.equal(seeded.users[0].passwordHash, existingOwner.passwordHash);
    assert.ok(seeded.wallets.length > 0, 'system and game wallets should be generated');
    assert.ok(seeded.games.length > 0, 'game catalog should be generated');
    engine.validateTokenSupplyInvariant();
  } finally {
    (postgresStore as any).isConfigured = originals.isConfigured;
    (postgresStore as any).connectAndEnsureSchema = originals.connectAndEnsureSchema;
    (postgresStore as any).isHttpsMode = originals.isHttpsMode;
    (postgresStore as any).loadSnapshot = originals.loadSnapshot;
    (postgresStore as any).seedInitialState = originals.seedInitialState;
    if (env.nodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = env.nodeEnv;
    if (env.appMode === undefined) delete process.env.APP_MODE; else process.env.APP_MODE = env.appMode;
  }
});

test('Supabase HTTPS genesis writes break the circular game-wallet foreign key safely', async () => {
  const oldUrl = process.env.SUPABASE_URL;
  const oldKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const originalFetch = globalThis.fetch;
  const calls: Array<{ path: string; body: any }> = [];

  try {
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = new URL(String(input));
      if (init?.method === 'POST') {
        calls.push({ path: url.pathname.split('/').pop() || '', body: JSON.parse(init.body) });
      }
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    const store = new SupabaseHttpsStore();
    assert.equal(await store.connectAndVerifySchema(), true);
    await store.seedInitialState({
      users: [],
      wallets: [{
        id: 'pool-wallet-1', userId: null, walletType: 'GAME_POOL', gameId: 'game-1',
        balance: '0', reservedBalance: '0', createdAt: '2026-11-27T00:00:00.000Z',
        updatedAt: '2026-11-27T00:00:00.000Z',
      }],
      transactions: [], ledger: [], tokenRequests: [], withdrawalRequests: [],
      referralCodes: [],
      games: [{
        id: 'game-1', name: 'Test Game', code: 'TEST', status: 'ACTIVE',
        poolWalletId: 'pool-wallet-1', poolBalance: '0', minBet: '1', maxBet: '10',
        description: 'test', iconName: 'gamepad', route: '/games/test',
      }],
      auditLogs: [],
    } as any);

    const walletWrites = calls.filter((call) => call.path === 'wallets');
    const gameWrites = calls.filter((call) => call.path === 'games');
    assert.equal(walletWrites.length, 2, 'wallets must be staged and then linked');
    assert.equal(walletWrites[0].body[0].game_id, null, 'first wallet write must avoid the missing-game FK');
    assert.equal(gameWrites.length, 1);
    assert.equal(gameWrites[0].body[0].pool_wallet_id, 'pool-wallet-1');
    assert.equal(walletWrites[1].body[0].game_id, 'game-1', 'final wallet write attaches the game FK');
  } finally {
    globalThis.fetch = originalFetch;
    if (oldUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = oldUrl;
    if (oldKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = oldKey;
  }
});


test('atomic wallet transfers accept positive rupee amounts with up to two paise digits', async () => {
  const originals = {
    isConfigured: postgresStore.isConfigured,
    isReady: postgresStore.isReady,
  };

  try {
    (postgresStore as any).isConfigured = () => true;
    (postgresStore as any).isReady = () => false;

    const engine = new StorageEngine();
    const acceptedAmounts = ['1', '10', '10.5', '10.50', '0.01'];
    for (const amount of acceptedAmounts) {
      await assert.rejects(
        engine.executeTransferAtomic({
          sourceWalletId: 'source-wallet',
          targetWalletId: 'target-wallet',
          amount,
          type: 'BET' as any,
          idempotencyKey: `decimal-transfer-${amount}`,
          description: 'decimal transfer validation test',
        }),
        /WALLET_DATABASE_NOT_READY/,
        `${amount} should pass amount validation and reach the persistent-store readiness check`,
      );
    }

    const rejectedAmounts = ['0', '0.00', '-1', '1.001', '1e2', '.50', '01.00', '12345678901234567890123456789'];
    for (const amount of rejectedAmounts) {
      await assert.rejects(
        engine.executeTransferAtomic({
          sourceWalletId: 'source-wallet',
          targetWalletId: 'target-wallet',
          amount,
          type: 'BET' as any,
          idempotencyKey: `invalid-transfer-${amount}`,
          description: 'invalid transfer validation test',
        }),
        /Transfer amount must be positive/,
        `${amount} should be rejected before any wallet mutation`,
      );
    }
  } finally {
    (postgresStore as any).isConfigured = originals.isConfigured;
    (postgresStore as any).isReady = originals.isReady;
  }
});


test('leaderboard aggregates decimal rupee payouts exactly and returns rupee amounts', () => {
  const engine = new StorageEngine();
  const createdAt = '2026-11-30T00:00:00.000Z';
  const player = {
    id: 'leaderboard-player-decimal',
    username: 'decimal_player',
    email: 'decimal@example.test',
    passwordHash: 'test-hash',
    role: UserRole.PLAYER,
    parentId: null,
    createdAt,
    updatedAt: createdAt,
  };
  const wallet = {
    id: 'leaderboard-wallet-decimal',
    userId: player.id,
    walletType: 'PLAYER',
    balance: '100.00',
    reservedBalance: '0.00',
    createdAt,
    updatedAt: createdAt,
  };
  (engine as any).users = new Map([[player.id, player]]);
  (engine as any).wallets = new Map([[wallet.id, wallet]]);
  (engine as any).transactions = new Map([
    ['win-1', {
      id: 'win-1', type: 'BET_WIN_PAYOUT', amount: '10.50',
      sourceWalletId: null, targetWalletId: wallet.id, status: 'COMPLETED',
      idempotencyKey: 'win-1', createdAt,
    }],
    ['win-2', {
      id: 'win-2', type: 'BET_WIN_PAYOUT', amount: '2.25',
      sourceWalletId: null, targetWalletId: wallet.id, status: 'COMPLETED',
      idempotencyKey: 'win-2', createdAt,
    }],
  ]);

  const result = engine.getGlobalPlayerLeaderboard(player.id, 10);
  assert.equal(result.entries[0]?.totalWinnings, '12.75');
  assert.equal(result.entries[0]?.winCount, 2);
  assert.equal(result.currentPlayerRank?.totalWinnings, '12.75');
});

test('startup snapshot skips full financial-history hydration and ledger reads are bounded', async () => {
  const oldUrl = process.env.SUPABASE_URL;
  const oldKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; headers: Headers }> = [];

  try {
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
    globalThis.fetch = (async (input: any, init?: any) => {
      calls.push({ url: String(input), headers: new Headers(init?.headers || {}) });
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    const store = new SupabaseHttpsStore();
    assert.equal(await store.connectAndVerifySchema(), true);
    calls.length = 0;

    const snapshot = await store.loadSnapshot({ includeFinancialHistory: false });
    assert.deepEqual(snapshot?.transactions, []);
    assert.deepEqual(snapshot?.ledger, []);
    assert.equal(snapshot?.hasFinancialHistory, false);

    const historyChecks = calls.filter(({ url }) => {
      const pathname = new URL(url).pathname;
      return pathname.endsWith('/wallet_transactions') || pathname.endsWith('/ledger_entries');
    });
    assert.equal(historyChecks.length, 2, 'startup should only check whether financial history exists');
    for (const call of historyChecks) {
      const parsed = new URL(call.url);
      assert.equal(parsed.searchParams.get('select'), 'id');
      assert.equal(parsed.searchParams.get('limit'), '1');
      assert.equal(call.headers.has('Range'), false, 'startup must not page through the full history tables');
    }

    calls.length = 0;
    const entries = await store.fetchLedgerEntries('wallet-player-1', 50);
    assert.deepEqual(entries, []);
    assert.equal(calls.length, 1);
    const ledgerUrl = new URL(calls[0].url);
    assert.equal(ledgerUrl.pathname.endsWith('/ledger_entries'), true);
    assert.equal(ledgerUrl.searchParams.get('wallet_id'), 'eq.wallet-player-1');
    assert.equal(ledgerUrl.searchParams.get('limit'), '50');
    assert.equal(ledgerUrl.searchParams.get('order'), 'timestamp.desc,id.desc');

    calls.length = 0;
    const cursor = { timestamp: '2026-12-01T00:00:00.000Z', id: 'ledger-row-100' };
    await store.fetchLedgerEntries('wallet-player-1', 25, cursor);
    const cursorUrl = new URL(calls[0].url);
    assert.equal(cursorUrl.searchParams.get('limit'), '25');
    assert.equal(
      cursorUrl.searchParams.get('or'),
      '(timestamp.lt.2026-12-01T00:00:00.000Z,and(timestamp.eq.2026-12-01T00:00:00.000Z,id.lt.ledger-row-100))',
      'the cursor must use a stable timestamp + id watermark',
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (oldUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = oldUrl;
    if (oldKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = oldKey;
  }
});

test('financial history prevents an empty-looking partial database from being treated as fresh genesis', () => {
  const engine = new StorageEngine();
  const snapshot = {
    users: [], wallets: [], transactions: [], ledger: [], tokenRequests: [],
    withdrawalRequests: [], referralCodes: [], games: [], auditLogs: [],
    hasFinancialHistory: true,
  };
  assert.equal(
    (engine as any).isRecoverableOwnerBootstrap(snapshot),
    false,
    'existing financial history must block automatic production genesis recovery',
  );
});
