-- Four admin-managed Fancy YES/NO markets per cricket match.
ALTER TABLE public.cricket_betting_markets
  ADD COLUMN IF NOT EXISTS fancy_6_yes_odds NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS fancy_6_no_odds NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS fancy_6_betting_open BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS fancy_10_yes_odds NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS fancy_10_no_odds NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS fancy_10_betting_open BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS fancy_15_yes_odds NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS fancy_15_no_odds NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS fancy_15_betting_open BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS fancy_20_yes_odds NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS fancy_20_no_odds NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS fancy_20_betting_open BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.cricket_virtual_bets
  DROP CONSTRAINT IF EXISTS cricket_virtual_bets_market_type_check;
ALTER TABLE public.cricket_virtual_bets
  ADD CONSTRAINT cricket_virtual_bets_market_type_check CHECK (
    market_type IN ('MATCH_ODDS','BOOKMAKER','TOSS','FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS')
  );

CREATE OR REPLACE FUNCTION public.cricket_set_fancy_market(
  p_match_id TEXT,p_market_type TEXT,p_yes_odds NUMERIC,p_no_odds NUMERIC,
  p_betting_open BOOLEAN,p_actor_id TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_match public.cricket_matches%ROWTYPE; v_market public.cricket_betting_markets%ROWTYPE;
BEGIN
  IF p_market_type NOT IN ('FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS')
     OR p_yes_odds IS NULL OR p_no_odds IS NULL
     OR LEAST(p_yes_odds,p_no_odds)<1.01 OR GREATEST(p_yes_odds,p_no_odds)>1000 THEN
    RAISE EXCEPTION 'INVALID_CRICKET_FANCY_ODDS';
  END IF;
  SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
  IF v_match.status IN ('COMPLETED','ABANDONED') THEN RAISE EXCEPTION 'CRICKET_MATCH_ALREADY_FINISHED'; END IF;
  INSERT INTO public.cricket_betting_markets(match_id,odds_a,odds_b,betting_open,updated_by,updated_at,odds_source)
  VALUES(p_match_id,2.00,2.00,FALSE,p_actor_id,NOW(),'MANUAL_ADMIN')
  ON CONFLICT(match_id) DO NOTHING;

  UPDATE public.cricket_betting_markets SET
    fancy_6_yes_odds=CASE WHEN p_market_type='FANCY_6_OVERS' THEN p_yes_odds ELSE fancy_6_yes_odds END,
    fancy_6_no_odds=CASE WHEN p_market_type='FANCY_6_OVERS' THEN p_no_odds ELSE fancy_6_no_odds END,
    fancy_6_betting_open=CASE WHEN p_market_type='FANCY_6_OVERS' THEN p_betting_open ELSE fancy_6_betting_open END,
    fancy_10_yes_odds=CASE WHEN p_market_type='FANCY_10_OVERS' THEN p_yes_odds ELSE fancy_10_yes_odds END,
    fancy_10_no_odds=CASE WHEN p_market_type='FANCY_10_OVERS' THEN p_no_odds ELSE fancy_10_no_odds END,
    fancy_10_betting_open=CASE WHEN p_market_type='FANCY_10_OVERS' THEN p_betting_open ELSE fancy_10_betting_open END,
    fancy_15_yes_odds=CASE WHEN p_market_type='FANCY_15_OVERS' THEN p_yes_odds ELSE fancy_15_yes_odds END,
    fancy_15_no_odds=CASE WHEN p_market_type='FANCY_15_OVERS' THEN p_no_odds ELSE fancy_15_no_odds END,
    fancy_15_betting_open=CASE WHEN p_market_type='FANCY_15_OVERS' THEN p_betting_open ELSE fancy_15_betting_open END,
    fancy_20_yes_odds=CASE WHEN p_market_type='FANCY_20_OVERS' THEN p_yes_odds ELSE fancy_20_yes_odds END,
    fancy_20_no_odds=CASE WHEN p_market_type='FANCY_20_OVERS' THEN p_no_odds ELSE fancy_20_no_odds END,
    fancy_20_betting_open=CASE WHEN p_market_type='FANCY_20_OVERS' THEN p_betting_open ELSE fancy_20_betting_open END,
    updated_by=p_actor_id,updated_at=NOW()
  WHERE match_id=p_match_id RETURNING * INTO v_market;
  RETURN jsonb_build_object('market',to_jsonb(v_market),'marketType',p_market_type);
END $$;

-- Extend the existing transaction-safe bet adapter. Fancy YES maps to selection A,
-- Fancy NO maps to selection B; only BACK is offered in the player UI.
CREATE OR REPLACE FUNCTION public.cricket_place_virtual_token_bet(
 p_match_id TEXT,p_user_id TEXT,p_selection TEXT,p_side TEXT,p_stake NUMERIC,p_idempotency_key TEXT,p_market_type TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE m public.cricket_betting_markets%ROWTYPE; r JSONB; bet_id UUID;
 yes_odds NUMERIC; no_odds NUMERIC; is_fancy BOOLEAN:=p_market_type LIKE 'FANCY_%';
BEGIN
 IF p_market_type NOT IN ('MATCH_ODDS','BOOKMAKER','TOSS','FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS') THEN
   RAISE EXCEPTION 'INVALID_CRICKET_MARKET_TYPE';
 END IF;
 SELECT * INTO m FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
 IF is_fancy THEN
   IF p_side<>'BACK' THEN RAISE EXCEPTION 'CRICKET_FANCY_BACK_ONLY'; END IF;
   CASE p_market_type
    WHEN 'FANCY_6_OVERS' THEN yes_odds:=m.fancy_6_yes_odds; no_odds:=m.fancy_6_no_odds; IF NOT m.fancy_6_betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
    WHEN 'FANCY_10_OVERS' THEN yes_odds:=m.fancy_10_yes_odds; no_odds:=m.fancy_10_no_odds; IF NOT m.fancy_10_betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
    WHEN 'FANCY_15_OVERS' THEN yes_odds:=m.fancy_15_yes_odds; no_odds:=m.fancy_15_no_odds; IF NOT m.fancy_15_betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
    ELSE yes_odds:=m.fancy_20_yes_odds; no_odds:=m.fancy_20_no_odds; IF NOT m.fancy_20_betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
   END CASE;
   IF yes_odds IS NULL OR no_odds IS NULL THEN RAISE EXCEPTION 'CRICKET_MARKET_ODDS_UNAVAILABLE'; END IF;
   UPDATE public.cricket_betting_markets SET
     back_odds_a=yes_odds,lay_odds_a=yes_odds,back_odds_b=no_odds,lay_odds_b=no_odds,betting_open=TRUE
   WHERE match_id=p_match_id;
 ELSIF p_market_type='BOOKMAKER' THEN
  IF NOT m.bookmaker_betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
  UPDATE public.cricket_betting_markets SET back_odds_a=bookmaker_back_odds_a,lay_odds_a=bookmaker_lay_odds_a,
   back_odds_b=bookmaker_back_odds_b,lay_odds_b=bookmaker_lay_odds_b,betting_open=TRUE WHERE match_id=p_match_id;
 ELSIF p_market_type='TOSS' THEN
  IF NOT m.toss_betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
  UPDATE public.cricket_betting_markets SET back_odds_a=toss_back_odds_a,lay_odds_a=toss_lay_odds_a,
   back_odds_b=toss_back_odds_b,lay_odds_b=toss_lay_odds_b,betting_open=TRUE WHERE match_id=p_match_id;
 ELSE
  IF NOT m.betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
 END IF;
 r:=public.cricket_place_virtual_token_bet(p_match_id,p_user_id,p_selection,p_side,p_stake,p_idempotency_key);
 IF COALESCE((r->>'duplicate')::BOOLEAN,FALSE) AND COALESCE(r->'bet'->>'market_type','MATCH_ODDS')<>p_market_type THEN
  RAISE EXCEPTION 'CRICKET_IDEMPOTENCY_KEY_REUSED';
 END IF;
 bet_id:=(r->'bet'->>'id')::UUID;
 UPDATE public.cricket_virtual_bets SET market_type=p_market_type WHERE id=bet_id;
 UPDATE public.cricket_betting_markets SET
  back_odds_a=m.back_odds_a,lay_odds_a=m.lay_odds_a,back_odds_b=m.back_odds_b,lay_odds_b=m.lay_odds_b,
  betting_open=m.betting_open WHERE match_id=p_match_id;
 RETURN r||jsonb_build_object('marketType',p_market_type);
END $$;

CREATE OR REPLACE FUNCTION public.cricket_settle_virtual_token_bets(
 p_match_id TEXT,p_market_type TEXT,p_outcome TEXT,p_actor_id TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE m public.cricket_betting_markets%ROWTYPE; match_row public.cricket_matches%ROWTYPE; r JSONB;
BEGIN
 IF p_market_type NOT IN ('MATCH_ODDS','BOOKMAKER','TOSS','FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS')
    OR p_outcome NOT IN ('A','B','VOID') THEN RAISE EXCEPTION 'INVALID_CRICKET_BET_OUTCOME'; END IF;
 SELECT * INTO match_row FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
 IF match_row.status NOT IN ('COMPLETED','ABANDONED') THEN RAISE EXCEPTION 'CRICKET_MATCH_MUST_BE_COMPLETED_OR_ABANDONED'; END IF;
 IF p_market_type='TOSS' AND p_outcome<>'VOID' THEN
  IF match_row.toss_winner IS NULL THEN RAISE EXCEPTION 'CRICKET_TOSS_NOT_RECORDED'; END IF;
  IF p_outcome<>(CASE WHEN match_row.toss_winner=match_row.team_a THEN 'A' ELSE 'B' END) THEN
   RAISE EXCEPTION 'TOSS_OUTCOME_MUST_MATCH_RECORDED_TOSS';
  END IF;
 END IF;
 SELECT * INTO m FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MARKET_NOT_FOUND'; END IF;
 UPDATE public.cricket_virtual_bets SET status='PENDING_SETTLEMENT'
  WHERE match_id=p_match_id AND status='OPEN' AND market_type<>p_market_type;
 r:=public.cricket_settle_virtual_token_bets(p_match_id,p_outcome,p_actor_id);
 UPDATE public.cricket_virtual_bets SET status='OPEN'
  WHERE match_id=p_match_id AND status='PENDING_SETTLEMENT';
 UPDATE public.cricket_betting_markets SET
  betting_open=CASE WHEN p_market_type='MATCH_ODDS' THEN FALSE ELSE m.betting_open END,
  bookmaker_betting_open=CASE WHEN p_market_type='BOOKMAKER' THEN FALSE ELSE m.bookmaker_betting_open END,
  toss_betting_open=CASE WHEN p_market_type='TOSS' THEN FALSE ELSE m.toss_betting_open END,
  fancy_6_betting_open=CASE WHEN p_market_type='FANCY_6_OVERS' THEN FALSE ELSE m.fancy_6_betting_open END,
  fancy_10_betting_open=CASE WHEN p_market_type='FANCY_10_OVERS' THEN FALSE ELSE m.fancy_10_betting_open END,
  fancy_15_betting_open=CASE WHEN p_market_type='FANCY_15_OVERS' THEN FALSE ELSE m.fancy_15_betting_open END,
  fancy_20_betting_open=CASE WHEN p_market_type='FANCY_20_OVERS' THEN FALSE ELSE m.fancy_20_betting_open END,
  updated_by=p_actor_id,updated_at=NOW()
 WHERE match_id=p_match_id;
 RETURN r||jsonb_build_object('marketType',p_market_type);
END $$;

REVOKE ALL ON FUNCTION public.cricket_set_fancy_market(TEXT,TEXT,NUMERIC,NUMERIC,BOOLEAN,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_set_fancy_market(TEXT,TEXT,NUMERIC,NUMERIC,BOOLEAN,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT,TEXT) TO service_role;
NOTIFY pgrst,'reload schema';
