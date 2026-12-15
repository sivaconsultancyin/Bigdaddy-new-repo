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
 prefix||'score_line',prefix||'yes_back_odds',prefix||'yes_lay_odds',prefix||'no_back_odds',prefix||'no_lay_odds',prefix||'betting_open',prefix||'yes_score')
 INTO v_market USING p_innings,p_score_line,p_yes_odds,p_yes_odds,p_no_odds,p_no_odds,p_betting_open,p_score_line,p_match_id;
 RETURN jsonb_build_object('market',to_jsonb(v_market),'marketType',p_market_type);
END $$;

-- Fancy bets are YES=A / NO=B and use BACK internally only; the player UI exposes no Back/Lay control.
CREATE OR REPLACE FUNCTION public.cricket_place_virtual_token_bet(
 p_match_id TEXT,p_user_id TEXT,p_selection TEXT,p_side TEXT,p_stake NUMERIC,p_idempotency_key TEXT,p_market_type TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE m public.cricket_betting_markets%ROWTYPE; r JSONB; bet_id UUID; yes_price NUMERIC; no_price NUMERIC; prefix TEXT;
BEGIN
 IF p_market_type LIKE 'FANCY_%' THEN
  IF p_selection NOT IN ('A','B') OR p_side<>'BACK' THEN RAISE EXCEPTION 'INVALID_CRICKET_FANCY_SELECTION'; END IF;
  SELECT * INTO m FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
  prefix:=CASE p_market_type WHEN 'FANCY_6_OVERS' THEN 'fancy_6_' WHEN 'FANCY_10_OVERS' THEN 'fancy_10_' WHEN 'FANCY_15_OVERS' THEN 'fancy_15_' WHEN 'FANCY_20_OVERS' THEN 'fancy_20_' ELSE NULL END;
  IF prefix IS NULL OR NOT (to_jsonb(m)->>(prefix||'betting_open'))::BOOLEAN THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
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
