-- Cricket scores are transient (memory/Redis + live Provider API); only bets and settlement records persist.
-- Keep match/fixture identity and market metadata for bet references, but remove score payloads.

DROP TRIGGER IF EXISTS trg_cricket_archive_live_delivery ON public.cricket_deliveries;
DROP TRIGGER IF EXISTS trg_cricket_archive_live_match ON public.cricket_matches;

DELETE FROM public.cricket_provider_live_score_snapshots;
DELETE FROM public.cricket_provider_live_scores;
DELETE FROM public.cricket_deliveries;
DELETE FROM public.cricket_data_score_snapshots;
DELETE FROM public.cricket_data_deliveries;
DELETE FROM public.cricket_data_player_match_stats;
DELETE FROM public.cricket_data_innings;
UPDATE public.cricket_data_matches SET winner=NULL,result=NULL,raw_payload='{}'::jsonb;
UPDATE public.cricket_data_import_records SET raw_payload='{}'::jsonb;

UPDATE public.cricket_matches SET current_innings=1,runs=0,wickets=0,legal_balls=0,extras=0,
  target=NULL,batting_team=NULL,bowling_team=NULL,innings_scores='[]'::jsonb,result=NULL,
  striker=NULL,non_striker=NULL,current_bowler=NULL;

UPDATE public.cricket_market_pricing SET score_snapshot=NULL WHERE score_snapshot IS NOT NULL;
UPDATE public.cricket_market_pricing_audit SET score_snapshot=NULL WHERE score_snapshot IS NOT NULL;
UPDATE public.exchange_markets SET score_snapshot=NULL WHERE sport='CRICKET' AND score_snapshot IS NOT NULL;
UPDATE public.exchange_events SET payload=payload-'scoreSnapshot' WHERE payload ? 'scoreSnapshot';
UPDATE public.exchange_audit_logs SET details=details-'scoreSnapshot' WHERE details ? 'scoreSnapshot';

CREATE OR REPLACE FUNCTION public.cricket_import_historical_match(p_batch_id UUID,p_payload JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $fn$
BEGIN
  RAISE EXCEPTION 'CRICKET_SCORE_PERSISTENCE_DISABLED';
END;
$fn$;
REVOKE ALL ON FUNCTION public.cricket_import_historical_match(UUID,JSONB)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.cricket_reject_provider_score_storage()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $fn$
BEGIN
  RAISE EXCEPTION 'CRICKET_SCORE_PERSISTENCE_DISABLED';
END;
$fn$;
DROP TRIGGER IF EXISTS cricket_provider_live_scores_transient_only ON public.cricket_provider_live_scores;
CREATE TRIGGER cricket_provider_live_scores_transient_only
BEFORE INSERT OR UPDATE ON public.cricket_provider_live_scores
FOR EACH ROW EXECUTE FUNCTION public.cricket_reject_provider_score_storage();
DROP TRIGGER IF EXISTS cricket_provider_score_snapshots_transient_only ON public.cricket_provider_live_score_snapshots;
CREATE TRIGGER cricket_provider_score_snapshots_transient_only
BEFORE INSERT OR UPDATE ON public.cricket_provider_live_score_snapshots
FOR EACH ROW EXECUTE FUNCTION public.cricket_reject_provider_score_storage();

-- Never persist raw score snapshots in market-pricing or exchange event/audit payloads.
CREATE OR REPLACE FUNCTION public.cricket_strip_persisted_score_snapshot()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $fn$
BEGIN
  NEW.score_snapshot := NULL;
  RETURN NEW;
END;
$fn$;
DROP TRIGGER IF EXISTS cricket_market_pricing_score_snapshot_null ON public.cricket_market_pricing;
CREATE TRIGGER cricket_market_pricing_score_snapshot_null
BEFORE INSERT OR UPDATE ON public.cricket_market_pricing
FOR EACH ROW EXECUTE FUNCTION public.cricket_strip_persisted_score_snapshot();
DROP TRIGGER IF EXISTS cricket_market_pricing_audit_score_snapshot_null ON public.cricket_market_pricing_audit;
CREATE TRIGGER cricket_market_pricing_audit_score_snapshot_null
BEFORE INSERT OR UPDATE ON public.cricket_market_pricing_audit
FOR EACH ROW EXECUTE FUNCTION public.cricket_strip_persisted_score_snapshot();
DROP TRIGGER IF EXISTS exchange_markets_score_snapshot_null ON public.exchange_markets;
CREATE TRIGGER exchange_markets_score_snapshot_null
BEFORE INSERT OR UPDATE ON public.exchange_markets
FOR EACH ROW WHEN (NEW.sport = 'CRICKET')
EXECUTE FUNCTION public.cricket_strip_persisted_score_snapshot();

CREATE OR REPLACE FUNCTION public.cricket_strip_exchange_event_score()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $fn$
BEGIN
  NEW.payload := COALESCE(NEW.payload,'{}'::jsonb) - 'scoreSnapshot';
  RETURN NEW;
END;
$fn$;
DROP TRIGGER IF EXISTS exchange_events_score_payload_transient_only ON public.exchange_events;
CREATE TRIGGER exchange_events_score_payload_transient_only
BEFORE INSERT OR UPDATE ON public.exchange_events
FOR EACH ROW EXECUTE FUNCTION public.cricket_strip_exchange_event_score();

CREATE OR REPLACE FUNCTION public.cricket_strip_exchange_audit_score()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $fn$
BEGIN
  NEW.details := COALESCE(NEW.details,'{}'::jsonb) - 'scoreSnapshot';
  RETURN NEW;
END;
$fn$;
DROP TRIGGER IF EXISTS exchange_audit_score_payload_transient_only ON public.exchange_audit_logs;
CREATE TRIGGER exchange_audit_score_payload_transient_only
BEFORE INSERT OR UPDATE ON public.exchange_audit_logs
FOR EACH ROW EXECUTE FUNCTION public.cricket_strip_exchange_audit_score();

-- Guard against legacy/provider/manual scoring paths reintroducing persisted score state.
CREATE OR REPLACE FUNCTION public.cricket_keep_scores_transient()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.current_innings := 1;
    NEW.runs := 0;
    NEW.wickets := 0;
    NEW.legal_balls := 0;
    NEW.extras := 0;
    NEW.target := NULL;
    NEW.batting_team := NULL;
    NEW.bowling_team := NULL;
    NEW.innings_scores := '[]'::jsonb;
    NEW.result := NULL;
    NEW.striker := NULL;
    NEW.non_striker := NULL;
    NEW.current_bowler := NULL;
  ELSE
    IF NEW.current_innings IS DISTINCT FROM OLD.current_innings OR
       NEW.runs IS DISTINCT FROM OLD.runs OR
       NEW.wickets IS DISTINCT FROM OLD.wickets OR
       NEW.legal_balls IS DISTINCT FROM OLD.legal_balls OR
       NEW.extras IS DISTINCT FROM OLD.extras OR
       NEW.target IS DISTINCT FROM OLD.target OR
       NEW.batting_team IS DISTINCT FROM OLD.batting_team OR
       NEW.bowling_team IS DISTINCT FROM OLD.bowling_team OR
       NEW.innings_scores IS DISTINCT FROM OLD.innings_scores OR
       NEW.result IS DISTINCT FROM OLD.result OR
       NEW.striker IS DISTINCT FROM OLD.striker OR
       NEW.non_striker IS DISTINCT FROM OLD.non_striker OR
       NEW.current_bowler IS DISTINCT FROM OLD.current_bowler THEN
      RAISE EXCEPTION 'CRICKET_SCORE_PERSISTENCE_DISABLED';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cricket_matches_keep_scores_transient ON public.cricket_matches;
CREATE TRIGGER cricket_matches_keep_scores_transient
BEFORE INSERT OR UPDATE ON public.cricket_matches
FOR EACH ROW EXECUTE FUNCTION public.cricket_keep_scores_transient();

CREATE OR REPLACE FUNCTION public.cricket_reject_persisted_delivery()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $fn$
BEGIN
  RAISE EXCEPTION 'CRICKET_SCORE_PERSISTENCE_DISABLED';
END;
$fn$;
DROP TRIGGER IF EXISTS cricket_deliveries_transient_only ON public.cricket_deliveries;
CREATE TRIGGER cricket_deliveries_transient_only
BEFORE INSERT ON public.cricket_deliveries
FOR EACH ROW EXECUTE FUNCTION public.cricket_reject_persisted_delivery();

-- Score-derived odds continue using the existing engine. The probability is consumed
-- inside this transaction, but the underlying score snapshot is never written.
CREATE OR REPLACE FUNCTION public.cricket_set_score_driven_market_priced(
  p_match_id TEXT,p_market_type TEXT,p_back_odds_a NUMERIC,p_lay_odds_a NUMERIC,
  p_back_odds_b NUMERIC,p_lay_odds_b NUMERIC,p_betting_open BOOLEAN,p_actor_id TEXT,
  p_margin_bps INTEGER,p_fair_odds JSONB,p_effective_odds JSONB,p_score_snapshot JSONB
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE result JSONB; v_probability NUMERIC;
BEGIN
  IF p_market_type NOT IN ('MATCH_ODDS','BOOKMAKER') THEN RAISE EXCEPTION 'INVALID_SCORE_DRIVEN_MARKET_TYPE'; END IF;
  IF p_margin_bps NOT BETWEEN 0 AND 1000 THEN RAISE EXCEPTION 'INVALID_MARKET_MARGIN_BPS'; END IF;
  IF p_score_snapshot IS NULL THEN RAISE EXCEPTION 'SCORE_SNAPSHOT_REQUIRED'; END IF;
  v_probability:=NULLIF(p_score_snapshot->>'probabilityA','')::NUMERIC;
  IF v_probability IS NULL OR v_probability<=0 OR v_probability>=1 THEN
    RAISE EXCEPTION 'VALID_SCORE_DRIVEN_PROBABILITY_REQUIRED';
  END IF;
  result:=public.cricket_set_manual_market(p_match_id,p_market_type,p_back_odds_a,p_lay_odds_a,
    p_back_odds_b,p_lay_odds_b,p_betting_open,p_actor_id);
  UPDATE public.cricket_betting_markets SET odds_source='AUTO_MODEL',
    probability_a=CASE WHEN p_market_type='MATCH_ODDS' THEN v_probability ELSE probability_a END,
    updated_at=NOW() WHERE match_id=p_match_id;
  INSERT INTO public.cricket_market_pricing(
    match_id,market_type,margin_bps,fair_odds,effective_odds,updated_by,updated_at,pricing_mode,score_snapshot
  ) VALUES(p_match_id,p_market_type,p_margin_bps,p_fair_odds,p_effective_odds,p_actor_id,NOW(),'SCORE_DRIVEN',NULL)
  ON CONFLICT(match_id,market_type) DO UPDATE SET margin_bps=EXCLUDED.margin_bps,
    fair_odds=EXCLUDED.fair_odds,effective_odds=EXCLUDED.effective_odds,updated_by=EXCLUDED.updated_by,
    updated_at=NOW(),pricing_mode='SCORE_DRIVEN',score_snapshot=NULL;
  INSERT INTO public.cricket_market_pricing_audit(
    match_id,market_type,margin_bps,fair_odds,effective_odds,actor_id,score_snapshot
  ) VALUES(p_match_id,p_market_type,p_margin_bps,p_fair_odds,p_effective_odds,p_actor_id,NULL);
  RETURN COALESCE(result,'{}'::JSONB)||jsonb_build_object('marginBps',p_margin_bps,
    'effectiveOdds',p_effective_odds,'pricingMode','SCORE_DRIVEN','probabilityA',v_probability);
END; $function$;

CREATE OR REPLACE FUNCTION public.exchange_update_fair_odds(
  p_market_id text,p_probability_a numeric,p_fair_odds_a numeric,p_fair_odds_b numeric,
  p_score_snapshot jsonb,p_updated_at timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE v_market public.exchange_markets%ROWTYPE; v_now timestamptz:=now();
BEGIN
  IF p_probability_a IS NULL OR p_probability_a<=0 OR p_probability_a>=1 OR
     p_fair_odds_a IS NULL OR p_fair_odds_a<1.01 OR p_fair_odds_a>1000 OR
     p_fair_odds_b IS NULL OR p_fair_odds_b<1.01 OR p_fair_odds_b>1000 OR
     p_score_snapshot IS NULL OR p_updated_at IS NULL THEN
    RAISE EXCEPTION 'INVALID_EXCHANGE_FAIR_ODDS';
  END IF;
  SELECT * INTO v_market FROM public.exchange_markets WHERE id=p_market_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'EXCHANGE_MARKET_NOT_FOUND'; END IF;
  IF v_market.status='SETTLED' THEN RAISE EXCEPTION 'EXCHANGE_MARKET_ALREADY_SETTLED'; END IF;
  IF v_market.last_score_at IS NOT NULL AND p_updated_at<v_market.last_score_at THEN
    RETURN to_jsonb(v_market)||jsonb_build_object('staleUpdateIgnored',true);
  END IF;
  UPDATE public.exchange_markets SET fair_probability_a=p_probability_a,fair_odds_a=p_fair_odds_a,
    fair_odds_b=p_fair_odds_b,score_snapshot=NULL,last_score_at=p_updated_at,
    event_status=upper(COALESCE(p_score_snapshot->>'status',event_status)),fair_odds_updated_at=v_now,
    status=CASE WHEN enabled AND p_score_snapshot->>'status'='LIVE' AND status IN ('OPEN','SUSPENDED') THEN 'IN_PLAY' ELSE status END,
    sequence=sequence+1,updated_at=v_now
   WHERE id=p_market_id RETURNING * INTO v_market;
  INSERT INTO public.exchange_events(market_id,sequence,event_type,payload,created_at)
  VALUES(p_market_id,v_market.sequence,'FAIR_ODDS_UPDATED',
    jsonb_build_object('probabilityA',p_probability_a,'fairOddsA',p_fair_odds_a,'fairOddsB',p_fair_odds_b,
      'updatedAt',p_updated_at),v_now);
  RETURN to_jsonb(v_market);
END; $function$;

-- Fancy market cutoffs must use the transient provider score, not database score columns.
CREATE OR REPLACE FUNCTION public.cricket_place_virtual_token_bet(
  p_match_id text,p_user_id text,p_selection text,p_side text,p_stake numeric,
  p_idempotency_key text,p_market_type text,p_live_score_snapshot jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE
  v_fancy_innings integer;
  v_current_innings integer;
  v_legal_balls integer;
  v_wickets integer;
  v_overs_limit integer;
  v_score_updated_at timestamptz;
BEGIN
  IF p_market_type LIKE 'FANCY_%' THEN
    IF p_live_score_snapshot IS NULL OR upper(COALESCE(p_live_score_snapshot->>'status',''))<>'LIVE' THEN
      RAISE EXCEPTION 'CRICKET_LIVE_SCORE_UNAVAILABLE';
    END IF;
    v_current_innings:=NULLIF(COALESCE(p_live_score_snapshot->>'currentInnings',p_live_score_snapshot->>'current_innings'),'')::integer;
    v_legal_balls:=NULLIF(COALESCE(p_live_score_snapshot->>'legalBalls',p_live_score_snapshot->>'legal_balls'),'')::integer;
    v_wickets:=NULLIF(p_live_score_snapshot->>'wickets','')::integer;
    v_score_updated_at:=NULLIF(p_live_score_snapshot->>'updatedAt','')::timestamptz;
    IF v_current_innings IS NULL OR v_current_innings NOT BETWEEN 1 AND 4 OR v_legal_balls IS NULL OR v_legal_balls<0 OR
       v_wickets IS NULL OR v_wickets NOT BETWEEN 0 AND 10 OR v_score_updated_at IS NULL OR
       v_score_updated_at<NOW()-INTERVAL '3 minutes' OR v_score_updated_at>NOW()+INTERVAL '2 minutes' THEN
      RAISE EXCEPTION 'CRICKET_LIVE_SCORE_UNAVAILABLE';
    END IF;
    SELECT fancy_innings INTO v_fancy_innings
      FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE;
    IF NOT FOUND OR v_fancy_innings IS NULL THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
    IF p_market_type='FANCY_6_OVERS' THEN v_overs_limit:=6;
    ELSIF p_market_type='FANCY_10_OVERS' THEN v_overs_limit:=10;
    ELSIF p_market_type='FANCY_15_OVERS' THEN v_overs_limit:=15;
    ELSE v_overs_limit:=20;
    END IF;
    IF v_current_innings>v_fancy_innings OR
       (v_current_innings=v_fancy_innings AND (v_legal_balls>=v_overs_limit*6 OR v_wickets>=10)) THEN
      RAISE EXCEPTION 'CRICKET_BETTING_CLOSED';
    END IF;
  END IF;
  RETURN public.cricket_place_virtual_token_bet(
    p_match_id,p_user_id,p_selection,p_side,p_stake,p_idempotency_key,p_market_type
  );
END; $function$;

REVOKE ALL ON FUNCTION public.cricket_place_virtual_token_bet(text,text,text,text,numeric,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.cricket_place_virtual_token_bet(text,text,text,text,numeric,text,text,jsonb)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_place_virtual_token_bet(text,text,text,text,numeric,text,text,jsonb)
  TO service_role;

REVOKE ALL ON FUNCTION public.cricket_set_score_driven_market_priced(TEXT,TEXT,NUMERIC,NUMERIC,NUMERIC,NUMERIC,BOOLEAN,TEXT,INTEGER,JSONB,JSONB,JSONB)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_set_score_driven_market_priced(TEXT,TEXT,NUMERIC,NUMERIC,NUMERIC,NUMERIC,BOOLEAN,TEXT,INTEGER,JSONB,JSONB,JSONB)
  TO service_role;
REVOKE ALL ON FUNCTION public.exchange_update_fair_odds(text,numeric,numeric,numeric,jsonb,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.exchange_update_fair_odds(text,numeric,numeric,numeric,jsonb,timestamptz) TO service_role;
NOTIFY pgrst,'reload schema';
