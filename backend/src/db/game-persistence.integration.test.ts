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
    DROP TABLE IF EXISTS public.aviator_bets CASCADE;
    DROP TABLE IF EXISTS public.aviator_rounds CASCADE;
    DROP TABLE IF EXISTS public.aviator_schema_version CASCADE;
    DROP TABLE IF EXISTS public.game_bets CASCADE;
    DROP TABLE IF EXISTS public.game_rounds CASCADE;
    DROP TABLE IF EXISTS public.game_worker_leases CASCADE;
    DROP TABLE IF EXISTS public.ledger_entries CASCADE;
    DROP TABLE IF EXISTS public.wallet_transactions CASCADE;
    DROP TABLE IF EXISTS public.wallets CASCADE;
    DROP TABLE IF EXISTS public.games CASCADE;
    DROP TABLE IF EXISTS public.users CASCADE;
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

  // Apply the complete ordered game persistence migration chain on a clean disposable database.
  const aviatorMigration = await readFile(resolve(process.cwd(), 'supabase/migrations/202611270002_aviator_durable_recovery.sql'), 'utf8');
  await pool.query(aviatorMigration);
  const migration = await readFile(resolve(process.cwd(), 'supabase/migrations/202611270003_durable_game_persistence.sql'), 'utf8');
  await pool.query(migration);
  const rouletteLimitsMigration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261128175930_roulette_atomic_limits.sql'), 'utf8');
  await pool.query(rouletteLimitsMigration);
  const rupeePaiseMigration = await readFile(resolve(process.cwd(), 'supabase/migrations/202611290001_rupee_paise_precision.sql'), 'utf8');
  await pool.query(rupeePaiseMigration);
  const roulettePaiseMigration = await readFile(resolve(process.cwd(), 'supabase/migrations/202611290002_roulette_paise_precision.sql'), 'utf8');
  await pool.query(roulettePaiseMigration);
  const settlementLinkMigration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261206090000_fix_roulette_settlement_transaction_link.sql'), 'utf8');
  await pool.query(settlementLinkMigration);

  // Minimal identity fields used by the referral commission migration.
  await pool.query(`
    ALTER TABLE public.users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'PLAYER';
    ALTER TABLE public.users ADD COLUMN IF NOT EXISTS username TEXT;
    ALTER TABLE public.users ADD COLUMN IF NOT EXISTS referred_by TEXT;
    ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS reserved_balance NUMERIC(30,2) NOT NULL DEFAULT 0;
  `);
  const referralMigration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261201120000_referral_commission_pool.sql'), 'utf8');
  await pool.query(referralMigration);

  await pool.query(`
    INSERT INTO users(id,role,username) VALUES
      ('user-1','PLAYER','referred-player'),
      ('user-2','PLAYER','referrer-player'),
      ('owner-commission','OWNER','owner-commission');
    INSERT INTO games(id,pool_wallet_id,pool_balance) VALUES
      ('game-roulette','wallet-pool-roulette',100),
      ('game-dice','wallet-pool-dice',100),
      ('game-dragon-tiger','wallet-pool-dragon-tiger',100),
      ('game-andar-bahar','wallet-pool-andar-bahar',100),
      ('game-aviator','wallet-pool-aviator',100);
    INSERT INTO wallets(id,user_id,wallet_type,game_id,balance) VALUES
      ('player-1','user-1','PLAYER',NULL,100),
      ('player-2','user-2','PLAYER',NULL,100),
      ('wallet-system-escrow',NULL,'ESCROW',NULL,0),
      ('wallet-pool-roulette',NULL,'GAME_POOL','game-roulette',100),
      ('player-dice','user-1','PLAYER',NULL,100),
      ('wallet-pool-dice',NULL,'GAME_POOL','game-dice',100),
      ('player-dragon-tiger','user-1','PLAYER',NULL,100),
      ('wallet-pool-dragon-tiger',NULL,'GAME_POOL','game-dragon-tiger',100),
      ('player-andar-bahar','user-1','PLAYER',NULL,100),
      ('wallet-pool-andar-bahar',NULL,'GAME_POOL','game-andar-bahar',100),
      ('player-aviator','user-1','PLAYER',NULL,100),
      ('wallet-pool-aviator',NULL,'GAME_POOL','game-aviator',100);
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
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-1'")).rows[0].balance, '70.00');
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='wallet-system-escrow'")).rows[0].balance, '30.00');
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM game_bets WHERE id='bet-1'")).rows[0].n, 1);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM ledger_entries WHERE transaction_id=(SELECT lock_transaction_id FROM game_bets WHERE id='bet-1')")).rows[0].n, 2);
  });

  await t.test('Roulette per-player round limit is enforced inside the database transaction', async () => {
    await assert.rejects(
      pool.query(
        `SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        ['roulette-limit-bet','game-roulette','round-1','user-1','player-1','wallet-system-escrow',250001,
         'roulette-limit-key',JSON.stringify({type:'straight',numbers:[1]}),'worker-a',workerToken]
      ),
      /ROULETTE_PLAYER_ROUND_LIMIT_EXCEEDED/
    );
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-1'")).rows[0].balance,'70.00');
  });

  await t.test('Roulette worst-case pool liability is checked atomically', async () => {
    await assert.rejects(
      pool.query(
        `SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        ['roulette-liability-bet','game-roulette','round-1','user-2','player-2','wallet-system-escrow',10,
         'roulette-liability-key',JSON.stringify({type:'straight',numbers:[7]}),'worker-a',workerToken]
      ),
      /ROULETTE_POOL_LIABILITY_EXCEEDED/
    );
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-2'")).rows[0].balance,'100.00');
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM game_bets WHERE id='roulette-liability-bet'")).rows[0].n,0);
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
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-1'")).rows[0].balance, '70.00');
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
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-2'")).rows[0].balance,'100.00');
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='wallet-system-escrow'")).rows[0].balance,'30.00');
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM game_bets WHERE id LIKE 'batch-bet-%'")).rows[0].n,0);
  });

  await t.test('game-pool wallets are accepted for engines that transfer stakes into their pool', async () => {
    const placed = await pool.query(
      `SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result`,
      ['bet-pool-1','game-roulette','round-1','user-2','player-2','wallet-pool-roulette',25,'bet-pool-key-1',JSON.stringify({selection:'black'}),'worker-a',workerToken]
    );
    assert.equal(placed.rows[0].result.duplicate, false);
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-2'")).rows[0].balance, '75.00');
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='wallet-pool-roulette'")).rows[0].balance, '125.00');
    const settled = await pool.query(
      `SELECT public.settle_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8) AS result`,
      ['settlement-pool-1','bet-pool-1','settle-pool-key-1','WON',40,JSON.stringify({result:'black'}),'worker-a',workerToken]
    );
    assert.equal(settled.rows[0].result.duplicate, false);
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-2'")).rows[0].balance, '115.00');
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='wallet-pool-roulette'")).rows[0].balance, '85.00');
  });

  await t.test('settlement is atomic and cannot pay a bet twice', async () => {
    const settled = await pool.query(
      `SELECT public.settle_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8) AS result`,
      ['settlement-1','bet-1','settle-key-1','WON',90,JSON.stringify({result:'red'}),'worker-a',workerToken]
    );
    assert.equal(settled.rows[0].result.duplicate, false);
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-1'")).rows[0].balance, '160.00');
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='wallet-system-escrow'")).rows[0].balance, '0.00');
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='wallet-pool-roulette'")).rows[0].balance, '25.00');
    const linkedTransaction = await pool.query(
      `SELECT wt.type, wt.amount::text FROM game_settlements gs
       JOIN wallet_transactions wt ON wt.id = gs.wallet_transaction_id
       WHERE gs.game_bet_id = 'bet-1'`,
    );
    assert.equal(linkedTransaction.rows[0].type, 'BET_WIN_PAYOUT');
    assert.equal(linkedTransaction.rows[0].amount, '60.00');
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
    // This losing bet is still accepted only when the pool could cover its
    // worst-case straight-up payout if it had won.
    await pool.query("UPDATE wallets SET balance=400 WHERE id='wallet-pool-roulette'");
    await pool.query(
      `SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      ['bet-roulette-loss','game-roulette','round-1','user-1','player-1','wallet-system-escrow',10,'bet-roulette-loss-key',JSON.stringify({type:'straight',numbers:[4]}),'worker-a',workerToken]
    );
    const settled = await pool.query(
      `SELECT public.settle_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8) AS result`,
      ['settlement-roulette-loss','bet-roulette-loss','settle-roulette-loss-key','LOST',0,JSON.stringify({winningNumber:7}),'worker-a',workerToken]
    );
    assert.equal(settled.rows[0].result.duplicate, false);
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-1'")).rows[0].balance, '150.00');
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='wallet-system-escrow'")).rows[0].balance, '0.00');
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='wallet-pool-roulette'")).rows[0].balance, '410.00');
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
    assert.equal((await pool.query("SELECT balance::text FROM wallets WHERE id='player-2'")).rows[0].balance, '35.00');
  });

  await t.test('Dice, Dragon Tiger and Andar Bahar recover durable bets and settlement from PostgreSQL', async () => {
    const engines = [
      { key:'DICE', gameId:'game-dice', playerWallet:'player-dice', poolWallet:'wallet-pool-dice', betData:{type:'big'} },
      { key:'DRAGON_TIGER', gameId:'game-dragon-tiger', playerWallet:'player-dragon-tiger', poolWallet:'wallet-pool-dragon-tiger', betData:{type:'dragon'} },
      { key:'ANDAR_BAHAR', gameId:'game-andar-bahar', playerWallet:'player-andar-bahar', poolWallet:'wallet-pool-andar-bahar', betData:{type:'andar'} },
    ] as const;

    for (const [index, engine] of engines.entries()) {
      const worker = `worker-${engine.key.toLowerCase()}`;
      const lease = await pool.query('SELECT acquire_game_worker_lease($1,$2,30) AS token',[engine.gameId,worker]);
      const token = Number(lease.rows[0].token);
      assert.ok(Number.isSafeInteger(token) && token > 0);

      const roundId = `recovery-${engine.key.toLowerCase()}-round`;
      const betId = `recovery-${engine.key.toLowerCase()}-bet`;
      const round = {
        id:roundId,gameId:engine.gameId,engineKey:engine.key,roundNumber:100+index,
        status:'WAITING',state:{betting_open:true,engine_snapshot:{round:100+index}},
        startsAt:null,bettingClosesAt:null,endsAt:null,
      };
      await pool.query('SELECT public.persist_game_round_fenced($1::jsonb,$2,$3)',[
        JSON.stringify(round),worker,token,
      ]);
      const placed = await pool.query(
        'SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11) AS result',
        [betId,engine.gameId,roundId,'user-1',engine.playerWallet,engine.poolWallet,10,
          `idem:${engine.key.toLowerCase()}`,JSON.stringify(engine.betData),worker,token],
      );
      assert.equal(placed.rows[0].result.duplicate,false);

      const settled = await pool.query(
        'SELECT public.settle_game_bet_atomic($1,$2,$3,$4,$5,$6::jsonb,$7,$8) AS result',
        [`settle-${engine.key.toLowerCase()}`,betId,`settle-idem:${engine.key.toLowerCase()}`,
          'WON',15,JSON.stringify({engine:engine.key,verified:true}),worker,token],
      );
      assert.equal(settled.rows[0].result.duplicate,false);
    }

    // A second, independent pool simulates a fresh process loading committed DB state.
    const restartedPool = new Pool({ connectionString: databaseUrl, max: 2 });
    try {
      for (const engine of engines) {
        const round = await restartedPool.query(
          'SELECT engine_key,status,state FROM public.game_rounds WHERE id=$1',
          [`recovery-${engine.key.toLowerCase()}-round`],
        );
        assert.equal(round.rows[0].engine_key,engine.key);
        assert.equal(round.rows[0].status,'WAITING');
        assert.equal(round.rows[0].state.engine_snapshot.round > 0,true);
        const bet = await restartedPool.query(
          'SELECT status,payout::text,settled_at,lock_transaction_id FROM public.game_bets WHERE id=$1',
          [`recovery-${engine.key.toLowerCase()}-bet`],
        );
        assert.equal(bet.rows[0].status,'WON');
        assert.equal(bet.rows[0].payout,'15.00');
        assert.ok(bet.rows[0].settled_at);
        assert.ok(bet.rows[0].lock_transaction_id);
        const settlement = await restartedPool.query(
          'SELECT count(*)::int AS count FROM public.game_settlements WHERE game_bet_id=$1',
          [`recovery-${engine.key.toLowerCase()}-bet`],
        );
        assert.equal(settlement.rows[0].count,1);
        const wallet = await restartedPool.query(
          'SELECT balance::text FROM public.wallets WHERE id=$1',
          [engine.playerWallet],
        );
        assert.equal(wallet.rows[0].balance,'105.00');
      }
    } finally {
      await restartedPool.end();
    }
  });

  await t.test('Aviator round, bet journal and loss settlement survive a fresh database connection', async () => {
    // Isolate this engine's shared escrow fixture from the earlier Roulette settlement cases.
    await pool.query("UPDATE public.wallets SET balance=0 WHERE id='wallet-system-escrow'");
    // Reuse the already-held game lease owner from the earlier Aviator monotonicity test.
    const worker = 'worker-a';
    const lease = await pool.query("SELECT acquire_game_worker_lease('game-aviator',$1,30) AS token",[worker]);
    const token = Number(lease.rows[0].token);
    const now = new Date().toISOString();
    const round = {
      id:'aviator-db-recovery-round',roundNumber:8001,status:'RUNNING',multiplier:1.75,
      crashMultiplier:2.5,waitingEndsAtMs:1000,startedAtMs:2000,crashedAtMs:null,
      totalBetsCount:1,totalBetAmount:'10',tickSequence:7,serverSeed:'integration-seed',
      serverSeedHash:'integration-hash',createdAt:now,updatedAt:now,
    };
    await pool.query('SELECT public.persist_aviator_round_fenced($1::jsonb,$2,$3)',[
      JSON.stringify(round),worker,token,
    ]);
    const lockMetadata = {
      aviator_bet:{
        id:'aviator-db-recovery-bet',round_id:round.id,round_number:round.roundNumber,
        user_id:'user-1',username:'integration-player',bet_amount:'10',
        auto_cashout_multiplier:null,status:'PENDING',idempotency_key:'aviator-db-bet-key',
        created_at:now,
      },
    };
    await pool.query(
      'SELECT public.execute_wallet_transfer($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12)',
      ['aviator-lock-tx','aviator-db-bet-key','BET_ESCROW_LOCK',10,'player-aviator',
        'wallet-system-escrow',JSON.stringify(lockMetadata),now,'aviator-lock-debit',
        'Aviator stake debit','aviator-lock-credit','Aviator escrow credit'],
    );
    await pool.query(
      'SELECT public.execute_wallet_transfer($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12)',
      ['aviator-loss-tx','aviator-db-loss-key','BET_LOSS_TREASURY',10,'wallet-system-escrow',
        'wallet-pool-aviator',JSON.stringify({aviator_bet_update:{
          id:'aviator-db-recovery-bet',status:'LOST',cashed_out_multiplier:null,win_amount:'0',
        }}),now,'aviator-loss-debit','Aviator loss debit','aviator-loss-credit','Aviator pool credit'],
    );

    const restartedPool = new Pool({ connectionString: databaseUrl, max: 2 });
    try {
      const savedRound = await restartedPool.query(
        'SELECT status,multiplier::text,server_seed FROM public.aviator_rounds WHERE id=$1',[round.id],
      );
      assert.equal(savedRound.rows[0].status,'RUNNING');
      assert.equal(savedRound.rows[0].multiplier,'1.75');
      assert.equal(savedRound.rows[0].server_seed,'integration-seed');
      const savedBet = await restartedPool.query(
        'SELECT status,bet_amount::text,win_amount::text FROM public.aviator_bets WHERE id=$1',
        ['aviator-db-recovery-bet'],
      );
      assert.equal(savedBet.rows[0].status,'LOST');
      assert.equal(savedBet.rows[0].bet_amount,'10.00');
      assert.equal(savedBet.rows[0].win_amount,'0.00');
      const balances = await restartedPool.query(
        "SELECT id,balance::text FROM public.wallets WHERE id IN ('player-aviator','wallet-system-escrow','wallet-pool-aviator') ORDER BY id",
      );
      assert.deepEqual(balances.rows.map((row:any)=>[row.id,row.balance]),[
        ['player-aviator','90.00'],['wallet-pool-aviator','110.00'],['wallet-system-escrow','0.00'],
      ]);
      const ledger = await restartedPool.query(
        "SELECT count(*)::int AS count FROM public.wallet_transactions WHERE idempotency_key IN ('aviator-db-bet-key','aviator-db-loss-key')",
      );
      assert.equal(ledger.rows[0].count,2);
    } finally {
      await restartedPool.end();
    }
  });

  await t.test('fenced round write holds the lease lock until its transaction commits', async () => {
    const worker = 'worker-dice';
    const lease = await pool.query(
      "SELECT acquire_game_worker_lease('game-dice',$1,30) AS token",[worker],
    );
    const token = Number(lease.rows[0].token);
    const holder = await pool.connect();
    const contender = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT public.persist_game_round_fenced($1::jsonb,$2,$3)',[
        JSON.stringify({
          id:'lease-lock-round',gameId:'game-dice',engineKey:'DICE',roundNumber:9901,
          status:'WAITING',state:{betting_open:true},
        }),worker,token,
      ]);

      let takeoverFinished = false;
      const takeover = contender.query(
        "SELECT acquire_game_worker_lease('game-dice','worker-takeover',30) AS token",
      ).then((result) => {
        takeoverFinished = true;
        return result;
      });
      await new Promise((resolve) => setTimeout(resolve,50));
      assert.equal(takeoverFinished,false,'lease takeover must wait while the fenced mutation is uncommitted');

      await holder.query('COMMIT');
      const result = await takeover;
      assert.equal(result.rows[0].token,null,'unexpired lease must remain owned by the original worker');
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
      contender.release();
    }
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
    const releasedSecond = await pool.query("SELECT release_game_worker_lease('game-roulette','worker-b') AS ok");
    assert.equal(releasedSecond.rows[0].ok, true);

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


  await t.test('referral commissions wait for pool funds, exclude cancelled bets, and pay only after Owner confirmation', async () => {
    // Assign the referral only for this isolated test, after earlier game settlement cases.
    await pool.query("UPDATE public.users SET referred_by='user-2' WHERE id='user-1'");
    await pool.query("UPDATE public.wallets SET balance=0,reserved_balance=0 WHERE id='wallet-system-referral-pool'");
    await pool.query(
      "INSERT INTO public.game_rounds(id,game_id,engine_key,round_number,status,state) VALUES ('referral-commission-round','game-roulette','ROULETTE',999999,'WAITING','{\"betting_open\":true}')"
    );
    const lease = await pool.query(
      "SELECT acquire_game_worker_lease('game-roulette','referral-commission-worker',30) AS token"
    );
    const token = Number(lease.rows[0].token);
    assert.ok(Number.isSafeInteger(token) && token > 0);

    const placed = await pool.query(
      'SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11) AS result',
      ['referral-commission-bet','game-roulette','referral-commission-round','user-1','player-1',
        'wallet-system-escrow','10.25','referral-commission-bet-key',JSON.stringify({selection:'red'}),
        'referral-commission-worker',token],
    );
    assert.equal(placed.rows[0].result.duplicate,false);
    await pool.query(
      'SELECT public.settle_game_bet_atomic($1,$2,$3,$4,$5,$6::jsonb,$7,$8)',
      ['referral-commission-settlement','referral-commission-bet','referral-commission-settlement-key',
        'WON','20.50',JSON.stringify({winningNumber:7}),'referral-commission-worker',token],
    );

    const waiting = await pool.query(
      "SELECT status,commission_amount::text FROM public.referral_commissions WHERE source_game='game-roulette' AND bet_id='referral-commission-bet'"
    );
    assert.deepEqual([waiting.rows[0].status,String(waiting.rows[0].commission_amount)],['WAITING_POOL','0.21']);
    const referrerWalletBefore = (await pool.query("SELECT balance::text FROM public.wallets WHERE id='player-2'")).rows[0].balance;
    assert.equal((await pool.query("SELECT balance::text FROM public.wallets WHERE id='player-2'")).rows[0].balance,referrerWalletBefore);

    const cancelledBet = await pool.query(
      'SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11) AS result',
      ['referral-cancelled-bet','game-roulette','referral-commission-round','user-1','player-1',
        'wallet-system-escrow','5.00','referral-cancelled-bet-key',JSON.stringify({selection:'black'}),
        'referral-commission-worker',token],
    );
    assert.equal(cancelledBet.rows[0].result.duplicate,false);
    await pool.query(
      'SELECT public.settle_game_bet_atomic($1,$2,$3,$4,$5,$6::jsonb,$7,$8)',
      ['referral-cancelled-settlement','referral-cancelled-bet','referral-cancelled-settlement-key',
        'CANCELLED','5.00',JSON.stringify({reason:'cancelled'}),'referral-commission-worker',token],
    );
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM public.referral_commissions")).rows[0].n,1);

    // A duplicate settlement retry cannot create a second commission.
    const duplicate = await pool.query(
      'SELECT public.settle_game_bet_atomic($1,$2,$3,$4,$5,$6::jsonb,$7,$8) AS result',
      ['referral-commission-settlement-retry','referral-commission-bet','referral-commission-settlement-key',
        'WON','20.50',JSON.stringify({winningNumber:7}),'referral-commission-worker',token],
    );
    assert.equal(duplicate.rows[0].result.duplicate,true);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM public.referral_commissions")).rows[0].n,1);

    await pool.query("UPDATE public.wallets SET balance=0.21 WHERE id='wallet-system-referral-pool'");
    const funded = await pool.query('SELECT public.fund_waiting_referral_commissions() AS count');
    assert.equal(funded.rows[0].count,1);
    assert.equal((await pool.query("SELECT balance::text FROM public.referral_commission_accounts WHERE referrer_user_id='user-2'")).rows[0].balance,'0.21');

    const summary = await pool.query('SELECT public.get_referral_pool_summary() AS result');
    const eligible = summary.rows[0].result.eligiblePlayers;
    assert.equal(eligible.length,1);
    assert.equal(eligible[0].playerId,'user-2');
    assert.equal(Number(eligible[0].commissionBalance),0.21);

    const paid = await pool.query("SELECT public.owner_confirm_referral_payout('owner-commission') AS result");
    assert.equal(paid.rows[0].result.playersPaid,1);
    assert.equal(Number(paid.rows[0].result.totalPaid),0.21);
    const referrerWalletAfter = (await pool.query("SELECT balance::text FROM public.wallets WHERE id='player-2'")).rows[0].balance;
    assert.equal(referrerWalletAfter,(Number(referrerWalletBefore)+0.21).toFixed(2));
    assert.equal((await pool.query("SELECT balance::text FROM public.referral_commission_accounts WHERE referrer_user_id='user-2'")).rows[0].balance,'0.00');
    assert.equal((await pool.query("SELECT status FROM public.referral_commissions WHERE bet_id='referral-commission-bet'")).rows[0].status,'PAID');
    assert.equal((await pool.query("SELECT reserved_balance::text FROM public.wallets WHERE id='wallet-system-referral-pool'")).rows[0].reserved_balance,'0.00');
    const releasedReferralLease = await pool.query("SELECT release_game_worker_lease('game-roulette','referral-commission-worker') AS ok");
    assert.equal(releasedReferralLease.rows[0].ok,true);
  });

  await t.test('Roulette accepts, records and settles fractional rupee bets without losing paise', async () => {
    await pool.query("INSERT INTO public.users(id) VALUES ('user-3')");
    await pool.query("INSERT INTO public.wallets(id,user_id,wallet_type,game_id,balance) VALUES ('player-3','user-3','PLAYER',NULL,100)");
    await pool.query(
      "INSERT INTO public.game_rounds(id,game_id,engine_key,round_number,status,state) VALUES ('roulette-paise-round','game-roulette','ROULETTE',9001,'WAITING','{\"betting_open\":true}')"
    );
    // Reset the disposable test database's Roulette lease so this case is independent of earlier lease tests.
    await pool.query("UPDATE public.game_worker_leases SET lease_until=NOW() - INTERVAL '1 second' WHERE lease_key='game-roulette'");
    const paiseLease = await pool.query("SELECT acquire_game_worker_lease('game-roulette','worker-b',30) AS token");
    const paiseWorkerToken = Number(paiseLease.rows[0].token);
    assert.ok(Number.isSafeInteger(paiseWorkerToken) && paiseWorkerToken > 0);
    const roulettePoolBefore = Number((await pool.query("SELECT balance FROM public.wallets WHERE id='wallet-pool-roulette'")).rows[0].balance);
    const placed = await pool.query(
      'SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11) AS result',
      ['roulette-paise-bet','game-roulette','roulette-paise-round','user-3','player-3','wallet-system-escrow',
        '10.25','roulette-paise-bet-key',JSON.stringify({type:'straight',numbers:[7]}),'worker-b',paiseWorkerToken],
    );
    assert.equal(placed.rows[0].result.duplicate,false);
    assert.equal((await pool.query("SELECT balance::text FROM public.wallets WHERE id='player-3'")).rows[0].balance,'89.75');
    assert.equal((await pool.query("SELECT balance::text FROM public.wallets WHERE id='wallet-system-escrow'")).rows[0].balance,'10.25');
    assert.equal((await pool.query("SELECT amount::text FROM public.game_bets WHERE id='roulette-paise-bet'")).rows[0].amount,'10.25');
    assert.equal((await pool.query("SELECT amount::text FROM public.ledger_entries WHERE transaction_id=(SELECT lock_transaction_id FROM public.game_bets WHERE id='roulette-paise-bet') AND direction='DEBIT'")).rows[0].amount,'10.25');

    const settled = await pool.query(
      'SELECT public.settle_game_bet_atomic($1,$2,$3,$4,$5,$6::jsonb,$7,$8) AS result',
      ['roulette-paise-settlement','roulette-paise-bet','roulette-paise-settlement-key','WON',
        '20.50',JSON.stringify({winningNumber:7}), 'worker-b',paiseWorkerToken],
    );
    assert.equal(settled.rows[0].result.duplicate,false);
    assert.equal((await pool.query("SELECT balance::text FROM public.wallets WHERE id='player-3'")).rows[0].balance,'110.25');
    assert.equal((await pool.query("SELECT balance::text FROM public.wallets WHERE id='wallet-system-escrow'")).rows[0].balance,'0.00');
    const roulettePoolAfter = Number((await pool.query("SELECT balance FROM public.wallets WHERE id='wallet-pool-roulette'")).rows[0].balance);
    assert.equal(roulettePoolAfter,Number((roulettePoolBefore - 10.25).toFixed(2)));
    assert.equal((await pool.query("SELECT payout::text FROM public.game_bets WHERE id='roulette-paise-bet'")).rows[0].payout,'20.50');
    assert.equal((await pool.query("SELECT payout::text FROM public.game_settlements WHERE game_bet_id='roulette-paise-bet'")).rows[0].payout,'20.50');
  });
});
