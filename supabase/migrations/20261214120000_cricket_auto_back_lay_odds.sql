-- Automatic cricket Back/Lay market and shared Main Wallet settlement.
ALTER TABLE public.cricket_betting_markets
  ADD COLUMN IF NOT EXISTS back_odds_a NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS lay_odds_a NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS back_odds_b NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS lay_odds_b NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS probability_a NUMERIC(7,6),
  ADD COLUMN IF NOT EXISTS odds_source TEXT NOT NULL DEFAULT 'AUTO_MODEL';

UPDATE public.cricket_betting_markets
SET back_odds_a=COALESCE(back_odds_a,odds_a),
    lay_odds_a=COALESCE(lay_odds_a,LEAST(1000,odds_a+0.05)),
    back_odds_b=COALESCE(back_odds_b,odds_b),
    lay_odds_b=COALESCE(lay_odds_b,LEAST(1000,odds_b+0.05)),
    probability_a=COALESCE(probability_a,0.5),
    odds_source='AUTO_MODEL';

ALTER TABLE public.cricket_virtual_bets
  ADD COLUMN IF NOT EXISTS bet_side TEXT NOT NULL DEFAULT 'BACK',
  ADD COLUMN IF NOT EXISTS liability NUMERIC(18,2) NOT NULL DEFAULT 0;
ALTER TABLE public.cricket_virtual_bets
  DROP CONSTRAINT IF EXISTS cricket_virtual_bets_bet_side_check;
ALTER TABLE public.cricket_virtual_bets
  ADD CONSTRAINT cricket_virtual_bets_bet_side_check CHECK (bet_side IN ('BACK','LAY'));
ALTER TABLE public.cricket_virtual_bets
  DROP CONSTRAINT IF EXISTS cricket_virtual_bets_liability_check;
ALTER TABLE public.cricket_virtual_bets
  ADD CONSTRAINT cricket_virtual_bets_liability_check CHECK (liability >= 0);

DROP FUNCTION IF EXISTS public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,NUMERIC,TEXT);
DROP FUNCTION IF EXISTS public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT);
DROP FUNCTION IF EXISTS public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT);

CREATE OR REPLACE FUNCTION public.cricket_set_auto_market(
  p_match_id TEXT,
  p_probability_a NUMERIC,
  p_back_odds_a NUMERIC,
  p_lay_odds_a NUMERIC,
  p_back_odds_b NUMERIC,
  p_lay_odds_b NUMERIC,
  p_betting_open BOOLEAN
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_match public.cricket_matches%ROWTYPE;
  v_market public.cricket_betting_markets%ROWTYPE;
BEGIN
  IF p_probability_a IS NULL OR p_probability_a <= 0 OR p_probability_a >= 1
     OR LEAST(p_back_odds_a,p_lay_odds_a,p_back_odds_b,p_lay_odds_b) < 1.01
     OR GREATEST(p_back_odds_a,p_lay_odds_a,p_back_odds_b,p_lay_odds_b) > 1000
     OR p_lay_odds_a < p_back_odds_a OR p_lay_odds_b < p_back_odds_b THEN
    RAISE EXCEPTION 'INVALID_AUTO_CRICKET_MARKET';
  END IF;
  SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
  INSERT INTO public.cricket_betting_markets(
    match_id,odds_a,odds_b,back_odds_a,lay_odds_a,back_odds_b,lay_odds_b,
    probability_a,odds_source,betting_open,updated_by,updated_at
  ) VALUES (
    p_match_id,p_back_odds_a,p_back_odds_b,p_back_odds_a,p_lay_odds_a,p_back_odds_b,p_lay_odds_b,
    p_probability_a,'AUTO_MODEL',p_betting_open,NULL,NOW()
  )
  ON CONFLICT(match_id) DO UPDATE SET
    odds_a=EXCLUDED.odds_a,odds_b=EXCLUDED.odds_b,
    back_odds_a=EXCLUDED.back_odds_a,lay_odds_a=EXCLUDED.lay_odds_a,
    back_odds_b=EXCLUDED.back_odds_b,lay_odds_b=EXCLUDED.lay_odds_b,
    probability_a=EXCLUDED.probability_a,odds_source='AUTO_MODEL',
    betting_open=EXCLUDED.betting_open,updated_at=NOW()
  WHERE public.cricket_betting_markets.back_odds_a IS DISTINCT FROM EXCLUDED.back_odds_a
     OR public.cricket_betting_markets.lay_odds_a IS DISTINCT FROM EXCLUDED.lay_odds_a
     OR public.cricket_betting_markets.back_odds_b IS DISTINCT FROM EXCLUDED.back_odds_b
     OR public.cricket_betting_markets.lay_odds_b IS DISTINCT FROM EXCLUDED.lay_odds_b
     OR public.cricket_betting_markets.betting_open IS DISTINCT FROM EXCLUDED.betting_open
  RETURNING * INTO v_market;
  IF NOT FOUND THEN SELECT * INTO v_market FROM public.cricket_betting_markets WHERE match_id=p_match_id; END IF;
  RETURN jsonb_build_object('market',to_jsonb(v_market));
END $$;

CREATE OR REPLACE FUNCTION public.cricket_place_virtual_token_bet(
  p_match_id TEXT,p_user_id TEXT,p_selection TEXT,p_side TEXT,p_stake NUMERIC,p_idempotency_key TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_match public.cricket_matches%ROWTYPE;
  v_market public.cricket_betting_markets%ROWTYPE;
  v_player public.wallets%ROWTYPE;
  v_escrow public.wallets%ROWTYPE;
  v_existing public.cricket_virtual_bets%ROWTYPE;
  v_bet public.cricket_virtual_bets%ROWTYPE;
  v_odds NUMERIC(10,2);
  v_locked NUMERIC(18,2);
  v_potential NUMERIC(18,2);
  v_bet_id UUID:=gen_random_uuid();
  v_now TIMESTAMPTZ:=NOW();
  v_transfer JSONB;
BEGIN
  IF p_selection NOT IN ('A','B') OR p_side NOT IN ('BACK','LAY')
     OR p_stake IS NULL OR p_stake<=0 OR p_stake<>round(p_stake,2)
     OR p_stake>100000 OR COALESCE(length(btrim(p_idempotency_key)),0)<8
     OR length(p_idempotency_key)>180 OR COALESCE(btrim(p_user_id),'')='' THEN
    RAISE EXCEPTION 'INVALID_CRICKET_BET';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('CRICKET_BET:'||p_idempotency_key,0));
  SELECT * INTO v_existing FROM public.cricket_virtual_bets WHERE idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_existing.user_id IS DISTINCT FROM p_user_id OR v_existing.match_id IS DISTINCT FROM p_match_id
       OR v_existing.selection IS DISTINCT FROM p_selection OR v_existing.bet_side IS DISTINCT FROM p_side
       OR v_existing.stake IS DISTINCT FROM p_stake THEN
      RAISE EXCEPTION 'CRICKET_IDEMPOTENCY_KEY_REUSED';
    END IF;
    SELECT * INTO v_player FROM public.wallets WHERE user_id=p_user_id AND wallet_type='PLAYER';
    RETURN jsonb_build_object('bet',to_jsonb(v_existing),'balance',v_player.balance,'duplicate',true);
  END IF;
  SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
  IF v_match.status NOT IN ('SCHEDULED','LIVE','INNINGS_BREAK') THEN RAISE EXCEPTION 'CRICKET_BETTING_MATCH_NOT_OPEN'; END IF;
  SELECT * INTO v_market FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE;
  IF NOT FOUND OR NOT v_market.betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
  v_odds:=CASE
    WHEN p_selection='A' AND p_side='BACK' THEN v_market.back_odds_a
    WHEN p_selection='A' AND p_side='LAY' THEN v_market.lay_odds_a
    WHEN p_selection='B' AND p_side='BACK' THEN v_market.back_odds_b
    ELSE v_market.lay_odds_b END;
  IF v_odds IS NULL OR v_odds<1.01 THEN RAISE EXCEPTION 'CRICKET_MARKET_ODDS_UNAVAILABLE'; END IF;
  v_locked:=CASE WHEN p_side='BACK' THEN p_stake ELSE round(p_stake*(v_odds-1),2) END;
  v_potential:=CASE WHEN p_side='BACK' THEN round(p_stake*v_odds,2) ELSE round(v_locked+p_stake,2) END;
  IF v_locked>100000 THEN RAISE EXCEPTION 'CRICKET_BET_LOCK_LIMIT_EXCEEDED'; END IF;
  SELECT * INTO v_player FROM public.wallets WHERE user_id=p_user_id AND wallet_type='PLAYER' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MAIN_WALLET_NOT_FOUND'; END IF;
  SELECT * INTO v_escrow FROM public.wallets WHERE id='wallet-system-escrow' AND wallet_type='ESCROW' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BET_ESCROW_WALLET_NOT_FOUND'; END IF;
  IF v_player.balance<v_locked THEN RAISE EXCEPTION 'INSUFFICIENT_MAIN_WALLET_BALANCE'; END IF;
  v_transfer:=public.execute_wallet_transfer(
    'cricket-lock-'||v_bet_id::text,'CRICKET_BET_LOCK_'||p_idempotency_key,'BET_ESCROW_LOCK',
    v_locked,v_player.id,v_escrow.id,
    jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet_id,'cricket_user_id',p_user_id,'side',p_side),
    v_now,'led-cricket-debit-'||v_bet_id::text,'Cricket virtual token stake/liability from Main Wallet',
    'led-cricket-credit-'||v_bet_id::text,'Cricket virtual token stake/liability to shared escrow'
  );
  INSERT INTO public.cricket_virtual_bets(
    id,match_id,user_id,selection,bet_side,odds,stake,liability,potential_return,status,idempotency_key,created_at
  ) VALUES(v_bet_id,p_match_id,p_user_id,p_selection,p_side,v_odds,p_stake,v_locked,v_potential,'OPEN',p_idempotency_key,v_now)
  RETURNING * INTO v_bet;
  SELECT * INTO v_player FROM public.wallets WHERE id=v_player.id;
  RETURN jsonb_build_object('bet',to_jsonb(v_bet),'balance',v_player.balance,'duplicate',false);
END $$;

CREATE OR REPLACE FUNCTION public.cricket_settle_virtual_token_bets(
  p_match_id TEXT,p_outcome TEXT,p_actor_id TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_match public.cricket_matches%ROWTYPE;
  v_bet public.cricket_virtual_bets%ROWTYPE;
  v_player public.wallets%ROWTYPE;
  v_escrow public.wallets%ROWTYPE;
  v_treasury public.wallets%ROWTYPE;
  v_now TIMESTAMPTZ:=NOW();
  v_transfer JSONB;
  v_locked NUMERIC(18,2);
  v_settled INTEGER:=0;
  v_won INTEGER:=0;
  v_lost INTEGER:=0;
  v_refunded INTEGER:=0;
BEGIN
  IF p_outcome NOT IN ('A','B','VOID') THEN RAISE EXCEPTION 'INVALID_CRICKET_BET_OUTCOME'; END IF;
  SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
  IF v_match.status NOT IN ('COMPLETED','ABANDONED') THEN RAISE EXCEPTION 'CRICKET_MATCH_MUST_BE_COMPLETED_OR_ABANDONED'; END IF;
  UPDATE public.cricket_betting_markets SET betting_open=FALSE,updated_by=p_actor_id,updated_at=v_now WHERE match_id=p_match_id;
  SELECT * INTO v_escrow FROM public.wallets WHERE id='wallet-system-escrow' AND wallet_type='ESCROW' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BET_ESCROW_WALLET_NOT_FOUND'; END IF;
  SELECT * INTO v_treasury FROM public.wallets WHERE id='wallet-system-treasury' AND wallet_type='TREASURY' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TREASURY_WALLET_NOT_FOUND'; END IF;
  FOR v_bet IN SELECT * FROM public.cricket_virtual_bets WHERE match_id=p_match_id AND status='OPEN' ORDER BY id FOR UPDATE LOOP
    SELECT * INTO v_player FROM public.wallets WHERE user_id=v_bet.user_id AND wallet_type='PLAYER' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_PLAYER_MAIN_WALLET_NOT_FOUND'; END IF;
    v_locked:=CASE WHEN v_bet.bet_side='BACK' THEN v_bet.stake ELSE v_bet.liability END;
    IF p_outcome='VOID' THEN
      v_transfer:=public.execute_wallet_transfer(
        'cricket-refund-'||v_bet.id::text,'CRICKET_REFUND_'||v_bet.id::text,'BET_ESCROW_REFUND',
        v_locked,v_escrow.id,v_player.id,
        jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'outcome','VOID'),
        v_now,'led-cricket-refund-debit-'||v_bet.id::text,'Cricket void refund from escrow',
        'led-cricket-refund-credit-'||v_bet.id::text,'Cricket void refund to Main Wallet'
      );
      UPDATE public.cricket_virtual_bets SET status='REFUNDED',settled_at=v_now WHERE id=v_bet.id AND status='OPEN';
      v_refunded:=v_refunded+1;
    ELSIF (v_bet.bet_side='BACK' AND v_bet.selection=p_outcome) OR (v_bet.bet_side='LAY' AND v_bet.selection<>p_outcome) THEN
      IF v_bet.bet_side='BACK' THEN
        v_transfer:=public.execute_wallet_transfer(
          'cricket-back-win-stake-'||v_bet.id::text,'CRICKET_BACK_WIN_STAKE_'||v_bet.id::text,'BET_WIN_STAKE_TREASURY',
          v_bet.stake,v_escrow.id,v_treasury.id,
          jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id),
          v_now,'led-cricket-back-win-stake-debit-'||v_bet.id::text,'Winning Cricket Back stake collected',
          'led-cricket-back-win-stake-credit-'||v_bet.id::text,'Winning Cricket Back stake to Treasury'
        );
        v_transfer:=public.execute_wallet_transfer(
          'cricket-back-payout-'||v_bet.id::text,'CRICKET_BACK_PAYOUT_'||v_bet.id::text,'BET_WIN_PAYOUT',
          v_bet.potential_return,v_treasury.id,v_player.id,
          jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'odds',v_bet.odds),
          v_now,'led-cricket-back-payout-debit-'||v_bet.id::text,'Cricket Back winning payout from Treasury',
          'led-cricket-back-payout-credit-'||v_bet.id::text,'Cricket Back winning payout to Main Wallet'
        );
      ELSE
        v_transfer:=public.execute_wallet_transfer(
          'cricket-lay-liability-refund-'||v_bet.id::text,'CRICKET_LAY_LIABILITY_REFUND_'||v_bet.id::text,'BET_ESCROW_REFUND',
          v_bet.liability,v_escrow.id,v_player.id,
          jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id),
          v_now,'led-cricket-lay-liability-debit-'||v_bet.id::text,'Cricket Lay liability returned',
          'led-cricket-lay-liability-credit-'||v_bet.id::text,'Cricket Lay liability to Main Wallet'
        );
        v_transfer:=public.execute_wallet_transfer(
          'cricket-lay-profit-'||v_bet.id::text,'CRICKET_LAY_PROFIT_'||v_bet.id::text,'BET_WIN_PAYOUT',
          v_bet.stake,v_treasury.id,v_player.id,
          jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'odds',v_bet.odds),
          v_now,'led-cricket-lay-profit-debit-'||v_bet.id::text,'Cricket Lay profit from Treasury',
          'led-cricket-lay-profit-credit-'||v_bet.id::text,'Cricket Lay profit to Main Wallet'
        );
      END IF;
      UPDATE public.cricket_virtual_bets SET status='WON',settled_at=v_now WHERE id=v_bet.id AND status='OPEN';
      v_won:=v_won+1;
    ELSE
      v_transfer:=public.execute_wallet_transfer(
        'cricket-bet-loss-'||v_bet.id::text,'CRICKET_BET_LOSS_'||v_bet.id::text,'BET_LOSS_TREASURY',
        v_locked,v_escrow.id,v_treasury.id,
        jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'side',v_bet.bet_side),
        v_now,'led-cricket-bet-loss-debit-'||v_bet.id::text,'Losing Cricket stake/liability collected',
        'led-cricket-bet-loss-credit-'||v_bet.id::text,'Losing Cricket stake/liability to Treasury'
      );
      UPDATE public.cricket_virtual_bets SET status='LOST',settled_at=v_now WHERE id=v_bet.id AND status='OPEN';
      v_lost:=v_lost+1;
    END IF;
    v_settled:=v_settled+1;
  END LOOP;
  RETURN jsonb_build_object('settled',v_settled,'won',v_won,'lost',v_lost,'refunded',v_refunded,'outcome',p_outcome);
END $$;

REVOKE ALL ON FUNCTION public.cricket_set_auto_market(TEXT,NUMERIC,NUMERIC,NUMERIC,NUMERIC,NUMERIC,BOOLEAN) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_set_auto_market(TEXT,NUMERIC,NUMERIC,NUMERIC,NUMERIC,NUMERIC,BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT) TO service_role;
NOTIFY pgrst,'reload schema';
