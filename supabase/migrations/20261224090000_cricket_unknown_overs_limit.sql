-- Allow provider-sourced limited-overs matches with an unknown innings cap.
-- 0 is the explicit "unknown" sentinel used by cricketFormatOversLimit().
ALTER TABLE public.cricket_matches
  DROP CONSTRAINT IF EXISTS cricket_matches_overs_limit_check;

ALTER TABLE public.cricket_matches
  ADD CONSTRAINT cricket_matches_overs_limit_check
  CHECK (
    (format = 'ODI' AND overs_limit = 50)
    OR (format = 'T20' AND overs_limit = 20)
    OR (format = 'LEAGUE' AND overs_limit BETWEEN 0 AND 50)
    OR (format NOT IN ('ODI', 'T20', 'LEAGUE') AND overs_limit = 0)
  );

COMMENT ON COLUMN public.cricket_matches.overs_limit IS
  'Maximum legal overs per innings; 0 means provider format metadata does not establish a safe cap.';

-- Unknown-cap provider matches remain scoreable; a known cap still stops the
-- innings at the configured legal-ball limit.
CREATE OR REPLACE FUNCTION public.cricket_record_delivery(
 p_match_id TEXT,p_actor_id TEXT,p_batter TEXT,p_bowler TEXT,p_batter_runs INTEGER,p_extras INTEGER,p_extra_type TEXT,p_is_wicket BOOLEAN,p_wicket_type TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE m public.cricket_matches%ROWTYPE; legal BOOLEAN; next_ball INTEGER; delivery_id BIGINT; total INTEGER;
BEGIN
 IF p_batter_runs NOT BETWEEN 0 AND 6 OR p_extras NOT BETWEEN 0 AND 10 OR p_extra_type NOT IN ('NONE','WIDE','NO_BALL','BYE','LEG_BYE','PENALTY') OR length(trim(p_batter))=0 OR length(trim(p_bowler))=0 THEN RAISE EXCEPTION 'INVALID_DELIVERY_INPUT'; END IF;
 SELECT * INTO m FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
 IF m.status<>'LIVE' THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_LIVE'; END IF;
 IF m.wickets>=10 THEN RAISE EXCEPTION 'CRICKET_INNINGS_ALL_OUT'; END IF;
 IF m.overs_limit > 0 AND m.legal_balls >= m.overs_limit*6 THEN RAISE EXCEPTION 'CRICKET_INNINGS_OVERS_COMPLETED'; END IF;
 IF (p_extra_type='NONE' AND p_extras<>0) OR (p_extra_type='WIDE' AND (p_extras<1 OR p_batter_runs<>0)) OR (p_extra_type='NO_BALL' AND p_extras<1) OR (p_extra_type IN ('BYE','LEG_BYE','PENALTY') AND p_batter_runs<>0) OR (p_is_wicket AND COALESCE(trim(p_wicket_type),'')='') THEN RAISE EXCEPTION 'INVALID_EXTRAS_OR_WICKET_COMBINATION'; END IF;
 legal:=p_extra_type NOT IN ('WIDE','NO_BALL'); total:=p_batter_runs+p_extras; next_ball:=m.legal_balls+CASE WHEN legal THEN 1 ELSE 0 END;
 INSERT INTO public.cricket_deliveries(match_id,innings,over_number,ball_in_over,batter,bowler,batter_runs,extras,extra_type,is_wicket,wicket_type,total_runs,legal_ball,created_by)
 VALUES(m.id,m.current_innings,m.legal_balls/6,m.legal_balls%6+1,trim(p_batter),trim(p_bowler),p_batter_runs,p_extras,p_extra_type,p_is_wicket,NULLIF(trim(COALESCE(p_wicket_type,'')),''),total,legal,p_actor_id) RETURNING id INTO delivery_id;
 UPDATE public.cricket_matches SET runs=runs+total,wickets=wickets+CASE WHEN p_is_wicket THEN 1 ELSE 0 END,legal_balls=next_ball,extras=extras+p_extras,striker=trim(p_batter),current_bowler=trim(p_bowler),updated_by=p_actor_id,updated_at=NOW() WHERE id=m.id RETURNING * INTO m;
 RETURN jsonb_build_object('match',to_jsonb(m),'delivery_id',delivery_id);
END; $$;
REVOKE ALL ON FUNCTION public.cricket_record_delivery(TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,TEXT,BOOLEAN,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_record_delivery(TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,TEXT,BOOLEAN,TEXT) TO service_role;
