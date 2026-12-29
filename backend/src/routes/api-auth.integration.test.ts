import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import test from 'node:test';
import { authRouter } from './auth.routes';
import { walletRouter } from './wallet.routes';
import { db } from '../db/storage';
import { AuthService } from '../services/auth.service';
import { TransactionType, UserRole, type User } from '../../../shared/src/types';
import { backendWalletService } from '../services/wallet.service';

async function withApiServer(run: (baseUrl: string) => Promise<void>) {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  app.use('/api/wallet', walletRouter);
  const server = http.createServer(app);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

function fixtureUser(role: UserRole): User {
  const user = db.getAllUsers().find((candidate) => candidate.role === role);
  assert.ok(user, `development fixture must include a ${role} user`);
  return user;
}

function bearer(user: User): string {
  return `Bearer ${AuthService.generateToken(user)}`;
}


test('Player referral stats only count registrations referred by the authenticated Player', async () => {
  const referrer = fixtureUser(UserRole.PLAYER);
  assert.ok(referrer.parentId, 'fixture Player must have an assigned Admin');
  const suffix = `ref${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const createReferredPlayer = (label: string, referredBy: string | null) => db.createUser({
    username: `${suffix}_${label}`,
    email: `${suffix}_${label}@example.test`,
    password: 'test-password-123',
    role: UserRole.PLAYER,
    parentId: referrer.parentId!,
    referredBy,
  });
  createReferredPlayer('one', referrer.id);
  createReferredPlayer('two', referrer.id);
  createReferredPlayer('other', null);

  await withApiServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/auth/referral-stats`, {
      headers: { authorization: bearer(referrer) },
    });
    assert.equal(response.status, 200);
    const payload = await response.json() as { referralCode: string | null; totalReferrals: number };
    assert.equal(payload.referralCode, referrer.referralCode);
    assert.equal(payload.totalReferrals, 2);

    const admin = fixtureUser(UserRole.ADMIN);
    const forbidden = await fetch(`${baseUrl}/api/auth/referral-stats`, {
      headers: { authorization: bearer(admin) },
    });
    assert.equal(forbidden.status, 403);
  });
});

test('auth API rejects missing and invalid bearer tokens', async () => {
  await withApiServer(async (baseUrl) => {
    const missing = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(missing.status, 401);

    const invalid = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { authorization: 'Bearer not-a-valid-jwt' },
    });
    assert.equal(invalid.status, 401);
  });
});

test('authenticated /auth/me returns safe user data without password hashes', async () => {
  const owner = fixtureUser(UserRole.OWNER);
  await withApiServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { authorization: bearer(owner) },
    });
    assert.equal(response.status, 200);
    const payload = await response.json() as { user: Record<string, unknown>; wallet: unknown };
    assert.equal(payload.user.id, owner.id);
    assert.equal(payload.user.role, UserRole.OWNER);
    assert.equal(Object.hasOwn(payload.user, 'passwordHash'), false);
    assert.ok(payload.wallet);
  });
});

test('PLAYER cannot access OWNER wallet summary or make outbound transfers', async () => {
  const player = fixtureUser(UserRole.PLAYER);
  await withApiServer(async (baseUrl) => {
    const headers = { authorization: bearer(player), 'content-type': 'application/json' };
    const summary = await fetch(`${baseUrl}/api/wallet/summary`, { headers });
    assert.equal(summary.status, 403);

    const transfer = await fetch(`${baseUrl}/api/wallet/transfer`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ recipientId: 'any-user', amount: '1' }),
    });
    assert.equal(transfer.status, 403);
    const payload = await transfer.json() as { error: string };
    assert.match(payload.error, /Players cannot execute direct outbound transfers/);
  });
});

test('wallet transfer does not accept a missing recipient', async () => {
  const owner = fixtureUser(UserRole.OWNER);
  await withApiServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/wallet/transfer`, {
      method: 'POST',
      headers: { authorization: bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({ recipientId: 'missing-recipient', amount: '1' }),
    });
    assert.equal(response.status, 404);
    const payload = await response.json() as { error: string };
    assert.equal(payload.error, 'Recipient user not found');
  });
});


test('user creation and listing enforce the OWNER > SUPER_ADMIN > ADMIN > PLAYER hierarchy', async () => {
  const owner = fixtureUser(UserRole.OWNER);
  // Keep every generated username within createUserSchema's 30-character limit.
  const suffix = `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  await withApiServer(async (baseUrl) => {
    async function create(parent: User, role: UserRole, label: string): Promise<User> {
      const response = await fetch(`${baseUrl}/api/auth/create-user`, {
        method: 'POST',
        headers: { authorization: bearer(parent), 'content-type': 'application/json' },
        body: JSON.stringify({
          username: `${suffix}_${label}`,
          email: `${suffix}_${label}@example.test`,
          password: 'test-password-123',
          role,
          initialTokens: '0',
        }),
      });
      assert.equal(response.status, 201, `expected ${parent.role} to create ${role}`);
      const payload = await response.json() as { user: User };
      assert.equal(payload.user.role, role);
      assert.equal(payload.user.parentId, parent.id);
      assert.equal(Object.hasOwn(payload.user, 'passwordHash'), false);
      return payload.user;
    }

    async function list(requester: User): Promise<User[]> {
      const response = await fetch(`${baseUrl}/api/auth/users`, {
        headers: { authorization: bearer(requester) },
      });
      assert.equal(response.status, 200);
      const payload = await response.json() as { users: User[] };
      assert.ok(payload.users.every((user) => !Object.hasOwn(user, 'passwordHash')));
      return payload.users;
    }

    const superAdmin = await create(owner, UserRole.SUPER_ADMIN, 'sa');
    const admin = await create(superAdmin, UserRole.ADMIN, 'admin');
    const player = await create(admin, UserRole.PLAYER, 'player');

    // Each role is restricted to creating exactly its immediate child role.
    for (const [actor, forbiddenRole] of [
      [owner, UserRole.ADMIN],
      [superAdmin, UserRole.PLAYER],
      [admin, UserRole.ADMIN],
      [player, UserRole.PLAYER],
    ] as const) {
      const response = await fetch(`${baseUrl}/api/auth/create-user`, {
        method: 'POST',
        headers: { authorization: bearer(actor), 'content-type': 'application/json' },
        body: JSON.stringify({
          username: `${suffix}_no_${({ OWNER: 'o', SUPER_ADMIN: 'sa', ADMIN: 'a', CRICKET_ADMIN: 'ca', FOOTBALL_ADMIN: 'fa', PLAYER: 'p' } as const)[actor.role]}`,
          email: `${suffix}_no_${actor.role.toLowerCase()}@example.test`,
          password: 'test-password-123',
          role: forbiddenRole,
          initialTokens: '0',
        }),
      });
      assert.equal(response.status, 403);
    }

    const ownerUsers = await list(owner);
    const superAdminUsers = await list(superAdmin);
    const adminUsers = await list(admin);
    const playerUsers = await list(player);

    assert.ok(ownerUsers.some((user) => user.id === superAdmin.id));
    assert.ok(ownerUsers.some((user) => user.id === admin.id));
    assert.ok(ownerUsers.some((user) => user.id === player.id));

    assert.deepEqual(new Set(superAdminUsers.map((user) => user.id)), new Set([admin.id, player.id]));
    assert.deepEqual(new Set(adminUsers.map((user) => user.id)), new Set([player.id]));
    assert.deepEqual(new Set(playerUsers.map((user) => user.id)), new Set([player.id]));

    // A separate branch of the hierarchy must not leak into another Super Admin's scope.
    const otherSuperAdmin = await create(owner, UserRole.SUPER_ADMIN, 'other_sa');
    const otherAdmin = await create(otherSuperAdmin, UserRole.ADMIN, 'other_admin');
    const otherPlayer = await create(otherAdmin, UserRole.PLAYER, 'other_player');

    const firstSuperAdminIds = new Set((await list(superAdmin)).map((user) => user.id));
    assert.equal(firstSuperAdminIds.has(otherAdmin.id), false);
    assert.equal(firstSuperAdminIds.has(otherPlayer.id), false);

    const otherAdminIds = new Set((await list(otherAdmin)).map((user) => user.id));
    assert.deepEqual(otherAdminIds, new Set([otherPlayer.id]));

    const allOwnerIds = new Set((await list(owner)).map((user) => user.id));
    assert.ok(allOwnerIds.has(otherSuperAdmin.id));
    assert.ok(allOwnerIds.has(otherAdmin.id));
    assert.ok(allOwnerIds.has(otherPlayer.id));
  });
});


test('creating a Super Admin with initial tokens uses the durable atomic transfer path', async () => {
  const owner = fixtureUser(UserRole.OWNER);
  const suffix = `init${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const store = db as any;
  const originalExecuteTransferAtomic = store.executeTransferAtomic;
  let capturedTransfer: any = null;

  try {
    store.executeTransferAtomic = async (params: any) => {
      capturedTransfer = params;
      return { id: 'atomic-initial-allocation-test', ...params };
    };

    await withApiServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/auth/create-user`, {
        method: 'POST',
        headers: { authorization: bearer(owner), 'content-type': 'application/json' },
        body: JSON.stringify({
          username: `${suffix}_sa`,
          email: `${suffix}@example.test`,
          password: 'test-password-123',
          role: UserRole.SUPER_ADMIN,
          initialTokens: '2500',
        }),
      });

      assert.equal(response.status, 201);
      const payload = await response.json() as { user: User };
      const targetWallet = db.getWalletByUserId(payload.user.id);
      const treasuryWallet = db.getTreasuryWallet();

      assert.ok(targetWallet);
      assert.ok(treasuryWallet);
      assert.equal(capturedTransfer?.sourceWalletId, treasuryWallet.id);
      assert.equal(capturedTransfer?.targetWalletId, targetWallet.id);
      assert.equal(capturedTransfer?.amount, '2500');
      assert.equal(capturedTransfer?.type, TransactionType.TREASURY_TO_ROLE);
      assert.equal(capturedTransfer?.idempotencyKey, `INIT_TOKEN_${payload.user.id}`);
    });
  } finally {
    store.executeTransferAtomic = originalExecuteTransferAtomic;
  }
});


test('GET /wallet/my-wallet returns the authoritative Supabase balance after a game debit', async () => {
  const player = fixtureUser(UserRole.PLAYER);
  const store = backendWalletService as any;
  const originalGetWalletByUserId = store.getWalletByUserId;
  try {
    store.getWalletByUserId = async (userId: string, role: UserRole) => {
      assert.equal(userId, player.id);
      assert.equal(role, UserRole.PLAYER);
      return {
        id: 'wallet-player-authoritative-test',
        userId: player.id,
        walletType: 'PLAYER',
        balance: '750',
        reservedBalance: '0',
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date().toISOString(),
      };
    };

    await withApiServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/wallet/my-wallet`, {
        headers: { authorization: bearer(player) },
      });
      assert.equal(response.status, 200);
      const payload = await response.json() as { wallet: { balance: string } };
      assert.equal(payload.wallet.balance, '750');
    });
  } finally {
    store.getWalletByUserId = originalGetWalletByUserId;
  }
});

test('GET /wallet/my-wallet resolves the OWNER treasury through the wallet service', async () => {
  const owner = fixtureUser(UserRole.OWNER);
  const store = backendWalletService as any;
  const originalGetWalletByUserId = store.getWalletByUserId;
  try {
    store.getWalletByUserId = async (userId: string, role: UserRole) => {
      assert.equal(userId, owner.id);
      assert.equal(role, UserRole.OWNER);
      return {
        id: 'wallet-treasury',
        userId: null,
        walletType: 'TREASURY',
        balance: '999999',
        reservedBalance: '0',
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date().toISOString(),
      };
    };

    await withApiServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/wallet/my-wallet`, {
        headers: { authorization: bearer(owner) },
      });
      assert.equal(response.status, 200);
      const payload = await response.json() as { wallet: { balance: string } };
      assert.equal(payload.wallet.balance, '999999');
    });
  } finally {
    store.getWalletByUserId = originalGetWalletByUserId;
  }
});


test('referral registration assigns the new Player to the referring Player\'s Admin', async () => {
  const referringPlayer = fixtureUser(UserRole.PLAYER);
  assert.ok(referringPlayer.referralCode, 'seed Player must have a referral code');
  assert.ok(referringPlayer.parentId, 'referring Player must have an assigned Admin');
  const assignedAdmin = db.getUserById(referringPlayer.parentId);
  assert.ok(assignedAdmin);
  assert.equal(assignedAdmin.role, UserRole.ADMIN);

  const suffix = `ref${Date.now().toString(36)}`;
  await withApiServer(async (baseUrl) => {
    const registration = await fetch(`${baseUrl}/api/auth/register-referral`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: `${suffix}_player`,
        email: `${suffix}@example.test`,
        password: 'test-password-123',
        referralCode: referringPlayer.referralCode,
      }),
    });

    assert.equal(registration.status, 201);
    const payload = await registration.json() as { user: User; wallet: unknown };
    assert.equal(payload.user.role, UserRole.PLAYER);
    assert.equal(payload.user.parentId, assignedAdmin.id);
    assert.equal(payload.user.referredBy, referringPlayer.id);
    assert.ok(payload.wallet);

    const adminUsersResponse = await fetch(`${baseUrl}/api/auth/users`, {
      headers: { authorization: bearer(assignedAdmin) },
    });
    assert.equal(adminUsersResponse.status, 200);
    const adminUsers = await adminUsersResponse.json() as { users: User[] };
    assert.ok(adminUsers.users.some((user) => user.id === payload.user.id));
  });
});

test('referral registration rejects an unknown referral code', async () => {
  await withApiServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/auth/register-referral`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: `badref_${Date.now().toString(36)}`,
        email: `badref_${Date.now().toString(36)}@example.test`,
        password: 'test-password-123',
        referralCode: 'NOT-A-REAL-CODE',
      }),
    });
    assert.equal(response.status, 400);
  });
});


test('Owner creates wallet-less Cricket Admin accounts and can reset their passwords', async () => {
  const owner = fixtureUser(UserRole.OWNER);
  const suffix = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const username = `cr_${suffix}`;

  await withApiServer(async (baseUrl) => {
    const ownerHeaders = { authorization: bearer(owner), 'content-type': 'application/json' };
    const created = await fetch(`${baseUrl}/api/auth/owner/cricket-admins`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ username, password: 'CricketAdmin#123' }),
    });
    assert.equal(created.status, 201);
    const createdPayload = await created.json() as { admin: User };
    const cricketAdmin = createdPayload.admin;
    assert.equal(cricketAdmin.role, UserRole.CRICKET_ADMIN);
    assert.equal(cricketAdmin.parentId, owner.id);
    assert.equal(db.getWalletByUserId(cricketAdmin.id), undefined);

    const listed = await fetch(`${baseUrl}/api/auth/owner/cricket-admins`, { headers: ownerHeaders });
    assert.equal(listed.status, 200);
    const listedPayload = await listed.json() as { admins: User[] };
    assert.ok(listedPayload.admins.some((admin) => admin.id === cricketAdmin.id));

    const login = async (password: string) => fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const firstLogin = await login('CricketAdmin#123');
    assert.equal(firstLogin.status, 200);
    const firstLoginPayload = await firstLogin.json() as { token: string; user: User; wallet?: unknown };
    assert.equal(firstLoginPayload.user.role, UserRole.CRICKET_ADMIN);
    assert.equal(firstLoginPayload.wallet, undefined);

    const forbiddenCreate = await fetch(`${baseUrl}/api/auth/create-user`, {
      method: 'POST',
      headers: { authorization: `Bearer ${firstLoginPayload.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        username: `blocked_${suffix}`, email: `blocked_${suffix}@example.test`,
        password: 'test-password-123', role: UserRole.PLAYER, initialTokens: '0',
      }),
    });
    assert.equal(forbiddenCreate.status, 403);

    const reset = await fetch(`${baseUrl}/api/auth/owner/cricket-admins/${encodeURIComponent(cricketAdmin.id)}/password`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ password: 'CricketAdmin#456' }),
    });
    assert.equal(reset.status, 200);
    assert.equal((await login('CricketAdmin#123')).status, 401);
    assert.equal((await login('CricketAdmin#456')).status, 200);
  });
});


test('each Admin gets a unique referral ID and Admin referral registration assigns Players directly under that Admin', async () => {
  const owner = fixtureUser(UserRole.OWNER);
  const suffix = `adminref${Date.now().toString(36)}`;
  await withApiServer(async (baseUrl) => {
    const create = async (parent: User, role: UserRole, label: string): Promise<User> => {
      const response = await fetch(`${baseUrl}/api/auth/create-user`, {
        method: 'POST',
        headers: { authorization: bearer(parent), 'content-type': 'application/json' },
        body: JSON.stringify({
          username: `${suffix}_${label}`,
          email: `${suffix}_${label}@example.test`,
          password: 'test-password-123',
          role,
          initialTokens: '0',
        }),
      });
      assert.equal(response.status, 201);
      return (await response.json() as { user: User }).user;
    };

    const superAdmin = await create(owner, UserRole.SUPER_ADMIN, 'sa');
    const adminA = await create(superAdmin, UserRole.ADMIN, 'a');
    const adminB = await create(superAdmin, UserRole.ADMIN, 'b');
    assert.ok(adminA.referralCode?.startsWith('AD'));
    assert.ok(adminB.referralCode?.startsWith('AD'));
    assert.notEqual(adminA.referralCode, adminB.referralCode);

    const registration = await fetch(`${baseUrl}/api/auth/register-referral`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: `${suffix}_player`,
        email: `${suffix}_player@example.test`,
        password: 'test-password-123',
        referralCode: adminA.referralCode,
      }),
    });
    assert.equal(registration.status, 201);
    const payload = await registration.json() as { user: User };
    assert.equal(payload.user.role, UserRole.PLAYER);
    assert.equal(payload.user.parentId, adminA.id);
    assert.equal(payload.user.referredBy, null);

    const listed = await fetch(`${baseUrl}/api/auth/users`, {
      headers: { authorization: bearer(adminA) },
    });
    assert.equal(listed.status, 200);
    const users = await listed.json() as { users: User[] };
    assert.ok(users.users.some((user) => user.id === payload.user.id));
  });
});
