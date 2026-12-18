-- Persist fair inputs and the exact effective odds used for each Cricket market.
-- All prices remain virtual-token market prices; this does not alter wallet/settlement flows.
CREATE TABLE IF NOT EXISTS public.cricket_market_pricing (
  match_id TEXT NOT NULL,
  market_type TEXT NOT NULL CHECK (market_type IN (
    'MATCH_ODDS','BOOKMAKER','TOSS','FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS'
  )),
  margin_bps INTEGER NOT NULL DEFAULT 250 CHECK (margin_bps BETWEEN 0 AND 1000),
  fair_odds JSONB NOT NULL,
  effective_odds JSONB NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (match_id, market_type)
);

CREATE TABLE IF NOT EXISTS public.cricket_market_pricing_audit (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  match_id TEXT NOT NULL,
  market_type TEXT NOT NULL,
  margin_bps INTEGER NOT NULL CHECK (margin_bps BETWEEN 0 AND 1000),
  fair_odds JSONB NOT NULL,
  effective_odds JSONB NOT NULL,
  actor_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.cricket_market_pricing ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_market_pricing_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_market_pricing ADD COLUMN IF NOT EXISTS pricing_mode TEXT NOT NULL DEFAULT 'MANUAL' CHECK (pricing_mode IN ('MANUAL','SCORE_DRIVEN'));
ALTER TABLE public.cricket_market_pricing ADD COLUMN IF NOT EXISTS score_snapshot JSONB;
ALTER TABLE public.cricket_market_pricing_audit ADD COLUMN IF NOT EXISTS score_snapshot JSONB;
REVOKE ALL ON public.cricket_market_pricing, public.cricket_market_pricing_audit FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.cricket_market_pricing TO service_role;
GRANT SELECT, INSERT ON public.cricket_market_pricing_audit TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.cricket_market_pricing_audit_id_seq TO service_role;

-- A single transaction writes market odds, pricing metadata and audit history.
CREATE OR REPLACE FUNCTION public.cricket_set_manual_market_priced(
  p_match_id TEXT,p_market_type TEXT,p_back_odds_a NUMERIC,p_lay_odds_a NUMERIC,
  p_back_odds_b NUMERIC,p_lay_odds_b NUMERIC,p_betting_open BOOLEAN,p_actor_id TEXT,
  p_margin_bps INTEGER,p_fair_odds JSONB,p_effective_odds JSONB
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result JSONB;
BEGIN
  IF p_margin_bps NOT BETWEEN 0 AND 1000 THEN RAISE EXCEPTION 'INVALID_MARKET_MARGIN_BPS'; END IF;
  result:=public.cricket_set_manual_market(p_match_id,p_market_type,p_back_odds_a,p_lay_odds_a,
    p_back_odds_b,p_lay_odds_b,p_betting_open,p_actor_id);
  INSERT INTO public.cricket_market_pricing(match_id,market_type,margin_bps,fair_odds,effective_odds,updated_by,updated_at)
  VALUES(p_match_id,p_market_type,p_margin_bps,p_fair_odds,p_effective_odds,p_actor_id,NOW())
  ON CONFLICT(match_id,market_type) DO UPDATE SET margin_bps=EXCLUDED.margin_bps,
    fair_odds=EXCLUDED.fair_odds,effective_odds=EXCLUDED.effective_odds,updated_by=EXCLUDED.updated_by,updated_at=NOW(),pricing_mode='MANUAL',score_snapshot=NULL;
  INSERT INTO public.cricket_market_pricing_audit(match_id,market_type,margin_bps,fair_odds,effective_odds,actor_id)
  VALUES(p_match_id,p_market_type,p_margin_bps,p_fair_odds,p_effective_odds,p_actor_id);
  RETURN COALESCE(result,'{}'::JSONB)||jsonb_build_object('marginBps',p_margin_bps,'effectiveOdds',p_effective_odds);
END $$;

CREATE OR REPLACE FUNCTION public.cricket_set_fancy_market_v2_priced(
  p_match_id TEXT,p_market_type TEXT,p_score_line NUMERIC,p_yes_odds NUMERIC,p_no_odds NUMERIC,
  p_innings SMALLINT,p_betting_open BOOLEAN,p_actor_id TEXT,p_margin_bps INTEGER,
  p_fair_odds JSONB,p_effective_odds JSONB
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result JSONB;
BEGIN
  IF p_margin_bps NOT BETWEEN 0 AND 1000 THEN RAISE EXCEPTION 'INVALID_MARKET_MARGIN_BPS'; END IF;
  result:=public.cricket_set_fancy_market_v2(p_match_id,p_market_type,p_score_line,p_yes_odds,p_no_odds,p_innings,p_betting_open,p_actor_id);
  INSERT INTO public.cricket_market_pricing(match_id,market_type,margin_bps,fair_odds,effective_odds,updated_by,updated_at)
  VALUES(p_match_id,p_market_type,p_margin_bps,p_fair_odds,p_effective_odds,p_actor_id,NOW())
  ON CONFLICT(match_id,market_type) DO UPDATE SET margin_bps=EXCLUDED.margin_bps,
    fair_odds=EXCLUDED.fair_odds,effective_odds=EXCLUDED.effective_odds,updated_by=EXCLUDED.updated_by,updated_at=NOW(),pricing_mode='MANUAL',score_snapshot=NULL;
  INSERT INTO public.cricket_market_pricing_audit(match_id,market_type,margin_bps,fair_odds,effective_odds,actor_id)
  VALUES(p_match_id,p_market_type,p_margin_bps,p_fair_odds,p_effective_odds,p_actor_id);
  RETURN COALESCE(result,'{}'::JSONB)||jsonb_build_object('marginBps',p_margin_bps,'effectiveOdds',p_effective_odds);
END $$;


-- Dedicated score-driven path records the exact score used for every automatic repricing.
CREATE OR REPLACE FUNCTION public.cricket_set_score_driven_market_priced(
  p_match_id TEXT,p_market_type TEXT,p_back_odds_a NUMERIC,p_lay_odds_a NUMERIC,
  p_back_odds_b NUMERIC,p_lay_odds_b NUMERIC,p_betting_open BOOLEAN,p_actor_id TEXT,
  p_margin_bps INTEGER,p_fair_odds JSONB,p_effective_odds JSONB,p_score_snapshot JSONB
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $
DECLARE result JSONB;
BEGIN
  IF p_market_type NOT IN ('MATCH_ODDS','BOOKMAKER') THEN RAISE EXCEPTION 'INVALID_SCORE_DRIVEN_MARKET_TYPE'; END IF;
  IF p_margin_bps NOT BETWEEN 0 AND 1000 THEN RAISE EXCEPTION 'INVALID_MARKET_MARGIN_BPS'; END IF;
  IF p_score_snapshot IS NULL THEN RAISE EXCEPTION 'SCORE_SNAPSHOT_REQUIRED'; END IF;
  result:=public.cricket_set_manual_market(p_match_id,p_market_type,p_back_odds_a,p_lay_odds_a,
    p_back_odds_b,p_lay_odds_b,p_betting_open,p_actor_id);
  INSERT INTO public.cricket_market_pricing(match_id,market_type,margin_bps,fair_odds,effective_odds,updated_by,updated_at,pricing_mode,score_snapshot)
  VALUES(p_match_id,p_market_type,p_margin_bps,p_fair_odds,p_effective_odds,p_actor_id,NOW(),'SCORE_DRIVEN',p_score_snapshot)
  ON CONFLICT(match_id,market_type) DO UPDATE SET margin_bps=EXCLUDED.margin_bps,
    fair_odds=EXCLUDED.fair_odds,effective_odds=EXCLUDED.effective_odds,updated_by=EXCLUDED.updated_by,
    updated_at=NOW(),pricing_mode='SCORE_DRIVEN',score_snapshot=EXCLUDED.score_snapshot;
  INSERT INTO public.cricket_market_pricing_audit(match_id,market_type,margin_bps,fair_odds,effective_odds,actor_id,score_snapshot)
  VALUES(p_match_id,p_market_type,p_margin_bps,p_fair_odds,p_effective_odds,p_actor_id,p_score_snapshot);
  RETURN COALESCE(result,'{}'::JSONB)||jsonb_build_object('marginBps',p_margin_bps,'effectiveOdds',p_effective_odds,'pricingMode','SCORE_DRIVEN');
END $;

REVOKE ALL ON FUNCTION public.cricket_set_manual_market_priced(TEXT,TEXT,NUMERIC,NUMERIC,NUMERIC,NUMERIC,BOOLEAN,TEXT,INTEGER,JSONB,JSONB) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cricket_set_fancy_market_v2_priced(TEXT,TEXT,NUMERIC,NUMERIC,NUMERIC,SMALLINT,BOOLEAN,TEXT,INTEGER,JSONB,JSONB) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_set_manual_market_priced(TEXT,TEXT,NUMERIC,NUMERIC,NUMERIC,NUMERIC,BOOLEAN,TEXT,INTEGER,JSONB,JSONB) TO service_role;
REVOKE ALL ON FUNCTION public.cricket_set_score_driven_market_priced(TEXT,TEXT,NUMERIC,NUMERIC,NUMERIC,NUMERIC,BOOLEAN,TEXT,INTEGER,JSONB,JSONB,JSONB) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_set_score_driven_market_priced(TEXT,TEXT,NUMERIC,NUMERIC,NUMERIC,NUMERIC,BOOLEAN,TEXT,INTEGER,JSONB,JSONB,JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.cricket_set_fancy_market_v2_priced(TEXT,TEXT,NUMERIC,NUMERIC,NUMERIC,SMALLINT,BOOLEAN,TEXT,INTEGER,JSONB,JSONB) TO service_role;
NOTIFY pgrst,'reload schema';
