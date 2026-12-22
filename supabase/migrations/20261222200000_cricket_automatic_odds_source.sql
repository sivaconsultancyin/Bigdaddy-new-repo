-- Keep automatically generated cricket prices clearly marked as model-driven.
-- The score-driven RPC reuses the legacy atomic market writer, then restores the
-- AUTO_MODEL source marker and persists the probability used by the pricing engine.
CREATE OR REPLACE FUNCTION public.cricket_set_score_driven_market_priced(
  p_match_id TEXT,p_market_type TEXT,p_back_odds_a NUMERIC,p_lay_odds_a NUMERIC,
  p_back_odds_b NUMERIC,p_lay_odds_b NUMERIC,p_betting_open BOOLEAN,p_actor_id TEXT,
  p_margin_bps INTEGER,p_fair_odds JSONB,p_effective_odds JSONB,p_score_snapshot JSONB
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE
  result JSONB;
  v_probability NUMERIC;
BEGIN
  IF p_market_type NOT IN ('MATCH_ODDS','BOOKMAKER') THEN
    RAISE EXCEPTION 'INVALID_SCORE_DRIVEN_MARKET_TYPE';
  END IF;
  IF p_margin_bps NOT BETWEEN 0 AND 1000 THEN
    RAISE EXCEPTION 'INVALID_MARKET_MARGIN_BPS';
  END IF;
  IF p_score_snapshot IS NULL THEN RAISE EXCEPTION 'SCORE_SNAPSHOT_REQUIRED'; END IF;
  v_probability:=NULLIF(p_score_snapshot->>'probabilityA','')::NUMERIC;
  IF v_probability IS NULL OR v_probability<=0 OR v_probability>=1 THEN
    RAISE EXCEPTION 'VALID_SCORE_DRIVEN_PROBABILITY_REQUIRED';
  END IF;

  result:=public.cricket_set_manual_market(
    p_match_id,p_market_type,p_back_odds_a,p_lay_odds_a,
    p_back_odds_b,p_lay_odds_b,p_betting_open,p_actor_id
  );

  UPDATE public.cricket_betting_markets
     SET odds_source='AUTO_MODEL',
         probability_a=CASE WHEN p_market_type='MATCH_ODDS' THEN v_probability ELSE probability_a END,
         updated_at=NOW()
   WHERE match_id=p_match_id;

  INSERT INTO public.cricket_market_pricing(
    match_id,market_type,margin_bps,fair_odds,effective_odds,updated_by,updated_at,pricing_mode,score_snapshot
  ) VALUES (
    p_match_id,p_market_type,p_margin_bps,p_fair_odds,p_effective_odds,p_actor_id,NOW(),'SCORE_DRIVEN',p_score_snapshot
  )
  ON CONFLICT(match_id,market_type) DO UPDATE SET
    margin_bps=EXCLUDED.margin_bps,fair_odds=EXCLUDED.fair_odds,
    effective_odds=EXCLUDED.effective_odds,updated_by=EXCLUDED.updated_by,
    updated_at=NOW(),pricing_mode='SCORE_DRIVEN',score_snapshot=EXCLUDED.score_snapshot;

  INSERT INTO public.cricket_market_pricing_audit(
    match_id,market_type,margin_bps,fair_odds,effective_odds,actor_id,score_snapshot
  ) VALUES (
    p_match_id,p_market_type,p_margin_bps,p_fair_odds,p_effective_odds,p_actor_id,p_score_snapshot
  );

  RETURN COALESCE(result,'{}'::JSONB)||jsonb_build_object(
    'marginBps',p_margin_bps,'effectiveOdds',p_effective_odds,'pricingMode','SCORE_DRIVEN',
    'probabilityA',v_probability
  );
END $function$;

REVOKE ALL ON FUNCTION public.cricket_set_score_driven_market_priced(TEXT,TEXT,NUMERIC,NUMERIC,NUMERIC,NUMERIC,BOOLEAN,TEXT,INTEGER,JSONB,JSONB,JSONB)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_set_score_driven_market_priced(TEXT,TEXT,NUMERIC,NUMERIC,NUMERIC,NUMERIC,BOOLEAN,TEXT,INTEGER,JSONB,JSONB,JSONB)
  TO service_role;
NOTIFY pgrst,'reload schema';
