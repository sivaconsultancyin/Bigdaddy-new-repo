import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { Pool } from 'pg';

const databaseUrl = process.env.GAME_WALLET_TEST_DATABASE_URL;

test('one-trillion token supply migration mints only to Treasury and preserves player balances', { skip: !databaseUrl }, async () => {
  const parsed = new URL(databaseUrl!);
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(parsed.hostname), 'wallet integration tests require local disposable PostgreSQL');
  assert.match(parsed.pathname, /_test$/, 'wallet integration database name must end in _test');
  const schema = `token_supply_mint_${process.pid}`;
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });

  try {
    // Keep this fixture isolated: other integration tests share the same disposable database.
    await pool.query(`CREATE SCHEMA ${schema}`);
    await pool.query(`
      CREATE TABLE ${schema}.wallets (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        wallet_type TEXT NOT NULL,
        game_id TEXT,
        balance NUMERIC(30,2) NOT NULL DEFAULT 0,
        reserved_balance NUMERIC(30,2) NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE ${schema}.wallet_transactions (
        id TEXT PRIMARY KEY,
        idempotency_key TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL,
        amount NUMERIC(30,2) NOT NULL,
        source_wallet_id TEXT,
        target_wallet_id TEXT,
        status TEXT NOT NULL,
        metadata JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE ${schema}.ledger_entries (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL,
        wallet_id TEXT NOT NULL,
        direction TEXT NOT NULL,
        amount NUMERIC(30,2) NOT NULL,
        balance_after NUMERIC(30,2) NOT NULL,
        description TEXT NOT NULL,
        timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      INSERT INTO ${schema}.wallets (id,user_id,wallet_type,balance,reserved_balance) VALUES
        ('wallet-system-treasury',NULL,'TREASURY',9992740000.00,0),
        ('player-one','player-one','PLAYER',671470.50,0),
        ('referral-pool',NULL,'REFERRAL_POOL',995100.60,823.40),
        ('other-system-wallet',NULL,'ADMIN',5592605.50,0);
    `);

    const source = await readFile(resolve(process.cwd(), 'supabase/migrations/20261216030000_mint_token_supply_to_one_trillion.sql'), 'utf8');
    const migration = source.replaceAll('public.', `${schema}.`);
    await pool.query(migration);

    const first = await pool.query(`
      SELECT id, balance::text, reserved_balance::text
      FROM ${schema}.wallets ORDER BY id
    `);
    const balances = Object.fromEntries(first.rows.map((row) => [row.id, [row.balance, row.reserved_balance]]));
    assert.deepEqual(balances['wallet-system-treasury'], ['999992740000.00', '0.00']);
    assert.deepEqual(balances['player-one'], ['671470.50', '0.00']);
    assert.deepEqual(balances['referral-pool'], ['995100.60', '823.40']);
    assert.deepEqual(balances['other-system-wallet'], ['5592605.50', '0.00']);

    const supply = await pool.query(`SELECT SUM(balance + reserved_balance)::numeric(30,2)::text AS total FROM ${schema}.wallets`);
    assert.equal(supply.rows[0].total, '1000000000000.00');

    const tx = await pool.query(`
      SELECT type, amount::text, source_wallet_id, target_wallet_id, status
      FROM ${schema}.wallet_transactions
      WHERE idempotency_key='TOKEN_SUPPLY_MINT:TARGET_1_TRILLION_V1'
    `);
    assert.equal(tx.rowCount, 1);
    assert.deepEqual(tx.rows[0], {
      type: 'TOKEN_SUPPLY_MINT',
      amount: '990000000000.00',
      source_wallet_id: null,
      target_wallet_id: 'wallet-system-treasury',
      status: 'COMPLETED',
    });

    // Re-running the migration must not mint a second time.
    await pool.query(migration);
    const afterRetry = await pool.query(`SELECT balance::text FROM ${schema}.wallets WHERE id=$1`, ['wallet-system-treasury']);
    assert.equal(afterRetry.rows[0].balance, '999992740000.00');
    const txCount = await pool.query(`SELECT count(*)::int AS count FROM ${schema}.wallet_transactions WHERE idempotency_key=$1`,
      ['TOKEN_SUPPLY_MINT:TARGET_1_TRILLION_V1']);
    assert.equal(txCount.rows[0].count, 1);
  } finally {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  }
});
