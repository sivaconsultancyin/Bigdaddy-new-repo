-- Add independent manually managed cricket markets for Match Odds, Bookmaker, and Toss.
ALTER TABLE public.cricket_betting_markets
  ADD COLUMN IF NOT EXISTS bookmaker_back_odds_a NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS bookmaker_lay_odds_a NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS bookmaker_back_odds_b NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS bookmaker_lay_odds_b NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS toss_back_odds_a NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS toss_lay_odds_a NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS toss_back_odds_b NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS toss_lay_odds_b NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS bookmaker_betting_open BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS toss_betting_open BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.cricket_virtual_bets
  ADD COLUMN IF NOT EXISTS market_type TEXT NOT NULL DEFAULT 'MATCH_ODDS';
ALTER TABLE public.cricket_virtual_bets
  DROP CONSTRAINT IF EXISTS cricket_virtual_bets_market_type_check;
ALTER TABLE public.cricket_virtual_bets
  ADD CONSTRAINT cricket_virtual_bets_market_type_check
  CHECK (market_type IN ('MATCH_ODDS','BOOKMAKER','TOSS'));

CREATE INDEX IF NOT EXISTS idx_cricket_virtual_bets_market
  ON public.cricket_virtual_bets(match_id,market_type,status,created_at DESC);

-- Manual odds are set independently per market. Existing match-odds columns remain compatible.
CREATE OR REPLACE FUNCTION public.cricket_set_manual_market(
  p_match_id TEXT,
  p_market_type TEXT,
  p_back_odds_a NUMERIC,
  p_lay_odds_a NUMERIC,
  p_back_odds_b NUMERIC,
  p_lay_odds_b NUMERIC,
  p_betting_open BOOLEAN,
  p_actor_id TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_match public.cricket_matches%ROWTYPE;
  v_market public.cricket_betting_markets%ROWTYPE;
BEGIN
  IF p_market_type NOT IN ('MATCH_ODDS','BOOKMAKER','TOSS') THEN
    RAISE EXCEPTION 'INVALID_CRICKET_MARKET_TYPE';
  END IF;
  IF LEAST(p_back_odds_a,p_lay_odds_a,p_back_odds_b,p_lay_odds_b) < 1.01
     OR GREATEST(p_back_odds_a,p_lay_odds_a,p_back_odds_b,p_lay_odds_b) > 1000 THEN
    RAISE EXCEPTION 'INVALID_CRICKET_ODDS';
  END IF;
  SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
  IF v_match.status IN ('COMPLETED','ABANDONED') THEN
    RAISE EXCEPTION 'CRICKET_MATCH_ALREADY_FINISHED';
  END IF;

  INSERT INTO public.cricket_betting_markets(
    match_id,odds_a,odds_b,back_odds_a,lay_odds_a,back_odds_b,lay_odds_b,
    betting_open,updated_by,updated_at,odds_source
  ) VALUES (
    p_match_id,p_back_odds_a,p_back_odds_b,
    CASE WHEN p_market_type='MATCH_ODDS' THEN p_back_odds_a ELSE NULL END,
    CASE WHEN p_market_type='MATCH_ODDS' THEN p_lay_odds_a ELSE NULL END,
    CASE WHEN p_market_type='MATCH_ODDS' THEN p_back_odds_b ELSE NULL END,
    CASE WHEN p_market_type='MATCH_ODDS' THEN p_lay_odds_b ELSE NULL END,
    CASE WHEN p_market_type='MATCH_ODDS' THEN p_betting_open ELSE FALSE END,
    p_actor_id,NOW(),'MANUAL_ADMIN'
  )
  ON CONFLICT(match_id) DO NOTHING;

  IF p_market_type='MATCH_ODDS' THEN
    UPDATE public.cricket_betting_markets SET
      odds_a=p_back_odds_a,odds_b=p_back_odds_b,
      back_odds_a=p_back_odds_a,lay_odds_a=p_lay_odds_a,
      back_odds_b=p_back_odds_b,lay_odds_b=p_lay_odds_b,
      betting_open=p_betting_open,odds_source='MANUAL_ADMIN',
      updated_by=p_actor_id,updated_at=NOW()
    WHERE match_id=p_match_id;
  ELSIF p_market_type='BOOKMAKER' THEN
    UPDATE public.cricket_betting_markets SET
      bookmaker_back_odds_a=p_back_odds_a,bookmaker_lay_odds_a=p_lay_odds_a,
      bookmaker_back_odds_b=p_back_odds_b,bookmaker_lay_odds_b=p_lay_odds_b,
      bookmaker_betting_open=p_betting_open,updated_by=p_actor_id,updated_at=NOW()
    WHERE match_id=p_match_id;
  ELSE
    UPDATE public.cricket_betting_markets SET
      toss_back_odds_a=p_back_odds_a,toss_lay_odds_a=p_lay_odds_a,
      toss_back_odds_b=p_back_odds_b,toss_lay_odds_b=p_lay_odds_b,
      toss_betting_open=p_betting_open,updated_by=p_actor_id,updated_at=NOW()
    WHERE match_id=p_match_id;
  END IF;
  SELECT * INTO v_market FROM public.cricket_betting_markets WHERE match_id=p_match_id;
  RETURN jsonb_build_object('market',to_jsonb(v_market),'marketType',p_market_type);
END $$;

REVOKE ALL ON FUNCTION public.cricket_set_manual_market(TEXT,TEXT,NUMERIC,NUMERIC,NUMERIC,NUMERIC,BOOLEAN,TEXT)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_set_manual_market(TEXT,TEXT,NUMERIC,NUMERIC,NUMERIC,NUMERIC,BOOLEAN,TEXT)
  TO service_role;
NOTIFY pgrst,'reload schema';
