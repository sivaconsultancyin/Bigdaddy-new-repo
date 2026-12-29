import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { Pool } from 'pg';

const databaseUrl = process.env.GAME_EXCHANGE_TEST_DATABASE_URL;

test('hybrid exchange PostgreSQL migration: matching, paise escrow, price improvement, cancellation, limits and settlement', { skip: !databaseUrl }, async () => {
  const parsed = new URL(databaseUrl!);
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(parsed.hostname), 'exchange integration tests require local disposable PostgreSQL');
  assert.match(parsed.pathname, /_test$/, 'exchange integration database name must end in _test');
  const pool = new Pool({ connectionString: databaseUrl, max: 12 });
  try {
    await pool.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
      END $$;
      CREATE TABLE public.users(id TEXT PRIMARY KEY);
      CREATE TABLE public.games(id TEXT PRIMARY KEY,pool_wallet_id TEXT,pool_balance NUMERIC(30,0) NOT NULL DEFAULT 0);
      CREATE TABLE public.wallets(
        id TEXT PRIMARY KEY,user_id TEXT,wallet_type TEXT NOT NULL,game_id TEXT,
        balance NUMERIC(30,0) NOT NULL DEFAULT 0,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE public.wallet_transactions(
        id TEXT PRIMARY KEY,idempotency_key TEXT NOT NULL UNIQUE,type TEXT NOT NULL,
        amount NUMERIC(30,0) NOT NULL,source_wallet_id TEXT,target_wallet_id TEXT,
        status TEXT NOT NULL,metadata JSONB,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE public.ledger_entries(
        id TEXT PRIMARY KEY,transaction_id TEXT NOT NULL,wallet_id TEXT NOT NULL,
        direction TEXT NOT NULL,amount NUMERIC(30,0) NOT NULL,balance_after NUMERIC(30,0) NOT NULL,
        description TEXT NOT NULL,timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE public.cricket_matches(id TEXT PRIMARY KEY,status TEXT NOT NULL DEFAULT 'SCHEDULED');
    `);
    const walletMigration = await readFile(resolve(process.cwd(),'supabase/migrations/202611270001_atomic_wallet_transfers.sql'),'utf8');
    const exchangeMigration = await readFile(resolve(process.cwd(),'supabase/migrations/20261221090000_hybrid_exchange_engine.sql'),'utf8');
    await pool.query(walletMigration);
    await pool.query(exchangeMigration);

    await pool.query('INSERT INTO public.users(id) VALUES ($1),($2),($3),($4)', ['owner','player-a','player-b','provider']);
    await pool.query(
      'INSERT INTO public.wallets(id,user_id,wallet_type,balance) VALUES ($1,$2,$3,$4),($5,$6,$7,$8),($9,$10,$11,$12),($13,$14,$15,$16)',
      ['wallet-system-escrow',null,'ESCROW',0,'wallet-a','player-a','PLAYER',1000000,
       'wallet-b','player-b','PLAYER',1000000,'wallet-provider','provider','PLAYER',1000000],
    );

    const createMarket = async (id: string, status='OPEN', eventStatus='SCHEDULED', lastScoreAt: Date|null=null) => {
      await pool.query(
        `INSERT INTO public.exchange_markets(id,sport,event_id,market_type,selection_a,selection_b,status,enabled,event_status,last_score_at,max_order_stake,max_market_liability)
         VALUES ($1,'CRICKET',$2,'MATCH_ODDS','A','B',$3,true,$4,$5,1000000,1000000)`,
        [id,`match-${id}`,status,eventStatus,lastScoreAt],
      );
    };
    const place = async (market: string,user: string,side: 'BACK'|'LAY',odds: number,stake: number,key: string) => {
      const result = await pool.query(
        'SELECT public.exchange_place_order($1,$2,$3,$4,$5,$6,$7) AS result',
        [market,user,'A',side,odds,stake,key],
      );
      return result.rows[0].result;
    };
    const balance = async (walletId: string) => {
      const result = await pool.query('SELECT balance::text AS balance FROM public.wallets WHERE id=$1',[walletId]);
      return result.rows[0].balance;
    };

    // Incoming Back takes the highest available Lay quote first and settles exactly once.
    await createMarket('market-one');
    await place('market-one','player-a','LAY',2.10,50,'lay-first-0001');
    await place('market-one','provider','LAY',2.20,50,'lay-best-0001');
    const back = await place('market-one','player-b','BACK',2.00,100,'back-match-0001');
    assert.deepEqual(back.matches.map((m:any)=>Number(m.odds)),[2.20,2.10]);
    assert.deepEqual(back.matches.map((m:any)=>Number(m.stake)),[5000,5000]);
    assert.equal(await balance('wallet-system-escrow'),'21500');
    const settled = await pool.query(
      'SELECT public.exchange_settle_market($1,$2,$3,$4) AS result',
      ['market-one','A','owner','settle-market-one-0001'],
    );
    assert.equal(settled.rows[0].result.matched,2);
    assert.equal(await balance('wallet-system-escrow'),'0');
    const duplicate = await pool.query(
      'SELECT public.exchange_settle_market($1,$2,$3,$4) AS result',
      ['market-one','A','owner','settle-market-one-0001'],
    );
    assert.equal(duplicate.rows[0].result.duplicate,true);

    // Incoming Lay is executed at the resting Back price; price improvement returns immediately.
    await createMarket('market-two');
    await place('market-two','player-a','BACK',2.00,100,'back-resting-0001');
    const beforeLayBalance = BigInt(await balance('wallet-b'));
    const lay = await place('market-two','player-b','LAY',2.20,100,'lay-incoming-0001');
    assert.equal(Number(lay.matches[0].odds),2.00);
    assert.equal(Number(lay.matches[0].layLiability),10000);
    assert.equal(BigInt(await balance('wallet-b'))-beforeLayBalance,-10000n);
    assert.equal(await balance('wallet-system-escrow'),'20000');
    await pool.query('SELECT public.exchange_settle_market($1,$2,$3,$4)',[
      'market-two','B','owner','settle-market-two-0001',
    ]);
    assert.equal(await balance('wallet-system-escrow'),'0');

    // Unmatched cancellation refunds only the remaining reserve to the order owner.
    await createMarket('market-three');
    const beforeUnmatchedOrder = await balance('wallet-a');
    const unmatched = await place('market-three','player-a','BACK',1.80,10,'back-unmatched-001');
    const cancelled = await pool.query(
      'SELECT public.exchange_cancel_order($1,$2,$3) AS result',
      [unmatched.order.id,'player-a','cancel-unmatched-001'],
    );
    assert.equal(cancelled.rows[0].result.order.status,'CANCELLED');
    assert.equal(Number(cancelled.rows[0].result.releasedAmount),1000);
    assert.equal(await balance('wallet-a'),beforeUnmatchedOrder);

    // Provider limits are integer paise; no-match exposure is still checked correctly.
    await createMarket('market-four');
    await pool.query('SELECT public.exchange_upsert_provider($1,$2,$3,$4,$5,$6)',[
      'provider','Test Provider','APPROVED',10000,20000,'owner',
    ]);
    await pool.query('SELECT public.exchange_upsert_provider_limit($1,$2,$3,$4,$5,$6)',[
      'provider','market-four',true,10000,20000,'owner',
    ]);
    await assert.rejects(
      place('market-four','provider','BACK',2.00,101,'provider-over-order-limit'),
      /EXCHANGE_PROVIDER_ORDER_LIMIT_EXCEEDED/,
    );
    await place('market-four','provider','BACK',2.00,100,'provider-within-limit');
    await place('market-four','provider','BACK',2.00,100,'provider-at-market-limit');
    await assert.rejects(
      place('market-four','provider','BACK',2.00,1,'provider-over-market-limit'),
      /EXCHANGE_PROVIDER_LIABILITY_LIMIT_EXCEEDED/,
    );

    // Stale live score data suspends the market and returns a fail-closed result.
    await createMarket('market-five','IN_PLAY','LIVE',new Date(Date.now()-30000));
    const stale = await place('market-five','player-a','BACK',2.00,10,'stale-score-order-001');
    assert.equal(stale.error,'EXCHANGE_SCORE_FEED_STALE');
    const market = await pool.query('SELECT status,enabled FROM public.exchange_markets WHERE id=$1',['market-five']);
    assert.equal(market.rows[0].status,'SUSPENDED');
    assert.equal(market.rows[0].enabled,false);

    // Concurrent duplicate requests must reserve once and return the same durable order.
    const escrowBeforeConcurrent = BigInt(await balance('wallet-system-escrow'));
    await createMarket('market-six');
    const duplicateResults = await Promise.all([
      place('market-six','player-a','BACK',2.00,25,'concurrent-idempotency-0001'),
      place('market-six','player-a','BACK',2.00,25,'concurrent-idempotency-0001'),
    ]);
    assert.equal(duplicateResults[0].order.id,duplicateResults[1].order.id);
    assert.equal(BigInt(await balance('wallet-system-escrow')),escrowBeforeConcurrent+2500n);
    assert.equal((await pool.query(
      "SELECT count(*)::int AS count FROM public.exchange_orders WHERE market_id='market-six'",
    )).rows[0].count,1);

    // Concurrent opposing orders serialize on the market row and produce exactly one fill per pair.
    await createMarket('market-seven');
    const concurrentOrders = await Promise.all([
      ...Array.from({length:6},(_,i)=>place('market-seven','player-a','BACK',2.00,10,`concurrent-back-000${i}`)),
      ...Array.from({length:6},(_,i)=>place('market-seven','player-b','LAY',2.00,10,`concurrent-lay-000${i}`)),
    ]);
    const concurrentMatches = await pool.query(
      "SELECT count(*)::int AS count, COALESCE(sum(stake),0)::text AS stake FROM public.exchange_matches WHERE market_id='market-seven'",
    );
    assert.equal(concurrentMatches.rows[0].count,6);
    assert.equal(concurrentMatches.rows[0].stake,'6000');
    assert.equal(concurrentOrders.length,12);

    // A fresh connection sees the same orders, matches, and event cursor (restart/reconnect durability).
    const restartedPool = new Pool({ connectionString: databaseUrl, max: 2 });
    try {
      const recovered = await restartedPool.query(
        "SELECT m.sequence, (SELECT count(*)::int FROM public.exchange_orders o WHERE o.market_id=m.id) AS orders, (SELECT count(*)::int FROM public.exchange_matches x WHERE x.market_id=m.id) AS matches FROM public.exchange_markets m WHERE m.id='market-seven'",
      );
      assert.equal(recovered.rows[0].orders,12);
      assert.equal(recovered.rows[0].matches,6);
      assert.ok(Number(recovered.rows[0].sequence)>=12);
    } finally {
      await restartedPool.end();
    }

    // Concurrent retries of the same settlement key must settle once and return duplicate on retry.
    const concurrentSettlement = await Promise.all([
      pool.query('SELECT public.exchange_settle_market($1,$2,$3,$4) AS result',
        ['market-seven','A','owner','settle-concurrent-0001']),
      pool.query('SELECT public.exchange_settle_market($1,$2,$3,$4) AS result',
        ['market-seven','A','owner','settle-concurrent-0001']),
    ]);
    assert.equal(concurrentSettlement.filter(x=>x.rows[0].result.duplicate===false).length,1);
    assert.equal(concurrentSettlement.filter(x=>x.rows[0].result.duplicate===true).length,1);
    assert.equal((await pool.query(
      "SELECT count(*)::int AS count FROM public.exchange_settlements WHERE market_id='market-seven'",
    )).rows[0].count,1);

    // VOID refunds both sides' matched reserves and leaves the shared escrow balanced.
    await createMarket('market-eight');
    await place('market-eight','player-a','BACK',2.00,20,'void-back-0001');
    await place('market-eight','player-b','LAY',2.00,20,'void-lay-0001');
    const voidSettlement = await pool.query(
      'SELECT public.exchange_settle_market($1,$2,$3,$4) AS result',
      ['market-eight','VOID','owner','settle-void-0001'],
    );
    assert.equal(voidSettlement.rows[0].result.matched,1);
    assert.equal(BigInt(await balance('wallet-system-escrow')),escrowBeforeConcurrent+2500n);
    assert.equal((await pool.query(
      "SELECT status FROM public.exchange_matches WHERE market_id='market-eight'",
    )).rows[0].status,'VOID');

    // The database schema has no synthetic market outcome field; settlement state is stored on the market.
    const schema = await pool.query(
      `SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='exchange_markets' AND column_name='outcome'`,
    );
    assert.equal(schema.rowCount,0);
  } finally {
    await pool.end();
  }
});
