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
  v_treasury public.wallets%ROWTYPE;
  v_player_wallet public.wallets%ROWTYPE;
  v_tx_id TEXT;
  v_treasury_after NUMERIC(30,2);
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
      AND id<>v_request.id AND created_at < v_request.created_at
  ) THEN
    RETURN jsonb_build_object('eligible',false,'credited',false,'reason','NOT_FIRST_DEPOSIT');
  END IF;

  SELECT * INTO v_treasury FROM public.wallets
  WHERE id='wallet-system-treasury'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TREASURY_WALLET_NOT_FOUND'; END IF;
  SELECT * INTO v_player_wallet FROM public.wallets
  WHERE user_id=v_player.id AND wallet_type='PLAYER'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLAYER_WALLET_NOT_FOUND'; END IF;
  IF v_treasury.balance < 1000.00 THEN RAISE EXCEPTION 'INSUFFICIENT_TREASURY_FOR_WELCOME_BONUS'; END IF;

  v_tx_id := 'tx-'||gen_random_uuid()::text;
  UPDATE public.wallets SET balance=balance-1000.00,updated_at=NOW()
    WHERE id=v_treasury.id RETURNING balance INTO v_treasury_after;
  UPDATE public.wallets SET balance=balance+1000.00,updated_at=NOW()
    WHERE id=v_player_wallet.id RETURNING balance INTO v_player_after;

  INSERT INTO public.wallet_transactions
    (id,idempotency_key,type,amount,source_wallet_id,target_wallet_id,status,metadata,created_at)
  VALUES
    (v_tx_id,'REFERRAL_WELCOME_BONUS:'||v_player.id,'REFERRAL_WELCOME_BONUS',
     1000.00,v_treasury.id,v_player_wallet.id,'COMPLETED',
     jsonb_build_object('playerId',v_player.id,'depositRequestId',v_request.id,
       'registrationBonus',500.00,'firstDepositBonus',500.00),NOW());

  INSERT INTO public.ledger_entries(id,transaction_id,wallet_id,direction,amount,balance_after,description,timestamp)
  VALUES
    ('led-'||gen_random_uuid()::text,v_tx_id,v_treasury.id,'DEBIT',1000.00,v_treasury_after,
     'Referral welcome bonus (registration + first deposit)',NOW()),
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
  v_first_qualifying_request_id TEXT;
BEGIN
  SELECT * INTO v_player FROM public.users WHERE id=p_player_id AND role='PLAYER';
  IF NOT FOUND THEN RAISE EXCEPTION 'PLAYER_NOT_FOUND'; END IF;
  IF v_player.referred_by IS NULL THEN
    RETURN jsonb_build_object('eligible',false,'credited',false,'amount',0);
  END IF;
  -- Retry a previously pending award when the first qualifying deposit has
  -- already been approved (for example, after Treasury funding is restored).
  SELECT id INTO v_first_qualifying_request_id
  FROM public.token_requests
  WHERE requester_id=p_player_id AND status='APPROVED' AND amount>=1000.00
  ORDER BY created_at,id LIMIT 1;
  IF v_first_qualifying_request_id IS NOT NULL THEN
    BEGIN
      PERFORM public.credit_referral_welcome_bonus(v_first_qualifying_request_id);
    EXCEPTION WHEN OTHERS THEN
      -- Keep the bonus visible as pending; a later status refresh retries it.
      NULL;
    END;
  END IF;
  SELECT * INTO v_bonus FROM public.referral_welcome_bonuses WHERE player_user_id=p_player_id;
  RETURN jsonb_build_object('eligible',true,'credited',FOUND,
    'amount',1000.00,'registrationBonus',500.00,'firstDepositBonus',500.00,
    'creditedAt',CASE WHEN FOUND THEN v_bonus.credited_at ELSE NULL END);
END;
$function$;

REVOKE ALL ON FUNCTION public.credit_referral_welcome_bonus(TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.get_referral_welcome_bonus_status(TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.credit_referral_welcome_bonus(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_referral_welcome_bonus_status(TEXT) TO service_role;
