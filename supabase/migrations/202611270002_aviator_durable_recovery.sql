CREATE TABLE IF NOT EXISTS public.aviator_schema_version (
  component TEXT PRIMARY KEY,
  version INTEGER NOT NULL CHECK (version >= 1),
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO public.aviator_schema_version (component, version)
VALUES ('durable_recovery', 1)
ON CONFLICT (component) DO UPDATE
SET version = GREATEST(aviator_schema_version.version, EXCLUDED.version),
    applied_at = NOW();
ALTER TABLE public.aviator_schema_version ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON public.aviator_schema_version FROM anon, authenticated;
GRANT ALL PRIVILEGES ON public.aviator_schema_version TO service_role;

CREATE TABLE IF NOT EXISTS public.aviator_rounds (
  id TEXT PRIMARY KEY,
  round_number BIGINT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('WAITING','RUNNING','CRASHED','SETTLED')),
  multiplier NUMERIC(10,2) NOT NULL DEFAULT 1.0,
  crash_multiplier NUMERIC(10,2) NOT NULL,
  waiting_ends_at_ms BIGINT,
  started_at_ms BIGINT,
  crashed_at_ms BIGINT,
  total_bets_count INTEGER NOT NULL DEFAULT 0,
  total_bet_amount NUMERIC(30,0) NOT NULL DEFAULT 0,
  tick_sequence BIGINT NOT NULL DEFAULT 0,
  server_seed TEXT NOT NULL,
  server_seed_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_aviator_rounds_status_number
  ON public.aviator_rounds(status, round_number DESC);
ALTER TABLE public.aviator_rounds ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON public.aviator_rounds FROM anon, authenticated;
GRANT ALL PRIVILEGES ON public.aviator_rounds TO service_role;

CREATE TABLE IF NOT EXISTS public.aviator_bets (
  id TEXT PRIMARY KEY,
  round_id TEXT NOT NULL REFERENCES public.aviator_rounds(id) ON DELETE RESTRICT,
  round_number BIGINT NOT NULL,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  username TEXT NOT NULL,
  bet_amount NUMERIC(30,0) NOT NULL CHECK (bet_amount > 0),
  auto_cashout_multiplier NUMERIC(10,2),
  cashed_out_multiplier NUMERIC(10,2),
  win_amount NUMERIC(30,0),
  status TEXT NOT NULL CHECK (status IN ('PENDING','WON','LOST','CANCELLED')),
  idempotency_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ,
  CHECK (auto_cashout_multiplier IS NULL OR auto_cashout_multiplier BETWEEN 1.01 AND 1000),
  CHECK (cashed_out_multiplier IS NULL OR cashed_out_multiplier >= 1.0),
  CHECK (win_amount IS NULL OR win_amount >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_aviator_bets_idempotency_key
  ON public.aviator_bets(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_aviator_bets_round_status
  ON public.aviator_bets(round_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_aviator_bets_user_created
  ON public.aviator_bets(user_id, created_at DESC);
ALTER TABLE public.aviator_bets ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON public.aviator_bets FROM anon, authenticated;
GRANT ALL PRIVILEGES ON public.aviator_bets TO service_role;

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
  v_aviator_bet jsonb;
  v_aviator_update jsonb;
  v_existing_bet public.aviator_bets%ROWTYPE;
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

    -- An Aviator escrow lock and its durable bet row must always exist together.
    IF p_type = 'BET_ESCROW_LOCK' AND COALESCE(p_metadata, '{}'::jsonb) ? 'aviator_bet' THEN
      SELECT * INTO v_existing_bet
      FROM public.aviator_bets
      WHERE id = p_metadata->'aviator_bet'->>'id';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'IDEMPOTENT_AVIATOR_LOCK_MISSING_BET_RECORD' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    IF COALESCE(p_metadata, '{}'::jsonb) ? 'aviator_bet_update' THEN
      v_aviator_update := p_metadata->'aviator_bet_update';
      SELECT * INTO v_existing_bet
      FROM public.aviator_bets
      WHERE id = v_aviator_update->>'id';
      IF NOT FOUND OR v_existing_bet.status IS DISTINCT FROM v_aviator_update->>'status' THEN
        RAISE EXCEPTION 'IDEMPOTENT_AVIATOR_SETTLEMENT_STATE_MISMATCH' USING ERRCODE = 'P0001';
      END IF;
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

  -- Persist the Aviator bet in the same transaction as the escrow debit and ledger.
  IF p_type = 'BET_ESCROW_LOCK' AND COALESCE(p_metadata, '{}'::jsonb) ? 'aviator_bet' THEN
    v_aviator_bet := p_metadata->'aviator_bet';
    IF v_aviator_bet->>'id' IS NULL
       OR v_aviator_bet->>'round_id' IS NULL
       OR v_aviator_bet->>'user_id' IS NULL
       OR v_aviator_bet->>'username' IS NULL
       OR (v_aviator_bet->>'bet_amount')::numeric IS DISTINCT FROM v_amount
       OR (v_aviator_bet->>'status') IS DISTINCT FROM 'PENDING'
       OR v_source.user_id IS DISTINCT FROM v_aviator_bet->>'user_id'
       OR v_target.wallet_type IS DISTINCT FROM 'ESCROW' THEN
      RAISE EXCEPTION 'INVALID_ATOMIC_AVIATOR_BET_PAYLOAD' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.aviator_bets (
      id, round_id, round_number, user_id, username, bet_amount,
      auto_cashout_multiplier, status, idempotency_key, created_at, updated_at
    ) VALUES (
      v_aviator_bet->>'id',
      v_aviator_bet->>'round_id',
      (v_aviator_bet->>'round_number')::bigint,
      v_aviator_bet->>'user_id',
      v_aviator_bet->>'username',
      v_amount,
      NULLIF(v_aviator_bet->>'auto_cashout_multiplier', '')::numeric,
      'PENDING',
      NULLIF(v_aviator_bet->>'idempotency_key', ''),
      COALESCE((v_aviator_bet->>'created_at')::timestamptz, NOW()),
      NOW()
    );
  END IF;

  -- Commit the bet terminal state in the same transaction as its final wallet movement.
  IF COALESCE(p_metadata, '{}'::jsonb) ? 'aviator_bet_update' THEN
    v_aviator_update := p_metadata->'aviator_bet_update';
    IF v_aviator_update->>'status' NOT IN ('WON','LOST','CANCELLED') THEN
      RAISE EXCEPTION 'INVALID_AVIATOR_SETTLEMENT_STATUS' USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.aviator_bets
      SET status = v_aviator_update->>'status',
          cashed_out_multiplier = NULLIF(v_aviator_update->>'cashed_out_multiplier', '')::numeric,
          win_amount = NULLIF(v_aviator_update->>'win_amount', '')::numeric,
          updated_at = COALESCE(p_timestamp, NOW()),
          settled_at = COALESCE(p_timestamp, NOW())
      WHERE id = v_aviator_update->>'id' AND status = 'PENDING'
      RETURNING * INTO v_existing_bet;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'AVIATOR_BET_NOT_PENDING_FOR_SETTLEMENT' USING ERRCODE = 'P0001';
    END IF;
  END IF;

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
