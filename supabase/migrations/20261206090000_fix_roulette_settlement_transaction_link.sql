-- Correct settlement ledger linkage for shared-escrow winning bets.
-- The stake refund and net-profit payout remain separate wallet transactions.
-- game_settlements.wallet_transaction_id points to the profit payout for a win.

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
    -- For shared-escrow wins, link the settlement to the profit payout (not the stake refund).
    IF v_pool_tx_id IS NOT NULL THEN v_tx_id := v_pool_tx_id; END IF;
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

-- Repair historical Roulette settlements without moving or changing any balances.
UPDATE public.game_settlements AS gs
SET wallet_transaction_id = payout.id
FROM public.game_bets AS gb
JOIN public.wallet_transactions AS payout
  ON payout.metadata->>'bet_id' = gb.id
 AND payout.type = 'BET_WIN_PAYOUT'
 AND payout.status = 'COMPLETED'
WHERE gs.game_bet_id = gb.id
  AND gb.game_id = 'game-roulette'
  AND gs.outcome = 'WON'
  AND gs.wallet_transaction_id IS DISTINCT FROM payout.id;
