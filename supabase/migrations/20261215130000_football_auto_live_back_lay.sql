-- Football automatic kickoff and Main Wallet Back/Lay match-winner betting.
-- Uses the existing shared escrow, treasury and execute_wallet_transfer ledger.
CREATE TABLE IF NOT EXISTS public.football_betting_markets (
  match_id UUID PRIMARY KEY REFERENCES public.football_matches(id) ON DELETE CASCADE,
  back_odds_a NUMERIC(10,2) NOT NULL DEFAULT 2,
  lay_odds_a NUMERIC(10,2) NOT NULL DEFAULT 2.1,
  back_odds_b NUMERIC(10,2) NOT NULL DEFAULT 2,
  lay_odds_b NUMERIC(10,2) NOT NULL DEFAULT 2.1,
  back_odds_draw NUMERIC(10,2) NOT NULL DEFAULT 3,
  lay_odds_draw NUMERIC(10,2) NOT NULL DEFAULT 3.1,
  betting_open BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (back_odds_a >= 1.01 AND back_odds_a <= 1000 AND lay_odds_a >= back_odds_a AND lay_odds_a <= 1000),
  CHECK (back_odds_b >= 1.01 AND back_odds_b <= 1000 AND lay_odds_b >= back_odds_b AND lay_odds_b <= 1000),
  CHECK (back_odds_draw >= 1.01 AND back_odds_draw <= 1000 AND lay_odds_draw >= back_odds_draw AND lay_odds_draw <= 1000)
);
CREATE TABLE IF NOT EXISTS public.football_bets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id UUID NOT NULL REFERENCES public.football_matches(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL,
  selection TEXT NOT NULL CHECK (selection IN ('A','B','DRAW')),
  bet_side TEXT NOT NULL CHECK (bet_side IN ('BACK','LAY')),
  odds NUMERIC(10,2) NOT NULL CHECK (odds >= 1.01 AND odds <= 1000),
  stake NUMERIC(18,2) NOT NULL CHECK (stake > 0),
  liability NUMERIC(18,2) NOT NULL CHECK (liability > 0),
  potential_return NUMERIC(18,2) NOT NULL CHECK (potential_return > 0),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','WON','LOST','REFUNDED')),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS football_bets_match_status_idx ON public.football_bets(match_id,status,created_at);
CREATE INDEX IF NOT EXISTS football_bets_user_idx ON public.football_bets(user_id,created_at DESC);
ALTER TABLE public.football_betting_markets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.football_bets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS football_markets_service_role_only ON public.football_betting_markets;
CREATE POLICY football_markets_service_role_only ON public.football_betting_markets FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS football_bets_service_role_only ON public.football_bets;
CREATE POLICY football_bets_service_role_only ON public.football_bets FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.football_start_due_matches()
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_count INTEGER;
BEGIN
  UPDATE public.football_matches
     SET status='LIVE', updated_at=now()
   WHERE status='UPCOMING'
     AND (match_date + start_time) <= (now() AT TIME ZONE 'Asia/Kolkata')::timestamp;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;

CREATE OR REPLACE FUNCTION public.football_set_market_odds(
  p_match_id UUID,p_back_a NUMERIC,p_lay_a NUMERIC,p_back_b NUMERIC,p_lay_b NUMERIC,
  p_back_draw NUMERIC,p_lay_draw NUMERIC,p_open BOOLEAN,p_actor_id UUID
) RETURNS public.football_betting_markets
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_match public.football_matches%ROWTYPE; v_market public.football_betting_markets%ROWTYPE;
BEGIN
  IF p_back_a<1.01 OR p_back_b<1.01 OR p_back_draw<1.01 OR p_lay_a<p_back_a OR p_lay_b<p_back_b OR p_lay_draw<p_back_draw
     OR p_lay_a>1000 OR p_lay_b>1000 OR p_lay_draw>1000 THEN RAISE EXCEPTION 'INVALID_FOOTBALL_ODDS'; END IF;
  SELECT * INTO v_match FROM public.football_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FOOTBALL_MATCH_NOT_FOUND'; END IF;
  IF v_match.status='COMPLETED' AND p_open THEN RAISE EXCEPTION 'FOOTBALL_MATCH_COMPLETED'; END IF;
  INSERT INTO public.football_betting_markets(match_id,back_odds_a,lay_odds_a,back_odds_b,lay_odds_b,back_odds_draw,lay_odds_draw,betting_open,updated_by,updated_at)
  VALUES(p_match_id,p_back_a,p_lay_a,p_back_b,p_lay_b,p_back_draw,p_lay_draw,p_open,p_actor_id,now())
  ON CONFLICT(match_id) DO UPDATE SET back_odds_a=excluded.back_odds_a,lay_odds_a=excluded.lay_odds_a,
    back_odds_b=excluded.back_odds_b,lay_odds_b=excluded.lay_odds_b,back_odds_draw=excluded.back_odds_draw,
    lay_odds_draw=excluded.lay_odds_draw,betting_open=excluded.betting_open,updated_by=excluded.updated_by,updated_at=now()
  RETURNING * INTO v_market;
  RETURN v_market;
END $$;

CREATE OR REPLACE FUNCTION public.football_place_bet(
  p_match_id UUID,p_user_id TEXT,p_selection TEXT,p_side TEXT,p_stake NUMERIC,p_key TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_match public.football_matches%ROWTYPE; v_market public.football_betting_markets%ROWTYPE;
  v_player public.wallets%ROWTYPE; v_escrow public.wallets%ROWTYPE; v_existing public.football_bets%ROWTYPE;
  v_bet public.football_bets%ROWTYPE; v_odds NUMERIC(10,2); v_liability NUMERIC(18,2);
  v_locked NUMERIC(18,2); v_now TIMESTAMPTZ:=now(); v_transfer JSONB;
BEGIN
  IF p_selection NOT IN ('A','B','DRAW') OR p_side NOT IN ('BACK','LAY') OR p_stake<=0
     OR p_stake<>round(p_stake,2) OR p_stake>100000 OR length(coalesce(p_key,''))<8 OR length(p_key)>180
     OR coalesce(p_user_id,'')='' THEN RAISE EXCEPTION 'INVALID_FOOTBALL_BET'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('FOOTBALL_BET:'||p_key,0));
  SELECT * INTO v_existing FROM public.football_bets WHERE idempotency_key=p_key;
  IF FOUND THEN
    IF v_existing.user_id<>p_user_id OR v_existing.match_id<>p_match_id OR v_existing.selection<>p_selection
       OR v_existing.bet_side<>p_side OR v_existing.stake<>p_stake THEN RAISE EXCEPTION 'FOOTBALL_IDEMPOTENCY_KEY_REUSED'; END IF;
    SELECT * INTO v_player FROM public.wallets WHERE user_id=p_user_id AND wallet_type='PLAYER';
    RETURN jsonb_build_object('bet',to_jsonb(v_existing),'balance',v_player.balance,'duplicate',true);
  END IF;
  SELECT * INTO v_match FROM public.football_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FOOTBALL_MATCH_NOT_FOUND'; END IF;
  IF v_match.status<>'LIVE' THEN RAISE EXCEPTION 'FOOTBALL_BETTING_REQUIRES_LIVE_MATCH'; END IF;
  SELECT * INTO v_market FROM public.football_betting_markets WHERE match_id=p_match_id FOR UPDATE;
  IF NOT FOUND OR NOT v_market.betting_open THEN RAISE EXCEPTION 'FOOTBALL_BETTING_CLOSED'; END IF;
  v_odds:=CASE p_selection WHEN 'A' THEN CASE p_side WHEN 'BACK' THEN v_market.back_odds_a ELSE v_market.lay_odds_a END
    WHEN 'B' THEN CASE p_side WHEN 'BACK' THEN v_market.back_odds_b ELSE v_market.lay_odds_b END
    ELSE CASE p_side WHEN 'BACK' THEN v_market.back_odds_draw ELSE v_market.lay_odds_draw END END;
  v_liability:=CASE WHEN p_side='BACK' THEN p_stake ELSE round(p_stake*(v_odds-1),2) END;
  v_locked:=v_liability;
  SELECT * INTO v_player FROM public.wallets WHERE user_id=p_user_id AND wallet_type='PLAYER' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MAIN_WALLET_NOT_FOUND'; END IF;
  SELECT * INTO v_escrow FROM public.wallets WHERE id='wallet-system-escrow' AND wallet_type='ESCROW' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BET_ESCROW_WALLET_NOT_FOUND'; END IF;
  IF v_player.balance<v_locked THEN RAISE EXCEPTION 'INSUFFICIENT_MAIN_WALLET_BALANCE'; END IF;
  INSERT INTO public.football_bets(match_id,user_id,selection,bet_side,odds,stake,liability,potential_return,idempotency_key)
  VALUES(p_match_id,p_user_id,p_selection,p_side,v_odds,p_stake,v_liability,
    CASE WHEN p_side='BACK' THEN round(p_stake*v_odds,2) ELSE p_stake END,p_key)
  RETURNING * INTO v_bet;
  v_transfer:=public.execute_wallet_transfer(
    'football-lock-'||v_bet.id::text,'FOOTBALL_BET_LOCK_'||v_bet.id::text,'BET_ESCROW_LOCK',
    v_locked,v_player.id,v_escrow.id,jsonb_build_object('football_match_id',p_match_id,'football_bet_id',v_bet.id),
    v_now,'led-football-lock-debit-'||v_bet.id::text,'Football Back stake / Lay liability from Main Wallet',
    'led-football-lock-credit-'||v_bet.id::text,'Football bet lock to shared escrow');
  SELECT * INTO v_player FROM public.wallets WHERE id=v_player.id;
  RETURN jsonb_build_object('bet',to_jsonb(v_bet),'balance',v_player.balance,'duplicate',false);
END $$;

CREATE OR REPLACE FUNCTION public.football_settle_bets(p_match_id UUID,p_outcome TEXT,p_actor_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_match public.football_matches%ROWTYPE; v_bet public.football_bets%ROWTYPE;
  v_player public.wallets%ROWTYPE; v_escrow public.wallets%ROWTYPE; v_treasury public.wallets%ROWTYPE;
  v_locked NUMERIC(18,2); v_now TIMESTAMPTZ:=now(); v_transfer JSONB;
  v_settled INTEGER:=0; v_won INTEGER:=0; v_lost INTEGER:=0;
BEGIN
  IF p_outcome NOT IN ('A','B','DRAW','VOID') THEN RAISE EXCEPTION 'INVALID_FOOTBALL_OUTCOME'; END IF;
  SELECT * INTO v_match FROM public.football_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FOOTBALL_MATCH_NOT_FOUND'; END IF;
  IF p_outcome<>'VOID' AND v_match.status<>'COMPLETED' THEN RAISE EXCEPTION 'FOOTBALL_MATCH_MUST_BE_COMPLETED'; END IF;
  UPDATE public.football_betting_markets SET betting_open=false,updated_by=p_actor_id,updated_at=v_now WHERE match_id=p_match_id;
  SELECT * INTO v_escrow FROM public.wallets WHERE id='wallet-system-escrow' AND wallet_type='ESCROW' FOR UPDATE;
  SELECT * INTO v_treasury FROM public.wallets WHERE id='wallet-system-treasury' AND wallet_type='TREASURY' FOR UPDATE;
  IF v_escrow.id IS NULL OR v_treasury.id IS NULL THEN RAISE EXCEPTION 'BET_SYSTEM_WALLETS_UNAVAILABLE'; END IF;
  FOR v_bet IN SELECT * FROM public.football_bets WHERE match_id=p_match_id AND status='OPEN' ORDER BY id FOR UPDATE LOOP
    SELECT * INTO v_player FROM public.wallets WHERE user_id=v_bet.user_id AND wallet_type='PLAYER' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FOOTBALL_PLAYER_WALLET_NOT_FOUND'; END IF;
    v_locked:=CASE WHEN v_bet.bet_side='BACK' THEN v_bet.stake ELSE v_bet.liability END;
    IF p_outcome='VOID' THEN
      v_transfer:=public.execute_wallet_transfer('football-refund-'||v_bet.id::text,'FOOTBALL_REFUND_'||v_bet.id::text,'BET_ESCROW_REFUND',
        v_locked,v_escrow.id,v_player.id,jsonb_build_object('football_bet_id',v_bet.id),v_now,
        'led-football-refund-debit-'||v_bet.id::text,'Football void refund from escrow',
        'led-football-refund-credit-'||v_bet.id::text,'Football void refund to Main Wallet');
      UPDATE public.football_bets SET status='REFUNDED',settled_at=v_now WHERE id=v_bet.id AND status='OPEN';
    ELSIF (v_bet.bet_side='BACK' AND v_bet.selection=p_outcome) OR (v_bet.bet_side='LAY' AND v_bet.selection<>p_outcome) THEN
      IF v_bet.bet_side='BACK' THEN
        v_transfer:=public.execute_wallet_transfer('football-back-stake-'||v_bet.id::text,'FOOTBALL_BACK_STAKE_'||v_bet.id::text,'BET_WIN_STAKE_TREASURY',
          v_bet.stake,v_escrow.id,v_treasury.id,jsonb_build_object('football_bet_id',v_bet.id),v_now,
          'led-football-back-stake-debit-'||v_bet.id::text,'Winning Football Back stake',
          'led-football-back-stake-credit-'||v_bet.id::text,'Winning Football Back stake to Treasury');
        v_transfer:=public.execute_wallet_transfer('football-back-payout-'||v_bet.id::text,'FOOTBALL_BACK_PAYOUT_'||v_bet.id::text,'BET_WIN_PAYOUT',
          v_bet.potential_return,v_treasury.id,v_player.id,jsonb_build_object('football_bet_id',v_bet.id,'odds',v_bet.odds),v_now,
          'led-football-back-payout-debit-'||v_bet.id::text,'Football Back payout from Treasury',
          'led-football-back-payout-credit-'||v_bet.id::text,'Football Back payout to Main Wallet');
      ELSE
        v_transfer:=public.execute_wallet_transfer('football-lay-refund-'||v_bet.id::text,'FOOTBALL_LAY_REFUND_'||v_bet.id::text,'BET_ESCROW_REFUND',
          v_bet.liability,v_escrow.id,v_player.id,jsonb_build_object('football_bet_id',v_bet.id),v_now,
          'led-football-lay-refund-debit-'||v_bet.id::text,'Football winning Lay liability returned',
          'led-football-lay-refund-credit-'||v_bet.id::text,'Football Lay liability to Main Wallet');
        v_transfer:=public.execute_wallet_transfer('football-lay-profit-'||v_bet.id::text,'FOOTBALL_LAY_PROFIT_'||v_bet.id::text,'BET_WIN_PAYOUT',
          v_bet.stake,v_treasury.id,v_player.id,jsonb_build_object('football_bet_id',v_bet.id,'odds',v_bet.odds),v_now,
          'led-football-lay-profit-debit-'||v_bet.id::text,'Football Lay winnings from Treasury',
          'led-football-lay-profit-credit-'||v_bet.id::text,'Football Lay winnings to Main Wallet');
      END IF;
      UPDATE public.football_bets SET status='WON',settled_at=v_now WHERE id=v_bet.id AND status='OPEN';
      v_won:=v_won+1;
    ELSE
      v_transfer:=public.execute_wallet_transfer('football-loss-'||v_bet.id::text,'FOOTBALL_LOSS_'||v_bet.id::text,'BET_LOSS_TREASURY',
        v_locked,v_escrow.id,v_treasury.id,jsonb_build_object('football_bet_id',v_bet.id),v_now,
        'led-football-loss-debit-'||v_bet.id::text,'Football losing stake/liability',
        'led-football-loss-credit-'||v_bet.id::text,'Football losing stake/liability to Treasury');
      UPDATE public.football_bets SET status='LOST',settled_at=v_now WHERE id=v_bet.id AND status='OPEN';
      v_lost:=v_lost+1;
    END IF;
    v_settled:=v_settled+1;
  END LOOP;
  RETURN jsonb_build_object('settled',v_settled,'won',v_won,'lost',v_lost,'outcome',p_outcome);
END $$;

REVOKE ALL ON FUNCTION public.football_start_due_matches() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.football_set_market_odds(UUID,NUMERIC,NUMERIC,NUMERIC,NUMERIC,NUMERIC,NUMERIC,BOOLEAN,UUID) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.football_place_bet(UUID,TEXT,TEXT,TEXT,NUMERIC,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.football_settle_bets(UUID,TEXT,UUID) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.football_start_due_matches() TO service_role;
GRANT EXECUTE ON FUNCTION public.football_set_market_odds(UUID,NUMERIC,NUMERIC,NUMERIC,NUMERIC,NUMERIC,NUMERIC,BOOLEAN,UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.football_place_bet(UUID,TEXT,TEXT,TEXT,NUMERIC,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.football_settle_bets(UUID,TEXT,UUID) TO service_role;
NOTIFY pgrst,'reload schema';
