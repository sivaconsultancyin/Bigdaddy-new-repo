-- Cricket Admin uses team-level scoring only. Player identity is not required.
-- Each score action records one legal ball; OUT records a wicket on that ball.
DROP FUNCTION IF EXISTS public.cricket_record_delivery(TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,TEXT,BOOLEAN,TEXT,TEXT);
DROP FUNCTION IF EXISTS public.cricket_record_delivery(TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,TEXT,BOOLEAN,TEXT);

CREATE OR REPLACE FUNCTION public.cricket_record_delivery(
  p_match_id TEXT,
  p_actor_id TEXT,
  p_batter TEXT,
  p_bowler TEXT,
  p_batter_runs INTEGER,
  p_extras INTEGER,
  p_extra_type TEXT,
  p_is_wicket BOOLEAN,
  p_wicket_type TEXT,
  p_new_batter TEXT,
  p_dismissed_batter TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE
  m public.cricket_matches%ROWTYPE;
  delivery_id BIGINT;
  next_ball INTEGER;
BEGIN
  IF p_batter_runs NOT BETWEEN 0 AND 6
     OR COALESCE(p_extras,0) <> 0
     OR COALESCE(p_extra_type,'NONE') <> 'NONE' THEN
    RAISE EXCEPTION 'INVALID_CRICKET_SCORE_INPUT';
  END IF;

  SELECT * INTO m
  FROM public.cricket_matches
  WHERE id=p_match_id
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
  IF m.status <> 'LIVE' THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_LIVE'; END IF;
  IF m.wickets >= 10 THEN RAISE EXCEPTION 'CRICKET_INNINGS_ALL_OUT'; END IF;
  IF m.legal_balls >= COALESCE(m.overs_limit,CASE WHEN m.format='ODI' THEN 50 ELSE 20 END)*6 THEN
    RAISE EXCEPTION 'CRICKET_INNINGS_OVERS_COMPLETED';
  END IF;

  next_ball := m.legal_balls + 1;
  INSERT INTO public.cricket_deliveries(
    match_id,innings,over_number,ball_in_over,batter,bowler,batter_runs,extras,
    extra_type,is_wicket,wicket_type,total_runs,legal_ball,created_by
  ) VALUES (
    m.id,m.current_innings,m.legal_balls/6,m.legal_balls%6+1,'','',
    p_batter_runs,0,'NONE',COALESCE(p_is_wicket,FALSE),
    CASE WHEN COALESCE(p_is_wicket,FALSE) THEN 'WICKET' ELSE NULL END,
    p_batter_runs,TRUE,p_actor_id
  ) RETURNING id INTO delivery_id;

  UPDATE public.cricket_matches SET
    runs=runs+p_batter_runs,
    wickets=wickets+CASE WHEN COALESCE(p_is_wicket,FALSE) THEN 1 ELSE 0 END,
    legal_balls=next_ball,
    extras=extras,
    striker=NULL,
    non_striker=NULL,
    current_bowler=NULL,
    updated_by=p_actor_id,
    updated_at=NOW()
  WHERE id=m.id
  RETURNING * INTO m;

  RETURN jsonb_build_object('match',to_jsonb(m),'delivery_id',delivery_id);
END;
$$;

REVOKE ALL ON FUNCTION public.cricket_record_delivery(TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,TEXT,BOOLEAN,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_record_delivery(TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,TEXT,BOOLEAN,TEXT,TEXT,TEXT) TO service_role;
NOTIFY pgrst,'reload schema';
