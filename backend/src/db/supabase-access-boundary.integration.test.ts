import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { Pool } from 'pg';

const databaseUrl = process.env.GAME_ACCESS_TEST_DATABASE_URL;

test('Supabase private game tables: RLS enabled and grants restricted to service_role', { skip: !databaseUrl }, async () => {
  const parsed = new URL(databaseUrl!);
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(parsed.hostname), 'access-boundary tests require local disposable PostgreSQL');
  assert.match(parsed.pathname, /_test$/, 'access-boundary database name must end in _test');
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });

  try {
    await pool.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
          CREATE ROLE service_role BYPASSRLS;
        ELSE
          ALTER ROLE service_role BYPASSRLS;
        END IF;
      END $$;
      CREATE TABLE public.users(id TEXT PRIMARY KEY);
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

    const result = await pool.query(`
      SELECT c.relname, c.relrowsecurity AS rls_enabled,
        has_table_privilege('anon', c.oid, 'SELECT') AS anon_select,
        has_table_privilege('authenticated', c.oid, 'SELECT') AS authenticated_select,
        has_table_privilege('service_role', c.oid, 'SELECT') AS service_role_select
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname='public' AND c.relname IN ('aviator_rounds','aviator_bets')
      ORDER BY c.relname
    `);

    assert.equal(result.rows.length, 2, 'expected both durable Aviator tables to exist');
    for (const row of result.rows) {
      assert.equal(row.rls_enabled, true, `${row.relname} must have RLS enabled`);
      assert.equal(row.anon_select, false, `${row.relname} must not be readable by anon`);
      assert.equal(row.authenticated_select, false, `${row.relname} must not be readable by authenticated`);
      assert.equal(row.service_role_select, true, `${row.relname} must be accessible to backend service_role`);
    }

    const role = await pool.query('SELECT rolbypassrls FROM pg_roles WHERE rolname=\'service_role\'');
    assert.equal(role.rows[0].rolbypassrls, true, 'backend service_role must retain its Supabase BYPASSRLS capability');

    const fn = await pool.query(`
      SELECT
        has_function_privilege('anon', 'public.execute_wallet_transfer(text,text,text,numeric,text,text,jsonb,timestamp with time zone,text,text,text,text)', 'EXECUTE') AS anon_execute,
        has_function_privilege('authenticated', 'public.execute_wallet_transfer(text,text,text,numeric,text,text,jsonb,timestamp with time zone,text,text,text,text)', 'EXECUTE') AS authenticated_execute,
        has_function_privilege('service_role', 'public.execute_wallet_transfer(text,text,text,numeric,text,text,jsonb,timestamp with time zone,text,text,text,text)', 'EXECUTE') AS service_role_execute
    `);
    assert.equal(fn.rows[0].anon_execute, false, 'anon must not execute the privileged wallet RPC');
    assert.equal(fn.rows[0].authenticated_execute, false, 'authenticated must not execute the privileged wallet RPC');
    assert.equal(fn.rows[0].service_role_execute, true, 'backend service_role must execute the wallet RPC');
  } finally {
    await pool.end();
  }
});
