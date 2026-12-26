-- Durable, shared persistence primitives for all game engines.
-- All financial mutations are performed in PostgreSQL transactions; this migration
-- does not move or rewrite any existing wallet balances.

CREATE TABLE IF NOT EXISTS public.game_rounds (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES public.games(id) ON DELETE RESTRICT,
  engine_key TEXT NOT NULL CHECK (engine_key IN ('ROULETTE','DICE','DRAGON_TIGER','ANDAR_BAHAR','AVIATOR')),
  round_number BIGINT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('WAITING','RUNNING','SETTLING','SETTLED','CANCELLED')),
  state JSONB NOT NULL DEFAULT '{}'::jsonb,
  starts_at TIMESTAMPTZ,
  betting_closes_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (game_id, round_number)
);
CREATE INDEX IF NOT EXISTS idx_game_rounds_recovery
  ON public.game_rounds(status, updated_at) WHERE status IN ('WAITING','RUNNING','SETTLING');
CREATE INDEX IF NOT EXISTS idx_game_rounds_game_recent
  ON public.game_rounds(game_id, round_number DESC);

CREATE TABLE IF NOT EXISTS public.game_bets (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES public.games(id) ON DELETE RESTRICT,
  round_id TEXT NOT NULL REFERENCES public.game_rounds(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  source_wallet_id TEXT NOT NULL REFERENCES public.wallets(id) ON DELETE RESTRICT,
  escrow_wallet_id TEXT NOT NULL REFERENCES public.wallets(id) ON DELETE RESTRICT,
  amount NUMERIC(30,0) NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL CHECK (status IN ('PENDING','WON','LOST','CANCELLED')),
  bet_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  payout NUMERIC(30,0) NOT NULL DEFAULT 0 CHECK (payout >= 0),
  idempotency_key TEXT NOT NULL UNIQUE,
  settlement_idempotency_key TEXT UNIQUE,
  lock_transaction_id TEXT NOT NULL REFERENCES public.wallet_transactions(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_game_bets_round_status
  ON public.game_bets(round_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_game_bets_user_recent
  ON public.game_bets(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.game_settlements (
  id TEXT PRIMARY KEY,
  game_bet_id TEXT NOT NULL UNIQUE REFERENCES public.game_bets(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL UNIQUE,
  outcome TEXT NOT NULL CHECK (outcome IN ('WON','LOST','CANCELLED')),
  payout NUMERIC(30,0) NOT NULL CHECK (payout >= 0),
  result_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  wallet_transaction_id TEXT REFERENCES public.wallet_transactions(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.game_worker_leases (
  lease_key TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL,
  lease_until TIMESTAMPTZ NOT NULL,
  heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  fencing_token BIGINT NOT NULL DEFAULT 1
);
ALTER TABLE public.game_worker_leases ADD COLUMN IF NOT EXISTS fencing_token BIGINT NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_game_worker_leases_expiry ON public.game_worker_leases(lease_until);

ALTER TABLE public.game_rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_bets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_worker_leases ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON public.game_rounds, public.game_bets, public.game_settlements, public.game_worker_leases FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON public.game_rounds, public.game_bets, public.game_settlements, public.game_worker_leases TO service_role;

-- A bet is accepted only while its durable round is WAITING. The wallet debit,
-- escrow credit, ledger entries, transaction idempotency record and game_bets
-- row commit or roll back together.
CREATE OR REPLACE FUNCTION public.place_game_bet_atomic(
  p_bet_id TEXT,
  p_game_id TEXT,
  p_round_id TEXT,
  p_user_id TEXT,
  p_source_wallet_id TEXT,
  p_escrow_wallet_id TEXT,
  p_amount NUMERIC,
  p_idempotency_key TEXT,
  p_bet_data JSONB DEFAULT '{}'::jsonb,
  p_worker_id TEXT DEFAULT NULL,
  p_fencing_token BIGINT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_round public.game_rounds%ROWTYPE;
  v_source public.wallets%ROWTYPE;
  v_escrow public.wallets%ROWTYPE;
  v_existing public.game_bets%ROWTYPE;
  v_tx_id TEXT := 'tx-' || gen_random_uuid()::text;
  v_debit_id TEXT := 'led-' || gen_random_uuid()::text;
  v_credit_id TEXT := 'led-' || gen_random_uuid()::text;
  v_amount NUMERIC(30,0);
BEGIN
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 200
     OR p_bet_id IS NULL OR p_amount IS NULL OR p_amount <= 0 OR p_amount <> trunc(p_amount) OR p_amount >= 1e30 THEN
    RAISE EXCEPTION 'INVALID_GAME_BET_REQUEST' USING ERRCODE = 'P0001';
  END IF;
  -- Lock the lease row for the entire financial transaction. A competing worker
  -- cannot take over this lease between validation and commit.
  IF p_worker_id IS NULL OR p_fencing_token IS NULL THEN
    RAISE EXCEPTION 'GAME_WORKER_FENCE_REJECTED' USING ERRCODE = 'P0001';
  END IF;
  PERFORM 1 FROM public.game_worker_leases
    WHERE lease_key=p_game_id AND worker_id=p_worker_id
      AND fencing_token=p_fencing_token AND lease_until>clock_timestamp()
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GAME_WORKER_FENCE_REJECTED' USING ERRCODE = 'P0001';
  END IF;
  v_amount := p_amount::NUMERIC(30,0);
  PERFORM pg_advisory_xact_lock(hashtextextended('game-bet:' || p_idempotency_key, 0));

  SELECT * INTO v_existing FROM public.game_bets WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.id <> p_bet_id OR v_existing.game_id <> p_game_id OR v_existing.round_id <> p_round_id
       OR v_existing.user_id <> p_user_id OR v_existing.amount <> v_amount
       OR v_existing.source_wallet_id <> p_source_wallet_id OR v_existing.escrow_wallet_id <> p_escrow_wallet_id
       OR v_existing.bet_data <> COALESCE(p_bet_data, '{}'::jsonb) THEN
      RAISE EXCEPTION 'GAME_BET_IDEMPOTENCY_KEY_REUSED' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object('duplicate', true, 'bet', to_jsonb(v_existing));
  END IF;

  SELECT * INTO v_round FROM public.game_rounds WHERE id = p_round_id FOR UPDATE;
  IF NOT FOUND OR v_round.game_id <> p_game_id OR v_round.status <> 'WAITING'
     OR COALESCE(v_round.state->>'betting_open', 'true') <> 'true' THEN
    RAISE EXCEPTION 'GAME_ROUND_NOT_ACCEPTING_BETS' USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM public.wallets
    WHERE id IN (p_source_wallet_id, p_escrow_wallet_id) ORDER BY id FOR UPDATE;
  SELECT * INTO v_source FROM public.wallets WHERE id = p_source_wallet_id;
  SELECT * INTO v_escrow FROM public.wallets WHERE id = p_escrow_wallet_id;
  -- Existing games use two legitimate funding models:
  -- Roulette and Aviator lock stakes in the shared BET_ESCROW wallet (game_id is NULL);
  -- Dice, Dragon Tiger and Andar Bahar transfer stakes directly into their
  -- own GAME_POOL wallet. Aviator pays winnings from its dedicated GAME_POOL wallet.
  IF v_source.id IS NULL OR v_source.user_id <> p_user_id OR v_escrow.id IS NULL
     OR NOT (
       (v_escrow.wallet_type = 'ESCROW' AND (v_escrow.game_id = p_game_id OR v_escrow.id = 'wallet-system-escrow'))
       OR (v_escrow.wallet_type = 'GAME_POOL' AND v_escrow.game_id = p_game_id)
     ) THEN
    RAISE EXCEPTION 'INVALID_GAME_BET_WALLETS' USING ERRCODE = 'P0001';
  END IF;
  IF v_source.balance < v_amount THEN
    RAISE EXCEPTION 'INSUFFICIENT_FUNDS' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.wallets SET balance = balance - v_amount, updated_at = NOW()
    WHERE id = p_source_wallet_id RETURNING * INTO v_source;
  UPDATE public.wallets SET balance = balance + v_amount, updated_at = NOW()
    WHERE id = p_escrow_wallet_id RETURNING * INTO v_escrow;

  INSERT INTO public.wallet_transactions(id,idempotency_key,type,amount,source_wallet_id,target_wallet_id,status,metadata,created_at)
  VALUES(v_tx_id,'game-bet:' || p_idempotency_key,'BET_ESCROW_LOCK',v_amount,p_source_wallet_id,p_escrow_wallet_id,'COMPLETED',
    jsonb_build_object('game_id',p_game_id,'round_id',p_round_id,'bet_id',p_bet_id),NOW());
  INSERT INTO public.ledger_entries(id,transaction_id,wallet_id,direction,amount,balance_after,description,timestamp)
  VALUES(v_debit_id,v_tx_id,p_source_wallet_id,'DEBIT',v_amount,v_source.balance,'Game bet escrow debit',NOW()),
        (v_credit_id,v_tx_id,p_escrow_wallet_id,'CREDIT',v_amount,v_escrow.balance,'Game bet escrow credit',NOW());

  INSERT INTO public.game_bets(id,game_id,round_id,user_id,source_wallet_id,escrow_wallet_id,amount,status,bet_data,idempotency_key,lock_transaction_id)
  VALUES(p_bet_id,p_game_id,p_round_id,p_user_id,p_source_wallet_id,p_escrow_wallet_id,v_amount,'PENDING',
    COALESCE(p_bet_data,'{}'::jsonb),p_idempotency_key,v_tx_id)
  RETURNING * INTO v_existing;

  RETURN jsonb_build_object('duplicate',false,'bet',to_jsonb(v_existing),'source_wallet',to_jsonb(v_source),'escrow_wallet',to_jsonb(v_escrow));
END;
$function$;

-- Bet row lock + unique settlement key ensure one terminal transition. Positive
-- payouts move from the same game's escrow wallet to the original player wallet
-- atomically with settlement and ledger records. A zero payout records a loss.
-- Multiple selections submitted in one API request share one transaction:
-- if any selection fails validation or wallet checks, none of the stakes are moved.
CREATE OR REPLACE FUNCTION public.place_game_bets_atomic(p_bets JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_item JSONB;
  v_result JSONB;
  v_results JSONB := '[]'::jsonb;
  v_count INTEGER := 0;
BEGIN
  IF p_bets IS NULL OR jsonb_typeof(p_bets) <> 'array'
     OR jsonb_array_length(p_bets) < 1 OR jsonb_array_length(p_bets) > 100 THEN
    RAISE EXCEPTION 'INVALID_GAME_BET_BATCH' USING ERRCODE = 'P0001';
  END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_bets)
  LOOP
    v_count := v_count + 1;
    v_result := public.place_game_bet_atomic(
      v_item->>'id',v_item->>'gameId',v_item->>'roundId',v_item->>'userId',
      v_item->>'sourceWalletId',v_item->>'escrowWalletId',(v_item->>'amount')::NUMERIC,
      v_item->>'idempotencyKey',COALESCE(v_item->'betData','{}'::jsonb),
      v_item->>'workerId',(v_item->>'fencingToken')::BIGINT
    );
    v_results := v_results || jsonb_build_array(v_result);
  END LOOP;
  RETURN v_results;
END;
$function$;

-- Settlement respects the two existing funding models. Roulette and Aviator use
-- shared BET_ESCROW plus a per-game pool: winning stake is refunded from escrow,
-- net profit is paid from the pool, and losing stakes are swept into the pool.
-- Dice, Dragon Tiger and Andar Bahar pay winnings from their game-specific pools.
CREATE OR REPLACE FUNCTION public.settle_game_bet_atomic(
  p_settlement_id TEXT,
  p_bet_id TEXT,
  p_idempotency_key TEXT,
  p_outcome TEXT,
  p_payout NUMERIC,
  p_result_data JSONB DEFAULT '{}'::jsonb,
  p_worker_id TEXT DEFAULT NULL,
  p_fencing_token BIGINT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_bet public.game_bets%ROWTYPE;
  v_existing public.game_settlements%ROWTYPE;
  v_user_wallet public.wallets%ROWTYPE;
  v_escrow public.wallets%ROWTYPE;
  v_pool public.wallets%ROWTYPE;
  v_tx_id TEXT;
  v_pool_tx_id TEXT;
  v_debit_id TEXT;
  v_credit_id TEXT;
  v_pool_debit_id TEXT;
  v_pool_credit_id TEXT;
  v_payout NUMERIC(30,0);
  v_escrow_payment NUMERIC(30,0) := 0;
  v_pool_payment NUMERIC(30,0) := 0;
  v_shared_escrow BOOLEAN := FALSE;
BEGIN
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 200
     OR p_outcome NOT IN ('WON','LOST','CANCELLED') OR p_payout IS NULL
     OR p_payout < 0 OR p_payout <> trunc(p_payout) OR p_payout >= 1e30
     OR (p_outcome = 'LOST' AND p_payout <> 0) THEN
    RAISE EXCEPTION 'INVALID_GAME_SETTLEMENT_REQUEST' USING ERRCODE = 'P0001';
  END IF;
  -- Serialize lease ownership with settlement so an expired/stale worker cannot
  -- pass validation and then settle after another worker takes over.
  IF p_worker_id IS NULL OR p_fencing_token IS NULL THEN
    RAISE EXCEPTION 'GAME_WORKER_FENCE_REJECTED' USING ERRCODE = 'P0001';
  END IF;
  PERFORM 1 FROM public.game_worker_leases
    WHERE lease_key=(SELECT game_id FROM public.game_bets WHERE id=p_bet_id)
      AND worker_id=p_worker_id AND fencing_token=p_fencing_token
      AND lease_until>clock_timestamp()
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GAME_WORKER_FENCE_REJECTED' USING ERRCODE = 'P0001';
  END IF;
  v_payout := p_payout::NUMERIC(30,0);
  PERFORM pg_advisory_xact_lock(hashtextextended('game-settlement:' || p_idempotency_key, 0));

  SELECT * INTO v_existing FROM public.game_settlements WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.game_bet_id <> p_bet_id OR v_existing.outcome <> p_outcome OR v_existing.payout <> v_payout
       OR v_existing.result_data <> COALESCE(p_result_data, '{}'::jsonb) THEN
      RAISE EXCEPTION 'GAME_SETTLEMENT_IDEMPOTENCY_KEY_REUSED' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object('duplicate',true,'settlement',to_jsonb(v_existing));
  END IF;

  SELECT * INTO v_bet FROM public.game_bets WHERE id = p_bet_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'GAME_BET_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF v_bet.status <> 'PENDING' THEN RAISE EXCEPTION 'GAME_BET_ALREADY_SETTLED' USING ERRCODE = 'P0001'; END IF;
  IF p_outcome = 'WON' AND v_payout <= 0 THEN RAISE EXCEPTION 'WIN_REQUIRES_POSITIVE_PAYOUT' USING ERRCODE = 'P0001'; END IF;
  IF p_outcome = 'CANCELLED' AND v_payout <> v_bet.amount THEN RAISE EXCEPTION 'CANCEL_MUST_REFUND_FULL_STAKE' USING ERRCODE = 'P0001'; END IF;

  SELECT * INTO v_escrow FROM public.wallets WHERE id = v_bet.escrow_wallet_id;
  IF v_escrow.id IS NULL THEN RAISE EXCEPTION 'GAME_ESCROW_WALLET_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  v_shared_escrow := v_escrow.wallet_type = 'ESCROW' AND v_escrow.id = 'wallet-system-escrow';
  IF v_shared_escrow AND p_outcome = 'WON' AND v_payout < v_bet.amount THEN RAISE EXCEPTION 'WIN_PAYOUT_BELOW_STAKE' USING ERRCODE = 'P0001'; END IF;

  IF v_shared_escrow THEN
    SELECT * INTO v_pool FROM public.wallets
      WHERE wallet_type = 'GAME_POOL' AND game_id = v_bet.game_id
      ORDER BY id LIMIT 1;
    IF v_pool.id IS NULL THEN RAISE EXCEPTION 'GAME_POOL_WALLET_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  END IF;

  -- Lock every wallet in deterministic order to avoid deadlocks between concurrent settlements.
  PERFORM 1 FROM public.wallets
    WHERE id IN (v_bet.escrow_wallet_id, v_bet.source_wallet_id)
       OR (v_shared_escrow AND id = v_pool.id)
    ORDER BY id FOR UPDATE;
  SELECT * INTO v_escrow FROM public.wallets WHERE id = v_bet.escrow_wallet_id;
  SELECT * INTO v_user_wallet FROM public.wallets WHERE id = v_bet.source_wallet_id;
  IF v_user_wallet.id IS NULL THEN RAISE EXCEPTION 'GAME_PLAYER_WALLET_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF v_shared_escrow THEN SELECT * INTO v_pool FROM public.wallets WHERE id = v_pool.id; END IF;

  IF v_shared_escrow THEN
    IF p_outcome = 'LOST' THEN
      v_escrow_payment := v_bet.amount;
      v_pool_payment := 0;
    ELSE
      v_escrow_payment := LEAST(v_payout, v_bet.amount);
      v_pool_payment := GREATEST(v_payout - v_bet.amount, 0);
    END IF;
    IF v_escrow.balance < v_escrow_payment THEN
      RAISE EXCEPTION 'INSUFFICIENT_ESCROW_FOR_ROULETTE_SETTLEMENT' USING ERRCODE = 'P0001';
    END IF;
    IF v_pool.balance < v_pool_payment THEN
      RAISE EXCEPTION 'INSUFFICIENT_GAME_POOL_FOR_ROULETTE_PAYOUT' USING ERRCODE = 'P0001';
    END IF;

    IF v_escrow_payment > 0 THEN
      v_tx_id := 'tx-' || gen_random_uuid()::text;
      v_debit_id := 'led-' || gen_random_uuid()::text;
      v_credit_id := 'led-' || gen_random_uuid()::text;
      UPDATE public.wallets SET balance = balance - v_escrow_payment, updated_at = NOW()
        WHERE id = v_bet.escrow_wallet_id RETURNING * INTO v_escrow;
      IF p_outcome = 'LOST' THEN
        UPDATE public.wallets SET balance = balance + v_escrow_payment, updated_at = NOW()
          WHERE id = v_pool.id RETURNING * INTO v_pool;
        INSERT INTO public.wallet_transactions(id,idempotency_key,type,amount,source_wallet_id,target_wallet_id,status,metadata,created_at)
        VALUES(v_tx_id,'game-settlement:' || p_idempotency_key || ':loss','BET_LOSS_TREASURY',v_escrow_payment,
          v_bet.escrow_wallet_id,v_pool.id,'COMPLETED',jsonb_build_object('game_id',v_bet.game_id,'round_id',v_bet.round_id,'bet_id',v_bet.id),NOW());
        INSERT INTO public.ledger_entries(id,transaction_id,wallet_id,direction,amount,balance_after,description,timestamp)
        VALUES(v_debit_id,v_tx_id,v_bet.escrow_wallet_id,'DEBIT',v_escrow_payment,v_escrow.balance,'Roulette losing stake sweep',NOW()),
              (v_credit_id,v_tx_id,v_pool.id,'CREDIT',v_escrow_payment,v_pool.balance,'Roulette losing stake to pool',NOW());
      ELSE
        UPDATE public.wallets SET balance = balance + v_escrow_payment, updated_at = NOW()
          WHERE id = v_bet.source_wallet_id RETURNING * INTO v_user_wallet;
        INSERT INTO public.wallet_transactions(id,idempotency_key,type,amount,source_wallet_id,target_wallet_id,status,metadata,created_at)
        VALUES(v_tx_id,'game-settlement:' || p_idempotency_key || ':refund','BET_ESCROW_REFUND',v_escrow_payment,
          v_bet.escrow_wallet_id,v_bet.source_wallet_id,'COMPLETED',jsonb_build_object('game_id',v_bet.game_id,'round_id',v_bet.round_id,'bet_id',v_bet.id),NOW());
        INSERT INTO public.ledger_entries(id,transaction_id,wallet_id,direction,amount,balance_after,description,timestamp)
        VALUES(v_debit_id,v_tx_id,v_bet.escrow_wallet_id,'DEBIT',v_escrow_payment,v_escrow.balance,'Roulette winning stake refund debit',NOW()),
              (v_credit_id,v_tx_id,v_bet.source_wallet_id,'CREDIT',v_escrow_payment,v_user_wallet.balance,'Roulette winning stake refund credit',NOW());
      END IF;
    END IF;

    IF v_pool_payment > 0 THEN
      v_pool_tx_id := 'tx-' || gen_random_uuid()::text;
      v_pool_debit_id := 'led-' || gen_random_uuid()::text;
      v_pool_credit_id := 'led-' || gen_random_uuid()::text;
      UPDATE public.wallets SET balance = balance - v_pool_payment, updated_at = NOW()
        WHERE id = v_pool.id RETURNING * INTO v_pool;
      UPDATE public.wallets SET balance = balance + v_pool_payment, updated_at = NOW()
        WHERE id = v_bet.source_wallet_id RETURNING * INTO v_user_wallet;
      INSERT INTO public.wallet_transactions(id,idempotency_key,type,amount,source_wallet_id,target_wallet_id,status,metadata,created_at)
      VALUES(v_pool_tx_id,'game-settlement:' || p_idempotency_key || ':profit','BET_WIN_PAYOUT',v_pool_payment,
        v_pool.id,v_bet.source_wallet_id,'COMPLETED',jsonb_build_object('game_id',v_bet.game_id,'round_id',v_bet.round_id,'bet_id',v_bet.id),NOW());
      INSERT INTO public.ledger_entries(id,transaction_id,wallet_id,direction,amount,balance_after,description,timestamp)
      VALUES(v_pool_debit_id,v_pool_tx_id,v_pool.id,'DEBIT',v_pool_payment,v_pool.balance,'Roulette pool profit payout debit',NOW()),
            (v_pool_credit_id,v_pool_tx_id,v_bet.source_wallet_id,'CREDIT',v_pool_payment,v_user_wallet.balance,'Roulette pool profit payout credit',NOW());
    END IF;
  ELSE
    IF v_escrow.wallet_type = 'GAME_POOL' AND v_escrow.game_id <> v_bet.game_id THEN
      RAISE EXCEPTION 'INVALID_GAME_POOL_FOR_SETTLEMENT' USING ERRCODE = 'P0001';
    END IF;
    IF v_escrow.balance < v_payout THEN RAISE EXCEPTION 'INSUFFICIENT_ESCROW_FOR_PAYOUT' USING ERRCODE = 'P0001'; END IF;
    IF v_payout > 0 THEN
      v_tx_id := 'tx-' || gen_random_uuid()::text;
      v_debit_id := 'led-' || gen_random_uuid()::text;
      v_credit_id := 'led-' || gen_random_uuid()::text;
      UPDATE public.wallets SET balance = balance - v_payout, updated_at = NOW()
        WHERE id = v_bet.escrow_wallet_id RETURNING * INTO v_escrow;
      UPDATE public.wallets SET balance = balance + v_payout, updated_at = NOW()
        WHERE id = v_bet.source_wallet_id RETURNING * INTO v_user_wallet;
      INSERT INTO public.wallet_transactions(id,idempotency_key,type,amount,source_wallet_id,target_wallet_id,status,metadata,created_at)
      VALUES(v_tx_id,'game-settlement:' || p_idempotency_key,'BET_WIN_PAYOUT',v_payout,v_bet.escrow_wallet_id,v_bet.source_wallet_id,'COMPLETED',
        jsonb_build_object('game_id',v_bet.game_id,'round_id',v_bet.round_id,'bet_id',v_bet.id,'outcome',p_outcome),NOW());
      INSERT INTO public.ledger_entries(id,transaction_id,wallet_id,direction,amount,balance_after,description,timestamp)
      VALUES(v_debit_id,v_tx_id,v_bet.escrow_wallet_id,'DEBIT',v_payout,v_escrow.balance,'Game bet payout debit',NOW()),
            (v_credit_id,v_tx_id,v_bet.source_wallet_id,'CREDIT',v_payout,v_user_wallet.balance,'Game bet payout credit',NOW());
    END IF;
  END IF;

  UPDATE public.game_bets SET status = p_outcome,payout = v_payout,settlement_idempotency_key = p_idempotency_key,
    updated_at = NOW(),settled_at = NOW() WHERE id = p_bet_id RETURNING * INTO v_bet;
  INSERT INTO public.game_settlements(id,game_bet_id,idempotency_key,outcome,payout,result_data,wallet_transaction_id)
  VALUES(p_settlement_id,p_bet_id,p_idempotency_key,p_outcome,v_payout,COALESCE(p_result_data,'{}'::jsonb),
    v_tx_id) RETURNING * INTO v_existing;

  RETURN jsonb_build_object('duplicate',false,'settlement',to_jsonb(v_existing),'bet',to_jsonb(v_bet),
    'pool_transaction_id',v_pool_tx_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.acquire_game_worker_lease(
  p_lease_key TEXT, p_worker_id TEXT, p_lease_seconds INTEGER DEFAULT 15
) RETURNS BIGINT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_token BIGINT;
BEGIN
  IF p_lease_key IS NULL OR p_lease_key = '' OR p_worker_id IS NULL OR p_worker_id = ''
     OR p_lease_seconds < 3 OR p_lease_seconds > 120 THEN
    RAISE EXCEPTION 'INVALID_GAME_WORKER_LEASE' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.game_worker_leases(lease_key,worker_id,lease_until,heartbeat_at,updated_at,fencing_token)
  VALUES(p_lease_key,p_worker_id,NOW() + make_interval(secs => p_lease_seconds),NOW(),NOW(),1)
  ON CONFLICT (lease_key) DO UPDATE SET
    worker_id=EXCLUDED.worker_id,
    lease_until=EXCLUDED.lease_until,
    heartbeat_at=NOW(),
    updated_at=NOW(),
    fencing_token=CASE WHEN public.game_worker_leases.lease_until <= NOW()
      THEN public.game_worker_leases.fencing_token + 1 ELSE public.game_worker_leases.fencing_token END
  WHERE public.game_worker_leases.lease_until <= NOW()
     OR public.game_worker_leases.worker_id=EXCLUDED.worker_id
  RETURNING fencing_token INTO v_token;
  RETURN v_token;
END;
$function$;

CREATE OR REPLACE FUNCTION public.release_game_worker_lease(p_lease_key TEXT,p_worker_id TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_rows INTEGER;
BEGIN
  UPDATE public.game_worker_leases SET lease_until=NOW(),heartbeat_at=NOW(),updated_at=NOW()
    WHERE lease_key=p_lease_key AND worker_id=p_worker_id AND lease_until>NOW();
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$function$;

CREATE OR REPLACE FUNCTION public.persist_game_round_fenced(
  p_round JSONB,p_worker_id TEXT,p_fencing_token BIGINT
) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_game_id TEXT;
BEGIN
  v_game_id := p_round->>'gameId';
  IF p_round IS NULL OR v_game_id IS NULL OR p_round->>'id' IS NULL
     OR p_worker_id IS NULL OR p_fencing_token IS NULL THEN
    RAISE EXCEPTION 'GAME_WORKER_FENCE_REJECTED' USING ERRCODE = 'P0001';
  END IF;
  PERFORM 1 FROM public.game_worker_leases
    WHERE lease_key=v_game_id AND worker_id=p_worker_id
      AND fencing_token=p_fencing_token AND lease_until>clock_timestamp()
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GAME_WORKER_FENCE_REJECTED' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.game_rounds
    (id,game_id,engine_key,round_number,status,state,starts_at,betting_closes_at,ends_at,updated_at)
  VALUES (
    p_round->>'id',v_game_id,p_round->>'engineKey',(p_round->>'roundNumber')::BIGINT,
    p_round->>'status',COALESCE(p_round->'state','{}'::jsonb),
    NULLIF(p_round->>'startsAt','')::timestamptz,
    NULLIF(p_round->>'bettingClosesAt','')::timestamptz,
    NULLIF(p_round->>'endsAt','')::timestamptz,
    COALESCE(NULLIF(p_round->>'updatedAt','')::timestamptz,NOW())
  )
  ON CONFLICT (id) DO UPDATE SET
    status=EXCLUDED.status,state=EXCLUDED.state,starts_at=EXCLUDED.starts_at,
    betting_closes_at=EXCLUDED.betting_closes_at,ends_at=EXCLUDED.ends_at,
    updated_at=GREATEST(public.game_rounds.updated_at,EXCLUDED.updated_at)
  WHERE CASE public.game_rounds.status
      WHEN 'WAITING' THEN 0 WHEN 'RUNNING' THEN 1 WHEN 'SETTLING' THEN 2
      WHEN 'SETTLED' THEN 3 WHEN 'CANCELLED' THEN 4 ELSE -1 END
    <= CASE EXCLUDED.status
      WHEN 'WAITING' THEN 0 WHEN 'RUNNING' THEN 1 WHEN 'SETTLING' THEN 2
      WHEN 'SETTLED' THEN 3 WHEN 'CANCELLED' THEN 4 ELSE -1 END;
  RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.persist_aviator_round_fenced(
  p_round JSONB,p_worker_id TEXT,p_fencing_token BIGINT
) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  IF p_round IS NULL OR p_round->>'id' IS NULL OR p_worker_id IS NULL OR p_fencing_token IS NULL
     THEN
    RAISE EXCEPTION 'GAME_WORKER_FENCE_REJECTED' USING ERRCODE = 'P0001';
  END IF;
  PERFORM 1 FROM public.game_worker_leases
    WHERE lease_key='game-aviator' AND worker_id=p_worker_id
      AND fencing_token=p_fencing_token AND lease_until>clock_timestamp()
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GAME_WORKER_FENCE_REJECTED' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.aviator_rounds(
    id,round_number,status,multiplier,crash_multiplier,waiting_ends_at_ms,started_at_ms,
    crashed_at_ms,total_bets_count,total_bet_amount,tick_sequence,server_seed,server_seed_hash,created_at,updated_at
  ) VALUES(
    p_round->>'id',(p_round->>'roundNumber')::BIGINT,p_round->>'status',
    (p_round->>'multiplier')::NUMERIC,(p_round->>'crashMultiplier')::NUMERIC,
    NULLIF(p_round->>'waitingEndsAtMs','')::BIGINT,NULLIF(p_round->>'startedAtMs','')::BIGINT,
    NULLIF(p_round->>'crashedAtMs','')::BIGINT,(p_round->>'totalBetsCount')::INTEGER,
    COALESCE(p_round->>'totalBetAmount','0')::NUMERIC,(p_round->>'tickSequence')::BIGINT,
    p_round->>'serverSeed',p_round->>'serverSeedHash',
    COALESCE(NULLIF(p_round->>'createdAt','')::timestamptz,NOW()),
    COALESCE(NULLIF(p_round->>'updatedAt','')::timestamptz,NOW())
  )
  ON CONFLICT(id) DO UPDATE SET
    status=EXCLUDED.status,multiplier=EXCLUDED.multiplier,waiting_ends_at_ms=EXCLUDED.waiting_ends_at_ms,
    started_at_ms=EXCLUDED.started_at_ms,crashed_at_ms=EXCLUDED.crashed_at_ms,
    total_bets_count=EXCLUDED.total_bets_count,total_bet_amount=EXCLUDED.total_bet_amount,
    tick_sequence=EXCLUDED.tick_sequence,updated_at=EXCLUDED.updated_at
  WHERE CASE public.aviator_rounds.status
      WHEN 'WAITING' THEN 0 WHEN 'RUNNING' THEN 1 WHEN 'CRASHED' THEN 2
      WHEN 'SETTLED' THEN 3 ELSE -1 END
    <= CASE EXCLUDED.status
      WHEN 'WAITING' THEN 0 WHEN 'RUNNING' THEN 1 WHEN 'CRASHED' THEN 2
      WHEN 'SETTLED' THEN 3 ELSE -1 END;
  RETURN TRUE;
END;
$function$;

REVOKE ALL ON FUNCTION public.persist_aviator_round_fenced(JSONB,TEXT,BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.persist_aviator_round_fenced(JSONB,TEXT,BIGINT) TO service_role;
REVOKE ALL ON FUNCTION public.persist_game_round_fenced(JSONB,TEXT,BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.persist_game_round_fenced(JSONB,TEXT,BIGINT) TO service_role;
REVOKE ALL ON FUNCTION public.place_game_bets_atomic(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.place_game_bets_atomic(JSONB) TO service_role;
REVOKE ALL ON FUNCTION public.place_game_bet_atomic(TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT,JSONB,TEXT,BIGINT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_game_bet_atomic(TEXT,TEXT,TEXT,TEXT,NUMERIC,JSONB,TEXT,BIGINT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.acquire_game_worker_lease(TEXT,TEXT,INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_game_worker_lease(TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.place_game_bet_atomic(TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT,JSONB,TEXT,BIGINT) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_game_bet_atomic(TEXT,TEXT,TEXT,TEXT,NUMERIC,JSONB,TEXT,BIGINT) TO service_role;
GRANT EXECUTE ON FUNCTION public.acquire_game_worker_lease(TEXT,TEXT,INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_game_worker_lease(TEXT,TEXT) TO service_role;
