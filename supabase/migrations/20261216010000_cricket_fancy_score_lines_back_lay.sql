-- Fancy score lines and independent Back/Lay odds for YES and NO.
ALTER TABLE public.cricket_betting_markets
ADD COLUMN IF NOT EXISTS fancy_6_yes_score NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_6_no_score NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_6_yes_back_odds NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_6_yes_lay_odds NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_6_no_back_odds NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_6_no_lay_odds NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_10_yes_score NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_10_no_score NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_10_yes_back_odds NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_10_yes_lay_odds NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_10_no_back_odds NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_10_no_lay_odds NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_15_yes_score NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_15_no_score NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_15_yes_back_odds NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_15_yes_lay_odds NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_15_no_back_odds NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_15_no_lay_odds NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_20_yes_score NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_20_no_score NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_20_yes_back_odds NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_20_yes_lay_odds NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_20_no_back_odds NUMERIC(10,2),\n  ADD COLUMN IF NOT EXISTS fancy_20_no_lay_odds NUMERIC(10,2);

CREATE OR REPLACE FUNCTION public.cricket_set_fancy_market(p_match_id TEXT,p_market_type TEXT,p_yes_score NUMERIC,p_no_score NUMERIC,p_yes_back_odds NUMERIC,p_yes_lay_odds NUMERIC,p_no_back_odds NUMERIC,p_no_lay_odds NUMERIC,p_betting_open BOOLEAN,p_actor_id TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_match public.cricket_matches%ROWTYPE; v_market public.cricket_betting_markets%ROWTYPE; prefix TEXT;
BEGIN
 IF p_market_type NOT IN ('FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS') OR p_yes_score IS NULL OR p_no_score IS NULL OR p_yes_score<0 OR p_no_score<0 OR LEAST(p_yes_back_odds,p_yes_lay_odds,p_no_back_odds,p_no_lay_odds)<1.01 OR GREATEST(p_yes_back_odds,p_yes_lay_odds,p_no_back_odds,p_no_lay_odds)>1000 THEN RAISE EXCEPTION 'INVALID_CRICKET_FANCY_SETTINGS'; END IF;
 SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE; IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF; IF v_match.status IN ('COMPLETED','ABANDONED') THEN RAISE EXCEPTION 'CRICKET_MATCH_ALREADY_FINISHED'; END IF;
 INSERT INTO public.cricket_betting_markets(match_id,odds_a,odds_b,betting_open,updated_by,updated_at,odds_source) VALUES(p_match_id,2,2,FALSE,p_actor_id,NOW(),'MANUAL_ADMIN') ON CONFLICT(match_id) DO NOTHING;
 prefix:=CASE p_market_type WHEN 'FANCY_6_OVERS' THEN 'fancy_6_' WHEN 'FANCY_10_OVERS' THEN 'fancy_10_' WHEN 'FANCY_15_OVERS' THEN 'fancy_15_' ELSE 'fancy_20_' END;
 EXECUTE format('UPDATE public.cricket_betting_markets SET %I=$1,%I=$2,%I=$3,%I=$4,%I=$5,%I=$6,%I=$7,updated_by=$8,updated_at=NOW() WHERE match_id=$9 RETURNING *',prefix||'yes_score',prefix||'no_score',prefix||'yes_back_odds',prefix||'yes_lay_odds',prefix||'no_back_odds',prefix||'no_lay_odds',prefix||'betting_open') INTO v_market USING p_yes_score,p_no_score,p_yes_back_odds,p_yes_lay_odds,p_no_back_odds,p_no_lay_odds,p_betting_open,p_actor_id,p_match_id;
 RETURN jsonb_build_object('market',to_jsonb(v_market),'marketType',p_market_type);
END $$;

CREATE OR REPLACE FUNCTION public.cricket_place_virtual_token_bet(p_match_id TEXT,p_user_id TEXT,p_selection TEXT,p_side TEXT,p_stake NUMERIC,p_idempotency_key TEXT,p_market_type TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE m public.cricket_betting_markets%ROWTYPE; r JSONB; bet_id UUID; back_price NUMERIC; lay_price NUMERIC; prefix TEXT; is_fancy BOOLEAN:=p_market_type LIKE 'FANCY_%';
BEGIN
 IF p_market_type NOT IN ('MATCH_ODDS','BOOKMAKER','TOSS','FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS') THEN RAISE EXCEPTION 'INVALID_CRICKET_MARKET_TYPE'; END IF;
 SELECT * INTO m FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE; IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
 IF is_fancy THEN
  IF p_selection NOT IN ('A','B') OR p_side NOT IN ('BACK','LAY') THEN RAISE EXCEPTION 'INVALID_CRICKET_FANCY_SELECTION'; END IF;
  prefix:=CASE p_market_type WHEN 'FANCY_6_OVERS' THEN 'fancy_6_' WHEN 'FANCY_10_OVERS' THEN 'fancy_10_' WHEN 'FANCY_15_OVERS' THEN 'fancy_15_' ELSE 'fancy_20_' END;
  IF NOT (to_jsonb(m)->>(prefix||'betting_open'))::BOOLEAN THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
  IF p_selection='A' THEN back_price:=(to_jsonb(m)->>(prefix||'yes_back_odds'))::NUMERIC;lay_price:=(to_jsonb(m)->>(prefix||'yes_lay_odds'))::NUMERIC; ELSE back_price:=(to_jsonb(m)->>(prefix||'no_back_odds'))::NUMERIC;lay_price:=(to_jsonb(m)->>(prefix||'no_lay_odds'))::NUMERIC; END IF;
  IF back_price IS NULL OR lay_price IS NULL THEN RAISE EXCEPTION 'CRICKET_MARKET_ODDS_UNAVAILABLE'; END IF;
  UPDATE public.cricket_betting_markets SET back_odds_a=CASE WHEN p_selection='A' THEN back_price ELSE back_odds_a END,lay_odds_a=CASE WHEN p_selection='A' THEN lay_price ELSE lay_odds_a END,back_odds_b=CASE WHEN p_selection='B' THEN back_price ELSE back_odds_b END,lay_odds_b=CASE WHEN p_selection='B' THEN lay_price ELSE lay_odds_b END,betting_open=TRUE WHERE match_id=p_match_id;
 ELSIF p_market_type='BOOKMAKER' THEN IF NOT m.bookmaker_betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF; UPDATE public.cricket_betting_markets SET back_odds_a=bookmaker_back_odds_a,lay_odds_a=bookmaker_lay_odds_a,back_odds_b=bookmaker_back_odds_b,lay_odds_b=bookmaker_lay_odds_b,betting_open=TRUE WHERE match_id=p_match_id;
 ELSIF p_market_type='TOSS' THEN IF NOT m.toss_betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF; UPDATE public.cricket_betting_markets SET back_odds_a=toss_back_odds_a,lay_odds_a=toss_lay_odds_a,back_odds_b=toss_back_odds_b,lay_odds_b=toss_lay_odds_b,betting_open=TRUE WHERE match_id=p_match_id;
 ELSE IF NOT m.betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF; END IF;
 r:=public.cricket_place_virtual_token_bet(p_match_id,p_user_id,p_selection,p_side,p_stake,p_idempotency_key);
 IF COALESCE((r->>'duplicate')::BOOLEAN,FALSE) AND COALESCE(r->'bet'->>'market_type','MATCH_ODDS')<>p_market_type THEN RAISE EXCEPTION 'CRICKET_IDEMPOTENCY_KEY_REUSED'; END IF;
 bet_id:=(r->'bet'->>'id')::UUID; UPDATE public.cricket_virtual_bets SET market_type=p_market_type WHERE id=bet_id;
 UPDATE public.cricket_betting_markets SET back_odds_a=m.back_odds_a,lay_odds_a=m.lay_odds_a,back_odds_b=m.back_odds_b,lay_odds_b=m.lay_odds_b,betting_open=m.betting_open WHERE match_id=p_match_id;
 RETURN r||jsonb_build_object('marketType',p_market_type);
END $$;
REVOKE ALL ON FUNCTION public.cricket_set_fancy_market(TEXT,TEXT,NUMERIC,NUMERIC,NUMERIC,NUMERIC,NUMERIC,NUMERIC,BOOLEAN,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_set_fancy_market(TEXT,TEXT,NUMERIC,NUMERIC,NUMERIC,NUMERIC,NUMERIC,NUMERIC,BOOLEAN,TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT,TEXT) TO service_role;
NOTIFY pgrst,'reload schema';
