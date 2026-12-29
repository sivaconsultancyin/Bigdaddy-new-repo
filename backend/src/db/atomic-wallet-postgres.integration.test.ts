import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';

const databaseUrl = process.env.GAME_WALLET_TEST_DATABASE_URL;

test('atomic wallet transfer migration: concurrent debits, idempotency and rollback', { skip: !databaseUrl }, async () => {
  const parsed = new URL(databaseUrl!);
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(parsed.hostname), 'wallet integration tests require local disposable PostgreSQL');
  assert.match(parsed.pathname, /_test$/, 'wallet integration database name must end in _test');
  const pool = new Pool({ connectionString: databaseUrl, max: 16 });
  const prefix = `wallet-ci-${randomUUID()}`;

  try {
    await pool.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
      END $$;
      CREATE TABLE public.users(id TEXT PRIMARY KEY);
      CREATE TABLE public.games(
        id TEXT PRIMARY KEY, pool_wallet_id TEXT, pool_balance NUMERIC(30,0) NOT NULL DEFAULT 0
      );
      CREATE TABLE public.wallets(
        id TEXT PRIMARY KEY, user_id TEXT, wallet_type TEXT NOT NULL, game_id TEXT,
        balance NUMERIC(30,0) NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE public.wallet_transactions(
        id TEXT PRIMARY KEY, idempotency_key TEXT NOT NULL UNIQUE, type TEXT NOT NULL,
        amount NUMERIC(30,0) NOT NULL, source_wallet_id TEXT, target_wallet_id TEXT,
        status TEXT NOT NULL, metadata JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE public.ledger_entries(
        id TEXT PRIMARY KEY, transaction_id TEXT NOT NULL, wallet_id TEXT NOT NULL,
        direction TEXT NOT NULL, amount NUMERIC(30,0) NOT NULL, balance_after NUMERIC(30,0) NOT NULL,
        description TEXT NOT NULL, timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const migration = await readFile(resolve(process.cwd(), 'supabase/migrations/202611270001_atomic_wallet_transfers.sql'), 'utf8');
    await pool.query(migration);

    const source = `${prefix}:source`;
    const target = `${prefix}:target`;
    const retrySource = `${prefix}:retry-source`;
    const retryTarget = `${prefix}:retry-target`;
    await pool.query('INSERT INTO wallets(id,user_id,wallet_type,balance) VALUES ($1,$2,$3,1000),($4,$5,$6,0),($7,$8,$9,100),($10,$11,$12,0)',
      [source, `${prefix}:user`, 'PLAYER', target, null, 'ESCROW', retrySource, `${prefix}:retry-user`, 'PLAYER', retryTarget, null, 'ESCROW']);

    const transfer = (index: number, key = `${prefix}:parallel:${index}`, amount = 100) =>
      pool.query('SELECT public.execute_wallet_transfer($1,$2,$3,$4,$5,$6,$7::jsonb,NOW(),$8,$9,$10,$11) AS result', [
        `${prefix}:tx:${index}`, key, 'CI_TEST_TRANSFER', amount, source, target,
        JSON.stringify({ run: prefix }), `${prefix}:debit:${index}`, 'CI test debit',
        `${prefix}:credit:${index}`, 'CI test credit',
      ]);

    const concurrent = await Promise.allSettled(Array.from({ length: 20 }, (_, index) => transfer(index)));
    assert.equal(concurrent.filter((result) => result.status === 'fulfilled').length, 10,
      'only ten concurrent 100-token transfers may spend a 1000-token balance');
    const balances = await pool.query('SELECT id,balance::text FROM wallets WHERE id = ANY($1::text[]) ORDER BY id', [[source, target]]);
    const balanceById = Object.fromEntries(balances.rows.map((row) => [row.id, row.balance]));
    assert.equal(balanceById[source], '0');
    assert.equal(balanceById[target], '1000');
    const entries = await pool.query('SELECT count(*)::int AS count FROM ledger_entries WHERE transaction_id IN (SELECT id FROM wallet_transactions WHERE idempotency_key LIKE $1)',
      [`${prefix}:parallel:%`]);
    assert.equal(entries.rows[0].count, 20);

    const retryKey = `${prefix}:same-key`;
    const retries = await Promise.all([
      pool.query('SELECT public.execute_wallet_transfer($1,$2,$3,$4,$5,$6,$7::jsonb,NOW(),$8,$9,$10,$11) AS result', [
        `${prefix}:retry-1`, retryKey, 'CI_TEST_RETRY', 1, retrySource, retryTarget, JSON.stringify({ run: prefix }),
        `${prefix}:retry-debit-1`, 'retry debit', `${prefix}:retry-credit-1`, 'retry credit',
      ]),
      pool.query('SELECT public.execute_wallet_transfer($1,$2,$3,$4,$5,$6,$7::jsonb,NOW(),$8,$9,$10,$11) AS result', [
        `${prefix}:retry-2`, retryKey, 'CI_TEST_RETRY', 1, retrySource, retryTarget, JSON.stringify({ run: prefix }),
        `${prefix}:retry-debit-2`, 'retry debit', `${prefix}:retry-credit-2`, 'retry credit',
      ]),
    ]);
    assert.equal(retries.filter((row) => row.rows[0].result.duplicate === false).length, 1);
    assert.equal(retries.filter((row) => row.rows[0].result.duplicate === true).length, 1);

    await assert.rejects(pool.query(
      'SELECT public.execute_wallet_transfer($1,$2,$3,$4,$5,$6,$7::jsonb,NOW(),$8,$9,$10,$11)',
      [`${prefix}:rollback`, `${prefix}:rollback-key`, 'CI_TEST_ROLLBACK', 1, source, target,
       JSON.stringify({ run: prefix }), `${prefix}:rollback-debit`, 'rollback debit', null, 'rollback credit'],
    ));
    const rollback = await pool.query('SELECT count(*)::int AS count FROM wallet_transactions WHERE id=$1', [`${prefix}:rollback`]);
    assert.equal(rollback.rows[0].count, 0, 'failed ledger insertion must roll back the transaction row');
  } finally {
    await pool.end();
  }
});
