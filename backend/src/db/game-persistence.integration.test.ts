import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { Pool } from 'pg';

const databaseUrl = process.env.GAME_PERSISTENCE_TEST_DATABASE_URL;
const enabled = Boolean(databaseUrl);
let pool: Pool;

test('durable game persistence integration', { skip: !enabled }, async (t) => {
  const parsed = new URL(databaseUrl!);
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(parsed.hostname), 'integration tests must use local disposable PostgreSQL');
  assert.match(parsed.pathname, /_test$/, 'database name must end in _test');
  pool = new Pool({ connectionString: databaseUrl, max: 8 });

  t.after(async () => { await pool.end(); });

  await pool.query(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
    END $$;
    DROP TABLE IF EXISTS public.game_settlements CASCADE;
    DROP TABLE IF EXISTS public.game_bets CASCADE;
    DROP TABLE IF EXISTS public.game_rounds CASCADE;
    DROP TABLE IF EXISTS public.game_worker_leases CASCADE;
    DROP TABLE IF EXISTS public.ledger_entries CASCADE;
    DROP TABLE IF EXISTS public.wallet_transactions CASCADE;
    DROP TABLE IF EXISTS public.wallets CASCADE;
    DROP TABLE IF EXISTS public.games CASCADE;
    DROP TABLE IF EXISTS public.users CASCADE;
    CREATE TABLE public.users(id TEXT PRIMARY KEY);
    CREATE TABLE public.games(id TEXT PRIMARY KEY);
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
    CREATE TABLE public.aviator_rounds(
      id TEXT PRIMARY KEY, round_number BIGINT NOT NULL UNIQUE,
      status TEXT NOT NULL CHECK (status IN ('WAITING','RUNNING','CRASHED','SETTLED')),
      multiplier NUMERIC(10,2) NOT NULL DEFAULT 1.0, crash_multiplier NUMERIC(10,2) NOT NULL,
      waiting_ends_at_ms BIGINT, started_at_ms BIGINT, crashed_at_ms BIGINT,
      total_bets_count INTEGER NOT NULL DEFAULT 0, total_bet_amount NUMERIC(30,0) NOT NULL DEFAULT 0,
      tick_sequence BIGINT NOT NULL DEFAULT 0, server_seed TEXT NOT NULL, server_seed_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const migration = await readFile(resolve(process.cwd(), 'supabase/migrations/202611270003_durable_game_persistence.sql'), 'utf8');
  await pool.query(migration);

  await pool.query(`
    INSERT INTO users(id) VALUES ('user-1'),('user-2');
    INSERT INTO games(id) VALUES ('game-roulette');
    INSERT INTO wallets(id,user_id,wallet_type,game_id,balance) VALUES
      ('player-1','user-1','PLAYER',NULL,100),
      ('player-2','user-2','PLAYER',NULL,100),
      ('wallet-system-escrow',NULL,'ESCROW',NULL,0),
      ('wallet-pool-roulette',NULL,'GAME_POOL','game-roulette',100);
    INSERT INTO game_rounds(id,game_id,engine_key,round_number,status,state)
    VALUES ('round-1','game-roulette','ROULETTE',1,'WAITING','{"betting_open":true}');
  `);

  const workerId = 'worker-a';
  const leaseResult = await pool.query("SELECT acquire_game_worker_lease('game-roulette',$1,30) AS token",[workerId]);
  const workerToken = Number(leaseResult.rows[0].token);
  assert.ok(Number.isSafeInteger(workerToken) && workerToken > 0);

  await t.test('generic round status cannot regress after a delayed snapshot', async () => {
    const base = {
      id:'round-transition',gameId:'game-roulette',engineKey:'ROULETTE',roundNumber:2,
      state:{betting_open:false},startsAt:null,bettingClosesAt:null,endsAt:null,
    };
    await pool.query('SELECT public.persist_game_round_fenced($1::jsonb,$2,$3)',[
      JSON.stringify({...base,status:'RUNNING'}),workerId,workerToken,
    ]);
    await pool.query('SELECT public.persist_game_round_fenced($1::jsonb,$2,$3)',[
      JSON.stringify({...base,status:'WAITING',state:{betting_open:true}}),workerId,workerToken,
    ]);
    const saved = await pool.query("SELECT status,state FROM game_rounds WHERE id='round-transition'");
    assert.equal(saved.rows[0].status,'RUNNING');
    assert.equal(saved.rows[0].state.betting_open,false);
  });

  await t.test('Aviator round status cannot regress after a delayed snapshot', async () => {
    const aviatorLease = await pool.query(
      "SELECT acquire_game_worker_lease('game-aviator',$1,30) AS token",[workerId]
    );
    const aviatorToken = Number(aviatorLease.rows[0].token);
    const base = {
      id:'aviator-transition',roundNumber:1,multiplier:2.5,crashMultiplier:3.0,
      waitingEndsAtMs:1000,startedAtMs:2000,crashedAtMs:null,totalBetsCount:0,
      totalBetAmount:'0',tickSequence:10,serverSeed:'test-seed',serverSeedHash:'test-hash',
      createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
    };
    await pool.query('SELECT public.persist_aviator_round_fenced($1::jsonb,$2,$3)',[
      JSON.stringify({...base,status:'RUNNING'}),workerId,aviatorToken,
    ]);
    await pool.query('SELECT public.persist_aviator_round_fenced($1::jsonb,$2,$3)',[
      JSON.stringify({...base,status:'WAITING',multiplier:1.0}),workerId,aviatorToken,
    ]);
    const saved = await pool.query("SELECT status,multiplier::text FROM aviator_rounds WHERE id='aviator-transition'");
    assert.equal(saved.rows[0].status,'RUNNING');
    assert.equal(saved.rows[0].multiplier,'2.50');
  });

  await t.test('bet placement persists debit, escrow, ledger and bet atomically', async () => {
    const result = await pool.query(
      `SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result`,
      ['bet-1','game-roulette','round-1','user-1','player-1','wallet-system-escrow',30,'bet-key-1',JSON.stringify({selection:'red'}),'worker-a',workerToken]
    );
    assert.equal(result.rows[0].result.duplicate, false);
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-1'")).rows[0].balance, '70');
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='wallet-system-escrow'")).rows[0].balance, '30');
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM game_bets WHERE id='bet-1'")).rows[0].n, 1);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM ledger_entries WHERE transaction_id=(SELECT lock_transaction_id FROM game_bets WHERE id='bet-1')")).rows[0].n, 2);
  });

  await t.test('same bet retry is idempotent and mismatched reuse is rejected', async () => {
    const duplicate = await pool.query(
      `SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result`,
      ['bet-1','game-roulette','round-1','user-1','player-1','wallet-system-escrow',30,'bet-key-1',JSON.stringify({selection:'red'}),'worker-a',workerToken]
    );
    assert.equal(duplicate.rows[0].result.duplicate, true);
    await assert.rejects(
      pool.query(`SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        ['bet-2','game-roulette','round-1','user-1','player-1','wallet-system-escrow',31,'bet-key-1',JSON.stringify({selection:'black'}),'worker-a',workerToken]),
      /GAME_BET_IDEMPOTENCY_KEY_REUSED/
    );
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-1'")).rows[0].balance, '70');
  });

  await t.test('a multi-selection bet batch rolls back every stake if any selection fails', async () => {
    const batch = [
      {id:'batch-bet-1',gameId:'game-roulette',roundId:'round-1',userId:'user-2',sourceWalletId:'player-2',
       escrowWalletId:'wallet-system-escrow',amount:'10',idempotencyKey:'batch-key-1',betData:{selection:'red'},
       workerId,fencingToken:workerToken},
      {id:'batch-bet-2',gameId:'game-roulette',roundId:'round-1',userId:'user-2',sourceWalletId:'player-2',
       escrowWalletId:'wallet-system-escrow',amount:'200',idempotencyKey:'batch-key-2',betData:{selection:'black'},
       workerId,fencingToken:workerToken},
    ];
    await assert.rejects(pool.query('SELECT public.place_game_bets_atomic($1::jsonb)',[JSON.stringify(batch)]),/INSUFFICIENT_FUNDS/);
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-2'")).rows[0].balance,'100');
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='wallet-system-escrow'")).rows[0].balance,'30');
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM game_bets WHERE id LIKE 'batch-bet-%'")).rows[0].n,0);
  });

  await t.test('game-pool wallets are accepted for engines that transfer stakes into their pool', async () => {
    const placed = await pool.query(
      `SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result`,
      ['bet-pool-1','game-roulette','round-1','user-2','player-2','wallet-pool-roulette',25,'bet-pool-key-1',JSON.stringify({selection:'black'}),'worker-a',workerToken]
    );
    assert.equal(placed.rows[0].result.duplicate, false);
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-2'")).rows[0].balance, '75');
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='wallet-pool-roulette'")).rows[0].balance, '125');
    const settled = await pool.query(
      `SELECT public.settle_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8) AS result`,
      ['settlement-pool-1','bet-pool-1','settle-pool-key-1','WON',40,JSON.stringify({result:'black'}),'worker-a',workerToken]
    );
    assert.equal(settled.rows[0].result.duplicate, false);
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-2'")).rows[0].balance, '115');
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='wallet-pool-roulette'")).rows[0].balance, '85');
  });

  await t.test('settlement is atomic and cannot pay a bet twice', async () => {
    const settled = await pool.query(
      `SELECT public.settle_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8) AS result`,
      ['settlement-1','bet-1','settle-key-1','WON',90,JSON.stringify({result:'red'}),'worker-a',workerToken]
    );
    assert.equal(settled.rows[0].result.duplicate, false);
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-1'")).rows[0].balance, '160');
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='wallet-system-escrow'")).rows[0].balance, '0');
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='wallet-pool-roulette'")).rows[0].balance, '25');
    const duplicate = await pool.query(
      `SELECT public.settle_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8) AS result`,
      ['settlement-1','bet-1','settle-key-1','WON',90,JSON.stringify({result:'red'}),'worker-a',workerToken]
    );
    assert.equal(duplicate.rows[0].result.duplicate, true);
    await assert.rejects(
      pool.query(`SELECT public.settle_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8)`,
        ['settlement-2','bet-1','settle-key-2','WON',90,JSON.stringify({result:'red'}),'worker-a',workerToken]),
      /GAME_BET_ALREADY_SETTLED/
    );
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM game_settlements WHERE game_bet_id='bet-1'")).rows[0].n, 1);
  });


  await t.test('roulette losing stakes move from shared escrow into its game pool atomically', async () => {
    await pool.query(
      `SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      ['bet-roulette-loss','game-roulette','round-1','user-1','player-1','wallet-system-escrow',10,'bet-roulette-loss-key',JSON.stringify({type:'straight',numbers:[4]}),'worker-a',workerToken]
    );
    const settled = await pool.query(
      `SELECT public.settle_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8) AS result`,
      ['settlement-roulette-loss','bet-roulette-loss','settle-roulette-loss-key','LOST',0,JSON.stringify({winningNumber:7}),'worker-a',workerToken]
    );
    assert.equal(settled.rows[0].result.duplicate, false);
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-1'")).rows[0].balance, '150');
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='wallet-system-escrow'")).rows[0].balance, '0');
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='wallet-pool-roulette'")).rows[0].balance, '35');
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM wallet_transactions WHERE idempotency_key='game-settlement:settle-roulette-loss-key:loss'")).rows[0].n, 1);
  });

  await t.test('concurrent bets cannot overspend the same player wallet', async () => {
    const attempts = await Promise.allSettled([
      pool.query(`SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        ['bet-2','game-roulette','round-1','user-2','player-2','wallet-system-escrow',80,'bet-key-2',JSON.stringify({selection:'odd'}),'worker-a',workerToken]),
      pool.query(`SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        ['bet-3','game-roulette','round-1','user-2','player-2','wallet-system-escrow',80,'bet-key-3',JSON.stringify({selection:'even'}),'worker-a',workerToken])
    ]);
    assert.equal(attempts.filter(x => x.status === 'fulfilled').length, 1);
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-2'")).rows[0].balance, '35');
  });

  await t.test('worker lease is exclusive until expiry/release', async () => {
    const first = await pool.query("SELECT acquire_game_worker_lease('game-roulette','worker-a',30) AS token");
    const second = await pool.query("SELECT acquire_game_worker_lease('game-roulette','worker-b',30) AS token");
    assert.equal(Number(first.rows[0].token), workerToken);
    assert.equal(second.rows[0].token, null);
    const released = await pool.query("SELECT release_game_worker_lease('game-roulette','worker-a') AS ok");
    assert.equal(released.rows[0].ok, true);
    const third = await pool.query("SELECT acquire_game_worker_lease('game-roulette','worker-b',30) AS token");
    assert.equal(Number(third.rows[0].token), workerToken + 1);

    await assert.rejects(
      pool.query(
        `SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        ['stale-worker-bet','game-roulette','round-1','user-1','player-1','wallet-system-escrow',10,
         'stale-worker-key',JSON.stringify({selection:'red'}),'worker-a',workerToken]
      ),
      /GAME_WORKER_FENCE_REJECTED/
    );

    await assert.rejects(
      pool.query(
        'SELECT public.persist_game_round_fenced($1::jsonb,$2,$3)',
        [JSON.stringify({
          id:'stale-worker-round',gameId:'game-roulette',engineKey:'ROULETTE',roundNumber:2,
          status:'WAITING',state:{betting_open:true},
        }),'worker-a',workerToken]
      ),
      /GAME_WORKER_FENCE_REJECTED/
    );
    const pendingBet = await pool.query("SELECT id FROM game_bets WHERE status='PENDING' ORDER BY id LIMIT 1");
    if (pendingBet.rows[0]) {
      await assert.rejects(
        pool.query(
          `SELECT public.settle_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8)`,
          ['stale-worker-settlement',pendingBet.rows[0].id,'stale-worker-settle-key','LOST',0,
           JSON.stringify({reason:'stale worker'}),'worker-a',workerToken]
        ),
        /GAME_WORKER_FENCE_REJECTED/
      );
    }
  });
});
