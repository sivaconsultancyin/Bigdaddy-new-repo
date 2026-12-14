-- Persist batting positions per delivery so undo can restore the exact prior state.
ALTER TABLE public.cricket_deliveries
  ADD COLUMN IF NOT EXISTS previous_striker TEXT,
  ADD COLUMN IF NOT EXISTS previous_non_striker TEXT,
  ADD COLUMN IF NOT EXISTS dismissed_batter TEXT;

-- Remove older RPC overloads: PostgREST must resolve one unambiguous named-argument signature.
DROP FUNCTION IF EXISTS public.cricket_record_delivery(TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,TEXT,BOOLEAN,TEXT,TEXT);
DROP FUNCTION IF EXISTS public.cricket_record_delivery(TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,TEXT,BOOLEAN,TEXT);

CREATE OR REPLACE FUNCTION public.cricket_record_delivery(
 p_match_id TEXT,p_actor_id TEXT,p_batter TEXT,p_bowler TEXT,
 p_batter_runs INTEGER,p_extras INTEGER,p_extra_type TEXT,
 p_is_wicket BOOLEAN,p_wicket_type TEXT,p_new_batter TEXT,p_dismissed_batter TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE
 m public.cricket_matches%ROWTYPE;
 legal BOOLEAN;
 next_ball INTEGER;
 delivery_id BIGINT;
 total INTEGER;
 completed_runs INTEGER;
 next_striker TEXT;
 next_non_striker TEXT;
 batting_xi JSONB;
 temp_player TEXT;
 dismissed TEXT;
BEGIN
 IF p_batter_runs NOT BETWEEN 0 AND 6 OR p_extras NOT BETWEEN 0 AND 10
   OR p_extra_type NOT IN ('NONE','WIDE','NO_BALL','BYE','LEG_BYE','PENALTY')
   OR length(trim(p_batter))=0 OR length(trim(p_bowler))=0 THEN
   RAISE EXCEPTION 'INVALID_DELIVERY_INPUT';
 END IF;
 SELECT * INTO m FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
 IF m.status<>'LIVE' THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_LIVE'; END IF;
 IF m.wickets>=10 THEN RAISE EXCEPTION 'CRICKET_INNINGS_ALL_OUT'; END IF;
 IF m.legal_balls>=m.overs_limit*6 THEN RAISE EXCEPTION 'CRICKET_INNINGS_OVERS_COMPLETED'; END IF;
 IF (p_extra_type='NONE' AND p_extras<>0)
   OR (p_extra_type='WIDE' AND (p_extras<1 OR p_batter_runs<>0))
   OR (p_extra_type='NO_BALL' AND p_extras<1)
   OR (p_extra_type IN ('BYE','LEG_BYE','PENALTY') AND p_batter_runs<>0)
   OR (p_is_wicket AND (COALESCE(trim(p_wicket_type),'')='' OR COALESCE(trim(p_dismissed_batter),'')=''))
   OR (NOT p_is_wicket AND (COALESCE(trim(p_new_batter),'')<>'' OR COALESCE(trim(p_dismissed_batter),'')<>'')) THEN
   RAISE EXCEPTION 'INVALID_EXTRAS_OR_WICKET_COMBINATION';
 END IF;
 IF m.striker IS NOT NULL AND m.striker<>'' AND m.striker<>trim(p_batter) THEN
   RAISE EXCEPTION 'CRICKET_STRIKER_MISMATCH';
 END IF;
 IF COALESCE(NULLIF(m.non_striker,''),'')='' THEN
   RAISE EXCEPTION 'CRICKET_NON_STRIKER_REQUIRED';
 END IF;
 IF trim(p_batter)=trim(m.non_striker) THEN
   RAISE EXCEPTION 'CRICKET_BATTERS_MUST_BE_DIFFERENT';
 END IF;
 legal:=p_extra_type NOT IN ('WIDE','NO_BALL');
 total:=p_batter_runs+p_extras;
 next_ball:=m.legal_balls+CASE WHEN legal THEN 1 ELSE 0 END;
 next_striker:=COALESCE(NULLIF(m.striker,''),trim(p_batter));
 next_non_striker:=NULLIF(m.non_striker,'');
 -- The no-ball/wide penalty run is not a completed run and never changes ends.
 -- For BYE/LEG_BYE, all extras are completed runs. Penalty runs do not rotate.
 IF p_extra_type IN ('WIDE','NO_BALL') THEN
   completed_runs:=total-1;
 ELSIF p_extra_type='PENALTY' THEN
   completed_runs:=0;
 ELSE
   completed_runs:=total;
 END IF;
 -- Rotate for an odd number of completed runs, then rotate again after a legal over.
 IF completed_runs%2=1 THEN
   temp_player:=next_striker; next_striker:=next_non_striker; next_non_striker:=temp_player;
 END IF;
 IF legal AND next_ball%6=0 THEN
   temp_player:=next_striker; next_striker:=next_non_striker; next_non_striker:=temp_player;
 END IF;
 dismissed:=trim(COALESCE(p_dismissed_batter,''));
 IF p_is_wicket THEN
   batting_xi:=CASE WHEN m.batting_team=m.team_a THEN m.team_a_players
                    WHEN m.batting_team=m.team_b THEN m.team_b_players
                    ELSE '[]'::jsonb END;
   IF jsonb_array_length(COALESCE(batting_xi,'[]'::jsonb))>0
      AND COALESCE(trim(p_new_batter),'')<>'' AND NOT (COALESCE(batting_xi,'[]'::jsonb) ? trim(p_new_batter)) THEN
     RAISE EXCEPTION 'CRICKET_REPLACEMENT_BATTER_NOT_IN_PLAYING_XI';
   END IF;
   IF p_wicket_type<>'RUN_OUT' AND dismissed<>COALESCE(NULLIF(m.striker,''),trim(p_batter)) THEN
     RAISE EXCEPTION 'CRICKET_ONLY_STRIKER_CAN_BE_DISMISSED_BY_THIS_WICKET_TYPE';
   END IF;
   IF dismissed=next_striker THEN
     next_striker:=NULLIF(trim(p_new_batter),'');
   ELSIF dismissed=next_non_striker AND p_wicket_type='RUN_OUT' THEN
     next_non_striker:=NULLIF(trim(p_new_batter),'');
   ELSIF p_wicket_type<>'RUN_OUT' AND dismissed=COALESCE(NULLIF(m.striker,''),trim(p_batter)) THEN
     next_non_striker:=NULLIF(trim(p_new_batter),'');
   ELSE
     RAISE EXCEPTION 'CRICKET_DISMISSED_BATTER_NOT_AT_CREASE';
   END IF;
   IF COALESCE(trim(p_new_batter),'')<>'' AND trim(p_new_batter) IN (COALESCE(NULLIF(m.striker,''),trim(p_batter)),COALESCE(NULLIF(m.non_striker,''),'')) THEN
     RAISE EXCEPTION 'CRICKET_REPLACEMENT_BATTER_ALREADY_AT_CREASE';
   END IF;
 END IF;
 INSERT INTO public.cricket_deliveries(
   match_id,innings,over_number,ball_in_over,batter,bowler,batter_runs,extras,
   extra_type,is_wicket,wicket_type,total_runs,legal_ball,created_by,
   previous_striker,previous_non_striker,dismissed_batter
 ) VALUES(
   m.id,m.current_innings,m.legal_balls/6,m.legal_balls%6+1,trim(p_batter),trim(p_bowler),
   p_batter_runs,p_extras,p_extra_type,p_is_wicket,
   NULLIF(trim(COALESCE(p_wicket_type,'')),''),total,legal,p_actor_id,
   NULLIF(m.striker,''),NULLIF(m.non_striker,''),NULLIF(dismissed,'')
 ) RETURNING id INTO delivery_id;
 UPDATE public.cricket_matches SET
   runs=runs+total,
   wickets=wickets+CASE WHEN p_is_wicket THEN 1 ELSE 0 END,
   legal_balls=next_ball,
   extras=extras+p_extras,
   striker=next_striker,
   non_striker=next_non_striker,
   current_bowler=trim(p_bowler),
   updated_by=p_actor_id,
   updated_at=NOW()
 WHERE id=m.id RETURNING * INTO m;
 RETURN jsonb_build_object('match',to_jsonb(m),'delivery_id',delivery_id);
END;
$$;
REVOKE ALL ON FUNCTION public.cricket_record_delivery(TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,TEXT,BOOLEAN,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_record_delivery(TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,TEXT,BOOLEAN,TEXT,TEXT,TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.cricket_undo_last_delivery(p_match_id TEXT,p_actor_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE
 m public.cricket_matches%ROWTYPE;
 last_delivery public.cricket_deliveries%ROWTYPE;
BEGIN
 SELECT * INTO m FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
 IF m.status<>'LIVE' THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_LIVE'; END IF;
 SELECT * INTO last_delivery FROM public.cricket_deliveries
   WHERE match_id=p_match_id AND innings=m.current_innings
   ORDER BY id DESC LIMIT 1 FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_NO_DELIVERY_TO_UNDO'; END IF;
 DELETE FROM public.cricket_deliveries WHERE id=last_delivery.id;
 UPDATE public.cricket_matches SET
   runs=COALESCE((SELECT SUM(total_runs) FROM public.cricket_deliveries WHERE match_id=p_match_id AND innings=m.current_innings),0),
   wickets=COALESCE((SELECT COUNT(*) FROM public.cricket_deliveries WHERE match_id=p_match_id AND innings=m.current_innings AND is_wicket),0),
   legal_balls=COALESCE((SELECT COUNT(*) FROM public.cricket_deliveries WHERE match_id=p_match_id AND innings=m.current_innings AND legal_ball),0),
   extras=COALESCE((SELECT SUM(extras) FROM public.cricket_deliveries WHERE match_id=p_match_id AND innings=m.current_innings),0),
   striker=COALESCE(last_delivery.previous_striker,last_delivery.batter),
   non_striker=COALESCE(last_delivery.previous_non_striker,m.non_striker),
   current_bowler=(SELECT d.bowler FROM public.cricket_deliveries d WHERE d.match_id=p_match_id AND d.innings=m.current_innings ORDER BY d.id DESC LIMIT 1),
   updated_by=p_actor_id,updated_at=NOW()
 WHERE id=p_match_id RETURNING * INTO m;
 RETURN jsonb_build_object('match',to_jsonb(m),'undone_delivery_id',last_delivery.id);
END;
$$;
REVOKE ALL ON FUNCTION public.cricket_undo_last_delivery(TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_undo_last_delivery(TEXT,TEXT) TO service_role;

NOTIFY pgrst,'reload schema';
