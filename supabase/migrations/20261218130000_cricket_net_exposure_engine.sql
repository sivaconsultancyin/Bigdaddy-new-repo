-- Portfolio-level cricket Back/Lay exposure reservation and net settlement.
-- The existing Main Wallet and shared escrow remain the only player wallet path.
-- Pause match/market bet writes while existing escrow is reconciled and exposure rows are seeded.
LOCK TABLE public.cricket_matches IN EXCLUSIVE MODE;
LOCK TABLE public.cricket_betting_markets IN EXCLUSIVE MODE;
LOCK TABLE public.cricket_virtual_bets IN EXCLUSIVE MODE;

CREATE TABLE IF NOT EXISTS public.cricket_bet_exposure (
  user_id TEXT NOT NULL,
  match_id TEXT NOT NULL,
  market_type TEXT NOT NULL CHECK (market_type IN (
    'MATCH_ODDS','BOOKMAKER','TOSS',
    'FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS'
  )),
  reserved_amount NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (reserved_amount >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, match_id, market_type)
);

-- Reconcile and immediately net all currently-open Cricket portfolios.
-- The migration holds match/market/bet table locks above, so the snapshot is stable.
DO $reconcile$
DECLARE
  v_required NUMERIC(18,2);
  v_escrow public.wallets%ROWTYPE;
  v_treasury public.wallets%ROWTYPE;
  v_player public.wallets%ROWTYPE;
  v_shortfall NUMERIC(18,2);
  v_locked NUMERIC(18,2);
  v_pl_a NUMERIC(18,2);
  v_pl_b NUMERIC(18,2);
  v_target NUMERIC(18,2);
  v_release NUMERIC(18,2);
  v_group RECORD;
  v_lock_key TEXT;
  v_key_hash TEXT;
  v_transfer JSONB;
  v_now TIMESTAMPTZ:=NOW();
BEGIN
  IF EXISTS (SELECT 1 FROM public.game_bets
              WHERE status NOT IN ('WON','LOST','CANCELLED','REFUNDED','VOID','SETTLED'))
     OR EXISTS (SELECT 1 FROM public.aviator_bets
                 WHERE status NOT IN ('WON','LOST','CANCELLED','REFUNDED','VOID','SETTLED'))
     OR EXISTS (SELECT 1 FROM public.withdrawal_requests
                 WHERE status='PENDING' OR (status='APPROVED' AND transaction_id IS NULL)) THEN
    RAISE EXCEPTION 'CRICKET_ESCROW_RECONCILIATION_BLOCKED_BY_OTHER_OPEN_OBLIGATIONS';
  END IF;

  SELECT * INTO v_escrow FROM public.wallets
   WHERE id='wallet-system-escrow' AND wallet_type='ESCROW';
  IF NOT FOUND THEN RAISE EXCEPTION 'BET_ESCROW_WALLET_NOT_FOUND'; END IF;
  SELECT * INTO v_treasury FROM public.wallets
   WHERE id='wallet-system-treasury' AND wallet_type='TREASURY';
  IF NOT FOUND THEN RAISE EXCEPTION 'TREASURY_WALLET_NOT_FOUND'; END IF;

  -- Acquire transfer idempotency locks first, then every participating wallet
  -- in deterministic ID order. execute_wallet_transfer reuses these locks.
  FOR v_lock_key IN
    SELECT 'CRICKET_ESCROW_RECONCILE_20261218130000'
    UNION ALL
    SELECT 'CRICKET_NET_REBASE_RELEASE_'||md5(user_id||':'||match_id||':'||market_type)
      FROM public.cricket_virtual_bets
     WHERE status='OPEN'
     GROUP BY user_id,match_id,market_type
    ORDER BY 1
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(v_lock_key,0));
  END LOOP;

  PERFORM 1 FROM public.wallets w
   WHERE w.id IN (v_escrow.id,v_treasury.id)
      OR (w.wallet_type='PLAYER' AND w.user_id IN (
        SELECT DISTINCT b.user_id FROM public.cricket_virtual_bets b WHERE b.status='OPEN'
      ))
   ORDER BY w.id FOR UPDATE;

  SELECT * INTO v_escrow FROM public.wallets WHERE id='wallet-system-escrow';
  SELECT * INTO v_treasury FROM public.wallets WHERE id='wallet-system-treasury';
  SELECT round(COALESCE(SUM(CASE WHEN bet_side='BACK' THEN stake ELSE liability END),0),2)
    INTO v_required FROM public.cricket_virtual_bets WHERE status='OPEN';

  v_shortfall:=round(GREATEST(0,v_required-v_escrow.balance),2);
  IF v_shortfall>0 THEN
    v_transfer:=public.execute_wallet_transfer(
      'cricket-escrow-reconcile-20261218130000',
      'CRICKET_ESCROW_RECONCILE_20261218130000',
      'BET_ESCROW_RECONCILIATION',
      v_shortfall,v_treasury.id,v_escrow.id,
      jsonb_build_object('purpose','cover_existing_open_cricket_bets_before_net_exposure',
        'required_cricket_reserve',v_required,'previous_escrow_balance',v_escrow.balance,
        'shortfall',v_shortfall),
      v_now,
      'led-cricket-escrow-reconcile-debit-20261218130000',
      'Treasury funding for existing Cricket open-bet escrow shortfall',
      'led-cricket-escrow-reconcile-credit-20261218130000',
      'Cricket open-bet escrow reconciliation'
    );
  END IF;

  FOR v_group IN
    SELECT user_id,match_id,market_type FROM public.cricket_virtual_bets
     WHERE status='OPEN' GROUP BY user_id,match_id,market_type
     ORDER BY user_id,match_id,market_type
  LOOP
    SELECT
      round(COALESCE(SUM(CASE WHEN bet_side='BACK' THEN stake ELSE liability END),0),2),
      round(COALESCE(SUM(CASE
        WHEN bet_side='BACK' THEN CASE WHEN selection='A' THEN round(stake*(odds-1),2) ELSE -stake END
        ELSE CASE WHEN selection='A' THEN -liability ELSE stake END END),0),2),
      round(COALESCE(SUM(CASE
        WHEN bet_side='BACK' THEN CASE WHEN selection='B' THEN round(stake*(odds-1),2) ELSE -stake END
        ELSE CASE WHEN selection='B' THEN -liability ELSE stake END END),0),2)
      INTO v_locked,v_pl_a,v_pl_b
      FROM public.cricket_virtual_bets
     WHERE user_id=v_group.user_id AND match_id=v_group.match_id
       AND market_type=v_group.market_type AND status='OPEN';

    v_target:=GREATEST(0,round(-LEAST(v_pl_a,v_pl_b),2));
    IF v_target>v_locked THEN
      RAISE EXCEPTION 'CRICKET_LEGACY_PORTFOLIO_RESERVE_MISMATCH: required %, individually locked %',v_target,v_locked;
    END IF;
    v_release:=round(v_locked-v_target,2);
    v_key_hash:=md5(v_group.user_id||':'||v_group.match_id||':'||v_group.market_type);

    IF v_release>0 THEN
      SELECT * INTO v_player FROM public.wallets
       WHERE user_id=v_group.user_id AND wallet_type='PLAYER';
      IF NOT FOUND THEN RAISE EXCEPTION 'MAIN_WALLET_NOT_FOUND'; END IF;
      v_transfer:=public.execute_wallet_transfer(
        'cricket-net-rebase-release-'||v_key_hash,
        'CRICKET_NET_REBASE_RELEASE_'||v_key_hash,
        'BET_ESCROW_REFUND',
        v_release,v_escrow.id,v_player.id,
        jsonb_build_object('purpose','release_legacy_over_reservation',
          'cricket_match_id',v_group.match_id,'market_type',v_group.market_type,
          'user_id',v_group.user_id,'previous_individual_locks',v_locked,
          'new_net_exposure',v_target,'released_amount',v_release),
        v_now,
        'led-cricket-net-rebase-debit-'||v_key_hash,
        'Legacy Cricket excess reserve released from escrow',
        'led-cricket-net-rebase-credit-'||v_key_hash,
        'Legacy Cricket excess reserve returned to Main Wallet'
      );
    END IF;

    INSERT INTO public.cricket_bet_exposure(user_id,match_id,market_type,reserved_amount,updated_at)
    VALUES(v_group.user_id,v_group.match_id,v_group.market_type,v_target,v_now)
    ON CONFLICT(user_id,match_id,market_type)
    DO UPDATE SET reserved_amount=EXCLUDED.reserved_amount,updated_at=EXCLUDED.updated_at;
  END LOOP;
END $reconcile$;

CREATE INDEX IF NOT EXISTS idx_cricket_bet_exposure_match_market
  ON public.cricket_bet_exposure(match_id, market_type);
ALTER TABLE public.cricket_bet_exposure ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cricket_bet_exposure FROM PUBLIC,anon,authenticated;
GRANT ALL ON TABLE public.cricket_bet_exposure TO service_role;

CREATE OR REPLACE FUNCTION public.cricket_place_virtual_token_bet(
  p_match_id TEXT,p_user_id TEXT,p_selection TEXT,p_side TEXT,p_stake NUMERIC,p_idempotency_key TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_match public.cricket_matches%ROWTYPE;
  v_market public.cricket_betting_markets%ROWTYPE;
  v_player public.wallets%ROWTYPE;
  v_escrow public.wallets%ROWTYPE;
  v_existing public.cricket_virtual_bets%ROWTYPE;
  v_bet public.cricket_virtual_bets%ROWTYPE;
  v_exposure public.cricket_bet_exposure%ROWTYPE;
  v_market_type TEXT:=COALESCE(NULLIF(current_setting('app.cricket_market_type',TRUE),''),'MATCH_ODDS');
  v_odds NUMERIC(10,2);
  v_liability NUMERIC(18,2);
  v_potential NUMERIC(18,2);
  v_old_reserve NUMERIC(18,2):=0;
  v_new_reserve NUMERIC(18,2):=0;
  v_delta NUMERIC(18,2):=0;
  v_pl_a NUMERIC(18,2):=0;
  v_pl_b NUMERIC(18,2):=0;
  v_bet_id UUID:=gen_random_uuid();
  v_now TIMESTAMPTZ:=NOW();
  v_transfer JSONB;
BEGIN
  IF v_market_type NOT IN ('MATCH_ODDS','BOOKMAKER','TOSS','FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS')
     OR p_selection NOT IN ('A','B') OR p_side NOT IN ('BACK','LAY')
     OR p_stake IS NULL OR p_stake<=0 OR p_stake<>round(p_stake,2)
     OR p_stake>100000 OR COALESCE(length(btrim(p_idempotency_key)),0)<8
     OR length(p_idempotency_key)>180 OR COALESCE(btrim(p_user_id),'')='' THEN
    RAISE EXCEPTION 'INVALID_CRICKET_BET';
  END IF;
  IF v_market_type LIKE 'FANCY_%' AND p_side<>'BACK' THEN
    RAISE EXCEPTION 'INVALID_CRICKET_FANCY_SELECTION';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('CRICKET_BET:'||p_idempotency_key,0));
  SELECT * INTO v_existing FROM public.cricket_virtual_bets WHERE idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_existing.user_id IS DISTINCT FROM p_user_id OR v_existing.match_id IS DISTINCT FROM p_match_id
       OR v_existing.selection IS DISTINCT FROM p_selection OR v_existing.bet_side IS DISTINCT FROM p_side
       OR v_existing.stake IS DISTINCT FROM p_stake OR v_existing.market_type IS DISTINCT FROM v_market_type THEN
      RAISE EXCEPTION 'CRICKET_IDEMPOTENCY_KEY_REUSED';
    END IF;
    SELECT * INTO v_player FROM public.wallets WHERE user_id=p_user_id AND wallet_type='PLAYER';
    RETURN jsonb_build_object('bet',to_jsonb(v_existing),'balance',v_player.balance,'duplicate',true);
  END IF;

  -- Serializes all bets for this match before portfolio calculation.
  SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
  IF v_match.status NOT IN ('SCHEDULED','LIVE','INNINGS_BREAK') THEN
    RAISE EXCEPTION 'CRICKET_BETTING_MATCH_NOT_OPEN';
  END IF;
  SELECT * INTO v_market FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE;
  IF NOT FOUND OR NOT v_market.betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;

  v_odds:=CASE
    WHEN p_selection='A' AND p_side='BACK' THEN v_market.back_odds_a
    WHEN p_selection='A' AND p_side='LAY' THEN v_market.lay_odds_a
    WHEN p_selection='B' AND p_side='BACK' THEN v_market.back_odds_b
    ELSE v_market.lay_odds_b END;
  IF v_odds IS NULL OR v_odds<1.01 OR v_odds>1000 THEN
    RAISE EXCEPTION 'CRICKET_MARKET_ODDS_UNAVAILABLE';
  END IF;
  v_liability:=CASE WHEN p_side='BACK' THEN p_stake ELSE round(p_stake*(v_odds-1),2) END;
  v_potential:=CASE WHEN p_side='BACK' THEN round(p_stake*v_odds,2) ELSE round(v_liability+p_stake,2) END;
  IF v_liability>100000 THEN RAISE EXCEPTION 'CRICKET_BET_LOCK_LIMIT_EXCEEDED'; END IF;

  INSERT INTO public.cricket_bet_exposure(user_id,match_id,market_type,reserved_amount)
  VALUES(p_user_id,p_match_id,v_market_type,0)
  ON CONFLICT(user_id,match_id,market_type) DO NOTHING;
  SELECT * INTO v_exposure FROM public.cricket_bet_exposure
   WHERE user_id=p_user_id AND match_id=p_match_id AND market_type=v_market_type FOR UPDATE;
  v_old_reserve:=v_exposure.reserved_amount;

  -- P/L if Team A wins and if Team B wins, including the proposed bet.
  SELECT
    COALESCE(SUM(CASE
      WHEN bet_side='BACK' THEN CASE WHEN selection='A' THEN round(stake*(odds-1),2) ELSE -stake END
      ELSE CASE WHEN selection='A' THEN -liability ELSE stake END END),0),
    COALESCE(SUM(CASE
      WHEN bet_side='BACK' THEN CASE WHEN selection='B' THEN round(stake*(odds-1),2) ELSE -stake END
      ELSE CASE WHEN selection='B' THEN -liability ELSE stake END END),0)
  INTO v_pl_a,v_pl_b
  FROM public.cricket_virtual_bets
  WHERE user_id=p_user_id AND match_id=p_match_id AND market_type=v_market_type AND status='OPEN';

  IF p_side='BACK' THEN
    v_pl_a:=v_pl_a+CASE WHEN p_selection='A' THEN round(p_stake*(v_odds-1),2) ELSE -p_stake END;
    v_pl_b:=v_pl_b+CASE WHEN p_selection='B' THEN round(p_stake*(v_odds-1),2) ELSE -p_stake END;
  ELSE
    v_pl_a:=v_pl_a+CASE WHEN p_selection='A' THEN -v_liability ELSE p_stake END;
    v_pl_b:=v_pl_b+CASE WHEN p_selection='B' THEN -v_liability ELSE p_stake END;
  END IF;
  v_new_reserve:=GREATEST(0,round(-LEAST(v_pl_a,v_pl_b),2));
  v_delta:=round(v_new_reserve-v_old_reserve,2);

  SELECT * INTO v_escrow FROM public.wallets
   WHERE id='wallet-system-escrow' AND wallet_type='ESCROW';
  IF NOT FOUND THEN RAISE EXCEPTION 'BET_ESCROW_WALLET_NOT_FOUND'; END IF;
  SELECT * INTO v_player FROM public.wallets
   WHERE user_id=p_user_id AND wallet_type='PLAYER';
  IF NOT FOUND THEN RAISE EXCEPTION 'MAIN_WALLET_NOT_FOUND'; END IF;

  -- execute_wallet_transfer takes both wallet locks in deterministic ID order.
  IF v_delta>0 THEN
    v_transfer:=public.execute_wallet_transfer(
      'cricket-net-lock-'||v_bet_id::text,'CRICKET_NET_LOCK_'||v_bet_id::text,'BET_ESCROW_LOCK',
      v_delta,v_player.id,v_escrow.id,
      jsonb_build_object('cricket_match_id',p_match_id,'cricket_user_id',p_user_id,'market_type',v_market_type,
        'previous_reserve',v_old_reserve,'new_reserve',v_new_reserve,'bet_id',v_bet_id),
      v_now,'led-cricket-net-debit-'||v_bet_id::text,'Cricket net exposure reserve from Main Wallet',
      'led-cricket-net-credit-'||v_bet_id::text,'Cricket net exposure reserve to shared escrow'
    );
  ELSIF v_delta<0 THEN
    v_transfer:=public.execute_wallet_transfer(
      'cricket-net-release-'||v_bet_id::text,'CRICKET_NET_RELEASE_'||v_bet_id::text,'BET_ESCROW_REFUND',
      abs(v_delta),v_escrow.id,v_player.id,
      jsonb_build_object('cricket_match_id',p_match_id,'cricket_user_id',p_user_id,'market_type',v_market_type,
        'previous_reserve',v_old_reserve,'new_reserve',v_new_reserve,'bet_id',v_bet_id),
      v_now,'led-cricket-net-release-debit-'||v_bet_id::text,'Cricket reduced net exposure from shared escrow',
      'led-cricket-net-release-credit-'||v_bet_id::text,'Cricket reduced net exposure to Main Wallet'
    );
  END IF;

  PERFORM set_config('app.cricket_net_exposure','enabled',TRUE);
  PERFORM set_config('app.cricket_market_type',v_market_type,TRUE);
  INSERT INTO public.cricket_virtual_bets(
    id,match_id,user_id,selection,bet_side,market_type,odds,stake,liability,potential_return,
    status,idempotency_key,created_at
  ) VALUES(
    v_bet_id,p_match_id,p_user_id,p_selection,p_side,v_market_type,v_odds,p_stake,v_liability,
    v_potential,'OPEN',p_idempotency_key,v_now
  ) RETURNING * INTO v_bet;

  UPDATE public.cricket_bet_exposure SET reserved_amount=v_new_reserve,updated_at=v_now
   WHERE user_id=p_user_id AND match_id=p_match_id AND market_type=v_market_type;
  SELECT * INTO v_player FROM public.wallets WHERE id=v_player.id;
  RETURN jsonb_build_object('bet',to_jsonb(v_bet),'balance',v_player.balance,'duplicate',false,
    'exposure',jsonb_build_object('previousReserve',v_old_reserve,'reservedAmount',v_new_reserve,
      'netIfA',v_pl_a,'netIfB',v_pl_b));
END $$;

-- Reject any in-flight legacy placement function that resumes after this
-- migration commits. Only the new portfolio-aware RPC sets these transaction-local flags.
CREATE OR REPLACE FUNCTION public.cricket_require_net_exposure_engine()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path=public,pg_temp AS $trigger$
DECLARE
  v_market_type TEXT:=NULLIF(current_setting('app.cricket_market_type',TRUE),'');
BEGIN
  IF current_setting('app.cricket_net_exposure',TRUE) IS DISTINCT FROM 'enabled'
     OR NEW.market_type IS DISTINCT FROM v_market_type THEN
    RAISE EXCEPTION 'CRICKET_NET_EXPOSURE_ENGINE_REQUIRED';
  END IF;
  RETURN NEW;
END $trigger$;
DROP TRIGGER IF EXISTS cricket_require_net_exposure_engine ON public.cricket_virtual_bets;
CREATE TRIGGER cricket_require_net_exposure_engine
BEFORE INSERT ON public.cricket_virtual_bets
FOR EACH ROW EXECUTE FUNCTION public.cricket_require_net_exposure_engine();
REVOKE ALL ON FUNCTION public.cricket_require_net_exposure_engine() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_require_net_exposure_engine() TO service_role;

-- Prevent a legacy in-flight per-bet settlement from transferring funds and
-- then marking bets terminal after this migration commits.
CREATE OR REPLACE FUNCTION public.cricket_require_net_exposure_settlement()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path=public,pg_temp AS $settlement$
BEGIN
  IF OLD.status='OPEN' AND NEW.status IN ('WON','LOST','REFUNDED')
     AND current_setting('app.cricket_net_settlement',TRUE) IS DISTINCT FROM 'enabled' THEN
    RAISE EXCEPTION 'CRICKET_NET_EXPOSURE_SETTLEMENT_REQUIRED';
  END IF;
  RETURN NEW;
END $settlement$;
DROP TRIGGER IF EXISTS cricket_require_net_exposure_settlement ON public.cricket_virtual_bets;
CREATE TRIGGER cricket_require_net_exposure_settlement
BEFORE UPDATE OF status ON public.cricket_virtual_bets
FOR EACH ROW EXECUTE FUNCTION public.cricket_require_net_exposure_settlement();
REVOKE ALL ON FUNCTION public.cricket_require_net_exposure_settlement() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_require_net_exposure_settlement() TO service_role;

-- Market-aware adapter: map the chosen market's odds into the legacy placement
-- RPC only inside this transaction, then restore the shared odds columns.
CREATE OR REPLACE FUNCTION public.cricket_place_virtual_token_bet(
 p_match_id TEXT,p_user_id TEXT,p_selection TEXT,p_side TEXT,p_stake NUMERIC,p_idempotency_key TEXT,p_market_type TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 m public.cricket_betting_markets%ROWTYPE;
 v_match public.cricket_matches%ROWTYPE;
 r JSONB;
 v_prefix TEXT;
 v_yes_odds NUMERIC;
 v_no_odds NUMERIC;
 v_overs INTEGER;
 v_legal_count INTEGER;
BEGIN
 IF p_market_type NOT IN ('MATCH_ODDS','BOOKMAKER','TOSS','FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS') THEN
  RAISE EXCEPTION 'INVALID_CRICKET_MARKET_TYPE';
 END IF;
 IF COALESCE(length(btrim(p_idempotency_key)),0)<8 OR length(p_idempotency_key)>180 THEN
  RAISE EXCEPTION 'INVALID_CRICKET_BET';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('CRICKET_BET:'||p_idempotency_key,0));
 SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
 SELECT * INTO m FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;

 IF p_market_type LIKE 'FANCY_%' THEN
  IF p_selection NOT IN ('A','B') OR p_side<>'BACK' THEN RAISE EXCEPTION 'INVALID_CRICKET_FANCY_SELECTION'; END IF;
  SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND OR v_match.status IN ('COMPLETED','ABANDONED') THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
  v_prefix:=CASE p_market_type WHEN 'FANCY_6_OVERS' THEN 'fancy_6_' WHEN 'FANCY_10_OVERS' THEN 'fancy_10_' WHEN 'FANCY_15_OVERS' THEN 'fancy_15_' ELSE 'fancy_20_' END;
  IF NOT (to_jsonb(m)->>(v_prefix||'betting_open'))::BOOLEAN OR v_match.current_innings>m.fancy_innings THEN
   RAISE EXCEPTION 'CRICKET_BETTING_CLOSED';
  END IF;
  IF to_jsonb(m)->>(v_prefix||'score_line') IS NULL THEN
   RAISE EXCEPTION 'CRICKET_FANCY_SCORE_LINE_NOT_SET';
  END IF;
  v_overs:=CASE p_market_type WHEN 'FANCY_6_OVERS' THEN 6 WHEN 'FANCY_10_OVERS' THEN 10 WHEN 'FANCY_15_OVERS' THEN 15 ELSE 20 END;
  SELECT COUNT(*) FILTER (WHERE legal_ball) INTO v_legal_count
    FROM public.cricket_deliveries WHERE match_id=p_match_id AND innings=m.fancy_innings AND over_number<v_overs;
  IF v_legal_count>=v_overs*6 OR (v_match.current_innings=m.fancy_innings AND v_match.wickets>=10) THEN
   RAISE EXCEPTION 'CRICKET_BETTING_CLOSED';
  END IF;
  v_yes_odds:=(to_jsonb(m)->>(v_prefix||'yes_back_odds'))::NUMERIC;
  v_no_odds:=(to_jsonb(m)->>(v_prefix||'no_back_odds'))::NUMERIC;
  IF v_yes_odds IS NULL OR v_no_odds IS NULL THEN RAISE EXCEPTION 'CRICKET_MARKET_ODDS_UNAVAILABLE'; END IF;
  UPDATE public.cricket_betting_markets SET
   back_odds_a=v_yes_odds,lay_odds_a=v_yes_odds,back_odds_b=v_no_odds,lay_odds_b=v_no_odds,betting_open=TRUE
   WHERE match_id=p_match_id;
 ELSIF p_market_type='BOOKMAKER' THEN
  IF NOT m.bookmaker_betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
  UPDATE public.cricket_betting_markets SET back_odds_a=bookmaker_back_odds_a,lay_odds_a=bookmaker_lay_odds_a,
   back_odds_b=bookmaker_back_odds_b,lay_odds_b=bookmaker_lay_odds_b,betting_open=TRUE WHERE match_id=p_match_id;
 ELSIF p_market_type='TOSS' THEN
  IF NOT m.toss_betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
  UPDATE public.cricket_betting_markets SET back_odds_a=toss_back_odds_a,lay_odds_a=toss_lay_odds_a,
   back_odds_b=toss_back_odds_b,lay_odds_b=toss_lay_odds_b,betting_open=TRUE WHERE match_id=p_match_id;
 ELSIF NOT m.betting_open THEN
  RAISE EXCEPTION 'CRICKET_BETTING_CLOSED';
 END IF;

 PERFORM set_config('app.cricket_market_type',p_market_type,TRUE);
 r:=public.cricket_place_virtual_token_bet(p_match_id,p_user_id,p_selection,p_side,p_stake,p_idempotency_key);

 UPDATE public.cricket_betting_markets SET
  back_odds_a=m.back_odds_a,lay_odds_a=m.lay_odds_a,back_odds_b=m.back_odds_b,lay_odds_b=m.lay_odds_b,
  betting_open=m.betting_open
 WHERE match_id=p_match_id;
 RETURN r||jsonb_build_object('marketType',p_market_type);
END $$;

-- Preserve the legacy three-argument RPC safely: it now settles only Match
-- Odds through the market-aware net-exposure settlement adapter.
CREATE OR REPLACE FUNCTION public.cricket_settle_virtual_token_bets(
  p_match_id TEXT,p_outcome TEXT,p_actor_id TEXT
) RETURNS JSONB
LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $legacy$
  SELECT public.cricket_settle_virtual_token_bets(p_match_id,'MATCH_ODDS',p_outcome,p_actor_id);
$legacy$;
REVOKE ALL ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT) TO service_role;

-- Aggregate settlement uses the exact amount reserved for the user's market
-- portfolio, not the sum of each bet's standalone stake/liability.
CREATE OR REPLACE FUNCTION public.cricket_settle_virtual_token_bets_core(
  p_match_id TEXT,p_outcome TEXT,p_actor_id TEXT,p_allow_early_toss BOOLEAN DEFAULT FALSE
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_match public.cricket_matches%ROWTYPE;
  v_group RECORD;
  v_bet public.cricket_virtual_bets%ROWTYPE;
  v_player public.wallets%ROWTYPE;
  v_escrow public.wallets%ROWTYPE;
  v_treasury public.wallets%ROWTYPE;
  v_exposure public.cricket_bet_exposure%ROWTYPE;
  v_reserved NUMERIC(18,2);
  v_net_pl NUMERIC(18,2);
  v_loss NUMERIC(18,2);
  v_release NUMERIC(18,2);
  v_now TIMESTAMPTZ:=NOW();
  v_transfer JSONB;
  v_settled INTEGER:=0;
  v_won INTEGER:=0;
  v_lost INTEGER:=0;
  v_refunded INTEGER:=0;
  v_group_won INTEGER:=0;
  v_group_lost INTEGER:=0;
  v_group_refunded INTEGER:=0;
BEGIN
  IF p_outcome NOT IN ('A','B','VOID') THEN RAISE EXCEPTION 'INVALID_CRICKET_BET_OUTCOME'; END IF;
  SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
  IF NOT p_allow_early_toss AND v_match.status NOT IN ('COMPLETED','ABANDONED') THEN
    RAISE EXCEPTION 'CRICKET_MATCH_MUST_BE_COMPLETED_OR_ABANDONED';
  END IF;
  PERFORM set_config('app.cricket_net_settlement','enabled',TRUE);
  SELECT * INTO v_escrow FROM public.wallets WHERE id='wallet-system-escrow' AND wallet_type='ESCROW';
  IF NOT FOUND THEN RAISE EXCEPTION 'BET_ESCROW_WALLET_NOT_FOUND'; END IF;
  SELECT * INTO v_treasury FROM public.wallets WHERE id='wallet-system-treasury' AND wallet_type='TREASURY';
  IF NOT FOUND THEN RAISE EXCEPTION 'TREASURY_WALLET_NOT_FOUND'; END IF;

  -- Reserve all settlement transfer idempotency locks first, then lock every
  -- participating wallet in one global ID order to prevent cross-market deadlocks.
  FOR v_group IN
    SELECT DISTINCT user_id,market_type FROM public.cricket_virtual_bets
     WHERE match_id=p_match_id AND status='OPEN'
     ORDER BY user_id,market_type
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'CRICKET_PORTFOLIO_VOID_'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),0));
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'CRICKET_PORTFOLIO_LOSS_'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),0));
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'CRICKET_PORTFOLIO_RELEASE_'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),0));
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'CRICKET_PORTFOLIO_PROFIT_'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),0));
  END LOOP;

  PERFORM 1 FROM public.wallets w
   WHERE w.id IN (v_escrow.id,v_treasury.id)
      OR (w.wallet_type='PLAYER' AND w.user_id IN (
        SELECT DISTINCT b.user_id FROM public.cricket_virtual_bets b
         WHERE b.match_id=p_match_id AND b.status='OPEN'
      ))
   ORDER BY w.id FOR UPDATE;

  FOR v_group IN
    SELECT user_id,market_type FROM public.cricket_virtual_bets
     WHERE match_id=p_match_id AND status='OPEN'
     GROUP BY user_id,market_type ORDER BY user_id,market_type
  LOOP
    SELECT * INTO v_player FROM public.wallets
     WHERE user_id=v_group.user_id AND wallet_type='PLAYER' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_PLAYER_MAIN_WALLET_NOT_FOUND'; END IF;
    SELECT * INTO v_exposure FROM public.cricket_bet_exposure
     WHERE user_id=v_group.user_id AND match_id=p_match_id AND market_type=v_group.market_type FOR UPDATE;
    v_reserved:=COALESCE(v_exposure.reserved_amount,0);
    IF v_exposure.user_id IS NULL THEN
      SELECT round(COALESCE(SUM(CASE WHEN bet_side='BACK' THEN stake ELSE liability END),0),2)
        INTO v_reserved FROM public.cricket_virtual_bets
       WHERE match_id=p_match_id AND user_id=v_group.user_id AND market_type=v_group.market_type AND status='OPEN';
    END IF;

    SELECT round(COALESCE(SUM(CASE
      WHEN bet_side='BACK' THEN CASE WHEN selection=p_outcome THEN round(stake*(odds-1),2) ELSE -stake END
      ELSE CASE WHEN selection=p_outcome THEN -liability ELSE stake END END),0),2)
      INTO v_net_pl
      FROM public.cricket_virtual_bets
     WHERE match_id=p_match_id AND user_id=v_group.user_id AND market_type=v_group.market_type AND status='OPEN';

    IF p_outcome='VOID' THEN
      IF v_reserved>0 THEN
        v_transfer:=public.execute_wallet_transfer(
          'cricket-portfolio-void-'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),
          'CRICKET_PORTFOLIO_VOID_'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),
          'BET_ESCROW_REFUND',v_reserved,v_escrow.id,v_player.id,
          jsonb_build_object('cricket_match_id',p_match_id,'market_type',v_group.market_type,'outcome','VOID'),
          v_now,'led-cricket-portfolio-void-debit-'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),
          'Cricket portfolio void reserve returned',
          'led-cricket-portfolio-void-credit-'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),
          'Cricket portfolio void reserve to Main Wallet'
        );
      END IF;
      UPDATE public.cricket_virtual_bets SET status='REFUNDED',settled_at=v_now
       WHERE match_id=p_match_id AND user_id=v_group.user_id AND market_type=v_group.market_type AND status='OPEN';
      SELECT COUNT(*) INTO v_group_refunded FROM public.cricket_virtual_bets
       WHERE match_id=p_match_id AND user_id=v_group.user_id AND market_type=v_group.market_type
         AND status='REFUNDED' AND settled_at=v_now;
      v_refunded:=v_refunded+v_group_refunded;
      v_settled:=v_settled+v_group_refunded;
    ELSE
      IF v_net_pl<0 THEN
        v_loss:=abs(v_net_pl);
        IF v_loss>v_reserved THEN
          RAISE EXCEPTION 'CRICKET_EXPOSURE_RESERVE_SHORTFALL: required %, reserved %',v_loss,v_reserved;
        END IF;
        v_transfer:=public.execute_wallet_transfer(
          'cricket-portfolio-loss-'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),
          'CRICKET_PORTFOLIO_LOSS_'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),
          'BET_LOSS_TREASURY',v_loss,v_escrow.id,v_treasury.id,
          jsonb_build_object('cricket_match_id',p_match_id,'market_type',v_group.market_type,'net_pl',v_net_pl),
          v_now,'led-cricket-portfolio-loss-debit-'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),
          'Cricket portfolio net loss from escrow',
          'led-cricket-portfolio-loss-credit-'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),
          'Cricket portfolio net loss to Treasury'
        );
        v_release:=round(v_reserved-v_loss,2);
      ELSE
        v_release:=v_reserved;
      END IF;

      IF v_release>0 THEN
        v_transfer:=public.execute_wallet_transfer(
          'cricket-portfolio-release-'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),
          'CRICKET_PORTFOLIO_RELEASE_'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),
          'BET_ESCROW_REFUND',v_release,v_escrow.id,v_player.id,
          jsonb_build_object('cricket_match_id',p_match_id,'market_type',v_group.market_type,'released_reserve',v_release),
          v_now,'led-cricket-portfolio-release-debit-'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),
          'Unused Cricket portfolio reserve returned',
          'led-cricket-portfolio-release-credit-'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),
          'Unused Cricket portfolio reserve to Main Wallet'
        );
      END IF;
      IF v_net_pl>0 THEN
        v_transfer:=public.execute_wallet_transfer(
          'cricket-portfolio-profit-'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),
          'CRICKET_PORTFOLIO_PROFIT_'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),
          'BET_WIN_PAYOUT',v_net_pl,v_treasury.id,v_player.id,
          jsonb_build_object('cricket_match_id',p_match_id,'market_type',v_group.market_type,'net_pl',v_net_pl),
          v_now,'led-cricket-portfolio-profit-debit-'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),
          'Cricket portfolio net profit from Treasury',
          'led-cricket-portfolio-profit-credit-'||md5(p_match_id||':'||v_group.market_type||':'||v_group.user_id),
          'Cricket portfolio net profit to Main Wallet'
        );
      END IF;

      UPDATE public.cricket_virtual_bets SET
        status=CASE
          WHEN (bet_side='BACK' AND selection=p_outcome) OR (bet_side='LAY' AND selection<>p_outcome) THEN 'WON'
          ELSE 'LOST' END,
        settled_at=v_now
       WHERE match_id=p_match_id AND user_id=v_group.user_id AND market_type=v_group.market_type AND status='OPEN';
      SELECT COUNT(*) FILTER (WHERE status='WON'),COUNT(*) FILTER (WHERE status='LOST')
        INTO v_group_won,v_group_lost FROM public.cricket_virtual_bets
       WHERE match_id=p_match_id AND user_id=v_group.user_id AND market_type=v_group.market_type AND settled_at=v_now;
      v_won:=v_won+v_group_won;
      v_lost:=v_lost+v_group_lost;
      v_settled:=v_settled+v_group_won+v_group_lost;
    END IF;

    UPDATE public.cricket_bet_exposure SET reserved_amount=0,updated_at=v_now
     WHERE user_id=v_group.user_id AND match_id=p_match_id AND market_type=v_group.market_type;
  END LOOP;

  RETURN jsonb_build_object('settled',v_settled,'won',v_won,'lost',v_lost,'refunded',v_refunded,
    'outcome',p_outcome,'settlementMode','NET_EXPOSURE');
END $$;

REVOKE ALL ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cricket_settle_virtual_token_bets_core(TEXT,TEXT,TEXT,BOOLEAN) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cricket_settle_virtual_token_bets_core(TEXT,TEXT,TEXT,BOOLEAN) TO service_role;
NOTIFY pgrst,'reload schema';
