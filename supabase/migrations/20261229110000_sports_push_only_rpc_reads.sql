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

-- Read the minimum provider-settlement context through POST RPC, never REST GET.
CREATE OR REPLACE FUNCTION public.cricket_get_provider_settlement_context(
  p_match_id text
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path=public,pg_temp
AS $$
DECLARE
  v_match public.cricket_matches%ROWTYPE;
  v_exchange public.exchange_markets%ROWTYPE;
  v_actor_id text;
  v_market_types jsonb;
BEGIN
  SELECT * INTO v_match
    FROM public.cricket_matches
   WHERE id=p_match_id
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('match',NULL,'marketTypes','[]'::jsonb,'exchangeMarket',NULL,'actorId',NULL);
  END IF;

  SELECT COALESCE(jsonb_agg(DISTINCT upper(COALESCE(b.market_type,'MATCH_ODDS'))),'[]'::jsonb)
    INTO v_market_types
    FROM public.cricket_virtual_bets b
   WHERE b.match_id=p_match_id AND b.status='OPEN';

  SELECT * INTO v_exchange
    FROM public.exchange_markets
   WHERE sport='CRICKET' AND event_id=p_match_id AND market_type='MATCH_ODDS'
   LIMIT 1;

  SELECT u.id INTO v_actor_id
    FROM public.users u
   WHERE u.is_active=true
     AND (u.id=v_match.created_by OR u.role='OWNER')
   ORDER BY CASE WHEN u.id=v_match.created_by THEN 0 ELSE 1 END, u.created_at ASC
   LIMIT 1;

  RETURN jsonb_build_object(
    'match',jsonb_build_object(
      'id',v_match.id,'status',v_match.status,'team_a',v_match.team_a,
      'team_b',v_match.team_b,'toss_winner',v_match.toss_winner,
      'created_by',v_match.created_by,'result_confirmed_at',v_match.result_confirmed_at
    ),
    'marketTypes',v_market_types,
    'exchangeMarket',CASE WHEN v_exchange.id IS NULL THEN NULL
      ELSE jsonb_build_object('id',v_exchange.id,'created_by',v_exchange.created_by) END,
    'actorId',v_actor_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cricket_get_provider_settlement_context(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_get_provider_settlement_context(text) TO service_role;
