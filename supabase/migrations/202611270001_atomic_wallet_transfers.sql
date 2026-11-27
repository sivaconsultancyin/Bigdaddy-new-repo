-- Atomic wallet transfers over the Supabase HTTPS Data API.
-- All balance changes, transaction/idempotency row, and double-entry ledger rows
-- are committed in one PostgreSQL transaction inside this SECURITY DEFINER RPC.

CREATE OR REPLACE FUNCTION public.execute_wallet_transfer(
  p_transaction_id text,
  p_idempotency_key text,
  p_type text,
  p_amount numeric,
  p_source_wallet_id text,
  p_target_wallet_id text,
  p_metadata jsonb,
  p_timestamp timestamptz,
  p_debit_entry_id text,
  p_debit_description text,
  p_credit_entry_id text,
  p_credit_description text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_existing public.wallet_transactions%ROWTYPE;
  v_source public.wallets%ROWTYPE;
  v_target public.wallets%ROWTYPE;
  v_debit public.ledger_entries%ROWTYPE;
  v_credit public.ledger_entries%ROWTYPE;
  v_amount numeric(30,0);
BEGIN
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 200 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY' USING ERRCODE = 'P0001';
  END IF;
  IF p_transaction_id IS NULL OR length(p_transaction_id) = 0 OR p_type IS NULL OR length(p_type) = 0 THEN
    RAISE EXCEPTION 'INVALID_TRANSACTION' USING ERRCODE = 'P0001';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> trunc(p_amount) OR p_amount >= 1e30 THEN
    RAISE EXCEPTION 'INVALID_TRANSFER_AMOUNT' USING ERRCODE = 'P0001';
  END IF;
  IF p_source_wallet_id IS NULL OR p_target_wallet_id IS NULL OR p_target_wallet_id = p_source_wallet_id THEN
    RAISE EXCEPTION 'INVALID_WALLET_PAIR' USING ERRCODE = 'P0001';
  END IF;
  v_amount := p_amount::numeric(30,0);

  -- Serialize even requests targeting different wallets when the same key is reused.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 0));

  SELECT * INTO v_existing
  FROM public.wallet_transactions
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.type IS DISTINCT FROM p_type
       OR v_existing.amount IS DISTINCT FROM v_amount
       OR v_existing.source_wallet_id IS DISTINCT FROM p_source_wallet_id
       OR v_existing.target_wallet_id IS DISTINCT FROM p_target_wallet_id
       OR COALESCE(v_existing.metadata, '{}'::jsonb) IS DISTINCT FROM COALESCE(p_metadata, '{}'::jsonb) THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST' USING ERRCODE = 'P0001';
    END IF;

    -- Refresh the returned balances under row locks so duplicate retries never
    -- return a stale balance from a concurrent, different transfer.
    PERFORM 1
    FROM public.wallets
    WHERE id = p_target_wallet_id OR (p_source_wallet_id IS NOT NULL AND id = p_source_wallet_id)
    ORDER BY id
    FOR UPDATE;
    IF p_source_wallet_id IS NOT NULL THEN
      SELECT * INTO v_source FROM public.wallets WHERE id = p_source_wallet_id;
    END IF;
    SELECT * INTO v_target FROM public.wallets WHERE id = p_target_wallet_id;
    SELECT * INTO v_debit FROM public.ledger_entries
      WHERE transaction_id = v_existing.id AND direction = 'DEBIT' LIMIT 1;
    SELECT * INTO v_credit FROM public.ledger_entries
      WHERE transaction_id = v_existing.id AND direction = 'CREDIT' LIMIT 1;
    IF v_debit.id IS NULL OR v_credit.id IS NULL OR v_source.id IS NULL OR v_target.id IS NULL THEN
      RAISE EXCEPTION 'IDEMPOTENT_TRANSACTION_HAS_INCOMPLETE_LEDGER_OR_WALLETS' USING ERRCODE = 'P0001';
    END IF;

    RETURN jsonb_build_object(
      'duplicate', true,
      'transaction', to_jsonb(v_existing),
      'sourceWallet', CASE WHEN p_source_wallet_id IS NULL THEN NULL ELSE to_jsonb(v_source) END,
      'targetWallet', to_jsonb(v_target),
      'debitEntry', CASE WHEN v_debit.id IS NULL THEN NULL ELSE to_jsonb(v_debit) END,
      'creditEntry', CASE WHEN v_credit.id IS NULL THEN NULL ELSE to_jsonb(v_credit) END
    );
  END IF;

  -- Lock both wallet rows in deterministic order to avoid deadlocks.
  PERFORM 1
  FROM public.wallets
  WHERE id = p_target_wallet_id OR (p_source_wallet_id IS NOT NULL AND id = p_source_wallet_id)
  ORDER BY id
  FOR UPDATE;

  IF p_source_wallet_id IS NOT NULL THEN
    SELECT * INTO v_source FROM public.wallets WHERE id = p_source_wallet_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'SOURCE_WALLET_NOT_FOUND' USING ERRCODE = 'P0001';
    END IF;
    IF v_source.balance < v_amount THEN
      RAISE EXCEPTION 'INSUFFICIENT_FUNDS' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT * INTO v_target FROM public.wallets WHERE id = p_target_wallet_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'TARGET_WALLET_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  IF p_source_wallet_id IS NOT NULL THEN
    UPDATE public.wallets
      SET balance = balance - v_amount, updated_at = COALESCE(p_timestamp, NOW())
      WHERE id = p_source_wallet_id
      RETURNING * INTO v_source;

  END IF;

  UPDATE public.wallets
    SET balance = balance + v_amount, updated_at = COALESCE(p_timestamp, NOW())
    WHERE id = p_target_wallet_id
    RETURNING * INTO v_target;

  INSERT INTO public.wallet_transactions (
    id, idempotency_key, type, amount, source_wallet_id, target_wallet_id,
    status, metadata, created_at
  ) VALUES (
    p_transaction_id, p_idempotency_key, p_type, v_amount, p_source_wallet_id,
    p_target_wallet_id, 'COMPLETED', COALESCE(p_metadata, '{}'::jsonb),
    COALESCE(p_timestamp, NOW())
  ) RETURNING * INTO v_existing;

  IF p_source_wallet_id IS NOT NULL THEN
    INSERT INTO public.ledger_entries (
      id, transaction_id, wallet_id, direction, amount, balance_after, description, timestamp
    ) VALUES (
      p_debit_entry_id, p_transaction_id, p_source_wallet_id, 'DEBIT',
      v_amount, v_source.balance, COALESCE(p_debit_description, 'Wallet transfer debit'),
      COALESCE(p_timestamp, NOW())
    ) RETURNING * INTO v_debit;
  END IF;

  INSERT INTO public.ledger_entries (
    id, transaction_id, wallet_id, direction, amount, balance_after, description, timestamp
  ) VALUES (
    p_credit_entry_id, p_transaction_id, p_target_wallet_id, 'CREDIT',
    v_amount, v_target.balance, COALESCE(p_credit_description, 'Wallet transfer credit'),
    COALESCE(p_timestamp, NOW())
  ) RETURNING * INTO v_credit;

  -- Keep game pool denormalized balances in sync with their authoritative wallets.
  UPDATE public.games AS g
    SET pool_balance = w.balance
    FROM public.wallets AS w
    WHERE g.pool_wallet_id = w.id
      AND w.id IN (p_target_wallet_id, COALESCE(p_source_wallet_id, p_target_wallet_id));

  RETURN jsonb_build_object(
    'duplicate', false,
    'transaction', to_jsonb(v_existing),
    'sourceWallet', CASE WHEN p_source_wallet_id IS NULL THEN NULL ELSE to_jsonb(v_source) END,
    'targetWallet', to_jsonb(v_target),
    'debitEntry', CASE WHEN v_debit.id IS NULL THEN NULL ELSE to_jsonb(v_debit) END,
    'creditEntry', to_jsonb(v_credit)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.execute_wallet_transfer(text,text,text,numeric,text,text,jsonb,timestamptz,text,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.execute_wallet_transfer(text,text,text,numeric,text,text,jsonb,timestamptz,text,text,text,text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.execute_wallet_transfer(text,text,text,numeric,text,text,jsonb,timestamptz,text,text,text,text) TO service_role;
