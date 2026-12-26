-- Tier status and Owner-funded weekly tier bonus pool.
-- Successful deposits are sourced only from approved player deposit requests.
-- All wallet mutations and weekly payout idempotency are enforced in PostgreSQL.

CREATE TABLE IF NOT EXISTS public.tier_bonus_distributions (
  id TEXT PRIMARY KEY DEFAULT ('tierbonus-' || gen_random_uuid()::text),
  payout_week DATE NOT NULL,
  player_user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  tier INTEGER NOT NULL CHECK (tier BETWEEN 2 AND 11),
  deposit_total NUMERIC(30,2) NOT NULL CHECK (deposit_total >= 5000),
  bonus_amount NUMERIC(30,2) NOT NULL CHECK (bonus_amount > 0),
  wallet_transaction_id TEXT,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (payout_week, player_user_id)
);
CREATE INDEX IF NOT EXISTS idx_tier_bonus_distributions_player_paid
  ON public.tier_bonus_distributions(player_user_id, paid_at DESC);

-- One Owner-confirmed batch closes the week after every eligible player is paid.
CREATE TABLE IF NOT EXISTS public.tier_bonus_weekly_payouts (
  payout_week DATE PRIMARY KEY,
  players_paid INTEGER NOT NULL CHECK (players_paid > 0),
  total_paid NUMERIC(30,2) NOT NULL CHECK (total_paid > 0),
  confirmed_by TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.tier_bonus_weekly_payouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tier_bonus_weekly_payouts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.tier_bonus_weekly_payouts TO service_role;
ALTER TABLE public.tier_bonus_distributions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tier_bonus_distributions FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.tier_bonus_distributions TO service_role;

INSERT INTO public.wallets(id,user_id,wallet_type,game_id,balance,reserved_balance)
VALUES ('wallet-system-tier-bonus-pool',NULL,'TIER_BONUS_POOL',NULL,0,0)
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.get_player_tier_status(p_player_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  v_total NUMERIC(30,2);
  v_tier INTEGER := 1;
  v_bonus NUMERIC(30,2) := 0;
  v_paid NUMERIC(30,2) := 0;
  v_thresholds NUMERIC[] := ARRAY[0,5000,10000,20000,40000,80000,160000,320000,640000,1280000,2000000];
  v_bonuses NUMERIC[] := ARRAY[0,50,100,200,300,500,750,1000,1500,2000,3000];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id=p_player_id AND role='PLAYER') THEN
    RAISE EXCEPTION 'PLAYER_NOT_FOUND';
  END IF;
  SELECT COALESCE(SUM(amount),0) INTO v_total
    FROM public.token_requests
    WHERE requester_id=p_player_id AND requester_role='PLAYER' AND status='APPROVED';
  FOR i IN 1..11 LOOP
    IF v_total >= v_thresholds[i] THEN
      v_tier := i;
      v_bonus := v_bonuses[i];
    END IF;
  END LOOP;
  SELECT COALESCE(SUM(bonus_amount),0) INTO v_paid
    FROM public.tier_bonus_distributions WHERE player_user_id=p_player_id;
  RETURN jsonb_build_object(
    'playerId',p_player_id,'lifetimeSuccessfulDeposits',v_total,
    'tier',v_tier,'tierLabel',CASE WHEN v_tier=0 THEN 'No Tier' ELSE 'Tier '||v_tier END,
    'nextTierDepositThreshold',CASE WHEN v_tier<11 THEN v_thresholds[v_tier+1] ELSE NULL END,
    'currentTierBonus',v_bonus,'totalWeekendBonusPaid',v_paid
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_tier_bonus_pool_summary()
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  v_pool public.wallets%ROWTYPE;
  v_tiers JSONB;
  v_required NUMERIC(30,2);
  v_players INTEGER;
  v_eligible_players INTEGER;
  v_total_players INTEGER;
  v_payout_completed BOOLEAN := false;
  v_week DATE := date_trunc('week', timezone('Asia/Kolkata',NOW()))::date;
BEGIN
  SELECT * INTO v_pool FROM public.wallets WHERE id='wallet-system-tier-bonus-pool';
  IF NOT FOUND THEN RAISE EXCEPTION 'TIER_BONUS_POOL_NOT_INITIALIZED'; END IF;
  SELECT EXISTS (SELECT 1 FROM public.tier_bonus_weekly_payouts WHERE payout_week=v_week)
    INTO v_payout_completed;
  SELECT COUNT(*)::INTEGER INTO v_total_players FROM public.users WHERE role='PLAYER';
  WITH totals AS (
    SELECT u.id,u.username,COALESCE(SUM(tr.amount),0)::NUMERIC(30,2) AS deposit_total
    FROM public.users u
    LEFT JOIN public.token_requests tr ON tr.requester_id=u.id
      AND tr.requester_role='PLAYER' AND tr.status='APPROVED'
    WHERE u.role='PLAYER'
    GROUP BY u.id,u.username
  ), tiered AS (
    SELECT *, CASE
      WHEN deposit_total>=2000000 THEN 11 WHEN deposit_total>=1280000 THEN 10
      WHEN deposit_total>=640000 THEN 9 WHEN deposit_total>=320000 THEN 8
      WHEN deposit_total>=160000 THEN 7 WHEN deposit_total>=80000 THEN 6
      WHEN deposit_total>=40000 THEN 5 WHEN deposit_total>=20000 THEN 4
      WHEN deposit_total>=10000 THEN 3 WHEN deposit_total>=5000 THEN 2 ELSE 1 END AS tier
    FROM totals
  ), priced AS (
    SELECT *, CASE tier WHEN 2 THEN 50 WHEN 3 THEN 100 WHEN 4 THEN 200
      WHEN 5 THEN 300 WHEN 6 THEN 500 WHEN 7 THEN 750 WHEN 8 THEN 1000
      WHEN 9 THEN 1500 WHEN 10 THEN 2000 WHEN 11 THEN 3000 ELSE 0 END::NUMERIC(30,2) AS bonus
    FROM tiered
    WHERE NOT EXISTS (
      SELECT 1 FROM public.tier_bonus_distributions d
      WHERE d.payout_week=v_week AND d.player_user_id=tiered.id
    )
  )
  SELECT COALESCE(SUM(bonus),0),COALESCE(SUM(player_count) FILTER (WHERE tier>=1),0)::INTEGER,
    COALESCE(SUM(player_count) FILTER (WHERE tier>=2),0)::INTEGER,
    COALESCE(jsonb_agg(jsonb_build_object('tier',tier,'playerCount',player_count,
      'bonusPerPlayer',bonus_per_player,'totalBonus',total_bonus)
      ORDER BY tier) FILTER (WHERE tier>=1),'[]'::jsonb)
  INTO v_required,v_players,v_eligible_players,v_tiers
  FROM (
    SELECT tier,COUNT(*)::INTEGER AS player_count,
      MAX(bonus) AS bonus_per_player,SUM(bonus) AS total_bonus
    FROM priced GROUP BY tier
  ) grouped;
  RETURN jsonb_build_object('poolBalance',v_pool.balance,'totalPlayers',v_total_players,
    'playersAwaitingWeeklyReview',v_players,'eligiblePlayers',v_eligible_players,
    'requiredForNextPayout',v_required,'remainingAfterPayout',v_pool.balance-v_required,
    'canDistribute',v_eligible_players>0 AND v_pool.balance>=v_required AND NOT v_payout_completed
      AND EXTRACT(ISODOW FROM timezone('Asia/Kolkata',NOW()))=7,
    'isPayoutDay',EXTRACT(ISODOW FROM timezone('Asia/Kolkata',NOW()))=7,
    'payoutCompleted',v_payout_completed,'tiers',v_tiers,
    'payoutTimeZone','Asia/Kolkata','payoutWindow','Sunday 00:00–23:59 IST (Owner confirms manually)');
END;
$function$;

CREATE OR REPLACE FUNCTION public.owner_allocate_tier_bonus_pool(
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
    RAISE EXCEPTION 'INVALID_TIER_BONUS_POOL_ALLOCATION';
  END IF;
  SELECT * INTO v_owner FROM public.users WHERE id=p_owner_id AND role='OWNER';
  IF NOT FOUND THEN RAISE EXCEPTION 'OWNER_ONLY'; END IF;
  v_amount:=round(p_amount,2);
  PERFORM pg_advisory_xact_lock(hashtextextended(p_idempotency_key,0));
  SELECT * INTO v_existing FROM public.wallet_transactions WHERE idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_existing.type<>'TIER_BONUS_POOL_ALLOCATION' OR v_existing.amount<>v_amount THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST';
    END IF;
    SELECT * INTO v_pool FROM public.wallets WHERE id='wallet-system-tier-bonus-pool';
    RETURN jsonb_build_object('duplicate',true,'poolBalance',v_pool.balance);
  END IF;
  PERFORM 1 FROM public.wallets
    WHERE id IN ('wallet-system-treasury','wallet-system-tier-bonus-pool') ORDER BY id FOR UPDATE;
  SELECT * INTO v_treasury FROM public.wallets WHERE id='wallet-system-treasury';
  SELECT * INTO v_pool FROM public.wallets WHERE id='wallet-system-tier-bonus-pool';
  IF v_treasury.id IS NULL OR v_pool.id IS NULL THEN RAISE EXCEPTION 'TIER_BONUS_POOL_WALLETS_MISSING'; END IF;
  IF v_treasury.balance<v_amount THEN RAISE EXCEPTION 'INSUFFICIENT_TREASURY_FUNDS'; END IF;
  UPDATE public.wallets SET balance=balance-v_amount,updated_at=NOW()
    WHERE id=v_treasury.id RETURNING * INTO v_treasury;
  UPDATE public.wallets SET balance=balance+v_amount,updated_at=NOW()
    WHERE id=v_pool.id RETURNING * INTO v_pool;
  INSERT INTO public.wallet_transactions
    (id,idempotency_key,type,amount,source_wallet_id,target_wallet_id,status,metadata,created_at)
  VALUES(v_tx_id,p_idempotency_key,'TIER_BONUS_POOL_ALLOCATION',v_amount,
    v_treasury.id,v_pool.id,'COMPLETED',jsonb_build_object('ownerId',p_owner_id),NOW());
  INSERT INTO public.ledger_entries
    (id,transaction_id,wallet_id,direction,amount,balance_after,description,timestamp)
  VALUES
    ('led-'||gen_random_uuid()::text,v_tx_id,v_treasury.id,'DEBIT',v_amount,v_treasury.balance,'Owner funded Tier Bonus Pool',NOW()),
    ('led-'||gen_random_uuid()::text,v_tx_id,v_pool.id,'CREDIT',v_amount,v_pool.balance,'Tier Bonus Pool funding',NOW());
  RETURN jsonb_build_object('duplicate',false,'poolBalance',v_pool.balance,'fundedAmount',v_amount);
END;
$function$;

CREATE OR REPLACE FUNCTION public.owner_confirm_tier_bonus_payout(p_owner_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  v_owner public.users%ROWTYPE;
  v_pool public.wallets%ROWTYPE;
  v_player RECORD;
  v_tier INTEGER;
  v_bonus NUMERIC(30,2);
  v_week DATE := date_trunc('week', timezone('Asia/Kolkata',NOW()))::date;
  v_total NUMERIC(30,2) := 0;
  v_paid INTEGER := 0;
  v_tx_id TEXT;
  v_idempotency_key TEXT;
  v_wallet public.wallets%ROWTYPE;
  v_preview JSONB;
BEGIN
  SELECT * INTO v_owner FROM public.users WHERE id=p_owner_id AND role='OWNER';
  IF NOT FOUND THEN RAISE EXCEPTION 'OWNER_ONLY'; END IF;
  IF EXTRACT(ISODOW FROM timezone('Asia/Kolkata',NOW()))<>7 THEN
    RAISE EXCEPTION 'TIER_BONUS_PAYOUT_SUNDAY_ONLY';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('tier-bonus-payout:'||v_week::text,0));
  SELECT * INTO v_pool FROM public.wallets WHERE id='wallet-system-tier-bonus-pool' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TIER_BONUS_POOL_NOT_INITIALIZED'; END IF;
  IF EXISTS (SELECT 1 FROM public.tier_bonus_weekly_payouts WHERE payout_week=v_week) THEN
    RETURN jsonb_build_object('playersPaid',0,'totalPaid',0,'poolBalance',v_pool.balance,
      'alreadyPaid',true,'payoutWeek',v_week);
  END IF;

  FOR v_player IN
    SELECT u.id,u.username,COALESCE(SUM(tr.amount),0)::NUMERIC(30,2) AS deposit_total
    FROM public.users u
    LEFT JOIN public.token_requests tr ON tr.requester_id=u.id
      AND tr.requester_role='PLAYER' AND tr.status='APPROVED'
    WHERE u.role='PLAYER'
    GROUP BY u.id,u.username ORDER BY u.id
  LOOP
    v_tier := CASE
      WHEN v_player.deposit_total>=2000000 THEN 11 WHEN v_player.deposit_total>=1280000 THEN 10
      WHEN v_player.deposit_total>=640000 THEN 9 WHEN v_player.deposit_total>=320000 THEN 8
      WHEN v_player.deposit_total>=160000 THEN 7 WHEN v_player.deposit_total>=80000 THEN 6
      WHEN v_player.deposit_total>=40000 THEN 5 WHEN v_player.deposit_total>=20000 THEN 4
      WHEN v_player.deposit_total>=10000 THEN 3 WHEN v_player.deposit_total>=5000 THEN 2 ELSE 1 END;
    v_bonus := CASE v_tier WHEN 2 THEN 50 WHEN 3 THEN 100 WHEN 4 THEN 200
      WHEN 5 THEN 300 WHEN 6 THEN 500 WHEN 7 THEN 750 WHEN 8 THEN 1000
      WHEN 9 THEN 1500 WHEN 10 THEN 2000 WHEN 11 THEN 3000 ELSE 0 END;
    IF v_tier<2 OR v_bonus=0 OR EXISTS (
      SELECT 1 FROM public.tier_bonus_distributions
      WHERE payout_week=v_week AND player_user_id=v_player.id
    ) THEN CONTINUE; END IF;
    v_total := v_total+v_bonus;
  END LOOP;
  IF v_total=0 THEN
    RETURN jsonb_build_object('playersPaid',0,'totalPaid',0,'poolBalance',v_pool.balance,'alreadyPaid',true,'payoutWeek',v_week);
  END IF;
  IF v_pool.balance<v_total THEN
    RAISE EXCEPTION 'INSUFFICIENT_TIER_BONUS_POOL: required %, available %',v_total,v_pool.balance;
  END IF;

  FOR v_player IN
    SELECT u.id,u.username,COALESCE(SUM(tr.amount),0)::NUMERIC(30,2) AS deposit_total
    FROM public.users u
    LEFT JOIN public.token_requests tr ON tr.requester_id=u.id
      AND tr.requester_role='PLAYER' AND tr.status='APPROVED'
    WHERE u.role='PLAYER'
    GROUP BY u.id,u.username ORDER BY u.id
  LOOP
    v_tier := CASE
      WHEN v_player.deposit_total>=2000000 THEN 11 WHEN v_player.deposit_total>=1280000 THEN 10
      WHEN v_player.deposit_total>=640000 THEN 9 WHEN v_player.deposit_total>=320000 THEN 8
      WHEN v_player.deposit_total>=160000 THEN 7 WHEN v_player.deposit_total>=80000 THEN 6
      WHEN v_player.deposit_total>=40000 THEN 5 WHEN v_player.deposit_total>=20000 THEN 4
      WHEN v_player.deposit_total>=10000 THEN 3 WHEN v_player.deposit_total>=5000 THEN 2 ELSE 0 END;
    v_bonus := CASE v_tier WHEN 2 THEN 50 WHEN 3 THEN 100 WHEN 4 THEN 200
      WHEN 5 THEN 300 WHEN 6 THEN 500 WHEN 7 THEN 750 WHEN 8 THEN 1000
      WHEN 9 THEN 1500 WHEN 10 THEN 2000 WHEN 11 THEN 3000 ELSE 0 END;
    IF v_tier<2 OR v_bonus=0 THEN CONTINUE; END IF;
    IF EXISTS (SELECT 1 FROM public.tier_bonus_distributions
      WHERE payout_week=v_week AND player_user_id=v_player.id) THEN CONTINUE; END IF;
    SELECT * INTO v_wallet FROM public.wallets WHERE user_id=v_player.id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PLAYER_WALLET_MISSING:%',v_player.id; END IF;
    v_idempotency_key := 'TIER_WEEKEND_BONUS:'||v_week::text||':'||v_player.id;
    v_tx_id := 'tx-'||gen_random_uuid()::text;
    UPDATE public.wallets SET balance=balance+v_bonus,updated_at=NOW()
      WHERE id=v_wallet.id RETURNING * INTO v_wallet;
    UPDATE public.wallets SET balance=balance-v_bonus,updated_at=NOW()
      WHERE id=v_pool.id RETURNING * INTO v_pool;
    INSERT INTO public.wallet_transactions
      (id,idempotency_key,type,amount,source_wallet_id,target_wallet_id,status,metadata,created_at)
    VALUES(v_tx_id,v_idempotency_key,'TIER_WEEKEND_BONUS',v_bonus,
      'wallet-system-tier-bonus-pool',v_wallet.id,'COMPLETED',
      jsonb_build_object('playerId',v_player.id,'tier',v_tier,'payoutWeek',v_week,
        'depositTotal',v_player.deposit_total,'ownerId',p_owner_id),NOW());
    INSERT INTO public.ledger_entries
      (id,transaction_id,wallet_id,direction,amount,balance_after,description,timestamp)
    VALUES
      ('led-'||gen_random_uuid()::text,v_tx_id,'wallet-system-tier-bonus-pool','DEBIT',
       v_bonus,v_pool.balance,'Tier weekend bonus paid to '||v_player.username,NOW()),
      ('led-'||gen_random_uuid()::text,v_tx_id,v_wallet.id,'CREDIT',
       v_bonus,v_wallet.balance,'Weekly Tier '||v_tier||' bonus',NOW());
    INSERT INTO public.tier_bonus_distributions
      (payout_week,player_user_id,tier,deposit_total,bonus_amount,wallet_transaction_id,paid_at)
    VALUES(v_week,v_player.id,v_tier,v_player.deposit_total,v_bonus,v_tx_id,NOW());
    v_paid := v_paid+1;
  END LOOP;
  INSERT INTO public.tier_bonus_weekly_payouts(payout_week,players_paid,total_paid,confirmed_by,confirmed_at)
  VALUES(v_week,v_paid,v_total,p_owner_id,NOW());
  RETURN jsonb_build_object('playersPaid',v_paid,'totalPaid',v_total,
    'poolBalance',v_pool.balance,'alreadyPaid',false,'payoutWeek',v_week);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_player_tier_status(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_tier_bonus_pool_summary() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.owner_allocate_tier_bonus_pool(NUMERIC,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.owner_confirm_tier_bonus_payout(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_player_tier_status(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_tier_bonus_pool_summary() TO service_role;
GRANT EXECUTE ON FUNCTION public.owner_allocate_tier_bonus_pool(NUMERIC,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.owner_confirm_tier_bonus_payout(TEXT) TO service_role;
