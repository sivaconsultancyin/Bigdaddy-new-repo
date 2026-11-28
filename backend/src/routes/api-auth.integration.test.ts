import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import test from 'node:test';
import { authRouter } from './auth.routes';
import { walletRouter } from './wallet.routes';
import { db } from '../db/storage';
import { AuthService } from '../services/auth.service';
import { UserRole, type User } from '../../../shared/src/types';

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
