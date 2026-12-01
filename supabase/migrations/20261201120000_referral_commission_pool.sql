-- Referral pool funding, settled-bet commission accrual, and Owner-confirmed wallet payout.
-- All monetary mutations remain inside PostgreSQL transactions.
CREATE TABLE IF NOT EXISTS public.referral_commission_accounts (
  referrer_user_id TEXT PRIMARY KEY REFERENCES public.users(id) ON DELETE RESTRICT,
  balance NUMERIC(30,2) NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.referral_commissions (
  id TEXT PRIMARY KEY DEFAULT ('refcom-' || gen_random_uuid()::text),
  source_game TEXT NOT NULL,
  bet_id TEXT NOT NULL,
  referred_user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  referrer_user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  bet_amount NUMERIC(30,2) NOT NULL CHECK (bet_amount > 0),
  commission_amount NUMERIC(30,2) NOT NULL CHECK (commission_amount > 0),
  status TEXT NOT NULL DEFAULT 'WAITING_POOL'
    CHECK (status IN ('WAITING_POOL','READY','PAID')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  funded_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  UNIQUE (source_game, bet_id)
);
CREATE INDEX IF NOT EXISTS idx_referral_commissions_referrer_status_created
  ON public.referral_commissions(referrer_user_id,status,created_at);
CREATE INDEX IF NOT EXISTS idx_referral_commissions_waiting_created
  ON public.referral_commissions(created_at,id) WHERE status='WAITING_POOL';

ALTER TABLE public.referral_commission_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_commissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.referral_commission_accounts, public.referral_commissions FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.referral_commission_accounts, public.referral_commissions TO service_role;

INSERT INTO public.wallets(id,user_id,wallet_type,game_id,balance,reserved_balance)
VALUES ('wallet-system-referral-pool',NULL,'REFERRAL_POOL',NULL,0,0)
ON CONFLICT (id) DO NOTHING;

-- Funds waiting commissions FIFO when the owner tops up the Referral Pool.
CREATE OR REPLACE FUNCTION public.fund_waiting_referral_commissions()
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  v_pool public.wallets%ROWTYPE;
  v_commission public.referral_commissions%ROWTYPE;
  v_account_balance NUMERIC(30,2);
  v_count INTEGER := 0;
  v_tx_id TEXT;
BEGIN
  SELECT * INTO v_pool FROM public.wallets
    WHERE id='wallet-system-referral-pool' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REFERRAL_POOL_NOT_INITIALIZED'; END IF;

  FOR v_commission IN
    SELECT * FROM public.referral_commissions
    WHERE status='WAITING_POOL'
    ORDER BY created_at,id
    FOR UPDATE
  LOOP
    IF v_pool.balance < v_commission.commission_amount THEN
      EXIT;
    END IF;
    UPDATE public.wallets
      SET balance=balance-v_commission.commission_amount,
          reserved_balance=reserved_balance+v_commission.commission_amount,updated_at=NOW()
      WHERE id=v_pool.id RETURNING * INTO v_pool;
    INSERT INTO public.referral_commission_accounts(referrer_user_id,balance,updated_at)
      VALUES(v_commission.referrer_user_id,v_commission.commission_amount,NOW())
      ON CONFLICT(referrer_user_id) DO UPDATE
        SET balance=public.referral_commission_accounts.balance+EXCLUDED.balance,updated_at=NOW()
      RETURNING balance INTO v_account_balance;
    UPDATE public.referral_commissions SET status='READY',funded_at=NOW()
      WHERE id=v_commission.id;
    v_tx_id := 'tx-' || gen_random_uuid()::text;
    INSERT INTO public.wallet_transactions
      (id,idempotency_key,type,amount,source_wallet_id,target_wallet_id,status,metadata,created_at)
    VALUES
      (v_tx_id,'REFERRAL_COMMISSION:'||v_commission.source_game||':'||v_commission.bet_id,
       'REFERRAL_COMMISSION',v_commission.commission_amount,v_pool.id,NULL,'COMPLETED',
       jsonb_build_object('commissionId',v_commission.id,'betId',v_commission.bet_id,
         'game',v_commission.source_game,'referrerUserId',v_commission.referrer_user_id,
         'referredUserId',v_commission.referred_user_id,'accountBalanceAfter',v_account_balance),NOW());
    INSERT INTO public.ledger_entries
      (id,transaction_id,wallet_id,direction,amount,balance_after,description,timestamp)
    VALUES
      ('led-'||gen_random_uuid()::text,v_tx_id,v_pool.id,'DEBIT',
       v_commission.commission_amount,v_pool.balance,
       'Referral commission funded from Referral Pool',NOW());
    v_count := v_count+1;
  END LOOP;
  RETURN v_count;
END;
$function$;

-- Called by both durable settlement paths. The unique game+bet key makes retries safe.
CREATE OR REPLACE FUNCTION public.accrue_referral_commission(
  p_source_game TEXT,p_bet_id TEXT,p_user_id TEXT,p_bet_amount NUMERIC
) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  v_referrer_id TEXT;
  v_amount NUMERIC(30,2);
  v_inserted_id TEXT;
BEGIN
  IF p_source_game IS NULL OR p_bet_id IS NULL OR p_user_id IS NULL
     OR p_bet_amount IS NULL OR p_bet_amount<=0 THEN
    RETURN FALSE;
  END IF;
  SELECT referred_by INTO v_referrer_id FROM public.users
    WHERE id=p_user_id AND role='PLAYER';
  IF v_referrer_id IS NULL OR v_referrer_id=p_user_id THEN RETURN FALSE; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id=v_referrer_id AND role='PLAYER') THEN
    RETURN FALSE;
  END IF;
  v_amount := round(p_bet_amount*0.02,2);
  IF v_amount<=0 THEN RETURN FALSE; END IF;

  INSERT INTO public.referral_commissions
    (source_game,bet_id,referred_user_id,referrer_user_id,bet_amount,commission_amount,status)
  VALUES (p_source_game,p_bet_id,p_user_id,v_referrer_id,p_bet_amount,v_amount,'WAITING_POOL')
  ON CONFLICT(source_game,bet_id) DO NOTHING
  RETURNING id INTO v_inserted_id;
  IF v_inserted_id IS NULL THEN RETURN FALSE; END IF;

  PERFORM public.fund_waiting_referral_commissions();
  RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.capture_game_settlement_referral_commission()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_bet public.game_bets%ROWTYPE;
BEGIN
  IF NEW.outcome NOT IN ('WON','LOST') THEN RETURN NEW; END IF;
  SELECT * INTO v_bet FROM public.game_bets WHERE id=NEW.game_bet_id;
  IF NOT FOUND OR v_bet.status NOT IN ('WON','LOST') THEN RETURN NEW; END IF;
  PERFORM public.accrue_referral_commission(v_bet.game_id,v_bet.id,v_bet.user_id,v_bet.amount);
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_game_settlement_referral_commission ON public.game_settlements;
CREATE TRIGGER trg_game_settlement_referral_commission
AFTER INSERT ON public.game_settlements
FOR EACH ROW EXECUTE FUNCTION public.capture_game_settlement_referral_commission();

CREATE OR REPLACE FUNCTION public.capture_aviator_settlement_referral_commission()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
BEGIN
  IF OLD.status='PENDING' AND NEW.status IN ('WON','LOST') THEN
    PERFORM public.accrue_referral_commission('aviator',NEW.id,NEW.user_id,NEW.bet_amount);
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_aviator_settlement_referral_commission ON public.aviator_bets;
CREATE TRIGGER trg_aviator_settlement_referral_commission
AFTER UPDATE OF status ON public.aviator_bets
FOR EACH ROW EXECUTE FUNCTION public.capture_aviator_settlement_referral_commission();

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
  RETURN jsonb_build_object('duplicate',false,'transaction',to_jsonb(v_existing),'poolBalance',
    (SELECT balance FROM public.wallets WHERE id='wallet-system-referral-pool'));
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_referral_pool_summary()
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_pool public.wallets%ROWTYPE;
BEGIN
  SELECT * INTO v_pool FROM public.wallets WHERE id='wallet-system-referral-pool';
  IF NOT FOUND THEN RAISE EXCEPTION 'REFERRAL_POOL_NOT_INITIALIZED'; END IF;
  RETURN jsonb_build_object(
    'poolBalance',v_pool.balance,
    'reservedBalance',v_pool.reserved_balance,
    'waitingCommissionTotal',COALESCE((SELECT sum(commission_amount) FROM public.referral_commissions WHERE status='WAITING_POOL'),0),
    'fundedCommissionTotal',COALESCE((SELECT sum(commission_amount) FROM public.referral_commissions WHERE status='READY'),0),
    'paidCommissionTotal',COALESCE((SELECT sum(commission_amount) FROM public.referral_commissions WHERE status='PAID'),0),
    'eligiblePlayers',COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'playerId',u.id,
        'username',u.username,
        'commissionBalance',a.balance,
        'readyCommissionCount',(
          SELECT count(*) FROM public.referral_commissions c
          WHERE c.referrer_user_id=a.referrer_user_id AND c.status='READY'
        )
      ) ORDER BY u.username,u.id)
      FROM public.referral_commission_accounts a
      JOIN public.users u ON u.id=a.referrer_user_id AND u.role='PLAYER'
      WHERE a.balance>0
    ),'[]'::jsonb)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_player_referral_commission_stats(p_user_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id=p_user_id AND role='PLAYER') THEN
    RAISE EXCEPTION 'PLAYER_ONLY';
  END IF;
  RETURN jsonb_build_object(
    'commissionBalance',COALESCE((SELECT balance FROM public.referral_commission_accounts WHERE referrer_user_id=p_user_id),0),
    'waitingPoolTotal',COALESCE((SELECT sum(commission_amount) FROM public.referral_commissions WHERE referrer_user_id=p_user_id AND status='WAITING_POOL'),0),
    'totalEarned',COALESCE((SELECT sum(commission_amount) FROM public.referral_commissions WHERE referrer_user_id=p_user_id AND status IN ('READY','PAID')),0),
    'totalPaid',COALESCE((SELECT sum(commission_amount) FROM public.referral_commissions WHERE referrer_user_id=p_user_id AND status='PAID'),0)
  );
END;
$function$;

-- Move each player's funded commission balance into their main wallet only after explicit Owner confirmation.
CREATE OR REPLACE FUNCTION public.transfer_referral_commissions_to_main_wallet()
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  v_account public.referral_commission_accounts%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
  v_pool public.wallets%ROWTYPE;
  v_tx_id TEXT;
  v_amount NUMERIC(30,2);
  v_count INTEGER:=0;
BEGIN
  -- Lock player wallets first, in deterministic order, matching game settlement's
  -- player-wallet -> Referral-Pool lock order and avoiding payout deadlocks.
  PERFORM 1
    FROM public.wallets w
    JOIN public.referral_commission_accounts a ON a.referrer_user_id=w.user_id
    WHERE w.wallet_type='PLAYER' AND a.balance>0
    ORDER BY w.id
    FOR UPDATE OF w;

  SELECT * INTO v_pool FROM public.wallets
    WHERE id='wallet-system-referral-pool' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REFERRAL_POOL_NOT_INITIALIZED'; END IF;

  FOR v_account IN
    SELECT * FROM public.referral_commission_accounts WHERE balance>0
    ORDER BY referrer_user_id FOR UPDATE
  LOOP
    SELECT * INTO v_wallet FROM public.wallets
      WHERE user_id=v_account.referrer_user_id AND wallet_type='PLAYER';
    IF NOT FOUND THEN CONTINUE; END IF;
    v_amount:=v_account.balance;
    IF v_pool.reserved_balance<v_amount THEN
      RAISE EXCEPTION 'REFERRAL_POOL_RESERVED_BALANCE_MISMATCH';
    END IF;

    UPDATE public.wallets SET reserved_balance=reserved_balance-v_amount,updated_at=NOW()
      WHERE id=v_pool.id RETURNING * INTO v_pool;
    UPDATE public.wallets SET balance=balance+v_amount,updated_at=NOW()
      WHERE id=v_wallet.id RETURNING * INTO v_wallet;
    UPDATE public.referral_commission_accounts SET balance=0,updated_at=NOW()
      WHERE referrer_user_id=v_account.referrer_user_id;
    UPDATE public.referral_commissions SET status='PAID',paid_at=NOW()
      WHERE referrer_user_id=v_account.referrer_user_id AND status='READY';

    v_tx_id:='tx-'||gen_random_uuid()::text;
    INSERT INTO public.wallet_transactions
      (id,idempotency_key,type,amount,source_wallet_id,target_wallet_id,status,metadata,created_at)
    VALUES(v_tx_id,'REFERRAL_PAYOUT:'||v_account.referrer_user_id||':'||gen_random_uuid()::text,
      'REFERRAL_COMMISSION_PAYOUT',v_amount,v_pool.id,v_wallet.id,'COMPLETED',
      jsonb_build_object('referrerUserId',v_account.referrer_user_id,
        'commissionBalanceBefore',v_amount,'poolReservedAfter',v_pool.reserved_balance),NOW());
    INSERT INTO public.ledger_entries
      (id,transaction_id,wallet_id,direction,amount,balance_after,description,timestamp)
    VALUES
      ('led-'||gen_random_uuid()::text,v_tx_id,v_pool.id,'DEBIT',v_amount,
        v_pool.balance,'Referral Pool reserved commission payout',NOW()),
      ('led-'||gen_random_uuid()::text,v_tx_id,v_wallet.id,'CREDIT',v_amount,
        v_wallet.balance,'Owner-confirmed referral commission transfer to main wallet',NOW());
    v_count:=v_count+1;
  END LOOP;
  RETURN v_count;
END;
$function$;

-- Payouts are manual: only an authenticated Owner confirmation moves funds.
CREATE OR REPLACE FUNCTION public.owner_confirm_referral_payout(p_owner_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  v_count INTEGER;
  v_started_at TIMESTAMPTZ := transaction_timestamp();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id=p_owner_id AND role='OWNER') THEN
    RAISE EXCEPTION 'OWNER_ONLY';
  END IF;
  v_count := public.transfer_referral_commissions_to_main_wallet();
  RETURN jsonb_build_object('playersPaid',v_count,
    'totalPaid',COALESCE((SELECT sum(amount) FROM public.wallet_transactions
      WHERE type='REFERRAL_COMMISSION_PAYOUT'
      AND created_at >= v_started_at),0),
    'poolBalance',(SELECT balance FROM public.wallets WHERE id='wallet-system-referral-pool'),
    'reservedBalance',(SELECT reserved_balance FROM public.wallets WHERE id='wallet-system-referral-pool'));
END;
$function$;

REVOKE ALL ON FUNCTION public.fund_waiting_referral_commissions() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.accrue_referral_commission(TEXT,TEXT,TEXT,NUMERIC) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.capture_game_settlement_referral_commission() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.capture_aviator_settlement_referral_commission() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.owner_allocate_referral_pool(NUMERIC,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.get_referral_pool_summary() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.get_player_referral_commission_stats(TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.transfer_referral_commissions_to_main_wallet() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.owner_confirm_referral_payout(TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.owner_allocate_referral_pool(NUMERIC,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_referral_pool_summary() TO service_role;
GRANT EXECUTE ON FUNCTION public.get_player_referral_commission_stats(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.owner_confirm_referral_payout(TEXT) TO service_role;
