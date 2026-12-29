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

-- Exchange read APIs use POST RPC transport; no PostgREST GET requests.
CREATE OR REPLACE FUNCTION public.exchange_read(
  p_resource text,
  p_market_id text DEFAULT NULL,
  p_sport text DEFAULT NULL,
  p_event_id text DEFAULT NULL,
  p_user_id text DEFAULT NULL,
  p_after_sequence bigint DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path=public,pg_temp
AS $$
DECLARE
  v_result jsonb;
  v_market public.exchange_markets%ROWTYPE;
  v_market_status text;
BEGIN
  CASE p_resource
    WHEN 'markets' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.updated_at DESC),'[]'::jsonb)
        INTO v_result FROM (
          SELECT * FROM public.exchange_markets
           WHERE (p_sport IS NULL OR sport=p_sport)
             AND (p_event_id IS NULL OR event_id=p_event_id)
           ORDER BY updated_at DESC LIMIT 200
        ) m;
      RETURN v_result;
    WHEN 'market_lookup' THEN
      SELECT to_jsonb(m) INTO v_result FROM public.exchange_markets m
       WHERE m.sport=p_sport AND m.event_id=p_event_id AND m.market_type='MATCH_ODDS'
       LIMIT 1;
      RETURN COALESCE(v_result,'null'::jsonb);
    WHEN 'book' THEN
      SELECT * INTO v_market FROM public.exchange_markets WHERE id=p_market_id LIMIT 1;
      IF NOT FOUND THEN RETURN jsonb_build_object('market',NULL,'orders','[]'::jsonb,'matches','[]'::jsonb); END IF;
      SELECT jsonb_build_object(
        'market',to_jsonb(v_market),
        'orders',COALESCE((SELECT jsonb_agg(to_jsonb(o) ORDER BY o.sequence ASC)
          FROM public.exchange_orders o
          WHERE o.market_id=p_market_id AND o.status IN ('OPEN','PARTIAL')),'[]'::jsonb),
        'matches',COALESCE((SELECT jsonb_agg(jsonb_build_object('stake',x.stake) ORDER BY x.sequence ASC)
          FROM public.exchange_matches x WHERE x.market_id=p_market_id),'[]'::jsonb)
      ) INTO v_result;
      RETURN v_result;
    WHEN 'events' THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'sequence',e.sequence,'event_type',e.event_type,'payload',e.payload,'created_at',e.created_at
      ) ORDER BY e.sequence ASC),'[]'::jsonb)
        INTO v_result FROM (
          SELECT sequence,event_type,payload,created_at
            FROM public.exchange_events
           WHERE market_id=p_market_id AND sequence>COALESCE(p_after_sequence,0)
           ORDER BY sequence ASC LIMIT 500
        ) e;
      RETURN v_result;
    WHEN 'order_history' THEN
      SELECT status INTO v_market_status FROM public.exchange_markets WHERE id=p_market_id LIMIT 1;
      SELECT jsonb_build_object(
        'marketStatus',COALESCE(v_market_status,''),
        'orders',COALESCE((SELECT jsonb_agg(to_jsonb(o) ORDER BY o.created_at DESC)
          FROM (SELECT id,market_id,selection,side,odds,stake,matched_stake,remaining_stake,remaining_reserve,
                       status,liquidity_source,sequence,created_at,updated_at
                  FROM public.exchange_orders
                 WHERE market_id=p_market_id AND user_id=p_user_id
                 ORDER BY created_at DESC LIMIT 200) o),'[]'::jsonb),
        'matches',COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'back_order_id',x.back_order_id,'lay_order_id',x.lay_order_id,
            'back_user_id',x.back_user_id,'lay_user_id',x.lay_user_id,
            'odds',x.odds,'stake',x.stake,'lay_liability',x.lay_liability
          )) FROM (
            SELECT back_order_id,lay_order_id,back_user_id,lay_user_id,odds,stake,lay_liability
              FROM public.exchange_matches
             WHERE market_id=p_market_id AND (back_user_id=p_user_id OR lay_user_id=p_user_id)
             ORDER BY sequence DESC LIMIT 2000
          ) x),'[]'::jsonb)
      ) INTO v_result;
      RETURN v_result;
    WHEN 'providers' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.created_at DESC),'[]'::jsonb)
        INTO v_result FROM (
          SELECT * FROM public.exchange_liquidity_providers ORDER BY created_at DESC LIMIT 500
        ) p;
      RETURN v_result;
    ELSE
      RAISE EXCEPTION 'EXCHANGE_READ_RESOURCE_UNSUPPORTED';
  END CASE;
END;
$$;

REVOKE ALL ON FUNCTION public.exchange_read(text,text,text,text,text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.exchange_read(text,text,text,text,text,bigint) TO service_role;
