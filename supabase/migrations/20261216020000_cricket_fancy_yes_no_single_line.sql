-- Single-line NO/YES Fancy markets with one innings selector per match.
ALTER TABLE public.cricket_betting_markets
  ADD COLUMN IF NOT EXISTS fancy_innings SMALLINT NOT NULL DEFAULT 1 CHECK (fancy_innings IN (1,2)),
  ADD COLUMN IF NOT EXISTS fancy_6_score_line NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS fancy_10_score_line NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS fancy_15_score_line NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS fancy_20_score_line NUMERIC(10,2);

CREATE OR REPLACE FUNCTION public.cricket_set_fancy_market_v2(
 p_match_id TEXT,p_market_type TEXT,p_score_line NUMERIC,p_yes_odds NUMERIC,p_no_odds NUMERIC,
 p_innings SMALLINT,p_betting_open BOOLEAN,p_actor_id TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_match public.cricket_matches%ROWTYPE; v_market public.cricket_betting_markets%ROWTYPE; prefix TEXT;
BEGIN
 IF p_market_type NOT IN ('FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS')
 OR p_score_line IS NULL OR p_score_line<0 OR p_score_line>100000
 OR p_yes_odds IS NULL OR p_no_odds IS NULL OR LEAST(p_yes_odds,p_no_odds)<1.01
 OR GREATEST(p_yes_odds,p_no_odds)>1000 OR p_innings NOT IN (1,2)
 THEN RAISE EXCEPTION 'INVALID_CRICKET_FANCY_SETTINGS'; END IF;
 SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
 IF v_match.status IN ('COMPLETED','ABANDONED') THEN RAISE EXCEPTION 'CRICKET_MATCH_ALREADY_FINISHED'; END IF;
 INSERT INTO public.cricket_betting_markets(match_id,odds_a,odds_b,betting_open,updated_by,updated_at,odds_source)
 VALUES(p_match_id,2,2,FALSE,p_actor_id,NOW(),'MANUAL_ADMIN') ON CONFLICT(match_id) DO NOTHING;
 prefix:=CASE p_market_type WHEN 'FANCY_6_OVERS' THEN 'fancy_6_' WHEN 'FANCY_10_OVERS' THEN 'fancy_10_' WHEN 'FANCY_15_OVERS' THEN 'fancy_15_' ELSE 'fancy_20_' END;
 EXECUTE format('UPDATE public.cricket_betting_markets SET fancy_innings=$1,%I=$2,%I=$3,%I=$4,%I=$5,%I=$6,%I=$7,updated_by=$8,updated_at=NOW() WHERE match_id=$9 RETURNING *',
 prefix||'score_line',prefix||'yes_back_odds',prefix||'yes_lay_odds',prefix||'no_back_odds',prefix||'no_lay_odds',prefix||'betting_open')
 INTO v_market USING p_innings,p_score_line,p_yes_odds,p_yes_odds,p_no_odds,p_no_odds,p_betting_open,p_actor_id,p_match_id;
 RETURN jsonb_build_object('market',to_jsonb(v_market),'marketType',p_market_type);
END $$;

-- Fancy bets are YES=A / NO=B and use BACK internally only; the player UI exposes no Back/Lay control.
CREATE OR REPLACE FUNCTION public.cricket_place_virtual_token_bet(
 p_match_id TEXT,p_user_id TEXT,p_selection TEXT,p_side TEXT,p_stake NUMERIC,p_idempotency_key TEXT,p_market_type TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE m public.cricket_betting_markets%ROWTYPE; v_match public.cricket_matches%ROWTYPE; r JSONB; bet_id UUID; yes_price NUMERIC; no_price NUMERIC; prefix TEXT; overs INTEGER; legal_count INTEGER;
BEGIN
 IF p_market_type LIKE 'FANCY_%' THEN
  IF p_selection NOT IN ('A','B') OR p_side<>'BACK' THEN RAISE EXCEPTION 'INVALID_CRICKET_FANCY_SELECTION'; END IF;
  SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND OR v_match.status IN ('COMPLETED','ABANDONED') THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
  SELECT * INTO m FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
  prefix:=CASE p_market_type WHEN 'FANCY_6_OVERS' THEN 'fancy_6_' WHEN 'FANCY_10_OVERS' THEN 'fancy_10_' WHEN 'FANCY_15_OVERS' THEN 'fancy_15_' WHEN 'FANCY_20_OVERS' THEN 'fancy_20_' ELSE NULL END;
  IF prefix IS NULL OR NOT (to_jsonb(m)->>(prefix||'betting_open'))::BOOLEAN OR v_match.current_innings>m.fancy_innings THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
  overs:=CASE p_market_type WHEN 'FANCY_6_OVERS' THEN 6 WHEN 'FANCY_10_OVERS' THEN 10 WHEN 'FANCY_15_OVERS' THEN 15 ELSE 20 END;
  SELECT COUNT(*) FILTER (WHERE legal_ball) INTO legal_count FROM public.cricket_deliveries WHERE match_id=p_match_id AND innings=m.fancy_innings AND over_number<overs;
  IF legal_count>=overs*6 OR (v_match.current_innings=m.fancy_innings AND v_match.wickets>=10) THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
  yes_price:=(to_jsonb(m)->>(prefix||'yes_back_odds'))::NUMERIC; no_price:=(to_jsonb(m)->>(prefix||'no_back_odds'))::NUMERIC;
  IF yes_price IS NULL OR no_price IS NULL THEN RAISE EXCEPTION 'CRICKET_MARKET_ODDS_UNAVAILABLE'; END IF;
  UPDATE public.cricket_betting_markets SET back_odds_a=yes_price,lay_odds_a=yes_price,back_odds_b=no_price,lay_odds_b=no_price,betting_open=TRUE WHERE match_id=p_match_id;
  r:=public.cricket_place_virtual_token_bet(p_match_id,p_user_id,p_selection,'BACK',p_stake,p_idempotency_key);
  IF COALESCE((r->>'duplicate')::BOOLEAN,FALSE) AND COALESCE(r->'bet'->>'market_type','MATCH_ODDS')<>p_market_type THEN RAISE EXCEPTION 'CRICKET_IDEMPOTENCY_KEY_REUSED'; END IF;
  bet_id:=(r->'bet'->>'id')::UUID;
  UPDATE public.cricket_virtual_bets SET market_type=p_market_type WHERE id=bet_id;
  UPDATE public.cricket_betting_markets SET back_odds_a=m.back_odds_a,lay_odds_a=m.lay_odds_a,back_odds_b=m.back_odds_b,lay_odds_b=m.lay_odds_b,betting_open=m.betting_open WHERE match_id=p_match_id;
  RETURN r||jsonb_build_object('marketType',p_market_type);
 END IF;
 RETURN public.cricket_place_virtual_token_bet(p_match_id,p_user_id,p_selection,p_side,p_stake,p_idempotency_key);
END $$;

REVOKE ALL ON FUNCTION public.cricket_set_fancy_market_v2(TEXT,TEXT,NUMERIC,NUMERIC,NUMERIC,SMALLINT,BOOLEAN,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_set_fancy_market_v2(TEXT,TEXT,NUMERIC,NUMERIC,NUMERIC,SMALLINT,BOOLEAN,TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT,TEXT) TO service_role;
NOTIFY pgrst,'reload schema';


-- Settle a Fancy market from the recorded score at its over boundary.
-- over_number is zero-based in cricket_deliveries (0..N-1 for N completed overs).
CREATE OR REPLACE FUNCTION public.cricket_settle_virtual_token_bets(
 p_match_id TEXT,p_market_type TEXT,p_outcome TEXT,p_actor_id TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 v_match public.cricket_matches%ROWTYPE;
 v_market public.cricket_betting_markets%ROWTYPE;
 v_prefix TEXT;
 v_overs INTEGER;
 v_innings SMALLINT;
 v_score NUMERIC(10,2);
 v_legal_balls INTEGER;
 v_delivery_count INTEGER;
 v_innings_finished BOOLEAN;
 v_outcome TEXT;
 v_result JSONB;
 v_early BOOLEAN:=(p_outcome='VOID');
BEGIN
 IF p_market_type NOT IN ('MATCH_ODDS','BOOKMAKER','TOSS','FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS')
 OR p_outcome NOT IN ('A','B','VOID') THEN RAISE EXCEPTION 'INVALID_CRICKET_BET_OUTCOME'; END IF;
 SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
 SELECT * INTO v_market FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MARKET_NOT_FOUND'; END IF;

 IF p_market_type LIKE 'FANCY_%' THEN
  v_early:=TRUE;
  v_prefix:=CASE p_market_type WHEN 'FANCY_6_OVERS' THEN 'fancy_6_' WHEN 'FANCY_10_OVERS' THEN 'fancy_10_' WHEN 'FANCY_15_OVERS' THEN 'fancy_15_' ELSE 'fancy_20_' END;
  v_overs:=CASE p_market_type WHEN 'FANCY_6_OVERS' THEN 6 WHEN 'FANCY_10_OVERS' THEN 10 WHEN 'FANCY_15_OVERS' THEN 15 ELSE 20 END;
  v_innings:=v_market.fancy_innings;
  IF NOT (to_jsonb(v_market)->>(v_prefix||'betting_open'))::BOOLEAN THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
  IF (to_jsonb(v_market)->>(v_prefix||'score_line')) IS NULL THEN RAISE EXCEPTION 'CRICKET_FANCY_SCORE_LINE_NOT_SET'; END IF;
  SELECT COALESCE(SUM(total_runs),0),COUNT(*) FILTER (WHERE legal_ball),COUNT(*)
    INTO v_score,v_legal_balls,v_delivery_count
    FROM public.cricket_deliveries
   WHERE match_id=p_match_id AND innings=v_innings AND over_number<v_overs;
  v_innings_finished:=(v_match.current_innings>v_innings)
    OR v_match.status IN ('COMPLETED','ABANDONED')
    OR (v_match.current_innings=v_innings AND v_match.wickets>=10);
  IF v_delivery_count=0 AND v_match.status IN ('COMPLETED','ABANDONED') THEN
    -- The selected innings never began; do not treat a missing innings as a 0 score.
    v_outcome:='VOID';
  ELSE
    IF v_legal_balls<v_overs*6 AND NOT v_innings_finished THEN
      RAISE EXCEPTION 'CRICKET_FANCY_OVER_NOT_COMPLETED';
    END IF;
    IF v_score>(to_jsonb(v_market)->>(v_prefix||'score_line'))::NUMERIC THEN v_outcome:='A';
    ELSIF v_score<(to_jsonb(v_market)->>(v_prefix||'score_line'))::NUMERIC THEN v_outcome:='B';
    ELSE v_outcome:='VOID';
    END IF;
  END IF;
 ELSE
  v_outcome:=p_outcome;
  IF p_market_type='TOSS' THEN
   v_early:=TRUE;
   IF v_outcome<>'VOID' AND v_match.toss_winner IS NULL THEN RAISE EXCEPTION 'CRICKET_TOSS_NOT_RECORDED'; END IF;
   IF v_outcome<>'VOID' AND v_outcome<>(CASE WHEN v_match.toss_winner=v_match.team_a THEN 'A' ELSE 'B' END) THEN RAISE EXCEPTION 'TOSS_OUTCOME_MUST_MATCH_RECORDED_TOSS'; END IF;
  ELSIF v_outcome<>'VOID' AND v_match.status NOT IN ('COMPLETED','ABANDONED') THEN
   RAISE EXCEPTION 'CRICKET_MATCH_MUST_BE_COMPLETED_OR_ABANDONED';
  END IF;
 END IF;

 UPDATE public.cricket_virtual_bets SET status='PENDING_SETTLEMENT'
  WHERE match_id=p_match_id AND status='OPEN' AND market_type<>p_market_type;
 v_result:=public.cricket_settle_virtual_token_bets_core(p_match_id,v_outcome,p_actor_id,v_early);
 UPDATE public.cricket_virtual_bets SET status='OPEN'
  WHERE match_id=p_match_id AND status='PENDING_SETTLEMENT';
 UPDATE public.cricket_betting_markets SET
  betting_open=CASE WHEN p_market_type='MATCH_ODDS' THEN FALSE ELSE v_market.betting_open END,
  bookmaker_betting_open=CASE WHEN p_market_type='BOOKMAKER' THEN FALSE ELSE v_market.bookmaker_betting_open END,
  toss_betting_open=CASE WHEN p_market_type='TOSS' THEN FALSE ELSE v_market.toss_betting_open END,
  fancy_6_betting_open=CASE WHEN p_market_type='FANCY_6_OVERS' THEN FALSE ELSE v_market.fancy_6_betting_open END,
  fancy_10_betting_open=CASE WHEN p_market_type='FANCY_10_OVERS' THEN FALSE ELSE v_market.fancy_10_betting_open END,
  fancy_15_betting_open=CASE WHEN p_market_type='FANCY_15_OVERS' THEN FALSE ELSE v_market.fancy_15_betting_open END,
  fancy_20_betting_open=CASE WHEN p_market_type='FANCY_20_OVERS' THEN FALSE ELSE v_market.fancy_20_betting_open END,
  updated_by=p_actor_id,updated_at=NOW()
 WHERE match_id=p_match_id;
 RETURN v_result||jsonb_build_object('marketType',p_market_type,'score',v_score,'scoreLine',to_jsonb(v_market)->>(v_prefix||'score_line'),'innings',v_innings,'outcome',v_outcome);
END $$;

REVOKE ALL ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT,TEXT) TO service_role;
NOTIFY pgrst,'reload schema';
