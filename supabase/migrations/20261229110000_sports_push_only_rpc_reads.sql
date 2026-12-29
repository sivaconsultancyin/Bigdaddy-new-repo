-- Push-only sports data access: backend uses POST RPCs for the remaining
-- market identity and bet-history lookups. Live fixtures, scores and odds stay
-- in backend memory/Redis; no provider or match-table GET is required.

CREATE OR REPLACE FUNCTION public.cricket_list_bets(
  p_match_id text,
  p_user_id text,
  p_include_all boolean DEFAULT false
) RETURNS SETOF public.cricket_virtual_bets
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path=public,pg_temp
AS $$
  SELECT b.*
    FROM public.cricket_virtual_bets b
   WHERE b.match_id=p_match_id
     AND (p_include_all OR b.user_id=p_user_id)
   ORDER BY b.created_at DESC
   LIMIT 100;
$$;

CREATE OR REPLACE FUNCTION public.football_list_bets(
  p_match_id uuid,
  p_user_id text,
  p_include_all boolean DEFAULT false
) RETURNS SETOF public.football_bets
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path=public,pg_temp
AS $$
  SELECT b.*
    FROM public.football_bets b
   WHERE b.match_id=p_match_id
     AND (p_include_all OR b.user_id=p_user_id)
   ORDER BY b.created_at DESC
   LIMIT 100;
$$;

CREATE OR REPLACE FUNCTION public.exchange_upsert_sport_market(
  p_market_id text,
  p_sport text,
  p_event_id text,
  p_market_type text,
  p_selection_a text,
  p_selection_b text,
  p_event_status text,
  p_enabled boolean,
  p_last_score_at timestamptz,
  p_actor_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=public,pg_temp
AS $$
DECLARE
  v_market public.exchange_markets%ROWTYPE;
BEGIN
  IF p_sport NOT IN ('CRICKET','FOOTBALL') OR COALESCE(btrim(p_event_id),'')='' OR
     COALESCE(btrim(p_market_type),'')='' OR p_selection_a=p_selection_b THEN
    RAISE EXCEPTION 'INVALID_SPORT_MARKET';
  END IF;
  INSERT INTO public.exchange_markets(
    id,sport,event_id,market_type,selection_a,selection_b,status,enabled,event_status,
    last_score_at,max_order_stake,max_market_liability,created_by,updated_at
  ) VALUES (
    p_market_id,p_sport,p_event_id,p_market_type,p_selection_a,p_selection_b,
    CASE WHEN p_enabled THEN 'IN_PLAY' ELSE 'SUSPENDED' END,p_enabled,COALESCE(p_event_status,'SCHEDULED'),p_last_score_at,
    10000000,50000000,p_actor_id,now()
  )
  ON CONFLICT (sport,event_id,market_type) DO UPDATE
    SET event_status=EXCLUDED.event_status,
        last_score_at=EXCLUDED.last_score_at,
        updated_at=now()
  RETURNING * INTO v_market;
  RETURN to_jsonb(v_market);
END;
$$;

CREATE OR REPLACE FUNCTION public.exchange_settle_sport_event(
  p_sport text,
  p_event_id text,
  p_outcome text,
  p_actor_id text,
  p_idempotency_key text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=public,pg_temp
AS $$
DECLARE
  v_market_id text;
BEGIN
  SELECT m.id INTO v_market_id
    FROM public.exchange_markets m
   WHERE m.sport=p_sport AND m.event_id=p_event_id AND m.market_type='MATCH_ODDS'
   LIMIT 1;
  IF v_market_id IS NULL THEN
    RETURN jsonb_build_object('skipped',true,'reason','EXCHANGE_MARKET_NOT_FOUND','eventId',p_event_id);
  END IF;
  RETURN public.exchange_settle_market(v_market_id,p_outcome,p_actor_id,p_idempotency_key);
END;
$$;

REVOKE ALL ON FUNCTION public.cricket_list_bets(text,text,boolean) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.football_list_bets(uuid,text,boolean) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.exchange_upsert_sport_market(text,text,text,text,text,text,text,boolean,timestamptz,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.exchange_settle_sport_event(text,text,text,text,text) FROM PUBLIC,anon,authenticated;

GRANT EXECUTE ON FUNCTION public.cricket_list_bets(text,text,boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.football_list_bets(uuid,text,boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.exchange_upsert_sport_market(text,text,text,text,text,text,text,boolean,timestamptz,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.exchange_settle_sport_event(text,text,text,text,text) TO service_role;

NOTIFY pgrst,'reload schema';
