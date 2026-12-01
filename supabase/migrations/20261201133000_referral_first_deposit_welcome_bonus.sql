-- Referral welcome bonus: ₹500 registration + ₹500 first-deposit.
-- The bonus is displayed as pending and is credited only after the first
-- successful deposit request of at least ₹1,000 has been approved.
CREATE TABLE IF NOT EXISTS public.referral_welcome_bonuses (
  player_user_id TEXT PRIMARY KEY REFERENCES public.users(id) ON DELETE RESTRICT,
  amount NUMERIC(30,2) NOT NULL DEFAULT 1000.00 CHECK (amount = 1000.00),
  deposit_request_id TEXT NOT NULL UNIQUE,
  wallet_transaction_id TEXT NOT NULL UNIQUE,
  credited_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.referral_welcome_bonuses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.referral_welcome_bonuses FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.referral_welcome_bonuses TO service_role;

CREATE OR REPLACE FUNCTION public.credit_referral_welcome_bonus(p_request_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  v_request public.token_requests%ROWTYPE;
  v_player public.users%ROWTYPE;
  v_referral_pool public.wallets%ROWTYPE;
  v_player_wallet public.wallets%ROWTYPE;
  v_tx_id TEXT;
  v_referral_pool_after NUMERIC(30,2);
  v_player_after NUMERIC(30,2);
BEGIN
  SELECT * INTO v_request
  FROM public.token_requests
  WHERE id=p_request_id
  FOR UPDATE;
  IF NOT FOUND OR v_request.status <> 'APPROVED' THEN
    RAISE EXCEPTION 'WELCOME_BONUS_REQUIRES_APPROVED_DEPOSIT';
  END IF;
  IF v_request.amount < 1000.00 THEN
    RETURN jsonb_build_object('eligible',false,'credited',false,'reason','MINIMUM_DEPOSIT_NOT_MET');
  END IF;

  SELECT * INTO v_player FROM public.users
  WHERE id=v_request.requester_id AND role='PLAYER'
  FOR UPDATE;
  IF NOT FOUND OR v_player.referred_by IS NULL THEN
    RETURN jsonb_build_object('eligible',false,'credited',false,'reason','NOT_A_REFERRED_PLAYER');
  END IF;

  -- Serialize concurrent approvals for this player; only the first qualifying
  -- approved deposit may earn the welcome bonus.
  PERFORM pg_advisory_xact_lock(hashtextextended('referral-welcome:'||v_player.id,0));
  IF EXISTS (SELECT 1 FROM public.referral_welcome_bonuses WHERE player_user_id=v_player.id) THEN
    RETURN jsonb_build_object('eligible',true,'credited',false,'reason','ALREADY_CREDITED');
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.token_requests
    WHERE requester_id=v_player.id AND status='APPROVED'
      AND id<>v_request.id AND (created_at,id) < (v_request.created_at,v_request.id)
  ) THEN
    RETURN jsonb_build_object('eligible',false,'credited',false,'reason','NOT_FIRST_DEPOSIT');
  END IF;

  SELECT * INTO v_referral_pool FROM public.wallets
  WHERE id='wallet-system-referral-pool'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REFERRAL_POOL_WALLET_NOT_FOUND'; END IF;
  SELECT * INTO v_player_wallet FROM public.wallets
  WHERE user_id=v_player.id AND wallet_type='PLAYER'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLAYER_WALLET_NOT_FOUND'; END IF;
  IF v_referral_pool.balance < 1000.00 THEN RAISE EXCEPTION 'INSUFFICIENT_REFERRAL_POOL_FOR_WELCOME_BONUS'; END IF;

  v_tx_id := 'tx-'||gen_random_uuid()::text;
  UPDATE public.wallets SET balance=balance-1000.00,updated_at=NOW()
    WHERE id=v_referral_pool.id RETURNING balance INTO v_referral_pool_after;
  UPDATE public.wallets SET balance=balance+1000.00,updated_at=NOW()
    WHERE id=v_player_wallet.id RETURNING balance INTO v_player_after;

  INSERT INTO public.wallet_transactions
    (id,idempotency_key,type,amount,source_wallet_id,target_wallet_id,status,metadata,created_at)
  VALUES
    (v_tx_id,'REFERRAL_WELCOME_BONUS:'||v_player.id,'REFERRAL_WELCOME_BONUS',
     1000.00,v_referral_pool.id,v_player_wallet.id,'COMPLETED',
     jsonb_build_object('playerId',v_player.id,'depositRequestId',v_request.id,
       'registrationBonus',500.00,'firstDepositBonus',500.00),NOW());

  INSERT INTO public.ledger_entries(id,transaction_id,wallet_id,direction,amount,balance_after,description,timestamp)
  VALUES
    ('led-'||gen_random_uuid()::text,v_tx_id,v_referral_pool.id,'DEBIT',1000.00,v_referral_pool_after,
     'Referral pool welcome bonus (registration + first deposit)',NOW()),
    ('led-'||gen_random_uuid()::text,v_tx_id,v_player_wallet.id,'CREDIT',1000.00,v_player_after,
     'Referral welcome bonus: ₹500 registration + ₹500 first deposit',NOW());

  INSERT INTO public.referral_welcome_bonuses(player_user_id,amount,deposit_request_id,wallet_transaction_id)
  VALUES(v_player.id,1000.00,v_request.id,v_tx_id);

  RETURN jsonb_build_object('eligible',true,'credited',true,'amount',1000.00,
    'registrationBonus',500.00,'firstDepositBonus',500.00,
    'walletBalance',v_player_after,'transactionId',v_tx_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_referral_welcome_bonus_status(p_player_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  v_player public.users%ROWTYPE;
  v_bonus public.referral_welcome_bonuses%ROWTYPE;
  v_credited BOOLEAN := FALSE;
  v_qualifying_deposit_approved BOOLEAN := FALSE;
  v_first_approved_deposit_amount NUMERIC(30,2);
BEGIN
  SELECT * INTO v_player FROM public.users WHERE id=p_player_id AND role='PLAYER';
  IF NOT FOUND THEN RAISE EXCEPTION 'PLAYER_NOT_FOUND'; END IF;
  IF v_player.referred_by IS NULL THEN
    RETURN jsonb_build_object('eligible',false,'credited',false,'amount',0);
  END IF;

  -- This is a read-only status endpoint. Wallet credits are performed only
  -- by the explicit deposit-approval flow, never by a GET/status request.
  -- The first approved deposit decides eligibility. A sub-₹1,000 first
  -- approval permanently disqualifies later deposits; it must not appear Pending.
  SELECT amount INTO v_first_approved_deposit_amount
  FROM public.token_requests
  WHERE requester_id=p_player_id AND status='APPROVED'
  ORDER BY created_at,id
  LIMIT 1;
  v_qualifying_deposit_approved :=
    v_first_approved_deposit_amount IS NOT NULL
    AND v_first_approved_deposit_amount >= 1000.00;

  SELECT * INTO v_bonus FROM public.referral_welcome_bonuses WHERE player_user_id=p_player_id;
  v_credited := FOUND;
  RETURN jsonb_build_object('eligible',true,'credited',v_credited,
    'pending',NOT v_credited AND NOT (v_first_approved_deposit_amount IS NOT NULL AND v_first_approved_deposit_amount < 1000.00),
    'disqualified',v_first_approved_deposit_amount IS NOT NULL AND v_first_approved_deposit_amount < 1000.00,
    'firstApprovedDepositAmount',v_first_approved_deposit_amount,
    'qualifyingDepositApproved',v_qualifying_deposit_approved,
    'amount',1000.00,'registrationBonus',500.00,'firstDepositBonus',500.00,
    'creditedAt',CASE WHEN v_credited THEN v_bonus.credited_at ELSE NULL END);
END;
$function$;

REVOKE ALL ON FUNCTION public.credit_referral_welcome_bonus(TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.get_referral_welcome_bonus_status(TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.credit_referral_welcome_bonus(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_referral_welcome_bonus_status(TEXT) TO service_role;


-- Retry eligible welcome bonuses after the Owner adds funds to the Referral Pool.
-- This runs inside the same transaction as pool funding; no scheduler is required.
CREATE OR REPLACE FUNCTION public.process_pending_referral_welcome_bonuses()
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  v_request_id TEXT;
  v_pool_balance NUMERIC(30,2);
  v_processed INTEGER := 0;
BEGIN
  SELECT balance INTO v_pool_balance
  FROM public.wallets
  WHERE id='wallet-system-referral-pool'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REFERRAL_POOL_WALLET_NOT_FOUND'; END IF;

  FOR v_request_id IN
    SELECT first_deposit.id
    FROM public.token_requests first_deposit
    JOIN public.users u ON u.id=first_deposit.requester_id
    WHERE u.role='PLAYER' AND u.referred_by IS NOT NULL
      AND first_deposit.status='APPROVED'
      AND first_deposit.amount>=1000.00
      AND NOT EXISTS (
        SELECT 1 FROM public.token_requests earlier
        WHERE earlier.requester_id=first_deposit.requester_id
          AND earlier.status='APPROVED'
          AND (earlier.created_at,earlier.id) < (first_deposit.created_at,first_deposit.id)
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.referral_welcome_bonuses b
        WHERE b.player_user_id=first_deposit.requester_id
      )
    ORDER BY first_deposit.created_at,first_deposit.id
  LOOP
    SELECT balance INTO v_pool_balance
    FROM public.wallets WHERE id='wallet-system-referral-pool';
    EXIT WHEN v_pool_balance < 1000.00;
    PERFORM public.credit_referral_welcome_bonus(v_request_id);
    v_processed := v_processed + 1;
  END LOOP;
  RETURN v_processed;
END;
$function$;

REVOKE ALL ON FUNCTION public.process_pending_referral_welcome_bonuses() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.process_pending_referral_welcome_bonuses() TO service_role;

-- Extend the Owner's existing funding operation: after commission allocations,
-- retry pending first-deposit welcome bonuses from the newly funded pool balance.
CREATE OR REPLACE FUNCTION public.owner_allocate_referral_pool(
  p_amount NUMERIC,p_idempotency_key TEXT,p_owner_id TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  v_owner public.users%ROWTYPE;
  v_treasury public.wallets%ROWTYPE;
  v_pool public.wallets%ROWTYPE;
  v_existing public.wallet_transactions%ROWTYPE;
  v_amount NUMERIC(30,2);
  v_tx_id TEXT := 'tx-'||gen_random_uuid()::text;
  v_welcome_bonuses_processed INTEGER := 0;
BEGIN
  IF p_amount IS NULL OR p_amount<=0 OR p_amount>=1e30 OR p_idempotency_key IS NULL
     OR length(btrim(p_idempotency_key))=0 OR length(p_idempotency_key)>200 THEN
    RAISE EXCEPTION 'INVALID_REFERRAL_POOL_ALLOCATION';
  END IF;
  SELECT * INTO v_owner FROM public.users WHERE id=p_owner_id AND role='OWNER';
  IF NOT FOUND THEN RAISE EXCEPTION 'OWNER_ONLY'; END IF;
  v_amount:=round(p_amount,2);
  PERFORM pg_advisory_xact_lock(hashtextextended(p_idempotency_key,0));
  SELECT * INTO v_existing FROM public.wallet_transactions WHERE idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_existing.type<>'REFERRAL_POOL_ALLOCATION' OR v_existing.amount<>v_amount THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST';
    END IF;
    SELECT * INTO v_pool FROM public.wallets WHERE id='wallet-system-referral-pool';
    RETURN jsonb_build_object('duplicate',true,'transaction',to_jsonb(v_existing),'poolBalance',v_pool.balance);
  END IF;
  PERFORM 1 FROM public.wallets WHERE id IN ('wallet-system-treasury','wallet-system-referral-pool') ORDER BY id FOR UPDATE;
  SELECT * INTO v_treasury FROM public.wallets WHERE id='wallet-system-treasury';
  SELECT * INTO v_pool FROM public.wallets WHERE id='wallet-system-referral-pool';
  IF v_treasury.id IS NULL OR v_pool.id IS NULL THEN RAISE EXCEPTION 'REFERRAL_POOL_WALLETS_MISSING'; END IF;
  IF v_treasury.balance<v_amount THEN RAISE EXCEPTION 'INSUFFICIENT_TREASURY_FUNDS'; END IF;
  UPDATE public.wallets SET balance=balance-v_amount,updated_at=NOW()
    WHERE id=v_treasury.id RETURNING * INTO v_treasury;
  UPDATE public.wallets SET balance=balance+v_amount,updated_at=NOW()
    WHERE id=v_pool.id RETURNING * INTO v_pool;
  INSERT INTO public.wallet_transactions
    (id,idempotency_key,type,amount,source_wallet_id,target_wallet_id,status,metadata,created_at)
  VALUES(v_tx_id,p_idempotency_key,'REFERRAL_POOL_ALLOCATION',v_amount,v_treasury.id,v_pool.id,'COMPLETED',
    jsonb_build_object('ownerId',p_owner_id),NOW()) RETURNING * INTO v_existing;
  INSERT INTO public.ledger_entries
    (id,transaction_id,wallet_id,direction,amount,balance_after,description,timestamp)
  VALUES
    ('led-'||gen_random_uuid()::text,v_tx_id,v_treasury.id,'DEBIT',v_amount,v_treasury.balance,'Owner allocated funds to Referral Pool',NOW()),
    ('led-'||gen_random_uuid()::text,v_tx_id,v_pool.id,'CREDIT',v_amount,v_pool.balance,'Referral Pool funding',NOW());
  PERFORM public.fund_waiting_referral_commissions();
  v_welcome_bonuses_processed := public.process_pending_referral_welcome_bonuses();
  RETURN jsonb_build_object('duplicate',false,'transaction',to_jsonb(v_existing),
    'poolBalance',(SELECT balance FROM public.wallets WHERE id='wallet-system-referral-pool'),
    'welcomeBonusesProcessed',v_welcome_bonuses_processed);
END;
$function$;
