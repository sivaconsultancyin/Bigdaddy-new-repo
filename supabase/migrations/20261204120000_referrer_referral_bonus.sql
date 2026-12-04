-- Credit the referring Player a separate ₹1,000 referral bonus when
-- the referred Player receives their ₹1,000 first-deposit welcome bonus.
-- Both credits are atomic and funded by the dedicated Referral Pool.

CREATE TABLE IF NOT EXISTS public.referral_referrer_bonuses (
  referred_player_user_id TEXT PRIMARY KEY REFERENCES public.users(id) ON DELETE RESTRICT,
  referrer_user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  amount NUMERIC(30,2) NOT NULL DEFAULT 1000.00 CHECK (amount = 1000.00),
  deposit_request_id TEXT NOT NULL UNIQUE REFERENCES public.token_requests(id) ON DELETE RESTRICT,
  wallet_transaction_id TEXT NOT NULL UNIQUE REFERENCES public.wallet_transactions(id) ON DELETE RESTRICT,
  credited_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_referral_referrer_bonuses_referrer
  ON public.referral_referrer_bonuses(referrer_user_id, credited_at DESC);

ALTER TABLE public.referral_referrer_bonuses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.referral_referrer_bonuses FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.referral_referrer_bonuses TO service_role;

CREATE OR REPLACE FUNCTION public.credit_referrer_referral_bonus(p_request_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_request public.token_requests%ROWTYPE;
  v_referred_player public.users%ROWTYPE;
  v_referrer public.users%ROWTYPE;
  v_pool public.wallets%ROWTYPE;
  v_referrer_wallet public.wallets%ROWTYPE;
  v_tx_id TEXT;
  v_pool_after NUMERIC(30,2);
  v_referrer_after NUMERIC(30,2);
BEGIN
  SELECT * INTO v_request
  FROM public.token_requests
  WHERE id = p_request_id
  FOR UPDATE;
  IF NOT FOUND OR v_request.status <> 'APPROVED' OR v_request.amount < 1000.00 THEN
    RETURN jsonb_build_object('eligible', false, 'credited', false, 'reason', 'QUALIFYING_FIRST_DEPOSIT_REQUIRED');
  END IF;

  SELECT * INTO v_referred_player
  FROM public.users
  WHERE id = v_request.requester_id AND role = 'PLAYER'
  FOR UPDATE;
  IF NOT FOUND OR v_referred_player.referred_by IS NULL THEN
    RETURN jsonb_build_object('eligible', false, 'credited', false, 'reason', 'NO_PLAYER_REFERRER');
  END IF;

  -- The new Player's welcome bonus is the canonical proof that this was their
  -- qualifying first approved deposit. The trigger runs in that same transaction.
  IF NOT EXISTS (
    SELECT 1 FROM public.referral_welcome_bonuses
    WHERE player_user_id = v_referred_player.id
      AND deposit_request_id = v_request.id
  ) THEN
    RETURN jsonb_build_object('eligible', true, 'credited', false, 'reason', 'WELCOME_BONUS_NOT_CREDITED');
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('referrer-referral-bonus:' || v_referred_player.id, 0)
  );
  IF EXISTS (
    SELECT 1 FROM public.referral_referrer_bonuses
    WHERE referred_player_user_id = v_referred_player.id
  ) THEN
    RETURN jsonb_build_object('eligible', true, 'credited', false, 'reason', 'ALREADY_CREDITED');
  END IF;

  SELECT * INTO v_referrer
  FROM public.users
  WHERE id = v_referred_player.referred_by AND role = 'PLAYER'
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('eligible', false, 'credited', false, 'reason', 'REFERRER_NOT_FOUND');
  END IF;

  SELECT * INTO v_pool
  FROM public.wallets
  WHERE id = 'wallet-system-referral-pool'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REFERRAL_POOL_WALLET_NOT_FOUND'; END IF;

  SELECT * INTO v_referrer_wallet
  FROM public.wallets
  WHERE user_id = v_referrer.id AND wallet_type = 'PLAYER'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REFERRER_PLAYER_WALLET_NOT_FOUND'; END IF;
  IF v_pool.balance < 1000.00 THEN
    RAISE EXCEPTION 'INSUFFICIENT_REFERRAL_POOL_FOR_REFERRER_BONUS';
  END IF;

  v_tx_id := 'tx-' || gen_random_uuid()::text;
  UPDATE public.wallets
  SET balance = balance - 1000.00, updated_at = NOW()
  WHERE id = v_pool.id
  RETURNING balance INTO v_pool_after;

  UPDATE public.wallets
  SET balance = balance + 1000.00, updated_at = NOW()
  WHERE id = v_referrer_wallet.id
  RETURNING balance INTO v_referrer_after;

  INSERT INTO public.wallet_transactions
    (id, idempotency_key, type, amount, source_wallet_id, target_wallet_id, status, metadata, created_at)
  VALUES
    (v_tx_id, 'REFERRAL_BONUS:' || v_referred_player.id, 'REFERRAL_BONUS',
     1000.00, v_pool.id, v_referrer_wallet.id, 'COMPLETED',
     jsonb_build_object(
       'referrerUserId', v_referrer.id,
       'referredPlayerUserId', v_referred_player.id,
       'depositRequestId', v_request.id
     ), NOW());

  INSERT INTO public.ledger_entries
    (id, transaction_id, wallet_id, direction, amount, balance_after, description, timestamp)
  VALUES
    ('led-' || gen_random_uuid()::text, v_tx_id, v_pool.id, 'DEBIT', 1000.00,
     v_pool_after, 'Referral bonus paid to referring Player', NOW()),
    ('led-' || gen_random_uuid()::text, v_tx_id, v_referrer_wallet.id, 'CREDIT', 1000.00,
     v_referrer_after, '₹1,000 referral bonus for referred Player first deposit', NOW());

  INSERT INTO public.referral_referrer_bonuses
    (referred_player_user_id, referrer_user_id, amount, deposit_request_id, wallet_transaction_id)
  VALUES
    (v_referred_player.id, v_referrer.id, 1000.00, v_request.id, v_tx_id);

  RETURN jsonb_build_object(
    'eligible', true, 'credited', true, 'amount', 1000.00,
    'referrerUserId', v_referrer.id, 'referredPlayerUserId', v_referred_player.id,
    'walletBalance', v_referrer_after, 'transactionId', v_tx_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.credit_referrer_referral_bonus(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_referrer_referral_bonus(TEXT) TO service_role;

-- The welcome-bonus row is inserted by the existing first-deposit RPC.
-- This trigger makes the two ₹1,000 credits all-or-nothing in the same DB transaction.
CREATE OR REPLACE FUNCTION public.trigger_credit_referrer_referral_bonus()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  PERFORM public.credit_referrer_referral_bonus(NEW.deposit_request_id);
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.trigger_credit_referrer_referral_bonus() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_credit_referrer_referral_bonus ON public.referral_welcome_bonuses;
CREATE TRIGGER trg_credit_referrer_referral_bonus
AFTER INSERT ON public.referral_welcome_bonuses
FOR EACH ROW
EXECUTE FUNCTION public.trigger_credit_referrer_referral_bonus();

-- Backfill already-earned welcome bonuses (for example, referrals completed
-- before this feature was deployed) and retry any unpaid referrer bonuses.
CREATE OR REPLACE FUNCTION public.process_pending_referrer_referral_bonuses()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_request_id TEXT;
  v_pool_balance NUMERIC(30,2);
  v_processed INTEGER := 0;
BEGIN
  SELECT balance INTO v_pool_balance
  FROM public.wallets
  WHERE id = 'wallet-system-referral-pool'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REFERRAL_POOL_WALLET_NOT_FOUND'; END IF;

  FOR v_request_id IN
    SELECT wb.deposit_request_id
    FROM public.referral_welcome_bonuses wb
    JOIN public.users referred ON referred.id = wb.player_user_id
    JOIN public.users referrer ON referrer.id = referred.referred_by AND referrer.role = 'PLAYER'
    WHERE NOT EXISTS (
      SELECT 1 FROM public.referral_referrer_bonuses rb
      WHERE rb.referred_player_user_id = referred.id
    )
    ORDER BY wb.credited_at, wb.player_user_id
  LOOP
    SELECT balance INTO v_pool_balance
    FROM public.wallets WHERE id = 'wallet-system-referral-pool';
    EXIT WHEN v_pool_balance < 1000.00;
    PERFORM public.credit_referrer_referral_bonus(v_request_id);
    v_processed := v_processed + 1;
  END LOOP;
  RETURN v_processed;
END;
$function$;

REVOKE ALL ON FUNCTION public.process_pending_referrer_referral_bonuses() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_pending_referrer_referral_bonuses() TO service_role;


-- A first-deposit welcome bonus and its matching referrer bonus must be funded
-- together. Require ₹2,000 before starting each pending welcome credit so an
-- underfunded pool does not abort the Owner's funding transaction.
CREATE OR REPLACE FUNCTION public.process_pending_referral_welcome_bonuses()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_request_id TEXT;
  v_pool_balance NUMERIC(30,2);
  v_processed INTEGER := 0;
BEGIN
  SELECT balance INTO v_pool_balance
  FROM public.wallets
  WHERE id = 'wallet-system-referral-pool'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REFERRAL_POOL_WALLET_NOT_FOUND'; END IF;

  FOR v_request_id IN
    SELECT first_deposit.id
    FROM public.token_requests first_deposit
    JOIN public.users u ON u.id = first_deposit.requester_id
    WHERE u.role = 'PLAYER' AND u.referred_by IS NOT NULL
      AND first_deposit.status = 'APPROVED'
      AND first_deposit.amount >= 1000.00
      AND NOT EXISTS (
        SELECT 1 FROM public.token_requests earlier
        WHERE earlier.requester_id = first_deposit.requester_id
          AND earlier.status = 'APPROVED'
          AND (earlier.created_at, earlier.id) < (first_deposit.created_at, first_deposit.id)
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.referral_welcome_bonuses b
        WHERE b.player_user_id = first_deposit.requester_id
      )
    ORDER BY first_deposit.created_at, first_deposit.id
  LOOP
    SELECT balance INTO v_pool_balance
    FROM public.wallets WHERE id = 'wallet-system-referral-pool';
    EXIT WHEN v_pool_balance < 2000.00;
    PERFORM public.credit_referral_welcome_bonus(v_request_id);
    v_processed := v_processed + 1;
  END LOOP;
  RETURN v_processed;
END;
$function$;

REVOKE ALL ON FUNCTION public.process_pending_referral_welcome_bonuses() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_pending_referral_welcome_bonuses() TO service_role;

-- Extend Referral Pool funding so previously unpaid referrer bonuses retry
-- automatically after the Owner adds more funds.
CREATE OR REPLACE FUNCTION public.owner_allocate_referral_pool(
  p_amount NUMERIC, p_idempotency_key TEXT, p_owner_id TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_owner public.users%ROWTYPE;
  v_treasury public.wallets%ROWTYPE;
  v_pool public.wallets%ROWTYPE;
  v_existing public.wallet_transactions%ROWTYPE;
  v_amount NUMERIC(30,2);
  v_tx_id TEXT := 'tx-' || gen_random_uuid()::text;
  v_welcome_bonuses_processed INTEGER := 0;
  v_referrer_bonuses_processed INTEGER := 0;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount >= 1e30 OR p_idempotency_key IS NULL
     OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 200 THEN
    RAISE EXCEPTION 'INVALID_REFERRAL_POOL_ALLOCATION';
  END IF;
  SELECT * INTO v_owner FROM public.users WHERE id = p_owner_id AND role = 'OWNER';
  IF NOT FOUND THEN RAISE EXCEPTION 'OWNER_ONLY'; END IF;
  v_amount := round(p_amount, 2);
  PERFORM pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 0));
  SELECT * INTO v_existing FROM public.wallet_transactions WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.type <> 'REFERRAL_POOL_ALLOCATION' OR v_existing.amount <> v_amount THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST';
    END IF;
    SELECT * INTO v_pool FROM public.wallets WHERE id = 'wallet-system-referral-pool';
    RETURN jsonb_build_object('duplicate', true, 'transaction', to_jsonb(v_existing), 'poolBalance', v_pool.balance);
  END IF;

  PERFORM 1 FROM public.wallets
  WHERE id IN ('wallet-system-treasury', 'wallet-system-referral-pool')
  ORDER BY id FOR UPDATE;
  SELECT * INTO v_treasury FROM public.wallets WHERE id = 'wallet-system-treasury';
  SELECT * INTO v_pool FROM public.wallets WHERE id = 'wallet-system-referral-pool';
  IF v_treasury.id IS NULL OR v_pool.id IS NULL THEN RAISE EXCEPTION 'REFERRAL_POOL_WALLETS_MISSING'; END IF;
  IF v_treasury.balance < v_amount THEN RAISE EXCEPTION 'INSUFFICIENT_TREASURY_FUNDS'; END IF;

  UPDATE public.wallets SET balance = balance - v_amount, updated_at = NOW()
  WHERE id = v_treasury.id RETURNING * INTO v_treasury;
  UPDATE public.wallets SET balance = balance + v_amount, updated_at = NOW()
  WHERE id = v_pool.id RETURNING * INTO v_pool;

  INSERT INTO public.wallet_transactions
    (id, idempotency_key, type, amount, source_wallet_id, target_wallet_id, status, metadata, created_at)
  VALUES
    (v_tx_id, p_idempotency_key, 'REFERRAL_POOL_ALLOCATION', v_amount,
     v_treasury.id, v_pool.id, 'COMPLETED',
     jsonb_build_object('ownerId', p_owner_id), NOW())
  RETURNING * INTO v_existing;

  INSERT INTO public.ledger_entries
    (id, transaction_id, wallet_id, direction, amount, balance_after, description, timestamp)
  VALUES
    ('led-' || gen_random_uuid()::text, v_tx_id, v_treasury.id, 'DEBIT', v_amount,
     v_treasury.balance, 'Owner allocated funds to Referral Pool', NOW()),
    ('led-' || gen_random_uuid()::text, v_tx_id, v_pool.id, 'CREDIT', v_amount,
     v_pool.balance, 'Referral Pool funding', NOW());

  PERFORM public.fund_waiting_referral_commissions();
  v_welcome_bonuses_processed := public.process_pending_referral_welcome_bonuses();
  v_referrer_bonuses_processed := public.process_pending_referrer_referral_bonuses();

  RETURN jsonb_build_object(
    'duplicate', false, 'transaction', to_jsonb(v_existing),
    'poolBalance', (SELECT balance FROM public.wallets WHERE id = 'wallet-system-referral-pool'),
    'welcomeBonusesProcessed', v_welcome_bonuses_processed,
    'referrerBonusesProcessed', v_referrer_bonuses_processed
  );
END;
$function$;

-- Apply the new referrer reward to existing players whose welcome bonus was
-- already credited. If the pool lacks funds, the rows remain safely pending.
SELECT public.process_pending_referrer_referral_bonuses();
