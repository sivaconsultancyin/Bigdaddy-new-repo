import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { UserRole } from '../../../shared/src/types';
import { db } from './storage';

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
    (db as any).initializeProductionGenesis({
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
