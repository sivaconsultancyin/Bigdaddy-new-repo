-- Roulette-specific transactional bet limits and pool-liability checks.
-- The game_rounds row is locked by place_game_bet_atomic, serializing concurrent
-- Roulette batches across all application instances. No production data is changed
-- by creating this migration; it is applied through the normal migration process.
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
  v_pool public.wallets%ROWTYPE;
  v_user_round_total NUMERIC(30,0);
  v_max_liability NUMERIC(30,0);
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

  -- Roulette round row lock above serializes all bets in the round. Enforce the
  -- player cap and worst-case 37-pocket pool liability inside this transaction,
  -- rather than relying on stale application-memory snapshots.
  IF p_game_id = 'game-roulette' THEN
    SELECT COALESCE(SUM(amount),0) INTO v_user_round_total
      FROM public.game_bets WHERE round_id=p_round_id AND user_id=p_user_id AND status='PENDING';
    IF v_user_round_total + v_amount > 250000 THEN
      RAISE EXCEPTION 'ROULETTE_PLAYER_ROUND_LIMIT_EXCEEDED' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  PERFORM 1 FROM public.wallets
    WHERE id IN (p_source_wallet_id, p_escrow_wallet_id)
       OR (p_game_id='game-roulette' AND id='wallet-pool-roulette')
    ORDER BY id FOR UPDATE;
  SELECT * INTO v_source FROM public.wallets WHERE id = p_source_wallet_id;
  SELECT * INTO v_escrow FROM public.wallets WHERE id = p_escrow_wallet_id;

  IF p_game_id = 'game-roulette' THEN
    SELECT * INTO v_pool FROM public.wallets WHERE id='wallet-pool-roulette';
    IF v_pool.id IS NULL OR v_pool.wallet_type <> 'GAME_POOL' OR v_pool.game_id <> p_game_id THEN
      RAISE EXCEPTION 'ROULETTE_POOL_WALLET_UNAVAILABLE' USING ERRCODE = 'P0001';
    END IF;
    WITH all_bets AS (
      SELECT amount,bet_data FROM public.game_bets
        WHERE round_id=p_round_id AND status='PENDING'
      UNION ALL
      SELECT v_amount,COALESCE(p_bet_data,'{}'::jsonb)
    ), liabilities AS (
      SELECT pocket, SUM(amount * (CASE bet_data->>'type'
        WHEN 'straight' THEN 36 WHEN 'split' THEN 18 WHEN 'street' THEN 12
        WHEN 'corner' THEN 9 WHEN 'line' THEN 6 ELSE 0 END - 1)) AS liability
      FROM all_bets CROSS JOIN generate_series(0,36) AS pocket
      WHERE EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(COALESCE(bet_data->'numbers','[]'::jsonb)) AS selected(value)
        WHERE selected.value::INTEGER=pocket
      )
      GROUP BY pocket
    )
    SELECT COALESCE(MAX(liability),0) INTO v_max_liability FROM liabilities;
    IF v_pool.balance < v_max_liability THEN
      RAISE EXCEPTION 'ROULETTE_POOL_LIABILITY_EXCEEDED' USING ERRCODE = 'P0001';
    END IF;
  END IF;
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
